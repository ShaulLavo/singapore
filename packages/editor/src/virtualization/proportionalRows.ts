import { tabAdvance } from './projection/tabAdvance'
import type { TextContent } from '@singapore-editor/core'
import type { GlyphAdvances } from './projection/glyphAdvances'
import { TransformBias } from '@singapore-editor/core'

/**
 * Pixel positions along one long row in a proportional face, for the parts of the view that place a
 * window of the row: the spacer standing in for the text left of it, and the columns a scroll offset
 * reaches. Prefix sums are kept every `BLOCK` code units, so a query past the first costs one block.
 */

const BLOCK = 512

type ColumnMeasurement = (from: number, to: number, origin: number) => number

/** A long row's immutable advances, cached at chunk boundaries. */
export class RowPixelPrefixes {
  private readonly widths: number[] = [0]
  private readonly columns: number[] | undefined

  constructor(
    private readonly length: number,
    private readonly measure: ColumnMeasurement,
    private readonly blockSize = BLOCK,
    private readonly finishBlock?: (column: number) => number,
  ) {
    if (finishBlock) this.columns = [0]
  }

  before(column: number): number {
    const end = Math.max(0, Math.min(column, this.length))
    if (end === this.length && this.lastColumn === this.length) return this.widths.at(-1)!
    this.extendThrough(this.columns ? end : Math.floor(end / this.blockSize) * this.blockSize)
    const block = this.columns
      ? lastAtOrBefore(this.columns, end)
      : Math.min(Math.floor(end / this.blockSize), this.widths.length - 1)
    const start = this.checkpoint(block)
    const width = this.widths[block]!
    return end === start ? width : this.measure(start, end, width)
  }

  columnAt(pixels: number, bias: Exclude<TransformBias, 'nearest'>): number {
    if (pixels <= 0) return 0
    while (this.lastColumn < this.length && this.widths.at(-1)! <= pixels) this.append()
    const block = lastAtOrBefore(this.widths, pixels)
    const start = this.checkpoint(block)
    const origin = this.widths[block]!
    let low = start
    let high = this.checkpoint(block + 1)
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (this.measure(start, middle, origin) <= pixels) low = middle
      else high = middle - 1
    }
    if (
      bias === TransformBias.after &&
      low < this.length &&
      this.measure(start, low, origin) < pixels
    ) {
      return low + 1
    }
    return low
  }

  private get lastColumn(): number {
    return this.checkpoint(this.widths.length - 1)
  }

  private checkpoint(block: number): number {
    return this.columns
      ? (this.columns[block] ?? this.length)
      : Math.min(this.length, block * this.blockSize)
  }

  private extendThrough(column: number): void {
    while (this.lastColumn < column) this.append()
  }

  private append(): void {
    const from = this.lastColumn
    const next = Math.min(this.length, from + this.blockSize)
    const to = this.finishBlock?.(next) ?? next
    this.widths.push(this.measure(from, to, this.widths.at(-1)!))
    this.columns?.push(to)
  }
}

function lastAtOrBefore(values: readonly number[], target: number): number {
  let low = 0
  let high = values.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (values[middle]! <= target) low = middle
    else high = middle - 1
  }
  return low
}

const prefixesByText = new WeakMap<
  object,
  {
    readonly glyphs: GlyphAdvances
    readonly tabSize: number
    readonly prefixes: RowPixelPrefixes
  }
>()

/** Pixels the row's text takes up to `column`. */
export function pixelsBeforeColumn(
  text: TextContent,
  column: number,
  glyphs: GlyphAdvances,
  tabSize: number,
): number {
  return rowPrefixes(text, glyphs, tabSize).before(column)
}

/** The code unit at `pixels` along the row, rounded down (`'before'`) or up (`'after'`). */
export function columnAtPixels(
  text: TextContent,
  pixels: number,
  glyphs: GlyphAdvances,
  tabSize: number,
  bias: Exclude<TransformBias, 'nearest'>,
): number {
  return rowPrefixes(text, glyphs, tabSize).columnAt(pixels, bias)
}

function rowPrefixes(text: TextContent, glyphs: GlyphAdvances, tabSize: number): RowPixelPrefixes {
  const cached = typeof text === 'string' ? undefined : prefixesByText.get(text)
  if (cached?.glyphs === glyphs && cached.tabSize === tabSize) return cached.prefixes
  const prefixes = new RowPixelPrefixes(text.length, (from, to, origin) =>
    advanceAcross(text, from, to, origin, glyphs, tabSize),
  )
  if (typeof text !== 'string') prefixesByText.set(text, { glyphs, tabSize, prefixes })
  return prefixes
}

function advanceAcross(
  text: TextContent,
  start: number,
  end: number,
  visual: number,
  glyphs: GlyphAdvances,
  tabSize: number,
): number {
  const slice = text.slice(start, end)
  if (glyphs.measure) {
    let total = visual
    let runStart = 0
    for (let index = 0; index < slice.length; index += 1) {
      if (slice.charCodeAt(index) !== 9) continue
      total += glyphs.measure(slice.slice(runStart, index))
      const stop = tabSize * glyphs.advance(32)
      total += tabAdvance(total, stop, glyphs.minimumTabAdvance ?? 0)
      runStart = index + 1
    }
    return total + glyphs.measure(slice.slice(runStart))
  }
  let total = visual
  for (let index = 0; index < slice.length; index += 1) {
    total += unitAdvance(slice, index, total, glyphs, tabSize)
  }
  return total
}

/** A tab reaches the next stop, `tabSize` spaces apart; a pair's advance rides on its high half. */
function unitAdvance(
  slice: string,
  index: number,
  visual: number,
  glyphs: GlyphAdvances,
  tabSize: number,
): number {
  const code = slice.charCodeAt(index)
  if (code === 9) {
    const stop = tabSize * glyphs.advance(32)
    return stop - (visual % stop)
  }
  if (code >= 0xdc00 && code <= 0xdfff && index > 0) {
    const previous = slice.charCodeAt(index - 1)
    if (previous >= 0xd800 && previous <= 0xdbff) return 0
  }
  return glyphs.advance(slice.codePointAt(index) ?? code)
}
