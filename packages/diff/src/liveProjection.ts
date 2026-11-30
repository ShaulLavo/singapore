import type { DiffPaneSide } from './browserTypes'
import { diffDisplayRowCount } from './lines'
import { createSplitProjection, createStackedProjection } from './projection'
import type { DiffFile, DiffRenderRow } from './types'

const PADDING: DiffRenderRow = { type: 'placeholder', text: '' }

export function liveUnifiedRows(file: DiffFile): readonly DiffRenderRow[] {
  const rows = createStackedProjection(file).rows.filter(isTextRow)
  const terminal = liveTerminalRow(file, 'modified')
  if (terminal)
    rows.push({ ...terminal, oldLineNumber: liveTerminalRow(file, 'original')?.oldLineNumber })
  return rows
}

export function liveSplitRows(file: DiffFile) {
  const { leftRows, rightRows } = createSplitProjection(file)
  const oldTerminal = liveTerminalRow(file, 'original')
  const newTerminal = liveTerminalRow(file, 'modified')
  const original = leftRows.filter(isLiveSplitRow)
  const modified = rightRows.filter(isLiveSplitRow)
  if (oldTerminal || newTerminal) {
    original.push(oldTerminal ?? PADDING)
    modified.push(newTerminal ?? PADDING)
  }
  return { leftRows: original, rightRows: modified }
}

function isTextRow(row: DiffRenderRow): boolean {
  return row.oldLineNumber !== undefined || row.newLineNumber !== undefined
}

function isLiveSplitRow(row: DiffRenderRow): boolean {
  return isTextRow(row) || row.type === 'placeholder'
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
