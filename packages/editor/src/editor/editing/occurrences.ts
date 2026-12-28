import type { PieceTableAnchor } from '@singapore-editor/textbuffer'
import {
  type DocumentSession,
  type DocumentSessionChange,
  type DocumentSessionSelectionRange,
  type TextReadSnapshot,
  type SelectionSet,
  isWholeWordRange,
  wordRangeAtOffset,
  isSoloBefore,
  MAX_BOUNDARY_WINDOW,
} from '@singapore-editor/core'

import {
  lastAddedSelectionIndex,
  selectionOffsetsWithAffinity,
  selectionRangeWithAffinity,
  type ResolvedSelection,
} from '@singapore-editor/core/internals'

import { rangeInRowWindow } from '../view/rowWindow'

export type ExactOccurrenceRange = {
  readonly start: number
  readonly end: number
}

type OccurrenceSelectionChange = {
  readonly change: DocumentSessionChange
  readonly revealOffset: number
}

export type OccurrenceQuery = {
  readonly query: string
  readonly range: ExactOccurrenceRange
}

/** How much of the document a search reads at once: small first, since a match is usually near. */
export type OccurrenceScanWindows = {
  readonly first: number
  readonly max: number
}

const SCAN_WINDOWS: OccurrenceScanWindows = { first: 1_024, max: 262_144 }

/** One read of the document: `text` starts at offset `start`. */
type ScanWindow = {
  readonly text: string
  readonly start: number
}

type ScanOptions = {
  readonly overlapping: boolean
  /** Units read ahead of each window: two let a whole-word check settle ASCII neighbours. */
  readonly lead: number
  readonly windows: OccurrenceScanWindows
}

export function occurrenceQueryForSelection(
  source: TextReadSnapshot,
  selection: ResolvedSelection,
): OccurrenceQuery | null {
  if (!selection.collapsed) {
    const query = source.readRange(selection.startOffset, selection.endOffset)
    if (query.length === 0) return null
    return { query, range: { start: selection.startOffset, end: selection.endOffset } }
  }

  const range = wordRangeAt(source, selection.headOffset)
  if (range.start === range.end) return null
  return { query: source.readRange(range.start, range.end), range }
}

/** The word at `offset`, read from its row. */
export function wordRangeAt(source: TextReadSnapshot, offset: number): ExactOccurrenceRange {
  return rangeInRowWindow(source, offset, wordRangeAtOffset)
}

export function findAllExactOccurrences(
  source: TextReadSnapshot,
  query: string,
  windows: OccurrenceScanWindows = SCAN_WINDOWS,
  selected?: ExactOccurrenceRange,
): readonly ExactOccurrenceRange[] {
  if (query.length === 0) return []

  const ranges: ExactOccurrenceRange[] = []
  const options = { overlapping: false, lead: 0, windows }
  const collect = (range: ExactOccurrenceRange) => {
    ranges.push(range)
    return false
  }
  // Reserve the selected match first. A left-to-right scan of "aaa" for "aa"
  // would otherwise replace the first two letters even if the last two were selected.
  if (selected) scanMatches(source, query, 0, selected.start - query.length + 1, options, collect)
  scanMatches(source, query, selected?.end ?? 0, source.length, options, collect)
  return ranges
}

/** The first free match after `range`, wrapping once to the document's start. */
export function findNextExactOccurrenceFromRange(
  source: TextReadSnapshot,
  query: string,
  selected: readonly ExactOccurrenceRange[],
  range: ExactOccurrenceRange,
  wholeWord = false,
  windows: OccurrenceScanWindows = SCAN_WINDOWS,
): ExactOccurrenceRange | null {
  if (query.length === 0) return null

  const options = { overlapping: true, lead: wholeWord ? 2 : 0, windows }
  const accepts = (match: ExactOccurrenceRange, window: ScanWindow): boolean => {
    if (selected.some((selection) => rangesOverlap(selection, match))) return false
    return !wholeWord || isWholeWordMatch(source, window, match)
  }

  return (
    firstMatch(source, query, range.end, source.length, options, accepts) ??
    firstMatch(source, query, 0, range.end, options, accepts)
  )
}

export function occurrenceSelectTimingName(
  command: 'editor.action.selectHighlights' | 'editor.action.changeAll',
): string {
  if (command === 'editor.action.selectHighlights') return 'input.selectHighlights'
  return 'input.changeAll'
}

function firstMatch(
  source: TextReadSnapshot,
  query: string,
  from: number,
  to: number,
  options: ScanOptions,
  accepts: (match: ExactOccurrenceRange, window: ScanWindow) => boolean,
): ExactOccurrenceRange | null {
  let found: ExactOccurrenceRange | null = null
  scanMatches(source, query, from, to, options, (match, window) => {
    if (!accepts(match, window)) return false
    found = match
    return true
  })
  return found
}

/**
 * Visits each match starting in [`from`, `to`) in order until `visit` returns true. Each read runs
 * `query.length + 1` units past its window, so a match is found whole with the code point after it.
 */
function scanMatches(
  source: TextReadSnapshot,
  query: string,
  from: number,
  to: number,
  options: ScanOptions,
  visit: (match: ExactOccurrenceRange, window: ScanWindow) => boolean,
): void {
  let next = from
  let size = Math.max(options.windows.first, query.length)

  for (let start = from; start < to;) {
    const end = Math.min(to, start + size)
    const readStart = Math.max(0, start - options.lead)
    const window = {
      text: source.readRange(readStart, Math.min(source.length, end + query.length + 1)),
      start: readStart,
    }
    let index = window.text.indexOf(query, Math.max(next, start) - readStart)
    while (index !== -1 && readStart + index < end) {
      const match = { start: readStart + index, end: readStart + index + query.length }
      if (visit(match, window)) return

      next = options.overlapping ? match.start + 1 : match.end
      index = window.text.indexOf(query, next - readStart)
    }
    start = end
    size = Math.max(Math.min(options.windows.max, size * 2), query.length)
  }
}

function isWholeWordMatch(
  source: TextReadSnapshot,
  window: ScanWindow,
  match: ExactOccurrenceRange,
): boolean {
  if (settlesBoundaries(window, match)) return isWholeWordIn(window, match)

  // The grapheme search behind a word boundary reads back at most this far.
  const start = Math.max(0, match.start - MAX_BOUNDARY_WINDOW)
  const text = source.readRange(start, Math.min(source.length, match.end + 2))
  return isWholeWordIn({ text, start }, match)
}

/** Whether both boundary searches stop inside the window, as they do beside ASCII. */
function settlesBoundaries(window: ScanWindow, match: ExactOccurrenceRange): boolean {
  if (window.start === 0) return true
  return settlesBefore(window, match.start) && settlesBefore(window, match.end)
}

function settlesBefore(window: ScanWindow, offset: number): boolean {
  const local = offset - window.start
  if (local >= MAX_BOUNDARY_WINDOW) return true
  // A line feed ends its cluster, and a CR or LF before it is no word either way.
  if (local >= 1 && window.text.charCodeAt(local - 1) === 0x0a) return true
  return local >= 2 && isSoloBefore(window.text, local)
}

function isWholeWordIn(window: ScanWindow, match: ExactOccurrenceRange): boolean {
  return isWholeWordRange(window.text, {
    start: match.start - window.start,
    end: match.end - window.start,
  })
}

function rangesOverlap(left: ExactOccurrenceRange, right: ExactOccurrenceRange): boolean {
  return left.start < right.end && right.start < left.end
}

// A run of occurrence presses owns its search settings, so that widening one to whole words never
// reaches the find widget's own toggles. The selection set it produced identifies it: selection
// sets are replaced wholesale, so anything the user does in between hands back a different one and
// the next press starts a fresh run from whatever is selected then.
type OccurrenceRun = {
  readonly selections: SelectionSet<PieceTableAnchor>
  readonly wholeWord: boolean
}

type OccurrenceQueryWithSources = OccurrenceQuery & {
  readonly source: ResolvedSelection
  readonly sourcesByRange: ReadonlyMap<string, ResolvedSelection>
}

type OccurrenceSelectionPlan = {
  readonly selections: readonly DocumentSessionSelectionRange[]
  readonly primary: DocumentSessionSelectionRange
}

export function selectExactOccurrences(
  snapshot: TextReadSnapshot,
  resolved: readonly ResolvedSelection[],
  primaryIndex: number,
): OccurrenceSelectionPlan | null {
  const query = occurrenceQueryForSelections(snapshot, resolved, primaryIndex)
  if (!query) return null

  const ranges = findAllExactOccurrences(snapshot, query.query, SCAN_WINDOWS, query.range)
  const selections = ranges.map((range) => occurrenceSelectionForRange(query, range))
  const primary = occurrenceSelectionForRange(query, query.range)
  selections.push(primary)
  return { selections, primary }
}

export function moveToNextOccurrence(
  snapshot: TextReadSnapshot,
  resolved: readonly ResolvedSelection[],
  preferredIndex: number,
): OccurrenceSelectionPlan | null {
  const sourceIndex = resolved[preferredIndex] ? preferredIndex : resolved.length - 1
  const source = resolved[sourceIndex]
  if (!source) return null

  const query = occurrenceQueryForSelection(snapshot, source)
  if (!query) return null

  const keptSelections = resolved.filter((_selection, index) => index !== sourceIndex)
  const selected = keptSelections.map((selection) => ({
    start: selection.startOffset,
    end: selection.endOffset,
  }))
  const next = findNextExactOccurrenceFromRange(snapshot, query.query, selected, query.range)
  if (!next) return null
  if (next.start === query.range.start && next.end === query.range.end) return null

  const movedSelection = selectionRangeWithAffinity(source, next.start, next.end)
  const selections = keptSelections
    .map<DocumentSessionSelectionRange>((selection) => ({
      ...selectionOffsetsWithAffinity(selection, selection.anchorOffset, selection.headOffset),
      goal: selection.goal,
    }))
    .concat([movedSelection])
  return { selections, primary: movedSelection }
}

export class OccurrenceSelectionRun {
  #run: OccurrenceRun | null = null

  addNext(
    session: DocumentSession,
    resolved: readonly ResolvedSelection[],
  ): OccurrenceSelectionChange | null {
    const selections = session.getSelections()
    const source = resolved[lastAddedSelectionIndex(selections)] ?? resolved.at(-1)
    if (!source) return null

    // A run started on a bare caret is a rename in the making, and the word the caret sat in is the
    // whole of what the user meant: without the boundaries, `id` also claims the `id` inside
    // `width` and `hidden`, and the next keystroke overwrites them all.
    const wholeWord =
      this.#run?.selections === selections
        ? this.#run.wholeWord
        : resolved.length === 1 && source.collapsed
    const result = this.#nextExactOccurrence(session, resolved, source, wholeWord)
    if (!result) return null

    this.#run = { selections: session.getSelections(), wholeWord }
    return result
  }

  #nextExactOccurrence(
    session: DocumentSession,
    resolved: readonly ResolvedSelection[],
    source: ResolvedSelection,
    wholeWord: boolean,
  ): OccurrenceSelectionChange | null {
    const snapshot = session.getTextSnapshot()
    if (resolved.length === 1 && source.collapsed) {
      return selectCurrentWordForOccurrence(session, snapshot, source)
    }

    const query = occurrenceQueryForSelection(snapshot, source)
    if (!query) return null

    const selected = resolved.map((selection) => ({
      start: selection.startOffset,
      end: selection.endOffset,
    }))
    const range = findNextExactOccurrenceFromRange(
      snapshot,
      query.query,
      selected,
      query.range,
      wholeWord,
    )
    if (!range) return null

    const selections = resolved
      .map<DocumentSessionSelectionRange>((selection) => ({
        ...selectionOffsetsWithAffinity(selection, selection.anchorOffset, selection.headOffset),
        goal: selection.goal,
      }))
      .concat([generatedSelectionForRange(range)])
    return {
      change: session.setSelections(selections),
      revealOffset: range.end,
    }
  }
}

function occurrenceQueryForSelections(
  snapshot: TextReadSnapshot,
  resolved: readonly ResolvedSelection[],
  primaryIndex: number,
): OccurrenceQueryWithSources | null {
  const source = resolved[primaryIndex] ?? resolved[0]
  if (!source) return null

  const query = occurrenceQueryForSelection(snapshot, source)
  if (!query) return null
  const sourcesByRange = new Map(
    resolved.map(
      (selection) =>
        [occurrenceRangeKey(selection.startOffset, selection.endOffset), selection] as const,
    ),
  )
  return { ...query, source, sourcesByRange }
}

function selectCurrentWordForOccurrence(
  session: DocumentSession,
  snapshot: TextReadSnapshot,
  selection: ResolvedSelection,
): OccurrenceSelectionChange | null {
  const range = wordRangeAt(snapshot, selection.headOffset)
  if (range.start === range.end) return null

  return {
    change: session.setSelections([selectionRangeWithAffinity(selection, range.start, range.end)]),
    revealOffset: range.end,
  }
}

function generatedSelectionForRange(range: ExactOccurrenceRange): DocumentSessionSelectionRange {
  return { anchor: range.start, affinity: 'after', head: range.end }
}

function occurrenceSelectionForRange(
  query: OccurrenceQueryWithSources,
  range: ExactOccurrenceRange,
): DocumentSessionSelectionRange {
  const exactSource = query.sourcesByRange.get(occurrenceRangeKey(range.start, range.end))
  if (exactSource) {
    return {
      ...selectionRangeWithAffinity(exactSource, range.start, range.end),
      goal: exactSource.goal,
    }
  }
  if (range.start === query.range.start && range.end === query.range.end) {
    return {
      ...selectionRangeWithAffinity(query.source, range.start, range.end),
      goal: query.source.goal,
    }
  }

  return generatedSelectionForRange(range)
}

function occurrenceRangeKey(start: number, end: number): string {
  return `${start}:${end}`
}
