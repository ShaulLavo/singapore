import {
  resolveSelection,
  type DocumentSession,
  type DocumentSessionChange,
} from '@singapore-editor/core'
import type { PieceTableSnapshot } from '@singapore-editor/textbuffer'
import { lastAddedSelectionIndex, type ResolvedSelection } from '@singapore-editor/core/internals'
import type { EditorResolvedSelection } from '../../plugins'
import { createNavigationLineReader, type NavigationLine } from '../navigationTargets'

export function readLineAt(session: DocumentSession | null, offset: number): NavigationLine | null {
  if (!session) return null

  return createNavigationLineReader(session.getSnapshot(), session.getTextSnapshot())(offset)
}

export function singleSelection(
  session: DocumentSession,
  snapshot: PieceTableSnapshot,
): ResolvedSelection | null {
  const selections = session.getSelections().selections
  if (selections.length !== 1) return null

  const only = selections[0]
  if (!only) return null

  return resolveSelection(snapshot, only)
}

export function resolvedSelections(session: DocumentSession | null): readonly ResolvedSelection[] {
  if (!session) return []

  const snapshot = session.getSnapshot()
  return session
    .getSelections()
    .selections.map((selection) => resolveSelection(snapshot, selection))
}

export function primaryResolvedSelection(
  session: DocumentSession | null,
): ResolvedSelection | null {
  if (!session) return null

  const resolved = resolvedSelections(session)
  return resolved[lastAddedSelectionIndex(session.getSelections())] ?? resolved[0] ?? null
}

export function primarySelectionHeadOffset(change: DocumentSessionChange): number | undefined {
  const selection = change.selections.selections[0]
  if (!selection) return undefined

  return resolveSelection(change.snapshot, selection).headOffset
}

export function resolveViewSelections(
  session: DocumentSession | null,
): readonly EditorResolvedSelection[] {
  const snapshot = session?.getSnapshot()
  const selections = session?.getSelections().selections ?? []
  if (!snapshot) return []

  return selections.map((selection) => {
    const resolved = resolveSelection(snapshot, selection)
    return {
      anchorOffset: resolved.anchorOffset,
      headOffset: resolved.headOffset,
      startOffset: resolved.startOffset,
      endOffset: resolved.endOffset,
      affinity: resolved.affinity,
    }
  })
}
