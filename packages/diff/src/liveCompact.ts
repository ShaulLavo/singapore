import type { EditorInjectedTextRow, VirtualizedTextRowDecoration } from '@singapore-editor/dom'
import type { TextEdit, TextReadSnapshot } from '@singapore-editor/core'
import { createDiffPaneRows, diffSourceOffsets, type DiffPaneRows } from './browserProjection'
import type {
  DiffLiveSource,
  DiffPaneSide,
  DiffRowMapping,
  DiffSourceLocation,
} from './browserTypes'
import type { DiffGutterDigits } from './gutters'
import { languageIdForPath, splitTextLines } from './lines'
import {
  readLiveDiffFullText,
  type LiveDiffHunksResult,
  type NormalizedOriginal,
} from './liveDiffProtocol'
import { equalizeRows, liveSplitRows, liveUnifiedRows } from './liveProjection'
import type { DiffFile, DiffHunk, DiffHunkLine, DiffInlineRange, DiffRenderRow } from './types'

type HunkIndexEntry = {
  readonly hunkIndex: number
  readonly hunk: DiffHunk
  readonly oldStart: number
  readonly oldEnd: number
  readonly newStart: number
  readonly newEnd: number
  readonly deltaBefore: number
  readonly deltaAfter: number
  readonly deletionCount: number
  readonly additionCount: number
  readonly additionsByNewLine: ReadonlyMap<number, DiffHunkLine>
  readonly deletionsByOldLine: ReadonlyMap<number, DiffHunkLine>
}

type InjectedAnchorCount = {
  readonly beforeLine: number
  readonly cumulative: number
}

export type OriginalTextIndex = {
  readonly normalized: NormalizedOriginal
  readonly lineStarts: readonly number[]
  readonly lineLengths: readonly number[]
}

export function createOriginalTextIndex(original: string): OriginalTextIndex {
  const text = splitTextLines(original).join('\n')
  const lines = text.length === 0 ? [] : text.split('\n')
  const lineStarts: number[] = []
  const lineLengths: number[] = []
  let offset = 0
  for (const line of lines) {
    lineStarts.push(offset)
    lineLengths.push(line.length)
    offset += line.length + 1
  }
  if (lineStarts.length === 0) {
    lineStarts.push(0)
    lineLengths.push(0)
  }
  return {
    normalized: {
      text,
      lineCount: lines.length,
      endsWithNewline: lines.length > 0 && lines.at(-1) === '',
    },
    lineStarts,
    lineLengths,
  }
}

export function createLazyLiveDiffFile(
  source: DiffLiveSource,
  modifiedSnapshot: TextReadSnapshot,
  result: LiveDiffHunksResult,
): DiffFile {
  const path = source.path ?? ''
  const languageId = source.languageId ?? languageIdForPath(path)
  let cachedOldLines: readonly string[] | undefined
  let cachedNewLines: readonly string[] | undefined

  const file: Record<string, unknown> = {
    path,
    oldPath: path,
    newPath: path,
    changeType: result.changeType,
    hunks: result.hunks,
    isPartial: false,
    languageId,
  }

  Object.defineProperties(file, {
    oldLines: {
      enumerable: true,
      get(): readonly string[] {
        if (cachedOldLines === undefined) {
          const text = splitTextLines(source.original).join('\n')
          cachedOldLines = text.length === 0 ? [] : text.split('\n')
        }
        return cachedOldLines
      },
    },
    newLines: {
      enumerable: true,
      get(): readonly string[] {
        if (cachedNewLines === undefined) {
          const text = readLiveDiffFullText(modifiedSnapshot)
          cachedNewLines = text.length === 0 ? [] : text.split('\n')
        }
        return cachedNewLines
      },
    },
  })

  return file as unknown as DiffFile
}

function buildHunkIndex(hunks: readonly DiffHunk[]): readonly HunkIndexEntry[] {
  const entries: HunkIndexEntry[] = []
  let delta = 0
  for (const [hunkIndex, hunk] of hunks.entries()) {
    const oldEnd = hunk.oldLines === 0 ? hunk.oldStart - 1 : hunk.oldStart + hunk.oldLines - 1
    const newEnd = hunk.newLines === 0 ? hunk.newStart - 1 : hunk.newStart + hunk.newLines - 1
    const additionsByNewLine = new Map<number, DiffHunkLine>()
    const deletionsByOldLine = new Map<number, DiffHunkLine>()
    const counts = indexHunkLines(hunk.lines, additionsByNewLine, deletionsByOldLine)
    const deltaBefore = delta
    delta += hunk.newLines - hunk.oldLines
    entries.push({
      hunkIndex,
      hunk,
      oldStart: hunk.oldStart,
      oldEnd,
      newStart: hunk.newStart,
      newEnd,
      deltaBefore,
      deltaAfter: delta,
      deletionCount: counts.deletions,
      additionCount: counts.additions,
      additionsByNewLine,
      deletionsByOldLine,
    })
  }
  return entries
}

function indexHunkLines(
  lines: readonly DiffHunkLine[],
  additionsByNewLine: Map<number, DiffHunkLine>,
  deletionsByOldLine: Map<number, DiffHunkLine>,
): { readonly deletions: number; readonly additions: number } {
  let deletions = 0
  let additions = 0
  for (const line of lines) {
    if (line.type === 'addition') {
      additions += 1
      if (line.newLineNumber !== undefined) additionsByNewLine.set(line.newLineNumber, line)
    }
    if (line.type === 'deletion') {
      deletions += 1
      if (line.oldLineNumber !== undefined) deletionsByOldLine.set(line.oldLineNumber, line)
    }
  }
  return { deletions, additions }
}

function countInjectedBeforeLine(anchors: readonly InjectedAnchorCount[], line: number): number {
  let lo = 0
  let hi = anchors.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (anchors[mid]!.beforeLine <= line) lo = mid + 1
    else hi = mid
  }
  return lo > 0 ? anchors[lo - 1]!.cumulative : 0
}

function findEntryForNewLine(
  entries: readonly HunkIndexEntry[],
  newLine: number,
): { readonly hit: HunkIndexEntry | null; readonly delta: number } {
  let lo = 0
  let hi = entries.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const entry = entries[mid]!
    if (entry.newEnd < newLine) lo = mid + 1
    else hi = mid
  }
  const candidate = entries[lo]
  if (candidate && candidate.hunk.newLines > 0 && newLine >= candidate.newStart) {
    return { hit: candidate, delta: candidate.deltaBefore }
  }
  const prior = lo > 0 ? entries[lo - 1] : undefined
  return { hit: null, delta: prior ? prior.deltaAfter : 0 }
}

function findEntryForOldLine(
  entries: readonly HunkIndexEntry[],
  oldLine: number,
): { readonly hit: HunkIndexEntry | null; readonly delta: number } {
  let lo = 0
  let hi = entries.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const entry = entries[mid]!
    if (entry.oldEnd < oldLine) lo = mid + 1
    else hi = mid
  }
  const candidate = entries[lo]
  if (candidate && candidate.hunk.oldLines > 0 && oldLine >= candidate.oldStart) {
    return { hit: candidate, delta: candidate.deltaBefore }
  }
  const prior = lo > 0 ? entries[lo - 1] : undefined
  return { hit: null, delta: prior ? prior.deltaAfter : 0 }
}

function digitCount(value: number): number {
  return value > 0 ? String(value).length : 0
}

function liveDigitsForModified(
  result: LiveDiffHunksResult,
  mode: 'unified' | 'split',
): DiffGutterDigits {
  const maxNew = Math.max(1, result.modifiedLineCount)
  if (mode === 'split') return { old: 0, new: digitCount(maxNew) }
  const bothEmpty = result.originalLineCount === 0 && result.modifiedLineCount === 0
  const maxOld = bothEmpty ? 1 : result.originalLineCount
  return { old: digitCount(maxOld), new: digitCount(maxNew) }
}

function liveDigitsForOriginal(result: LiveDiffHunksResult): DiffGutterDigits {
  return { old: digitCount(Math.max(1, result.originalLineCount)), new: 0 }
}

function liveDecoration(
  type: 'addition' | 'deletion' | 'placeholder',
  live: boolean,
): VirtualizedTextRowDecoration {
  return {
    snapshotStyle: 'colors',
    className: `editor-diff-row editor-diff-row-${type}`,
    gutterClassName: live ? undefined : `editor-diff-gutter-row editor-diff-gutter-band-${type}`,
  }
}

function splitPlaceholder(hunkIndex?: number): DiffRenderRow {
  return hunkIndex === undefined
    ? { type: 'placeholder', text: '' }
    : { type: 'placeholder', text: '', hunkIndex }
}

function anchorBeforeOrAfter(
  nextLine: number,
  bufferLineCount: number,
): { readonly anchorBufferRow: number; readonly placement: 'before' | 'after' } {
  if (nextLine <= bufferLineCount) {
    return { anchorBufferRow: Math.max(0, nextLine - 1), placement: 'before' }
  }
  if (bufferLineCount === 0) return { anchorBufferRow: 0, placement: 'before' }
  return { anchorBufferRow: bufferLineCount - 1, placement: 'after' }
}

function appendInlineRanges(
  target: { start: number; end: number }[],
  ranges: readonly DiffInlineRange[] | undefined,
  lineStart: number,
): void {
  if (!ranges || ranges.length === 0) return
  for (const range of ranges) {
    if (range.end <= range.start) continue
    target.push({ start: lineStart + range.start, end: lineStart + range.end })
  }
}

function appendInjectedRow(
  injectedRows: EditorInjectedTextRow[],
  byInjectedId: Map<string, DiffRowMapping>,
  row: DiffRenderRow,
  displayIndex: number,
  anchorBufferRow: number,
  placement: 'before' | 'after',
  decoration: VirtualizedTextRowDecoration,
  originalSpan: DiffRowMapping['original'],
): void {
  const order = injectedRows.length
  const id =
    row.type === 'deletion' && row.oldLineNumber !== undefined
      ? `singapore.diff:deletion:${row.oldLineNumber}:0`
      : `singapore.diff:chrome:${order}`
  byInjectedId.set(id, {
    index: displayIndex,
    row,
    buffer: null,
    original: originalSpan,
    modified: null,
  })
  injectedRows.push({
    id,
    anchorBufferRow,
    placement,
    order,
    text: row.text,
    className: decoration.className,
    gutterClassName: decoration.gutterClassName,
  })
}

function appendSplitPlaceholders(
  injectedRows: EditorInjectedTextRow[],
  byInjectedId: Map<string, DiffRowMapping>,
  anchors: InjectedAnchorCount[],
  anchorLine: number,
  count: number,
  bufferLineCount: number,
  decoration: VirtualizedTextRowDecoration,
  hunkIndex?: number,
): void {
  if (count <= 0) return
  const prior = anchors.at(-1)?.cumulative ?? 0
  const baseBufferRow = Math.min(Math.max(0, anchorLine - 1), bufferLineCount)
  const anchor = anchorBeforeOrAfter(anchorLine, bufferLineCount)
  for (let i = 0; i < count; i++) {
    appendInjectedRow(
      injectedRows,
      byInjectedId,
      splitPlaceholder(hunkIndex),
      baseBufferRow + prior + i,
      anchor.anchorBufferRow,
      anchor.placement,
      decoration,
      null,
    )
  }
  anchors.push({ beforeLine: anchorLine, cumulative: prior + count })
}

function appendUnifiedDeletion(
  injectedRows: EditorInjectedTextRow[],
  byInjectedId: Map<string, DiffRowMapping>,
  displayIndex: number,
  entry: HunkIndexEntry,
  line: DiffHunkLine,
  bufferLineCount: number,
  originalIndex: OriginalTextIndex,
  oldPath: string,
  decoration: VirtualizedTextRowDecoration,
): void {
  const anchor = anchorBeforeOrAfter(entry.newStart, bufferLineCount)
  const oldLine = line.oldLineNumber
  const origOffset = oldLine !== undefined ? (originalIndex.lineStarts[oldLine - 1] ?? null) : null
  const origLen =
    oldLine !== undefined
      ? (originalIndex.lineLengths[oldLine - 1] ?? line.text.length)
      : line.text.length
  const row: DiffRenderRow = {
    type: 'deletion',
    text: line.text,
    oldLineNumber: oldLine,
    hunkIndex: entry.hunkIndex,
    inlineRanges: line.oldInlineRanges,
  }
  const originalSpan =
    oldLine === undefined
      ? null
      : {
          side: 'original' as const,
          path: oldPath,
          line: oldLine,
          offset: origOffset,
          length: origLen,
          columnDelta: 0,
        }
  appendInjectedRow(
    injectedRows,
    byInjectedId,
    row,
    displayIndex,
    anchor.anchorBufferRow,
    anchor.placement,
    decoration,
    originalSpan,
  )
}

function collectModifiedHunkVisuals(
  entry: HunkIndexEntry,
  mode: 'unified' | 'split',
  modifiedSnapshot: TextReadSnapshot,
  originalIndex: OriginalTextIndex,
  oldPath: string,
  decorations: Map<number, VirtualizedTextRowDecoration>,
  inlineRanges: { start: number; end: number }[],
  injectedRows: EditorInjectedTextRow[],
  byInjectedId: Map<string, DiffRowMapping>,
  injectedAnchors: InjectedAnchorCount[],
  addDecoration: VirtualizedTextRowDecoration,
  delDecoration: VirtualizedTextRowDecoration,
  padDecoration: VirtualizedTextRowDecoration,
): void {
  const bufferLineCount = modifiedSnapshot.lineCount
  const priorInjected = injectedAnchors.at(-1)?.cumulative ?? 0
  const deletionBaseBufferRow = Math.min(Math.max(0, entry.newStart - 1), bufferLineCount)
  let unifiedDeletions = 0

  for (const line of entry.hunk.lines) {
    if (line.type === 'deletion' && mode === 'unified') {
      appendUnifiedDeletion(
        injectedRows,
        byInjectedId,
        deletionBaseBufferRow + priorInjected + unifiedDeletions,
        entry,
        line,
        bufferLineCount,
        originalIndex,
        oldPath,
        delDecoration,
      )
      unifiedDeletions += 1
      continue
    }
    if (line.type !== 'addition' || line.newLineNumber === undefined) continue
    const rowIndex = line.newLineNumber - 1
    if (rowIndex < 0 || rowIndex >= bufferLineCount) continue
    decorations.set(rowIndex, addDecoration)
    appendInlineRanges(inlineRanges, line.newInlineRanges, modifiedSnapshot.lineStart(rowIndex))
  }

  if (mode === 'unified' && unifiedDeletions > 0) {
    injectedAnchors.push({
      beforeLine: entry.newStart,
      cumulative: priorInjected + unifiedDeletions,
    })
  }

  if (mode === 'split') {
    appendSplitPlaceholders(
      injectedRows,
      byInjectedId,
      injectedAnchors,
      entry.newStart + entry.hunk.newLines,
      entry.deletionCount - entry.additionCount,
      bufferLineCount,
      padDecoration,
      entry.hunkIndex,
    )
  }
}

function collectOriginalHunkVisuals(
  entry: HunkIndexEntry,
  originalIndex: OriginalTextIndex,
  decorations: Map<number, VirtualizedTextRowDecoration>,
  inlineRanges: { start: number; end: number }[],
  injectedRows: EditorInjectedTextRow[],
  byInjectedId: Map<string, DiffRowMapping>,
  injectedAnchors: InjectedAnchorCount[],
  delDecoration: VirtualizedTextRowDecoration,
  padDecoration: VirtualizedTextRowDecoration,
): void {
  const bufferLineCount = originalIndex.lineStarts.length

  for (const line of entry.hunk.lines) {
    if (line.type !== 'deletion' || line.oldLineNumber === undefined) continue
    const rowIndex = line.oldLineNumber - 1
    if (rowIndex < 0 || rowIndex >= bufferLineCount) continue
    decorations.set(rowIndex, delDecoration)
    appendInlineRanges(inlineRanges, line.oldInlineRanges, originalIndex.lineStarts[rowIndex] ?? 0)
  }

  appendSplitPlaceholders(
    injectedRows,
    byInjectedId,
    injectedAnchors,
    entry.oldStart + entry.hunk.oldLines,
    entry.additionCount - entry.deletionCount,
    bufferLineCount,
    padDecoration,
    entry.hunkIndex,
  )
}

function resolveModifiedLineForSource(
  side: DiffPaneSide,
  line: number,
  mode: 'unified' | 'split',
  bufferLineCount: number,
  result: LiveDiffHunksResult,
  oldHasTerminal: boolean,
  newHasTerminal: boolean,
  oldContentLines: number,
  newContentLines: number,
  entries: readonly HunkIndexEntry[],
): number | null {
  if (side === 'modified') {
    return line <= bufferLineCount ? line : null
  }
  if (mode !== 'unified') return null
  if (oldHasTerminal && line === Math.max(1, result.originalLineCount)) {
    return newHasTerminal ? Math.max(1, result.modifiedLineCount) : null
  }
  if (line > oldContentLines) return null
  const { hit, delta } = findEntryForOldLine(entries, line)
  if (hit) return null
  const newLine = line + delta
  return newLine >= 1 && newLine <= newContentLines ? newLine : null
}

export function createCompactModifiedPaneRows(
  file: DiffFile,
  result: LiveDiffHunksResult,
  modifiedSnapshot: TextReadSnapshot,
  originalIndex: OriginalTextIndex,
  mode: 'unified' | 'split',
): DiffPaneRows {
  const entries = buildHunkIndex(result.hunks)
  const decorations = new Map<number, VirtualizedTextRowDecoration>()
  const inlineRanges: { start: number; end: number }[] = []
  const injectedRows: EditorInjectedTextRow[] = []
  const byInjectedId = new Map<string, DiffRowMapping>()
  const injectedAnchors: InjectedAnchorCount[] = []
  const bufferLineCount = modifiedSnapshot.lineCount
  const addDecoration = liveDecoration('addition', true)
  const delDecoration = liveDecoration('deletion', true)
  const padDecoration = liveDecoration('placeholder', true)
  const oldHasTerminal = result.originalLineCount === 0 || result.originalEndsWithNewline
  const newHasTerminal = result.modifiedLineCount === 0 || result.modifiedEndsWithNewline
  const oldContentLines = result.originalEndsWithNewline
    ? result.originalLineCount - 1
    : result.originalLineCount
  const newContentLines = result.modifiedEndsWithNewline
    ? result.modifiedLineCount - 1
    : result.modifiedLineCount
  const oldPath = file.oldPath ?? file.path
  const newPath = file.newPath

  for (const entry of entries) {
    collectModifiedHunkVisuals(
      entry,
      mode,
      modifiedSnapshot,
      originalIndex,
      oldPath,
      decorations,
      inlineRanges,
      injectedRows,
      byInjectedId,
      injectedAnchors,
      addDecoration,
      delDecoration,
      padDecoration,
    )
  }

  if (mode === 'split' && oldHasTerminal && !newHasTerminal) {
    appendSplitPlaceholders(
      injectedRows,
      byInjectedId,
      injectedAnchors,
      bufferLineCount + 1,
      1,
      bufferLineCount,
      padDecoration,
    )
  }

  function resolveOldLineForModifiedLine(newLine: number): number | undefined {
    if (newHasTerminal && newLine === bufferLineCount) {
      return oldHasTerminal ? Math.max(1, result.originalLineCount) : undefined
    }
    if (newLine > newContentLines) return undefined
    const { hit, delta } = findEntryForNewLine(entries, newLine)
    if (hit) return undefined
    const oldLine = newLine - delta
    return oldLine >= 1 && oldLine <= oldContentLines ? oldLine : undefined
  }

  function bufferRow(index: number): DiffRowMapping | undefined {
    if (!Number.isInteger(index) || index < 0 || index >= bufferLineCount) return undefined
    const newLine = index + 1
    const range = modifiedSnapshot.lineRange(index)
    const text = modifiedSnapshot.readRange(range.start, range.end)
    const { hit } = findEntryForNewLine(entries, newLine)
    const addition = hit?.additionsByNewLine.get(newLine)
    const oldLine =
      mode === 'unified' && !addition ? resolveOldLineForModifiedLine(newLine) : undefined
    const row: DiffRenderRow = addition
      ? {
          type: 'addition',
          text,
          newLineNumber: newLine,
          hunkIndex: hit!.hunkIndex,
          inlineRanges: addition.newInlineRanges,
        }
      : {
          type: 'context',
          text,
          oldLineNumber: oldLine,
          newLineNumber: newLine,
        }
    return {
      index: index + countInjectedBeforeLine(injectedAnchors, newLine),
      row,
      buffer: { row: index, start: range.start, end: range.end },
      original:
        oldLine === undefined
          ? null
          : {
              side: 'original',
              path: oldPath,
              line: oldLine,
              offset: originalIndex.lineStarts[oldLine - 1] ?? null,
              length: originalIndex.lineLengths[oldLine - 1] ?? text.length,
              columnDelta: 0,
            },
      modified: {
        side: 'modified',
        path: newPath,
        line: newLine,
        offset: range.start,
        length: range.end - range.start,
        columnDelta: 0,
      },
    }
  }

  function sourceAtOffset(offset: number, side?: DiffPaneSide): DiffSourceLocation | null {
    if (!Number.isInteger(offset) || offset < 0 || offset > modifiedSnapshot.length) return null
    const rowIndex = modifiedSnapshot.lineAt(offset)
    const range = modifiedSnapshot.lineRange(rowIndex)
    if (offset > range.end) return null
    const newLine = rowIndex + 1
    const column = offset - range.start
    if (side === 'original') {
      if (mode !== 'unified') return null
      const oldLine = resolveOldLineForModifiedLine(newLine)
      if (oldLine === undefined) return null
      const origLength = originalIndex.lineLengths[oldLine - 1] ?? range.end - range.start
      if (column > origLength) return null
      const origStart = originalIndex.lineStarts[oldLine - 1]
      return {
        side: 'original',
        path: oldPath,
        line: oldLine,
        column,
        offset: origStart === undefined ? null : origStart + column,
      }
    }
    return {
      side: 'modified',
      path: newPath,
      line: newLine,
      column,
      offset: range.start + column,
    }
  }

  function offsetAtSource(
    location: Pick<DiffSourceLocation, 'side' | 'line' | 'column'>,
  ): number | null {
    const { side, line, column } = location
    if (!Number.isInteger(line) || line < 1 || !Number.isInteger(column) || column < 0) return null
    const newLine = resolveModifiedLineForSource(
      side,
      line,
      mode,
      bufferLineCount,
      result,
      oldHasTerminal,
      newHasTerminal,
      oldContentLines,
      newContentLines,
      entries,
    )
    if (newLine === null) return null
    const range = modifiedSnapshot.lineRange(newLine - 1)
    if (column > range.end - range.start) return null
    return range.start + column
  }

  let materialized: DiffPaneRows | undefined
  function materializeFull(): DiffPaneRows {
    if (materialized) return materialized
    const offsets = diffSourceOffsets(file)
    const fullText = readLiveDiffFullText(modifiedSnapshot)
    if (mode === 'unified') {
      materialized = createDiffPaneRows(file, offsets, liveUnifiedRows(file), true, fullText)
      return materialized
    }
    const split = liveSplitRows(file)
    const [, modifiedRows] = equalizeRows(split.leftRows, split.rightRows)
    materialized = createDiffPaneRows(file, offsets, modifiedRows, true, fullText)
    return materialized
  }

  const pane: Record<string, unknown> = {
    expandable: false,
    injectedRows,
    decorations,
    digits: liveDigitsForModified(result, mode),
    inlineRanges,
    bufferRow,
    injectedRow: (id: string) => byInjectedId.get(id),
    sourceAtOffset,
    offsetAtSource,
  }

  Object.defineProperties(pane, {
    text: {
      enumerable: true,
      get: () => materializeFull().text,
    },
    rows: {
      enumerable: true,
      get: () => materializeFull().rows,
    },
    mappings: {
      enumerable: true,
      get: () => materializeFull().mappings,
    },
    contentRows: {
      enumerable: true,
      get: () => materializeFull().contentRows,
    },
  })

  return pane as unknown as DiffPaneRows
}

export function createCompactOriginalPaneRows(
  file: DiffFile,
  result: LiveDiffHunksResult,
  originalIndex: OriginalTextIndex,
): DiffPaneRows {
  const entries = buildHunkIndex(result.hunks)
  const decorations = new Map<number, VirtualizedTextRowDecoration>()
  const inlineRanges: { start: number; end: number }[] = []
  const injectedRows: EditorInjectedTextRow[] = []
  const byInjectedId = new Map<string, DiffRowMapping>()
  const injectedAnchors: InjectedAnchorCount[] = []
  const bufferLineCount = originalIndex.lineStarts.length
  const delDecoration = liveDecoration('deletion', false)
  const padDecoration = liveDecoration('placeholder', false)
  const oldHasTerminal = result.originalLineCount === 0 || result.originalEndsWithNewline
  const newHasTerminal = result.modifiedLineCount === 0 || result.modifiedEndsWithNewline
  const oldPath = file.oldPath ?? file.path
  const originalText = originalIndex.normalized.text

  for (const entry of entries) {
    collectOriginalHunkVisuals(
      entry,
      originalIndex,
      decorations,
      inlineRanges,
      injectedRows,
      byInjectedId,
      injectedAnchors,
      delDecoration,
      padDecoration,
    )
  }

  if (!oldHasTerminal && newHasTerminal) {
    appendSplitPlaceholders(
      injectedRows,
      byInjectedId,
      injectedAnchors,
      bufferLineCount + 1,
      1,
      bufferLineCount,
      padDecoration,
    )
  }

  function bufferRow(index: number): DiffRowMapping | undefined {
    if (!Number.isInteger(index) || index < 0 || index >= bufferLineCount) return undefined
    const oldLine = index + 1
    const start = originalIndex.lineStarts[index] ?? 0
    const len = originalIndex.lineLengths[index] ?? 0
    const text = originalText.slice(start, start + len)
    const { hit } = findEntryForOldLine(entries, oldLine)
    const deletion = hit?.deletionsByOldLine.get(oldLine)
    const row: DiffRenderRow = deletion
      ? {
          type: 'deletion',
          text,
          oldLineNumber: oldLine,
          hunkIndex: hit!.hunkIndex,
          inlineRanges: deletion.oldInlineRanges,
        }
      : {
          type: 'context',
          text,
          oldLineNumber: oldLine,
        }
    return {
      index: index + countInjectedBeforeLine(injectedAnchors, oldLine),
      row,
      buffer: { row: index, start, end: start + len },
      original: {
        side: 'original',
        path: oldPath,
        line: oldLine,
        offset: start,
        length: len,
        columnDelta: 0,
      },
      modified: null,
    }
  }

  function sourceAtOffset(offset: number, side?: DiffPaneSide): DiffSourceLocation | null {
    if (side === 'modified') return null
    if (!Number.isInteger(offset) || offset < 0 || offset > originalText.length) return null
    const rowIndex = findLineForOffset(originalIndex.lineStarts, offset)
    const start = originalIndex.lineStarts[rowIndex] ?? 0
    const len = originalIndex.lineLengths[rowIndex] ?? 0
    if (offset > start + len) return null
    return {
      side: 'original',
      path: oldPath,
      line: rowIndex + 1,
      column: offset - start,
      offset,
    }
  }

  function offsetAtSource(
    location: Pick<DiffSourceLocation, 'side' | 'line' | 'column'>,
  ): number | null {
    if (location.side !== 'original') return null
    const { line, column } = location
    if (!Number.isInteger(line) || line < 1 || line > bufferLineCount) return null
    const start = originalIndex.lineStarts[line - 1] ?? 0
    const len = originalIndex.lineLengths[line - 1] ?? 0
    if (!Number.isInteger(column) || column < 0 || column > len) return null
    return start + column
  }

  let materialized: DiffPaneRows | undefined
  function materializeFull(): DiffPaneRows {
    if (materialized) return materialized
    const offsets = diffSourceOffsets(file)
    const split = liveSplitRows(file)
    const [originalRows] = equalizeRows(split.leftRows, split.rightRows)
    materialized = createDiffPaneRows(file, offsets, originalRows, false, originalText)
    return materialized
  }

  const pane: Record<string, unknown> = {
    expandable: false,
    text: originalText,
    injectedRows,
    decorations,
    digits: liveDigitsForOriginal(result),
    inlineRanges,
    bufferRow,
    injectedRow: (id: string) => byInjectedId.get(id),
    sourceAtOffset,
    offsetAtSource,
  }

  Object.defineProperties(pane, {
    rows: {
      enumerable: true,
      get: () => materializeFull().rows,
    },
    mappings: {
      enumerable: true,
      get: () => materializeFull().mappings,
    },
    contentRows: {
      enumerable: true,
      get: () => materializeFull().contentRows,
    },
  })

  return pane as unknown as DiffPaneRows
}

function findLineForOffset(starts: readonly number[], offset: number): number {
  let lo = 0
  let hi = starts.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (starts[mid]! <= offset) lo = mid + 1
    else hi = mid
  }
  return Math.max(0, lo - 1)
}

function countNewlines(text: string): number {
  let count = 0
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    count += 1
  }
  return count
}

type PendingLineEdit = {
  readonly startLine: number
  readonly touchedEndLine: number
  readonly delta: number
}

function toPendingLineEdit(baseSnapshot: TextReadSnapshot, edit: TextEdit): PendingLineEdit {
  const from = Math.min(edit.from, edit.to)
  const to = Math.max(edit.from, edit.to)
  const startLine = baseSnapshot.lineAt(Math.min(from, baseSnapshot.length)) + 1
  const endLine = baseSnapshot.lineAt(Math.min(to, baseSnapshot.length)) + 1
  const delta = countNewlines(edit.text) - (endLine - startLine)
  const startsAtLineStart = from === baseSnapshot.lineStart(startLine - 1)
  const endsAtLineStart =
    to > from &&
    endLine > 1 &&
    to === baseSnapshot.lineStart(endLine - 1) &&
    (edit.text.endsWith('\n') || (edit.text.length === 0 && startsAtLineStart))
  if (endsAtLineStart) return { startLine, touchedEndLine: endLine - 1, delta }
  const insertsWholeLinesBefore =
    from === to && startsAtLineStart && edit.text.length > 0 && edit.text.endsWith('\n')
  if (insertsWholeLinesBefore) return { startLine, touchedEndLine: startLine - 1, delta }
  return { startLine, touchedEndLine: endLine, delta }
}

/**
 * Shift existing published hunks locally across pending edits while a worker diff is in flight
 * so gutter bands and decorations stay visually stable without flashing. Hunks overlapped by a
 * pending edit are dropped rather than shifted out of order.
 */
export function shiftLiveHunksForEdits(
  base: LiveDiffHunksResult,
  baseSnapshot: TextReadSnapshot,
  edits: readonly TextEdit[],
  currentSnapshot: TextReadSnapshot,
): LiveDiffHunksResult {
  const modifiedLineCount = currentSnapshot.length === 0 ? 0 : currentSnapshot.lineCount
  const modifiedEndsWithNewline =
    currentSnapshot.length > 0 &&
    currentSnapshot.readRange(currentSnapshot.length - 1, currentSnapshot.length) === '\n'
  if (edits.length === 0 || base.hunks.length === 0) {
    return {
      ...base,
      modifiedLineCount,
      modifiedEndsWithNewline,
    }
  }

  const lineEdits = edits.map((edit) => toPendingLineEdit(baseSnapshot, edit))
  const shiftedHunks: DiffHunk[] = []
  for (const hunk of base.hunks) {
    const shifted = shiftOrDropHunk(hunk, lineEdits)
    if (shifted !== null) shiftedHunks.push(shifted)
  }

  return {
    ...base,
    modifiedLineCount,
    modifiedEndsWithNewline,
    hunks: shiftedHunks,
  }
}

function shiftOrDropHunk(hunk: DiffHunk, edits: readonly PendingLineEdit[]): DiffHunk | null {
  const hunkStart = hunk.newStart
  const hunkEnd = hunk.newLines === 0 ? hunk.newStart : hunk.newStart + hunk.newLines - 1
  let offset = 0
  for (const edit of edits) {
    if (edit.startLine > hunkEnd) continue
    if (edit.touchedEndLine < hunkStart) {
      offset += edit.delta
      continue
    }
    return null
  }
  if (offset === 0) return hunk
  const nextNewStart = Math.max(1, hunk.newStart + offset)
  const lines = hunk.lines.map((line) =>
    line.newLineNumber === undefined
      ? line
      : { ...line, newLineNumber: Math.max(1, line.newLineNumber + offset) },
  )
  return { ...hunk, newStart: nextNewStart, lines }
}
