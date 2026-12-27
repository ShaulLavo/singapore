import type { MeasuredText } from './textMeasurements'

export const TransformBias = { before: 'before', after: 'after', nearest: 'nearest' } as const
export type TransformBias = (typeof TransformBias)[keyof typeof TransformBias]
export const DEFAULT_TAB_SIZE = 4

export function normalizeTabSize(tabSize: number | undefined): number {
  if (tabSize === undefined) return DEFAULT_TAB_SIZE
  if (!Number.isFinite(tabSize) || tabSize <= 0) return DEFAULT_TAB_SIZE
  return Math.max(1, Math.floor(tabSize))
}

export function bufferColumnToVisualColumn(
  content: string | MeasuredText,
  column: number,
  tabSize = DEFAULT_TAB_SIZE,
): number {
  if (typeof content !== 'string' && content.measurements)
    return content.measurements.columnAt(column, tabSize, 'utf16')
  const text = typeof content === 'string' ? content : content.text
  let visual = 0
  const end = clampColumn(column, text.length)
  if (typeof text === 'string' && end === text.length && !text.includes('\t')) return end

  for (let index = 0; index < end; index += 1) {
    visual += visualWidthForChar(text.charAt(index), visual, tabSize)
  }

  return visual
}

export function visualColumnToBufferColumn(
  content: string | MeasuredText,
  visualColumn: number,
  bias: TransformBias = TransformBias.nearest,
  tabSize = DEFAULT_TAB_SIZE,
): number {
  if (typeof content !== 'string' && content.measurements)
    return content.measurements.offsetAt(visualColumn, bias, tabSize, 'utf16')
  const text = typeof content === 'string' ? content : content.text
  const target = Math.max(0, visualColumn)
  let visual = 0

  for (let index = 0; index < text.length; index += 1) {
    const next = visual + visualWidthForChar(text.charAt(index), visual, tabSize)
    const column = columnForVisualTarget(index, visual, next, target, bias)
    if (column !== null) return column
    visual = next
  }

  return text.length
}

export function visualColumnLength(
  text: string | MeasuredText,
  tabSize = DEFAULT_TAB_SIZE,
): number {
  return bufferColumnToVisualColumn(
    text,
    typeof text === 'string' ? text.length : text.text.length,
    tabSize,
  )
}

const columnForVisualTarget = (
  index: number,
  visual: number,
  next: number,
  target: number,
  bias: TransformBias,
): number | null => {
  if (target < visual || target > next) return null
  if (target === visual) return index
  if (target === next) return index + 1
  if (bias === TransformBias.before) return index
  if (bias === TransformBias.after) return index + 1
  return target - visual <= next - target ? index : index + 1
}

export const visualWidthForChar = (char: string, column: number, tabSize: number): number => {
  if (char !== '\t') return 1
  return tabSize - (column % tabSize)
}

export const clampColumn = (value: number, max: number): number => {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(0, Math.floor(value)), Math.max(0, max))
}
