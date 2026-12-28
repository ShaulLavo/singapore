import {
  DocumentSessionChangeKind,
  resolveSelection,
  type DocumentSession,
  type DocumentSessionChange,
  type EditorTextBufferChange,
  type SelectionSet,
} from '@singapore-editor/core'
import type { PieceTableAnchor } from '@singapore-editor/textbuffer'
import { editorBufferSession } from '../documentController'
import type { InputSelectionControllerOptions } from './inputSelectionOptions'

export type CompositionTarget = {
  current(): boolean
  observeSelection(): void
  readonly followedEdit: boolean
  dispose(): void
}

type CompositionReach = { readonly before: number; readonly after: number }
type Targets = SelectionSet<PieceTableAnchor>['selections']

// Plain typing and IME commits both use applyText. Retain the origin through
// operation batching without keeping any transaction or buffer alive.
const compositionCommits = new WeakSet<NonNullable<DocumentSessionChange['transaction']>>()

export function recordCompositionCommit(change: DocumentSessionChange): void {
  if (change.transaction) compositionCommits.add(change.transaction)
}

export function selectionBeforeComposition(change: DocumentSessionChange) {
  const { transaction } = change
  if (change.kind !== DocumentSessionChangeKind.edit || !transaction) return
  if (!compositionCommits.has(transaction)) return
  if (transaction.selectionAfter !== change.selections) return
  if (transaction.edits.length !== change.edits.length) return
  return transaction.selectionBefore
}

// A controlled host can echo the selection with fresh ids while the IME is open.
// Check every directed range, including secondary carets, against the live snapshot.
function matchesTargets(session: DocumentSession, targets: Targets): boolean {
  const current = session.getSelections().selections
  if (current === targets) return true
  if (current.length !== targets.length) return false
  const snapshot = session.getSnapshot()
  return targets.every((target, index) => {
    const expected = resolveSelection(snapshot, target)
    const actual = resolveSelection(snapshot, current[index]!)
    return (
      expected.anchorOffset === actual.anchorOffset && expected.headOffset === actual.headOffset
    )
  })
}

/** Follow an existing selection only while its anchors and the text being replaced survive. */
export function trackCompositionTarget(
  session: DocumentSession,
  options: Pick<InputSelectionControllerOptions, 'trackInputTarget' | 'isPristine'>,
  reach: () => CompositionReach | null,
): CompositionTarget {
  const selections = session.getSelections().selections
  // Once the user moves, a later selection at the old offsets is a new gesture.
  let moved = false
  const matches = () => {
    if (!moved && !matchesTargets(session, selections)) moved = true
    return !moved
  }
  let current = options.trackInputTarget(session, matches)
  const binding = editorBufferSession(session)
  if (!binding || options.isPristine())
    return { current, observeSelection: matches, followedEdit: false, dispose() {} }

  const { buffer } = binding
  const initialRevision = buffer.getRevision()
  const awaitingRange: EditorTextBufferChange[] = []
  let revision = initialRevision
  const dispose = buffer.subscribe((event) => {
    if (event.revisionBefore !== revision || event.revisionAfter === revision) return
    const { kind } = event.change
    if (
      kind !== DocumentSessionChangeKind.edit &&
      kind !== DocumentSessionChangeKind.undo &&
      kind !== DocumentSessionChangeKind.redo &&
      kind !== DocumentSessionChangeKind.checkout
    )
      return
    if (!matches()) return
    const replacement = reach()
    if (replacement && !preservesReplacements(event, selections, replacement)) return
    // EditContext reports its replacement with the first textupdate, after compositionstart.
    if (!replacement) awaitingRange.push(event)
    revision = event.revisionAfter
    // A transaction listener can already have published the next revision. Check every
    // queued change before trusting the selection at the live head.
    if (revision === buffer.getRevision()) current = options.trackInputTarget(session, matches)
  })
  return {
    observeSelection: matches,
    current() {
      if (!current()) return false
      if (!awaitingRange.length) return true
      const replacement = reach()
      const span = replacement ?? { before: 0, after: 0 }
      if (!awaitingRange.every((event) => preservesReplacements(event, selections, span)))
        return false
      if (replacement) awaitingRange.length = 0
      return true
    },
    get followedEdit() {
      return revision !== initialRevision
    },
    dispose,
  }
}

function preservesReplacements(
  event: EditorTextBufferChange,
  selections: Targets,
  reach: CompositionReach,
): boolean {
  for (const selection of selections) {
    const before = resolveSelection(event.textSnapshotBefore.snapshot, selection)
    const after = resolveSelection(event.change.snapshot, selection)
    const start = Math.max(0, before.startOffset - reach.before)
    const end = Math.min(event.textSnapshotBefore.length, before.endOffset + reach.after)
    if (start === end && after.collapsed) continue
    const from = Math.max(0, after.startOffset - reach.before)
    const to = Math.min(event.change.snapshot.length, after.endOffset + reach.after)
    if (end - start !== to - from) return false
    if (!preservesRange(event, start, end, from)) return false
  }
  return true
}

function preservesRange(
  event: EditorTextBufferChange,
  start: number,
  end: number,
  from: number,
): boolean {
  // A checkout describes the whole path with one synthetic diff. It can span
  // an unchanged word or match the wrong occurrence of a repeated prefix.
  if (event.change.kind === DocumentSessionChangeKind.checkout)
    return sameHistoryRange(event, start, from, end - start)
  let shift = 0
  for (const edit of event.change.edits) {
    if (edit.from >= end) continue
    if (edit.to > start) return false
    shift += edit.text.length - (edit.to - edit.from)
  }
  return from === start + shift
}

function sameHistoryRange(
  event: EditorTextBufferChange,
  start: number,
  from: number,
  length: number,
): boolean {
  const before = event.textSnapshotBefore
  const after = event.change.textSnapshot
  for (let offset = 0; offset < length; offset += 4096) {
    const end = Math.min(length, offset + 4096)
    if (
      before.readRange(start + offset, start + end) !== after.readRange(from + offset, from + end)
    )
      return false
  }
  return true
}
