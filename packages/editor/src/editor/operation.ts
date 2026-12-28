import {
  withDocumentSessionChangeTimings,
  afterPendingBufferChanges,
} from '@singapore-editor/core/internals'
import {
  editorPerformanceDiagnosticsEnabled,
  recordEditorPerformanceDiagnostic,
  type DocumentSessionChange,
  type EditorBufferSession,
  type TextSnapshot,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'

import {
  TextChangeSource,
  viewContributionKindForChange,
  type SessionChangeOptions,
} from './editorUtils'
import { appendTiming } from './timing'
import type { EditorChangeHandler, EditorState } from './types'
import { EditorViewContributionUpdateKind } from '../viewContributionUpdateKind'

type EditorOperationChange = {
  readonly change: DocumentSessionChange
  readonly opensDocument: boolean
  readonly totalName: string
  readonly totalStart: number
  readonly options: SessionChangeOptions
}

export type EditorOperationFlush = {
  readonly changes: readonly EditorOperationChange[]
  readonly latest: EditorOperationChange
  readonly contributionKind: EditorViewContributionUpdateKind | null
  readonly revealOffset: number | null
  readonly revealAffinity: SessionChangeOptions['revealAffinity']
  readonly revealBlock: SessionChangeOptions['revealBlock']
  readonly syncDomSelection: boolean
  /** Every text change in the pass was keyboard input. */
  readonly typing: boolean
}

/**
 * What one mutating pass over the editor still owes the view when it finishes.
 *
 * Only the net result of a pass is ever on screen. The states a multi-change
 * pass walks through on the way — a command that edits and then moves the
 * caret, a plugin applying a refactor — would each force their own reflow and
 * show nobody anything, so the view work waits here until the pass is done.
 */
export class EditorOperation {
  private readonly changes: EditorOperationChange[] = []
  readonly #changeIndexes = new Map<TextSnapshot, number>()

  discardViewChanges(): void {
    this.changes.length = 0
    this.#changeIndexes.clear()
  }

  record(
    change: DocumentSessionChange,
    totalName: string,
    totalStart: number,
    options: SessionChangeOptions,
    opensDocument = false,
  ): void {
    if (isTextSessionChange(change)) {
      this.#changeIndexes.set(change.textSnapshot, this.changes.length)
    }
    this.changes.push({ change, totalName, totalStart, options, opensDocument })
  }

  amend(
    change: DocumentSessionChange,
    totalName: string,
    totalStart: number,
    options: SessionChangeOptions,
  ): boolean {
    const index = this.#changeIndexes.get(change.textSnapshot)
    if (index === undefined) return false
    const pending = this.changes[index]
    if (!pending) return false

    const timings = change.timings.concat(
      pending.change.timings.filter((timing) => !change.timings.includes(timing)),
    )
    this.changes[index] = {
      opensDocument: pending.opensDocument,
      change: withDocumentSessionChangeTimings(pending.change, timings),
      totalName,
      totalStart,
      options:
        pending.options.textSource === TextChangeSource.external
          ? { ...options, textSource: TextChangeSource.external }
          : options,
    }
    return true
  }

  flush(): EditorOperationFlush | null {
    const last = this.changes.at(-1)
    if (!last) return null
    const latest =
      last.change.kind === DocumentSessionChangeKind.saveCheckpoint
        ? (this.changes.findLast(
            ({ change }) => change.kind !== DocumentSessionChangeKind.saveCheckpoint,
          ) ?? last)
        : last

    let contributionKind: EditorViewContributionUpdateKind | null = null
    let revealOffset: number | null = null
    let revealAffinity: SessionChangeOptions['revealAffinity']
    let revealBlock: SessionChangeOptions['revealBlock']
    let syncDomSelection = false
    let textChanges = 0
    let typedChanges = 0
    for (const { change, options } of this.changes) {
      if (change.kind === DocumentSessionChangeKind.saveCheckpoint) continue
      if (options.revealOffset !== undefined) {
        revealOffset = options.revealOffset
        revealAffinity = options.revealAffinity
        revealBlock = options.revealBlock
      }
      if (options.syncDomSelection !== false) syncDomSelection = true
      if (contributionKind !== EditorViewContributionUpdateKind.content)
        contributionKind = viewContributionKindForChange(change)
      if (change.edits.length === 0) continue
      textChanges += 1
      if (options.typing) typedChanges += 1
    }
    return {
      changes: this.changes,
      latest,
      contributionKind,
      revealOffset,
      revealAffinity,
      revealBlock,
      syncDomSelection,
      typing: textChanges > 0 && typedChanges === textChanges,
    }
  }
}

type EditorNotification = {
  readonly state: EditorState
  readonly change: DocumentSessionChange | null
  readonly notify: EditorChangeHandler
  readonly session?: EditorBufferSession
}

export class EditorOperationFlushScope {
  private depth = 0
  private notifying = false
  private readonly notifications: EditorNotification[] = []

  constructor(
    private readonly getSession: () => EditorBufferSession | null,
    private readonly captureState: (change: DocumentSessionChange) => EditorState,
  ) {}

  get active(): boolean {
    return this.depth > 0
  }

  run(flush: () => void): void {
    this.depth++
    try {
      flush()
    } finally {
      this.depth--
    }
  }

  publish(
    state: EditorState,
    change: DocumentSessionChange | null,
    notify: EditorChangeHandler | undefined,
  ): void {
    if (!notify) return
    if (change?.kind === DocumentSessionChangeKind.selection && this.deferSelection(change, notify))
      return
    this.enqueue({ state, change, notify })
  }

  private deferSelection(change: DocumentSessionChange, notify: EditorChangeHandler): boolean {
    const session = this.getSession()
    if (!session) return false
    return afterPendingBufferChanges(session.buffer, () => {
      if (this.getSession() !== session) return
      const selection = {
        ...change,
        snapshot: session.getSnapshot(),
        textSnapshot: session.getTextSnapshot(),
        selections: session.getSelections(),
        canUndo: session.canUndo(),
        canRedo: session.canRedo(),
        isDirty: session.isDirty(),
      }
      this.enqueue({ state: this.captureState(selection), change: selection, notify, session })
    })
  }

  private enqueue(notification: EditorNotification): void {
    this.notifications.push(notification)
    if (this.notifying) return
    this.notifying = true
    try {
      this.drain()
    } finally {
      this.notifications.length = 0
      this.notifying = false
    }
  }

  private drain(): void {
    let failure: { readonly error: unknown } | null = null
    for (const { state, change, notify, session } of this.notifications) {
      if (session && this.getSession() !== session) continue
      try {
        notify(state, change)
      } catch (error) {
        failure ??= { error }
      }
    }
    if (failure) throw failure.error
  }
}

export function recordEditorOperationUpdate(
  flush: EditorOperationFlush,
  change: DocumentSessionChange,
): void {
  if (!editorPerformanceDiagnosticsEnabled()) return
  recordEditorPerformanceDiagnostic('editor.view.updated', () => ({
    kind: change.kind,
    editCount: change.edits.length,
    timingName: flush.latest.totalName,
  }))
}

/** Report the final state and all the edits that produced it. */
export function coalescedPassChange(
  flush: EditorOperationFlush,
  finalChange: DocumentSessionChange,
): DocumentSessionChange {
  const last = flush.changes.at(-1)?.change
  const latest =
    last?.kind === DocumentSessionChangeKind.saveCheckpoint
      ? applyCheckpointState(finalChange, last)
      : finalChange
  const edits = flush.changes.flatMap((pending) => pending.change.edits)
  if (edits.length === latest.edits.length) return latest

  const lastEditing = flush.changes.findLast((pending) => pending.change.edits.length > 0)
  if (!lastEditing) return { ...latest, edits }
  const { kind, transaction, logicalRevisionCount, logicalRevisionScope } = lastEditing.change
  const timings =
    lastEditing === flush.latest
      ? latest.timings
      : appendTiming(
          lastEditing.change,
          lastEditing.totalName,
          lastEditing.totalStart,
        ).timings.concat(latest.timings)
  return {
    ...latest,
    edits,
    kind,
    transaction,
    logicalRevisionCount,
    logicalRevisionScope,
    timings,
  }
}

function applyCheckpointState(
  change: DocumentSessionChange,
  checkpoint: DocumentSessionChange,
): DocumentSessionChange {
  const { snapshot, textSnapshot, selections, canUndo, canRedo, isDirty } = checkpoint
  return { ...change, snapshot, textSnapshot, selections, canUndo, canRedo, isDirty }
}

export function isTextSessionChange(change: DocumentSessionChange): boolean {
  return (
    change.kind === DocumentSessionChangeKind.edit ||
    change.kind === DocumentSessionChangeKind.undo ||
    change.kind === DocumentSessionChangeKind.redo ||
    change.kind === DocumentSessionChangeKind.checkout ||
    change.kind === DocumentSessionChangeKind.reconcile
  )
}
