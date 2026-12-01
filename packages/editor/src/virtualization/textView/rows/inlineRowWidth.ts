import { isSimpleRowText, type MeasuredText } from '@singapore-editor/core/internals'
import { glyphAdvancesFor, type GlyphAdvances } from '../../projection/glyphAdvances'
import {
  inlineLayoutBoxes,
  inlineLayoutWidth,
  type InlineLayoutBox,
} from '../../projection/inlineLayout'
import { pixelsBeforeColumn } from '../../proportionalRows'
import { estimatedDisplayCellForColumn } from '../../virtualizedTextViewGeometry'
import type { RowInlineMapping } from '../../virtualizedTextViewInlineMapping'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import {
  inlineBoxMetricsResolver,
  inlineRowMetricClasses,
  styledRowFace,
} from '../../virtualizedTextViewLayout'
import { inlineWidgetMeasuredWidth } from './inlineWidgetHosts'

export type InlineRowPixelLayout = {
  readonly glyphs: GlyphAdvances
  readonly boxes: readonly InlineLayoutBox[]
  readonly uniformBaseAdvance?: number
}

export function inlineRowPixelLayout(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  mapping: RowInlineMapping | null,
): InlineRowPixelLayout | null {
  if (!mapping || !mapping.line.segments.some((segment) => segment.className || segment.render))
    return null
  const rowClasses = inlineRowMetricClasses(view, mapping.bufferRow)
  let glyphs = view.model.projection.config.rowWrapAdvances?.get(mapping.bufferRow)?.glyphs
  if (!glyphs && rowClasses)
    glyphs = glyphAdvancesFor(styledRowFace(view, rowClasses).element) ?? undefined
  glyphs ??= view.glyphs ?? glyphAdvancesFor(view.scrollElement) ?? undefined
  if (!glyphs) return null
  const uniformBaseAdvance =
    view.monospace && !rowClasses && isSimpleRowText(content)
      ? view.metrics.characterWidth
      : undefined
  const resolve = inlineBoxMetricsResolver(view, rowClasses, glyphs)
  const boxes = inlineLayoutBoxes(
    mapping.line.segments,
    mapping.displayStartColumn,
    content.text.length,
    resolve,
    (segment, start, end) => {
      const key = segment.key ?? segment.id
      if (key === undefined) return undefined
      const id =
        segment.wrap === 'text'
          ? `${key}:${mapping.displayStartColumn + start}:${mapping.displayStartColumn + end}`
          : key
      return inlineWidgetMeasuredWidth(view, id) ?? undefined
    },
  )
  return boxes.length > 0 ? { glyphs, boxes, uniformBaseAdvance } : null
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
  return layout
    ? inlineLayoutWidth(
        content.text,
        0,
        offset,
        layout.glyphs,
        view.tabSize,
        layout.boxes,
        layout.uniformBaseAdvance,
      )
    : textPixelsBeforeColumn(view, content, offset)
}

export function inlineRowColumnAtPixels(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  layout: InlineRowPixelLayout,
  pixels: number,
  bias: 'before' | 'after',
): number {
  if (pixels <= 0) return 0
  let low = 0
  let high = content.text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (inlineRowPixelsBefore(view, content, layout, middle) <= pixels) low = middle
    else high = middle - 1
  }
  if (
    bias === 'after' &&
    low < content.text.length &&
    inlineRowPixelsBefore(view, content, layout, low) < pixels
  )
    return low + 1
  return low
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
