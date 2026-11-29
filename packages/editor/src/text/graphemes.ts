import type { TextContent } from './textContent'

/**
 * Grapheme clusters — what a reader calls "one character" — for the three places that have to agree
 * on where one ends: how wide a row measures, where a caret may stop, and how much a backwards
 * delete takes.
 *
 * A caret parked between a base character and its combining mark, or between two members of a ZWJ
 * emoji sequence, sits inside a glyph the row already measured as a single cell: it paints
 * mid-glyph and a selection from there is half a character wide. Sharing one boundary definition is
 * what stops measurement and motion from drifting apart again.
 */

export type TextSegment = {
  readonly index: number
  readonly segment: string
}

type GraphemeSegmenter = {
  segment(input: string): Iterable<TextSegment>
}

export type GraphemeText = Pick<TextContent, 'length' | 'slice' | 'charCodeAt'>

type IntlWithSegmenter = typeof Intl & {
  Segmenter?: new (
    locale?: string,
    options?: { readonly granularity?: 'grapheme' },
  ) => GraphemeSegmenter
}

const ZERO_WIDTH_JOINER = 0x200d
const ENCLOSING_KEYCAP = 0x20e3
const SKIN_TONE_FIRST = 0x1f3fb
const SKIN_TONE_LAST = 0x1f3ff
// These prefixes supply the three kinds of history that can change a break
// inside a window under UAX #29: RI parity, emoji ZWJ, and Indic conjuncts.
const GRAPHEME_CONTEXTS = ['\u{1f1e6}', '\u{1f469}', '\u0915\u094d'] as const

const BOUNDARY_WINDOW = 8
export const MAX_BOUNDARY_WINDOW = 4096

// Created on first use: constructing a grapheme segmenter loads ICU break data, about 10 ms of
// startup in Chromium, and plain ASCII text never needs one.
let graphemeSegmenter: GraphemeSegmenter | null | undefined

function segmenter(): GraphemeSegmenter | null {
  if (graphemeSegmenter === undefined) graphemeSegmenter = createGraphemeSegmenter()
  return graphemeSegmenter
}

export function segmentGraphemes(text: string): readonly TextSegment[] {
  const segments = segmenter()
  if (segments) return Array.from(segments.segment(text))
  return fallbackTextSegments(text)
}

export function previousGraphemeBoundary(text: GraphemeText, offset: number): number {
  if (offset <= 0) return 0
  if (isSoloBefore(text, offset)) return offset - 1

  const { start, prefix } = segmentationPrefixAt(text, offset)
  return start + lastSegmentIndex(prefix)
}

/** Reuses proven boundaries while a word scan steps backward through the same source. */
export function previousGraphemeStepper(text: GraphemeText): (offset: number) => number {
  let previous = 0
  let remaining: number[] = []
  return (offset) => {
    if (offset <= 0) return 0
    if (offset === previous && remaining.length > 0) {
      previous = remaining.pop()!
      return previous
    }
    if (isSoloBefore(text, offset)) return offset - 1

    const { start, prefix } = segmentationPrefixAt(text, offset)
    remaining = segmentGraphemes(prefix).map(({ index }) => start + index)
    previous = remaining.pop() ?? start
    return previous
  }
}

/** A consecutive forward scan can start at the boundary returned by its last step. */
export function nextGraphemeBoundary(
  text: GraphemeText,
  offset: number,
  knownBoundary = false,
): number {
  if (offset >= text.length) return text.length
  if (isSoloAt(text, offset)) return offset + 1

  const start = knownBoundary ? offset : offset - readSegmentationPrefix(text, offset).length
  for (let window = BOUNDARY_WINDOW; ; window *= 2) {
    const end = alignSegmentationEnd(text, Math.min(text.length, offset + window))
    const boundary = start + firstSegmentEndAfter(text.slice(start, end), offset - start)
    if (boundary < end || end === text.length) return boundary
  }
}

function segmentationPrefixAt(text: GraphemeText, offset: number) {
  const end = alignSegmentationEnd(text, offset)
  const prefix = readSegmentationPrefix(text, end)
  return { start: end - prefix.length, prefix }
}

function readSegmentationPrefix(text: Pick<GraphemeText, 'slice'>, end: number): string {
  for (let window = BOUNDARY_WINDOW; ; window *= 2) {
    const start = Math.max(0, end - window)
    let prefix = text.slice(start, end)
    if (start === 0) return prefix
    const first = prefix.charCodeAt(0)
    if (first >= 0xdc00 && first <= 0xdfff) {
      const previous = text.slice(start - 1, start).charCodeAt(0)
      if (previous >= 0xd800 && previous <= 0xdbff) prefix = text.slice(start - 1, end)
    }
    const restart = segmentationRestart(prefix)
    if (restart > 0) return prefix.slice(restart)
  }
}

function segmentationRestart(text: string): number {
  const right = previousCodePointBoundary(text, text.length)
  if (right <= 0) return 0
  const left = text.charCodeAt(previousCodePointBoundary(text, right))
  if (left === 0x0a || (isSoloCodeUnit(left) && isSoloCodeUnit(text.charCodeAt(right))))
    return right

  const flagRestart = regionalIndicatorRestart(text)
  if (flagRestart !== undefined) return flagRestart

  const candidates = segmentStarts(text, '')
  for (const context of GRAPHEME_CONTEXTS) {
    if (candidates.size === 0) return 0
    const boundaries = segmentStarts(text, context)
    for (const offset of candidates) {
      if (!boundaries.has(offset)) candidates.delete(offset)
    }
  }
  return candidates.values().next().value ?? 0
}

function regionalIndicatorRestart(text: string): number | undefined {
  let start = text.length
  while (start >= 2) {
    const codePoint = text.codePointAt(start - 2) ?? 0
    if (codePoint < 0x1f1e6 || codePoint > 0x1f1ff) break
    start -= 2
  }
  if (start === 0) return 0
  return text.length - start > 4 ? start + 4 : undefined
}

function segmentStarts(text: string, context: string): Set<number> {
  const input = context + text
  const segments = segmenter()?.segment(input) ?? fallbackTextSegments(input)
  const starts = new Set<number>()
  for (const { index } of segments) {
    if (index > context.length) starts.add(index - context.length)
  }
  return starts
}

function alignSegmentationEnd(text: GraphemeText, end: number): number {
  if (end >= text.length) return text.length
  const before = text.charCodeAt(end - 1)
  if (before < 0xd800 || before > 0xdbff) return end
  const after = text.charCodeAt(end)
  return after >= 0xdc00 && after <= 0xdfff ? end + 1 : end
}

/**
 * Where a backwards delete stops, which is deliberately not where the caret would.
 *
 * Motion treats a cluster as indivisible because that is what the reader sees, but a delete that
 * did the same would make an eight-person family emoji unbuildable — one mistyped member and the
 * whole thing has to be retyped. So a joined sequence gives up its last component per press, while
 * a trailing skin tone or keycap goes with the base it decorates because it is nothing on its own.
 * Everything else, a combining accent included, steps back a single code point.
 */
export function previousDeleteBoundary(text: Pick<GraphemeText, 'slice'>, offset: number): number {
  if (offset <= 0) return 0

  const prefix = readSegmentationPrefix(text, offset)
  const end = prefix.length
  const start = offset - end
  if (isSoloBefore(prefix, end)) return offset - 1
  const clusterStart = lastSegmentIndex(prefix)
  const joiner = lastJoinerIndex(prefix, clusterStart, end)
  if (joiner !== null) return start + joiner
  if (endsWithDependentModifier(prefix, clusterStart, end)) return start + clusterStart

  return start + previousCodePointBoundary(prefix, end)
}

export function codePointLength(text: TextContent, index: number): number {
  const codePoint = text.codePointAt(index) ?? 0
  return codePoint > 0xffff ? 2 : 1
}

export function isCombiningMark(codePoint: number): boolean {
  if (codePoint >= 0x0300 && codePoint <= 0x036f) return true
  if (codePoint >= 0x1ab0 && codePoint <= 0x1aff) return true
  if (codePoint >= 0x1dc0 && codePoint <= 0x1dff) return true
  if (codePoint >= 0x20d0 && codePoint <= 0x20ff) return true
  return codePoint >= 0xfe20 && codePoint <= 0xfe2f
}

export function isVariationSelector(codePoint: number): boolean {
  if (codePoint >= 0xfe00 && codePoint <= 0xfe0f) return true
  return codePoint >= 0xe0100 && codePoint <= 0xe01ef
}

/**
 * Two adjacent units from this set always have a boundary between them. CR and LF are omitted
 * because they can form a single cluster together.
 */
function isSoloCodeUnit(code: number): boolean {
  if (code === 0x09) return true
  return code >= 0x20 && code < 0x0300
}

/**
 * Both neighbours are checked, not just the one being stepped over: a joining character that
 * precedes a plain one pulls it into its own cluster, and only the character before reveals that.
 */
export function isSoloBefore(text: Pick<GraphemeText, 'charCodeAt'>, offset: number): boolean {
  if (!isSoloCodeUnit(text.charCodeAt(offset - 1))) return false
  return offset < 2 || isSoloCodeUnit(text.charCodeAt(offset - 2))
}

function isSoloAt(text: GraphemeText, offset: number): boolean {
  if (!isSoloCodeUnit(text.charCodeAt(offset))) return false
  return offset + 1 >= text.length || isSoloCodeUnit(text.charCodeAt(offset + 1))
}

function previousCodePointBoundary(text: TextContent, offset: number): number {
  const previous = offset - 1
  if (previous <= 0) return Math.max(0, previous)

  const code = text.charCodeAt(previous)
  if (code < 0xdc00 || code > 0xdfff) return previous

  const before = text.charCodeAt(previous - 1)
  return before >= 0xd800 && before <= 0xdbff ? previous - 1 : previous
}

function lastJoinerIndex(text: TextContent, start: number, end: number): number | null {
  for (let index = end - 1; index >= start; index -= 1) {
    if (text.charCodeAt(index) === ZERO_WIDTH_JOINER) return index
  }

  return null
}

function endsWithDependentModifier(text: TextContent, start: number, end: number): boolean {
  const last = previousCodePointBoundary(text, end)
  if (last < start) return false

  const codePoint = text.codePointAt(last) ?? 0
  if (codePoint === ENCLOSING_KEYCAP) return true
  if (isVariationSelector(codePoint)) return true
  return codePoint >= SKIN_TONE_FIRST && codePoint <= SKIN_TONE_LAST
}

/**
 * Segments are walked rather than collected: a boundary search wants one index out of the window,
 * and caret motion repeats at the key-repeat rate.
 */
function lastSegmentIndex(text: string): number {
  const segments = segmenter()
  if (!segments) return lastFallbackSegmentIndex(text)

  let index = 0
  for (const segment of segments.segment(text)) index = segment.index
  return index
}

function firstSegmentEndAfter(text: string, offset: number): number {
  const segments = segmenter()
  if (!segments) {
    let end = 0
    while (end <= offset && end < text.length) end = fallbackSegmentEnd(text, end)
    return end
  }

  for (const { index, segment } of segments.segment(text)) {
    const end = index + segment.length
    if (end > offset) return end
  }
  return text.length
}

function lastFallbackSegmentIndex(text: string): number {
  let index = 0
  let next = 0
  while (next < text.length) {
    index = next
    next = fallbackSegmentEnd(text, next)
  }

  return index
}

function createGraphemeSegmenter(): GraphemeSegmenter | null {
  const Segmenter = (Intl as IntlWithSegmenter).Segmenter
  if (!Segmenter) return null
  return new Segmenter(undefined, { granularity: 'grapheme' })
}

function fallbackTextSegments(text: string): TextSegment[] {
  const segments: TextSegment[] = []
  let index = 0
  while (index < text.length) {
    const start = index
    index = fallbackSegmentEnd(text, index)
    segments.push({ index: start, segment: text.slice(start, index) })
  }

  return segments
}

function fallbackSegmentEnd(text: string, index: number): number {
  return consumeCombiningSuffix(text, index + codePointLength(text, index))
}

function consumeCombiningSuffix(text: string, index: number): number {
  let next = index
  while (next < text.length) {
    const codePoint = text.codePointAt(next) ?? 0
    if (!isCombiningMark(codePoint) && !isVariationSelector(codePoint)) break
    next += codePointLength(text, next)
  }

  return next
}
