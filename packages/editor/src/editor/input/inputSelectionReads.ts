import {
  resolveSelection,
  type AnchorSelection,
  type DocumentSession,
  type DocumentSessionChange,
  type DocumentSessionSelectionRange,
  type SelectionAffinity,
  type TextEdit,
} from '@singapore-editor/core'
import type { PieceTableSnapshot } from '@singapore-editor/textbuffer'
import { lastAddedSelectionIndex, type ResolvedSelection } from '@singapore-editor/core/internals'
import type { EditorResolvedSelection } from '../../plugins'
import { selectionsWithLastAddedAtEnd } from '../editorUtils'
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
  const selection = primarySelection(session.getSelections())
  return selection ? resolveSelection(session.getSnapshot(), selection) : null
}

export function primarySelection(
  set: DocumentSessionChange['selections'],
): AnchorSelection | undefined {
  return set.selections[lastAddedSelectionIndex(set)] ?? set.selections[0]
}

export function primarySelectionHeadOffset(change: DocumentSessionChange): number | undefined {
  const selection = primarySelection(change.selections)
  if (!selection) return undefined

  return resolveSelection(change.snapshot, selection).headOffset
}

/** One output per selection, or one per group of lines or overlapping deletions. */
export function mappedEditSelections<T>(
  session: DocumentSession,
  ranges: readonly T[],
  edits: readonly TextEdit[],
  groupEdge: 'start' | 'end' = 'start',
): readonly T[] {
  if (ranges.length < 2) return ranges
  const current = session.getSelections()
  if (ranges.length === current.selections.length)
    return selectionsWithLastAddedAtEnd(ranges, lastAddedSelectionIndex(current))

  // Grouped edits are ordered in the original document. A line inserted after
  // a group is anchored at its end. Line paste and deletion use the start.
  const primary = primaryResolvedSelection(session)
  if (!primary || ranges.length !== edits.length) return ranges
  const group =
    groupEdge === 'end'
      ? edits.findIndex(({ to }) => to >= primary.startOffset)
      : edits.findLastIndex(({ from }) => from <= primary.startOffset)
  return selectionsWithLastAddedAtEnd(ranges, Math.max(0, group))
}

export function resolveViewSelections(
  session: DocumentSession | null,
  order: 'document' | 'primary' = 'document',
): readonly EditorResolvedSelection[] {
  if (!session) return []
  const snapshot = session.getSnapshot()
  const set = session.getSelections()

  const ranges = set.selections.map((selection) => {
    const resolved = resolveSelection(snapshot, selection)
    return {
      anchorOffset: resolved.anchorOffset,
      headOffset: resolved.headOffset,
      startOffset: resolved.startOffset,
      endOffset: resolved.endOffset,
      affinity: resolved.affinity,
    }
  })
  // Edits and cursor history use document order. Native input, paint and public APIs use primary first.
  const primary = lastAddedSelectionIndex(set)
  if (order === 'primary' && primary > 0) {
    const [first] = ranges.splice(primary, 1)
    if (first) ranges.unshift(first)
  }
  return ranges
}

export function survivingPrimarySelectionAffinity(
  change: DocumentSessionChange,
  primary: DocumentSessionSelectionRange | undefined,
  revealOffset: number | undefined,
): SelectionAffinity | undefined {
  if (!primary) return undefined

  const head = primary.head ?? primary.anchor
  if (head !== revealOffset) return undefined

  const affinity = primary.affinity ?? 'after'
  for (const selection of change.selections.selections) {
    const resolved = resolveSelection(change.snapshot, selection)
    if (resolved.anchorOffset !== primary.anchor) continue
    if (resolved.headOffset !== head) continue
    if (resolved.affinity === affinity) return affinity
  }
  return undefined
}
