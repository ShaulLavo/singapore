import type { DiffPaneSide } from './browserTypes'
import { diffDisplayRowCount } from './lines'
import type { DiffFile, DiffHunk, DiffHunkLine, DiffRenderRow } from './types'

const PADDING: DiffRenderRow = { type: 'placeholder', text: '' }

export function liveUnifiedRows(file: DiffFile): readonly DiffRenderRow[] {
  const rows: DiffRenderRow[] = []
  const oldContentCount = contentLineCount(file.oldLines)
  const newContentCount = contentLineCount(file.newLines)
  let prevOldEnd = 0
  let prevNewEnd = 0

  for (const [hunkIndex, hunk] of file.hunks.entries()) {
    const gap = Math.max(hunk.oldStart - prevOldEnd - 1, hunk.newStart - prevNewEnd - 1, 0)
    appendUnifiedUnchanged(rows, file.newLines, prevOldEnd + 1, prevNewEnd + 1, gap)
    for (const line of hunk.lines) rows.push(unifiedHunkRow(line, hunkIndex))
    prevOldEnd = hunkEnd(hunk.oldStart, hunk.oldLines)
    prevNewEnd = hunkEnd(hunk.newStart, hunk.newLines)
  }

  const trailing = Math.max(oldContentCount - prevOldEnd, newContentCount - prevNewEnd, 0)
  appendUnifiedUnchanged(rows, file.newLines, prevOldEnd + 1, prevNewEnd + 1, trailing)

  const terminal = liveTerminalRow(file, 'modified')
  if (terminal) {
    rows.push({ ...terminal, oldLineNumber: liveTerminalRow(file, 'original')?.oldLineNumber })
  }
  return rows
}

export function liveSplitRows(file: DiffFile) {
  const leftRows: DiffRenderRow[] = []
  const rightRows: DiffRenderRow[] = []
  const oldContentCount = contentLineCount(file.oldLines)
  const newContentCount = contentLineCount(file.newLines)
  let prevOldEnd = 0
  let prevNewEnd = 0

  for (const [hunkIndex, hunk] of file.hunks.entries()) {
    const gap = Math.max(hunk.oldStart - prevOldEnd - 1, hunk.newStart - prevNewEnd - 1, 0)
    appendSplitUnchanged(leftRows, rightRows, file, prevOldEnd + 1, prevNewEnd + 1, gap)
    appendSplitHunk(leftRows, rightRows, hunk, hunkIndex)
    prevOldEnd = hunkEnd(hunk.oldStart, hunk.oldLines)
    prevNewEnd = hunkEnd(hunk.newStart, hunk.newLines)
  }

  const trailing = Math.max(oldContentCount - prevOldEnd, newContentCount - prevNewEnd, 0)
  appendSplitUnchanged(leftRows, rightRows, file, prevOldEnd + 1, prevNewEnd + 1, trailing)

  const oldTerminal = liveTerminalRow(file, 'original')
  const newTerminal = liveTerminalRow(file, 'modified')
  if (oldTerminal || newTerminal) {
    leftRows.push(oldTerminal ?? PADDING)
    rightRows.push(newTerminal ?? PADDING)
  }
  return { leftRows, rightRows }
}

function contentLineCount(lines: readonly string[]): number {
  if (lines.length > 0 && lines.at(-1) === '') return lines.length - 1
  return lines.length
}

function hunkEnd(start: number, count: number): number {
  return count === 0 ? start - 1 : start + count - 1
}

function appendUnifiedUnchanged(
  rows: DiffRenderRow[],
  newLines: readonly string[],
  oldStart: number,
  newStart: number,
  count: number,
): void {
  for (let i = 0; i < count; i += 1) {
    rows.push({
      type: 'context',
      text: newLines[newStart + i - 1] ?? '',
      oldLineNumber: oldStart + i,
      newLineNumber: newStart + i,
    })
  }
}

function unifiedHunkRow(line: DiffHunkLine, hunkIndex: number): DiffRenderRow {
  const inlineRanges = line.type === 'deletion' ? line.oldInlineRanges : line.newInlineRanges
  return {
    type: line.type,
    text: line.text,
    oldLineNumber: line.oldLineNumber,
    newLineNumber: line.newLineNumber,
    hunkIndex,
    ...(inlineRanges ? { inlineRanges } : {}),
  }
}

function appendSplitUnchanged(
  leftRows: DiffRenderRow[],
  rightRows: DiffRenderRow[],
  file: DiffFile,
  oldStart: number,
  newStart: number,
  count: number,
): void {
  for (let i = 0; i < count; i += 1) {
    leftRows.push({
      type: 'context',
      text: file.oldLines[oldStart + i - 1] ?? '',
      oldLineNumber: oldStart + i,
    })
    rightRows.push({
      type: 'context',
      text: file.newLines[newStart + i - 1] ?? '',
      newLineNumber: newStart + i,
    })
  }
}

function appendSplitHunk(
  leftRows: DiffRenderRow[],
  rightRows: DiffRenderRow[],
  hunk: DiffHunk,
  hunkIndex: number,
): void {
  let index = 0
  while (index < hunk.lines.length) {
    const line = hunk.lines[index]!
    if (line.type === 'context') {
      leftRows.push({
        type: 'context',
        text: line.oldText ?? line.text,
        oldLineNumber: line.oldLineNumber,
        hunkIndex,
      })
      rightRows.push({
        type: 'context',
        text: line.text,
        newLineNumber: line.newLineNumber,
        hunkIndex,
      })
      index += 1
      continue
    }
    const deletions: DiffHunkLine[] = []
    const additions: DiffHunkLine[] = []
    while (index < hunk.lines.length && hunk.lines[index]!.type !== 'context') {
      const current = hunk.lines[index]!
      if (current.type === 'deletion') deletions.push(current)
      else additions.push(current)
      index += 1
    }
    const paired = Math.max(deletions.length, additions.length)
    for (let i = 0; i < paired; i += 1) {
      const del = deletions[i]
      const add = additions[i]
      leftRows.push(
        del
          ? {
              type: 'deletion',
              text: del.text,
              oldLineNumber: del.oldLineNumber,
              hunkIndex,
              ...(del.oldInlineRanges ? { inlineRanges: del.oldInlineRanges } : {}),
            }
          : { type: 'placeholder', text: '', hunkIndex },
      )
      rightRows.push(
        add
          ? {
              type: 'addition',
              text: add.text,
              newLineNumber: add.newLineNumber,
              hunkIndex,
              ...(add.newInlineRanges ? { inlineRanges: add.newInlineRanges } : {}),
            }
          : { type: 'placeholder', text: '', hunkIndex },
      )
    }
  }
}

function liveTerminalRow(file: DiffFile, side: DiffPaneSide): DiffRenderRow | null {
  const lines = side === 'original' ? file.oldLines : file.newLines
  if (lines.length > 0 && lines.at(-1) !== '') return null
  const lineNumber = Math.max(1, lines.length)
  if (side === 'original') return { type: 'context', text: '', oldLineNumber: lineNumber }
  return { type: 'context', text: '', newLineNumber: lineNumber }
}

export function equalizeRows(left: readonly DiffRenderRow[], right: readonly DiffRenderRow[]) {
  const original: DiffRenderRow[] = []
  const modified: DiffRenderRow[] = []
  for (const [index, oldRow] of left.entries()) {
    const newRow = right[index]
    if (!newRow) continue
    original.push(oldRow)
    modified.push(newRow)
    const difference = diffDisplayRowCount(oldRow.text) - diffDisplayRowCount(newRow.text)
    const shorter = difference > 0 ? modified : original
    for (let padding = 0; padding < Math.abs(difference); padding++) shorter.push(PADDING)
  }
  return [original, modified] as const
}
