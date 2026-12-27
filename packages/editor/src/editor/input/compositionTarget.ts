import {
  DocumentSessionChangeKind,
  resolveSelection,
  type DocumentSession,
  type EditorTextBufferChange,
  type SelectionSet,
} from '@singapore-editor/core'
import type { PieceTableAnchor } from '@singapore-editor/textbuffer'
import { editorBufferSession } from '../documentController'
import type { InputSelectionControllerOptions } from './inputSelectionOptions'

export type CompositionTarget = {
  current(): boolean
  readonly followedEdit: boolean
  dispose(): void
}

type CompositionReach = { readonly before: number; readonly after: number }

/** Follow an existing selection only while its anchors and the text being replaced survive. */
export function trackCompositionTarget(
  session: DocumentSession,
  options: Pick<InputSelectionControllerOptions, 'trackInputTarget' | 'isPristine'>,
  reach: () => CompositionReach | null,
): CompositionTarget {
  let current = options.trackInputTarget(session)
  const binding = editorBufferSession(session)
  if (!binding || options.isPristine()) return { current, followedEdit: false, dispose() {} }

  const { buffer } = binding
  const selections = session.getSelections().selections
  const initialRevision = buffer.getRevision()
  const awaitingRange: EditorTextBufferChange[] = []
  let revision = initialRevision
  const dispose = buffer.subscribe((event) => {
    if (event.revisionBefore !== revision) return
    const { kind, edits } = event.change
    if (!edits.length) return
    if (
      kind !== DocumentSessionChangeKind.edit &&
      kind !== DocumentSessionChangeKind.undo &&
      kind !== DocumentSessionChangeKind.redo &&
      kind !== DocumentSessionChangeKind.checkout
    )
      return
    if (session.getSelections().selections !== selections) return
    const replacement = reach()
    if (replacement && !preservesReplacements(event, selections, replacement)) return
    // EditContext reports its replacement with the first textupdate, after compositionstart.
    if (!replacement) awaitingRange.push(event)
    revision = event.revisionAfter
    // A transaction listener can already have published the next revision. Check every
    // queued change before trusting the selection at the live head.
    if (revision === buffer.getRevision()) current = options.trackInputTarget(session)
  })
  return {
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
  selections: SelectionSet<PieceTableAnchor>['selections'],
  reach: CompositionReach,
): boolean {
  for (const selection of selections) {
    const before = resolveSelection(event.textSnapshotBefore.snapshot, selection)
    const after = resolveSelection(event.change.snapshot, selection)
    const start = Math.max(0, before.startOffset - reach.before)
    const end = Math.min(event.textSnapshotBefore.length, before.endOffset + reach.after)
    if (start === end && after.collapsed) continue
    const shift = unchangedRangeShift(event, start, end)
    if (shift === null) return false
    // Boundary inserts can extend a selection. Allow only the original text to be replaced.
    if (Math.max(0, after.startOffset - reach.before) !== start + shift) return false
    if (Math.min(event.change.snapshot.length, after.endOffset + reach.after) !== end + shift)
      return false
  }
  return true
}

function unchangedRangeShift(
  event: EditorTextBufferChange,
  start: number,
  end: number,
): number | null {
  let shift = 0
  for (const edit of event.change.edits) {
    if (edit.from >= end) continue
    if (edit.to > start) return null
    shift += edit.text.length - (edit.to - edit.from)
  }
  return shift
}
