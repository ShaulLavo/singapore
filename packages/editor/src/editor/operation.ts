import {
  withDocumentSessionChangeTimings,
  type DocumentSessionChange,
} from '../document/model/documentSession'
import type { EditorViewContributionUpdateKind } from '../plugins'
import type { TextSnapshot } from '../document/model/documentTextSnapshot'
import { viewContributionKindForChange, type SessionChangeOptions } from './editorUtils'
import type { EditorState } from './types'

type EditorOperationChange = {
  readonly change: DocumentSessionChange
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

  record(
    change: DocumentSessionChange,
    totalName: string,
    totalStart: number,
    options: SessionChangeOptions,
  ): void {
    if (isTextSessionChange(change)) {
      this.#changeIndexes.set(change.textSnapshot, this.changes.length)
    }
    this.changes.push({ change, totalName, totalStart, options })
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
      change: withDocumentSessionChangeTimings(pending.change, timings),
      totalName,
      totalStart,
      options,
    }
    return true
  }

  flush(): EditorOperationFlush | null {
    const last = this.changes.at(-1)
    if (!last) return null
    const latest =
      last.change.kind === 'save-checkpoint'
        ? (this.changes.findLast(({ change }) => change.kind !== 'save-checkpoint') ?? last)
        : last

    let contributionKind: EditorViewContributionUpdateKind | null = null
    let revealOffset: number | null = null
    let revealAffinity: SessionChangeOptions['revealAffinity']
    let revealBlock: SessionChangeOptions['revealBlock']
    let syncDomSelection = false
    let textChanges = 0
    let typedChanges = 0
    for (const { change, options } of this.changes) {
      if (change.kind === 'save-checkpoint') continue
      if (options.revealOffset !== undefined) {
        revealOffset = options.revealOffset
        revealAffinity = options.revealAffinity
        revealBlock = options.revealBlock
      }
      if (options.syncDomSelection !== false) syncDomSelection = true
      if (contributionKind !== 'content') contributionKind = viewContributionKindForChange(change)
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

export class EditorOperationFlushScope {
  private flushing = false
  private readonly checkpoints: (() => void)[] = []

  get active(): boolean {
    return this.flushing
  }

  run(flush: () => void): void {
    if (this.flushing) return flush()
    this.flushing = true
    try {
      flush()
    } finally {
      this.finish()
    }
  }

  publishSaveCheckpoint(inOperation: boolean, publish: () => void): void {
    if (!this.flushing || inOperation) return publish()
    this.checkpoints.push(publish)
  }

  private finish(): void {
    try {
      for (const publish of this.checkpoints) publish()
    } finally {
      this.checkpoints.length = 0
      this.flushing = false
    }
  }
}

export function stateForChange(state: EditorState, change: DocumentSessionChange): EditorState {
  if (state.isDirty === change.isDirty) return state
  return { ...state, isDirty: change.isDirty }
}

/** Report the final state and all the edits that produced it. */
export function coalescedPassChange(
  flush: EditorOperationFlush,
  finalChange: DocumentSessionChange,
): DocumentSessionChange {
  const last = flush.changes.at(-1)?.change
  const latest =
    last?.kind === 'save-checkpoint' ? { ...finalChange, isDirty: last.isDirty } : finalChange
  const edits = flush.changes.flatMap((pending) => pending.change.edits)
  if (edits.length === latest.edits.length) return latest

  const lastEditing = flush.changes.findLast((pending) => pending.change.edits.length > 0)
  return { ...latest, edits, kind: lastEditing?.change.kind ?? latest.kind }
}

export function isTextSessionChange(change: DocumentSessionChange): boolean {
  return (
    change.kind === 'edit' ||
    change.kind === 'undo' ||
    change.kind === 'redo' ||
    change.kind === 'checkout' ||
    change.kind === 'reconcile'
  )
}
