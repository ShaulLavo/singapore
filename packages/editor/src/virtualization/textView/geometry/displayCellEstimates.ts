import type { TextContent } from '../../../text/textContent'
import type { MeasuredText } from '../../../text/textMeasurements'
import { isSimpleRowText, estimatedCodePointWidth } from '../../../text/textCharacters'
import { visualColumnToBufferColumn, type TransformBias } from '../../../text/displayTransforms'
import { codePointLength } from '../../../text/graphemes'
import { clamp } from '../../../style-utils'
import type { MountedVirtualizedTextRow } from '../../virtualizedTextViewTypes'

export type DisplayCellMetrics = {
  readonly metrics: { readonly characterWidth: number }
  readonly tabSize: number
}

function estimatedDisplayCells(content: string | MeasuredText, tabSize: number): number {
  const text = typeof content === 'string' ? content : content.text
  if (typeof content !== 'string' && content.measurements)
    return content.measurements.columnAt(text.length, tabSize, 'estimated')
  const simpleCells = simpleDisplayCellsOrNull(text, 0, text.length, 0, tabSize)
  if (simpleCells !== null) return simpleCells
  return estimatedDisplayCellsFrom(text, 0, text.length, 0, tabSize).cells
}

export function estimatedDisplayCellForColumn(
  content: string | MeasuredText,
  column: number,
  tabSize: number,
): number {
  if (typeof content !== 'string' && content.measurements)
    return content.measurements.columnAt(column, tabSize, 'estimated')
  const text = typeof content === 'string' ? content : content.text
  const end = clamp(column, 0, text.length)
  const simpleCells = simpleDisplayCellsOrNull(text, 0, end, 0, tabSize)
  if (simpleCells !== null) return simpleCells

  return estimatedDisplayCellsFrom(text, 0, end, 0, tabSize).cells
}

export function estimatedColumnToBufferColumn(
  content: string | MeasuredText,
  visualColumn: number,
  bias: TransformBias,
  tabSize: number,
): number {
  if (typeof content !== 'string' && content.measurements)
    return content.measurements.offsetAt(visualColumn, bias, tabSize, 'estimated')
  const text = typeof content === 'string' ? content : content.text
  if (isSimpleRowText(text)) return visualColumnToBufferColumn(content, visualColumn, bias, tabSize)

  const target = Math.max(0, visualColumn)
  let visual = 0
  let index = 0
  while (index < text.length) {
    const step = estimatedStep(text, index, visual, tabSize)
    const column = columnForVisualTarget(
      index,
      index + step.length,
      visual,
      visual + step.cells,
      target,
      bias,
    )
    if (column !== null) return column
    visual += step.cells
    index += step.length
  }

  return text.length
}

function estimatedRowWidth(
  text: string | MeasuredText,
  tabSize: number,
  cellWidth: number,
): number {
  return estimatedDisplayCells(text, tabSize) * cellWidth
}

export function estimatedRowContentWidth(
  view: DisplayCellMetrics,
  row: MountedVirtualizedTextRow,
): number {
  return estimatedRowWidth(row, view.tabSize, view.metrics.characterWidth)
}

export function estimatedPrefixWidth(
  view: DisplayCellMetrics,
  row: MountedVirtualizedTextRow,
  localOffset: number,
): number {
  const firstStart = row.chunks[0]?.localStart
  if (firstStart !== undefined && localOffset >= firstStart) {
    return row.leftSpacerWidth + estimatedLocalRangeWidth(view, row, firstStart, localOffset)
  }
  return estimatedLocalRangeWidth(view, row, 0, localOffset)
}

export function estimatedLocalRangeWidth(
  view: DisplayCellMetrics,
  row: MountedVirtualizedTextRow,
  localStart: number,
  localEnd: number,
): number {
  const start = estimatedDisplayCellForColumn(row, localStart, view.tabSize)
  const end = estimatedDisplayCellForColumn(row, localEnd, view.tabSize)
  return Math.max(0, end - start) * view.metrics.characterWidth
}

function isSimpleRowCodeUnit(code: number): boolean {
  if (code === 9) return true
  return code >= 32 && code <= 126
}

function estimatedDisplayCellsFrom(
  text: TextContent,
  start: number,
  end: number,
  initialCells: number,
  tabSize: number,
): { readonly cells: number; readonly index: number } {
  let cells = initialCells
  let index = start
  while (index < end) {
    const step = estimatedStep(text, index, cells, tabSize)
    cells += step.cells
    index += step.length
  }

  return { cells, index }
}

function simpleDisplayCellsOrNull(
  text: TextContent,
  start: number,
  end: number,
  initialCells: number,
  tabSize: number,
): number | null {
  let cells = initialCells
  for (let index = start; index < end; index += 1) {
    const code = text.charCodeAt(index)
    if (!isSimpleRowCodeUnit(code)) return null
    cells += code === 9 ? tabSize - (cells % tabSize) : 1
  }

  return cells
}

function estimatedStep(
  text: TextContent,
  index: number,
  visualCell: number,
  tabSize: number,
): { readonly cells: number; readonly length: number } {
  const codePoint = text.codePointAt(index) ?? 0
  if (codePoint === 9) {
    return { cells: tabSize - (visualCell % tabSize), length: 1 }
  }

  return { cells: estimatedCodePointWidth(codePoint), length: codePointLength(text, index) }
}

function columnForVisualTarget(
  startIndex: number,
  endIndex: number,
  visual: number,
  next: number,
  target: number,
  bias: TransformBias,
): number | null {
  if (target < visual || target > next) return null
  if (target === visual) return startIndex
  if (target === next) return endIndex
  if (bias === 'before') return startIndex
  if (bias === 'after') return endIndex
  return target - visual <= next - target ? startIndex : endIndex
}
