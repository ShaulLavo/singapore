import { wordRangeAtOffset } from '@singapore-editor/core'
import type { EditorResolvedSelection, EditorSelectionRange } from '@singapore-editor/dom'
import {
  findLineRange,
  findMatchIndex,
  type FindMatch,
  type FindRange,
  type FindTextSource,
} from './search'

// Seeding stops here rather than pushing a multi-megabyte selection through the
// find input and searching for it.
const SEARCH_STRING_MAX_LENGTH = 524_288

export type EditorFindSelectionRange = EditorSelectionRange

export type EditorFindResolvedSelection = EditorResolvedSelection & {
  readonly collapsed: boolean
}

export type FindSelectionSnapshot = {
  readonly anchorOffset: number
  readonly headOffset: number
  readonly affinity: EditorFindResolvedSelection['affinity']
}

export function selectedSingleLineText(
  source: FindTextSource,
  selection: EditorFindResolvedSelection,
): string {
  // Both bounds are checked before the read, so an oversized or multi-line
  // selection is never copied at all.
  if (selection.endOffset - selection.startOffset >= SEARCH_STRING_MAX_LENGTH) return ''
  if (spansLines(source, selection.startOffset, selection.endOffset)) return ''

  return source.readRange(selection.startOffset, selection.endOffset)
}

// A word ends at a line break, so the line holding the caret is the whole
// haystack the scan can need.
export function wordTextAtOffset(source: FindTextSource, offset: number): string {
  const line = findLineRange(source, offset)
  const text = source.readRange(line.start, line.end)
  const word = wordRangeAtOffset(text, offset - line.start)
  return text.slice(word.start, word.end)
}

export function nonEmptySelectionRanges(
  selections: readonly EditorFindResolvedSelection[],
): readonly FindRange[] {
  return selections
    .filter((selection) => !selection.collapsed)
    .map((selection) => ({ start: selection.startOffset, end: selection.endOffset }))
}

export function hasMultilineScope(source: FindTextSource, scopes: readonly FindRange[]): boolean {
  return scopes.some((scope) => spansLines(source, scope.start, scope.end))
}

// Asked of the line index instead of the text: whether two offsets sit on one
// line is already known there, and reading the span out to look for a break
// would copy a selection that can be the whole document.
function spansLines(source: FindTextSource, start: number, end: number): boolean {
  const lineStartsView = source.lineStartsView
  return lineStartsView.indexForOffset(start) !== lineStartsView.indexForOffset(end)
}

export function matchAtSelection(
  matches: readonly FindMatch[],
  selection: EditorFindResolvedSelection | null,
): FindMatch | null {
  if (!selection) return null
  return (
    matches.find(
      (match) => match.start === selection.startOffset && match.end === selection.endOffset,
    ) ?? null
  )
}

export function orderedMatchSelections(
  matches: readonly FindMatch[],
  currentSelection: EditorFindResolvedSelection | null,
): readonly EditorFindSelectionRange[] {
  const selections = matches.map(selectionForMatch)
  const currentMatch = matchAtSelection(matches, currentSelection)
  const currentIndex = currentMatch ? findMatchIndex(matches, currentMatch) : -1
  if (!currentSelection || currentIndex < 0) return selections

  const current: EditorFindSelectionRange = {
    anchor: currentSelection.anchorOffset,
    head: currentSelection.headOffset,
    affinity: currentSelection.affinity,
  }
  if (currentIndex === 0) return [current].concat(selections.slice(1))
  return [current].concat(selections.slice(0, currentIndex), selections.slice(currentIndex + 1))
}

function selectionForMatch(match: FindMatch): EditorFindSelectionRange {
  return { anchor: match.start, head: match.end, affinity: 'after' }
}

export function snapshotSelection(
  selection: EditorFindResolvedSelection | null,
): FindSelectionSnapshot | null {
  if (!selection) return null
  return {
    anchorOffset: selection.anchorOffset,
    headOffset: selection.headOffset,
    affinity: selection.affinity,
  }
}

export function sameSelectionSnapshot(
  current: EditorFindResolvedSelection | null,
  expected: FindSelectionSnapshot | null,
): boolean {
  if (!current || !expected) return current === expected
  return (
    current.anchorOffset === expected.anchorOffset &&
    current.headOffset === expected.headOffset &&
    current.affinity === expected.affinity
  )
}
