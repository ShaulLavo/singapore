import {
  DocumentSessionChangeKind,
  resolveSelection,
  type DocumentSession,
  type EditorTextBufferChange,
  type SelectionSet,
} from '@singapore-editor/core'
import type { PieceTableAnchor } from '@singapore-editor/textbuffer'
import { editorBufferSession } from '../documentController'

export type CompositionTarget = {
  current(): boolean
  dispose(): void
}

type CompositionReach = { readonly before: number; readonly after: number }

/** The same anchored selection can move when a peer edits outside it. */
export function trackCompositionTarget(
  session: DocumentSession,
  track: (session: DocumentSession) => () => boolean,
  reach: () => CompositionReach | null,
): CompositionTarget {
  let current = track(session)
  const binding = editorBufferSession(session)
  if (!binding) return { current, dispose() {} }

  const { buffer, view } = binding
  const selections = session.getSelections().selections
  let revision = buffer.getRevision()
  const dispose = buffer.subscribe((event) => {
    if (event.revisionBefore !== revision || event.revisionAfter !== buffer.getRevision()) return
    if (event.sourceViewId === null || event.sourceViewId === view.viewId) return
    if (event.change.kind !== DocumentSessionChangeKind.edit) return
    if (session.getSelections().selections !== selections) return
    const replacement = reach()
    if (!replacement || touchesSelection(event, selections, replacement)) return
    revision = event.revisionAfter
    current = track(session)
  })
  return { current: () => current(), dispose }
}

function touchesSelection(
  event: EditorTextBufferChange,
  selections: SelectionSet<PieceTableAnchor>['selections'],
  reach: CompositionReach,
): boolean {
  for (const selection of selections) {
    const { startOffset, endOffset } = resolveSelection(
      event.textSnapshotBefore.snapshot,
      selection,
    )
    const start = startOffset - reach.before
    const end = endOffset + reach.after
    for (const edit of event.change.edits) {
      if (edit.from <= end && edit.to >= start) return true
    }
  }
  return false
}
