import type { TextContent } from '@singapore-editor/core'
import { isCombiningMark, isVariationSelector } from '@singapore-editor/core/internals/graphemes'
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
  uniformBaseAdvance?: number,
  origin = 0,
): number {
  const scan = new InlineLayoutScan(text, glyphs, tabSize, boxes, true, uniformBaseAdvance)
  scan.reset(start, origin)
  return scan.widthThrough(end)
}

/** Settles completed boxes and tab runs once. A wrap break starts a new scan at the chosen edge. */
export class InlineLayoutScan {
  private boxIndex = 0
  private start = 0
  private settled = 0
  private textRun: InlineTextRun | null = null
  private widget: InlineLayoutScan | null = null

  constructor(
    private readonly text: TextContent,
    private readonly base: GlyphAdvances,
    private readonly tabSize: number,
    private readonly boxes: readonly InlineLayoutBox[],
    private readonly measureBase = true,
    private readonly uniformBaseAdvance?: number,
  ) {}

  reset(start: number, origin = 0): void {
    this.start = start
    this.boxIndex = firstLayoutBoxAfter(this.boxes, start)
    this.settled = origin
    this.textRun = null
    this.widget = null
  }

  widthThrough(end: number): number {
    while (this.boxIndex < this.boxes.length) {
      const box = this.boxes[this.boxIndex]!
      if (box.start >= end) break
      if (!this.hasGeometry(box)) {
        this.boxIndex += 1
        continue
      }
      if (box.start > this.start) this.settle(this.textThrough(box.start, this.base), box.start)
      const to = Math.min(box.end, end)
      const width = this.boxThrough(box, to)
      if (to < box.end) return width
      this.settle(width, box.end)
      this.boxIndex += 1
    }
    return this.textThrough(end, this.base)
  }

  private hasGeometry(box: InlineLayoutBox): boolean {
    return (
      box.widget ||
      box.metrics.glyphs !== this.base ||
      box.metrics.leftExtraPx !== 0 ||
      box.metrics.rightExtraPx !== 0
    )
  }

  private settle(width: number, end: number): void {
    this.settled = width
    this.start = end
    this.textRun = null
    this.widget = null
  }

  private boxThrough(box: InlineLayoutBox, end: number): number {
    if (box.measuredWidth !== undefined) {
      // The widget was measured on the part mounted in this display row.
      const measuredStart = Math.max(0, box.start)
      const measuredEnd = Math.min(this.text.length, box.end)
      if (this.start === measuredStart) {
        const fraction = (end - measuredStart) / (measuredEnd - measuredStart)
        return this.settled + box.measuredWidth * fraction
      }
    }
    const { glyphs, leftExtraPx, rightExtraPx } = box.metrics
    const opening = this.start === box.start ? leftExtraPx : 0
    const closing = end === box.end ? rightExtraPx : 0
    const width = box.widget
      ? this.settled + opening + this.widgetThrough(box, end)
      : this.textThrough(end, glyphs, opening)
    return width + closing
  }

  private widgetThrough(box: InlineLayoutBox, end: number): number {
    if (!this.widget) {
      this.widget = new InlineLayoutScan(this.text, box.metrics.glyphs, this.tabSize, box.styles)
      this.widget.reset(this.start)
    }
    return this.widget.widthThrough(end)
  }

  private textThrough(end: number, face: GlyphAdvances, opening = 0): number {
    if (end <= this.start) return this.settled + opening
    if (face === this.base && this.uniformBaseAdvance !== undefined) {
      return this.settled + opening + (end - this.start) * this.uniformBaseAdvance
    }
    const measure = face !== this.base || this.measureBase ? face.measure : undefined
    this.textRun ??= new InlineTextRun(
      this.text,
      this.start,
      this.settled + opening,
      face,
      measure,
      this.tabSize * this.base.advance(32),
      this.base.minimumTabAdvance ?? 0,
    )
    return this.textRun.widthThrough(end)
  }
}

class InlineTextRun {
  private tailStart: number
  private visited: number
  private visual: number

  constructor(
    private readonly text: TextContent,
    start: number,
    visual: number,
    private readonly face: GlyphAdvances,
    private readonly measure: GlyphAdvances['measure'],
    private readonly tabStop: number,
    private readonly minimumTabAdvance: number,
  ) {
    this.tailStart = start
    this.visited = start
    this.visual = visual
  }

  widthThrough(end: number): number {
    const measure = this.measure
    if (!measure) return this.additiveWidthThrough(end)
    const fresh = this.text.slice(this.visited, end)
    for (let tab = fresh.indexOf('\t'); tab >= 0; tab = fresh.indexOf('\t', tab + 1)) {
      const offset = this.visited + tab
      if (offset > this.tailStart) this.visual += measure(this.text.slice(this.tailStart, offset))
      this.advanceTab()
      this.tailStart = offset + 1
    }
    this.visited = end
    if (end === this.tailStart) return this.visual
    return this.visual + measure(this.text.slice(this.tailStart, end))
  }

  private additiveWidthThrough(end: number): number {
    for (const character of this.text.slice(this.visited, end)) {
      const point = character.codePointAt(0)!
      if (point === 9) this.advanceTab()
      else if (!isCombiningMark(point) && !isVariationSelector(point) && point !== 0x200d) {
        this.visual += this.face.advance(point)
      }
    }
    this.visited = end
    return this.visual
  }

  private advanceTab(): void {
    this.visual += tabAdvance(this.visual, Math.max(1, this.tabStop), this.minimumTabAdvance)
  }
}

export function firstLayoutBoxAfter(boxes: readonly InlineLayoutBox[], offset: number): number {
  let low = 0
  let high = boxes.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (boxes[middle]!.end <= offset) low = middle + 1
    else high = middle
  }
  return low
}
