import type { TextContent } from '@singapore-editor/core'
import { isCombiningMark, isVariationSelector } from '@singapore-editor/core/internals'
import type { InlineRowSegment } from '../../text/displayTransforms'
import type { GlyphAdvances } from './glyphAdvances'
import { tabAdvance } from './tabAdvance'

export type InlineBoxMetrics = {
  readonly glyphs: GlyphAdvances
  readonly leftExtraPx: number
  readonly rightExtraPx: number
}

export type InlineBoxMetricsResolver = (className: string, widget: boolean) => InlineBoxMetrics

export type InlineLayoutBox = {
  readonly start: number
  readonly end: number
  readonly metrics: InlineBoxMetrics
  readonly widget: boolean
  readonly styles: readonly InlineLayoutBox[]
  readonly measuredWidth?: number
}

export function inlineLayoutBoxes(
  segments: readonly InlineRowSegment[],
  offset: number,
  length: number,
  resolve: InlineBoxMetricsResolver,
  measuredWidget?: (segment: InlineRowSegment, start: number, end: number) => number | undefined,
): readonly InlineLayoutBox[] {
  const boxes: InlineLayoutBox[] = []
  for (const segment of segments) {
    const start = segment.displayStartColumn - offset
    const end = segment.displayEndColumn - offset
    if (end <= 0 || start >= length || end <= start) continue
    if (!segment.className && !segment.render) continue
    if (segment.wrap !== 'text' && (start < 0 || end > length)) continue
    const widget = segment.render !== undefined
    boxes.push({
      start,
      end,
      metrics: resolve(segment.className ?? '', widget),
      widget,
      styles: (segment.wrapStyleRuns ?? []).map((style) => ({
        start: start + style.start,
        end: start + style.end,
        metrics: resolve(style.className, false),
        widget: false,
        styles: [],
      })),
      measuredWidth: widget
        ? measuredWidget?.(segment, Math.max(0, start), Math.min(end, length))
        : undefined,
    })
  }
  return boxes
}

export function hasInlineBoxMetrics(
  boxes: readonly InlineLayoutBox[],
  base: GlyphAdvances,
  widgetHasTab: (box: InlineLayoutBox) => boolean,
): boolean {
  return boxes.some(
    (box) =>
      box.metrics.glyphs !== base ||
      box.metrics.leftExtraPx > 0 ||
      box.metrics.rightExtraPx > 0 ||
      box.styles.length > 0 ||
      box.measuredWidth !== undefined ||
      (box.widget && widgetHasTab(box)),
  )
}

/** Measures shaped runs and their box edges over one visual row, with the row's tab origin at zero. */
export function inlineLayoutWidth(
  text: TextContent,
  start: number,
  end: number,
  glyphs: GlyphAdvances,
  tabSize: number,
  boxes: readonly InlineLayoutBox[],
): number {
  return layoutWidth(text, start, end, glyphs, tabSize, boxes, 0)
}

function layoutWidth(
  text: TextContent,
  start: number,
  end: number,
  base: GlyphAdvances,
  tabSize: number,
  boxes: readonly InlineLayoutBox[],
  visual: number,
): number {
  let cursor = start
  for (let index = firstLayoutBoxAfter(boxes, start); index < boxes.length; index += 1) {
    const box = boxes[index]!
    if (box.start >= end) break
    if (
      !box.widget &&
      box.metrics.glyphs === base &&
      box.metrics.leftExtraPx === 0 &&
      box.metrics.rightExtraPx === 0
    )
      continue
    if (box.start > cursor)
      visual = textWidth(text.slice(cursor, box.start), base, base, tabSize, visual)
    const from = Math.max(cursor, box.start)
    const to = Math.min(end, box.end)
    visual = inlineBoxEnd(text, box, from, to, base, tabSize, visual)
    cursor = to
  }
  return cursor < end ? textWidth(text.slice(cursor, end), base, base, tabSize, visual) : visual
}

function inlineBoxEnd(
  text: TextContent,
  box: InlineLayoutBox,
  start: number,
  end: number,
  base: GlyphAdvances,
  tabSize: number,
  visual: number,
): number {
  if (box.measuredWidth !== undefined && start === box.start && end === box.end) {
    return visual + box.measuredWidth
  }
  const { glyphs, leftExtraPx, rightExtraPx } = box.metrics
  if (start === box.start) visual += leftExtraPx
  visual = box.widget
    ? visual + layoutWidth(text, start, end, glyphs, tabSize, box.styles, 0)
    : textWidth(text.slice(start, end), glyphs, base, tabSize, visual)
  if (end === box.end) visual += rightExtraPx
  return visual
}

function firstLayoutBoxAfter(boxes: readonly InlineLayoutBox[], offset: number): number {
  let low = 0
  let high = boxes.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (boxes[middle]!.end <= offset) low = middle + 1
    else high = middle
  }
  return low
}

function textWidth(
  text: string,
  face: GlyphAdvances,
  tabFace: GlyphAdvances,
  tabSize: number,
  visual: number,
): number {
  const firstTab = text.indexOf('\t')
  if (firstTab === -1) return visual + measureRun(text, face)
  const stop = Math.max(1, tabSize * tabFace.advance(32))
  const minimum = tabFace.minimumTabAdvance ?? 0
  let start = 0
  for (let tab = firstTab; tab !== -1; tab = text.indexOf('\t', start)) {
    visual += measureRun(text.slice(start, tab), face)
    visual += tabAdvance(visual, stop, minimum)
    start = tab + 1
  }
  return visual + measureRun(text.slice(start), face)
}

function measureRun(text: string, face: GlyphAdvances): number {
  if (face.measure) return text.length === 0 ? 0 : face.measure(text)
  let width = 0
  for (const character of text) {
    const point = character.codePointAt(0)!
    if (isCombiningMark(point) || isVariationSelector(point) || point === 0x200d) continue
    width += face.advance(point)
  }
  return width
}
