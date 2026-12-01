import { isSimpleRowText, type MeasuredText } from '@singapore-editor/core/internals'
import { glyphAdvancesFor, type GlyphAdvances } from '../../projection/glyphAdvances'
import {
  firstLayoutBoxAfter,
  inlineLayoutBoxes,
  InlineLayoutScan,
  type InlineBoxMetricsResolver,
  type InlineLayoutBox,
} from '../../projection/inlineLayout'
import { pixelsBeforeColumn, RowPixelPrefixes } from '../../proportionalRows'
import { estimatedDisplayCellForColumn } from '../../virtualizedTextViewGeometry'
import type { RowInlineMapping } from '../../virtualizedTextViewInlineMapping'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import {
  inlineBoxMetricsResolver,
  inlineRowMetricClasses,
  styledRowFace,
} from '../../virtualizedTextViewLayout'
import { inlineWidgetMeasuredWidth, inlineWidgetWidthVersion } from './inlineWidgetHosts'

export type InlineRowPixelLayout = {
  readonly glyphs: GlyphAdvances
  readonly widths: RowPixelPrefixes
}

type CachedLayout = {
  readonly snapshot: VirtualizedTextViewInternal['model']['textSnapshot']
  readonly displayStartColumn: number
  readonly length: number
  readonly tabSize: number
  readonly characterWidth: number
  readonly widgetWidths: number
  readonly resolve: InlineBoxMetricsResolver
  readonly layout: InlineRowPixelLayout
}

const viewLayouts = new WeakMap<
  VirtualizedTextViewInternal,
  WeakMap<RowInlineMapping['line'], CachedLayout>
>()

export function inlineRowPixelLayout(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  mapping: RowInlineMapping | null,
): InlineRowPixelLayout | null {
  if (!hasInlineRowBoxes(mapping, content.text.length)) return null
  const rowClasses = inlineRowMetricClasses(view, mapping.bufferRow)
  let glyphs = view.model.projection.config.rowWrapAdvances?.get(mapping.bufferRow)?.glyphs
  if (!glyphs && rowClasses)
    glyphs = glyphAdvancesFor(styledRowFace(view, rowClasses).element) ?? undefined
  glyphs ??= view.glyphs ?? glyphAdvancesFor(view.scrollElement) ?? undefined
  if (!glyphs) return null

  const resolve = inlineBoxMetricsResolver(view, rowClasses, glyphs)
  const length = content.text.length
  const widgetWidths = inlineWidgetWidthVersion(view)
  const cache = viewLayouts.get(view) ?? new WeakMap<RowInlineMapping['line'], CachedLayout>()
  if (!viewLayouts.has(view)) viewLayouts.set(view, cache)
  const previous = cache.get(mapping.line)
  const snapshot = view.model.textSnapshot
  const { characterWidth } = view.metrics
  const { displayStartColumn } = mapping
  if (
    previous &&
    previous.snapshot === snapshot &&
    previous.displayStartColumn === displayStartColumn &&
    previous.length === length &&
    previous.tabSize === view.tabSize &&
    previous.characterWidth === characterWidth &&
    previous.widgetWidths === widgetWidths &&
    previous.resolve === resolve
  )
    return previous.layout

  const uniformBaseAdvance =
    view.monospace && !rowClasses && isSimpleRowText(content) && !hasTabs(content)
      ? characterWidth
      : undefined
  const boxes = inlineLayoutBoxes(
    mapping.line.segments,
    displayStartColumn,
    length,
    resolve,
    (segment, start, end) => {
      const key = segment.key ?? segment.id
      if (key === undefined) return undefined
      const id =
        segment.wrap === 'text'
          ? `${key}:${displayStartColumn + start}:${displayStartColumn + end}`
          : key
      return inlineWidgetMeasuredWidth(view, id) ?? undefined
    },
  )
  if (boxes.length === 0) return null

  const scan = new InlineLayoutScan(
    content.text,
    glyphs,
    view.tabSize,
    boxes,
    true,
    uniformBaseAdvance,
  )
  const widths = new RowPixelPrefixes(
    length,
    (from, to, origin) => {
      scan.reset(from, origin)
      return scan.widthThrough(to)
    },
    view.longLineChunkSize,
    (column) => finishInlineWidthBlock(boxes, column, length),
  )
  const layout = { glyphs, widths }
  cache.set(mapping.line, {
    snapshot,
    displayStartColumn,
    length,
    tabSize: view.tabSize,
    characterWidth,
    widgetWidths,
    resolve,
    layout,
  })
  return layout
}

export function hasInlineRowBoxes(
  mapping: RowInlineMapping | null,
  length: number,
): mapping is RowInlineMapping {
  if (!mapping) return false
  return mapping.line.segments.some((segment) => {
    if (!segment.render && segment.className === undefined) return false
    const start = segment.displayStartColumn - mapping.displayStartColumn
    const end = segment.displayEndColumn - mapping.displayStartColumn
    if (segment.wrap === 'text') return Math.min(length, end) > Math.max(0, start)
    return start >= 0 && end <= length && end > start
  })
}

function hasTabs(content: MeasuredText): boolean {
  if (content.measurements) return content.measurements.hasTabs
  const { text } = content
  return typeof text === 'string' ? text.includes('\t') : text.measurements.hasTabs
}

function finishInlineWidthBlock(
  boxes: readonly InlineLayoutBox[],
  column: number,
  length: number,
): number {
  const box = boxes[firstLayoutBoxAfter(boxes, column)]
  if (box?.widget && box.start < column) return Math.min(length, box.end)
  return column
}

export function inlineRowContentWidth(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  mapping: RowInlineMapping,
  end: number,
): number {
  const layout = inlineRowPixelLayout(view, content, mapping)
  return inlineRowPixelsBefore(view, content, layout, end)
}

export function inlineRowPixelsBefore(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  layout: InlineRowPixelLayout | null,
  offset: number,
): number {
  return layout?.widths.before(offset) ?? textPixelsBeforeColumn(view, content, offset)
}

/** Advances used to position text outside the mounted horizontal window. */
export function textPixelsBeforeColumn(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  column: number,
): number {
  if (view.glyphs) return pixelsBeforeColumn(content.text, column, view.glyphs, view.tabSize)
  return (
    estimatedDisplayCellForColumn(content, column, view.tabSize) *
    Math.max(1, view.metrics.characterWidth)
  )
}
