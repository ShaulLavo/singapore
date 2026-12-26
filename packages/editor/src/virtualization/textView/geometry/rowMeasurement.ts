import {
  createNativeCarets,
  PROPORTIONAL_INTACT_NODE_CEILING,
  type NativeCarets,
} from '../../nativeCarets'
import { isSimpleRowText } from '@singapore-editor/core/internals'
import { recordEditorPerformanceDiagnostic } from '@singapore-editor/core'

import type {
  ReadonlyMountedVirtualizedTextRow,
  VirtualizedTextChunk,
  VirtualizedTextChunkPart,
  VirtualizedTextChunkTextPart,
} from '../../virtualizedTextViewTypes'
import type { GlyphAdvances } from '../../projection/glyphAdvances'
import { renderedPartNode } from './chunkDom'
import { VirtualizedTextRenderMode } from '../../virtualizedTextViewTypes'

/**
 * Sampled once and carried through every advance a row is read for. `scale` is itself a layout
 * read, and two readings of it taken at different points would put the boundaries either side of
 * them in different spaces.
 */
export type RowMeasurementContext = {
  readonly trimSpaces?: boolean
  readonly row: ReadonlyMountedVirtualizedTextRow
  readonly scale: number
}

/**
 * One Range reused for every segment instead of one allocated per grapheme, since a measured row
 * asks for as many rects as it has graphemes and the Range is scratch in all of them. It is parked
 * on a detached node between reads so it stops holding the row it last measured, which the row pool
 * is free to recycle underneath it.
 */
type MeasurementScratch = {
  readonly document: Document
  readonly range: Range
  readonly parking: Text
}

let rowRectMeasurementDepth = 0

let measuredRowRects: Map<HTMLElement, DOMRect> | null = null

/** `rowClientRectScale`, kept as long as the rect it divides: its `offsetWidth` is a layout read too. */
let measuredRowScales: Map<HTMLElement, number> | null = null

let measurementScratch: MeasurementScratch | null = null

type NativeRowCache = {
  readonly carets: NativeCarets
  readonly glyphs: GlyphAdvances | null
  readonly tabSize: number
  readonly styles: string
  readonly text: string
  readonly node: Text
  readonly tokenDomRevision: number
}

const nativeRows = new WeakMap<ReadonlyMountedVirtualizedTextRow, NativeRowCache>()

export function releaseNativeRowGeometry(row: ReadonlyMountedVirtualizedTextRow): void {
  nativeRows.delete(row)
}

export function nativeRowCarets(
  view: {
    readonly glyphs: GlyphAdvances | null
    readonly tabSize: number
    readonly monospace: boolean
  },
  row: ReadonlyMountedVirtualizedTextRow,
): NativeCarets | null {
  if (view.monospace || row.inlineMapping || row.text.length >= PROPORTIONAL_INTACT_NODE_CEILING)
    return null
  if (!isSimpleRowText(row) || row.textRenderMode !== VirtualizedTextRenderMode.simple) return null
  const chunk = row.chunks[0]
  if (!chunk || chunk.localStart !== 0 || row.chunks.at(-1)?.localEnd !== row.text.length)
    return null
  const rowText = typeof row.text === 'string' ? row.text : null
  if (rowText === null) return null
  const styles = `${row.inlineKindsClassName}:${row.rowDecorationKey}`
  const cached = nativeRows.get(row)
  if (
    cached?.glyphs === view.glyphs &&
    cached.tabSize === view.tabSize &&
    cached.styles === styles &&
    cached.text === rowText &&
    cached.node === row.textNode &&
    cached.tokenDomRevision === row.tokenDomRevision
  )
    return cached.carets
  const textParts =
    row.hasTokenSpans || chunk.parts.length > 1 ? allTextPartsOrNull(chunk.parts) : null
  if (row.hasTokenSpans && !textParts) return null
  const carets = createNativeCarets(row.element, textParts ?? row.textNode, () =>
    rowClientRectScale(row),
  )
  nativeRows.set(row, {
    carets,
    glyphs: view.glyphs,
    tabSize: view.tabSize,
    styles,
    text: rowText,
    node: row.textNode,
    tokenDomRevision: row.tokenDomRevision,
  })
  recordEditorPerformanceDiagnostic('view.nativeShaping', () => ({
    length: row.text.length,
    ceiling: PROPORTIONAL_INTACT_NODE_CEILING,
    path: 'mounted-intact',
  }))
  return carets
}

function allTextPartsOrNull(
  parts: readonly VirtualizedTextChunkPart[],
): readonly VirtualizedTextChunkTextPart[] | null {
  for (const part of parts) {
    if (part.kind !== 'text') return null
  }
  return parts as readonly VirtualizedTextChunkTextPart[]
}

export function measuredTextSegmentRect(
  measurement: RowMeasurementContext,
  node: Text,
  start: number,
  length: number,
): { readonly left: number; readonly width: number } | null {
  if (length <= 0) return null

  const scratch = measurementScratchFor(node.ownerDocument)
  scratch.range.setStart(node, start)
  scratch.range.setEnd(node, start + length)
  const measured = measuredRangeRect(measurement, scratch.range)
  scratch.range.selectNodeContents(scratch.parking)
  return measured
}

export function measuredRowContentsRect(
  measurement: RowMeasurementContext,
): { readonly left: number; readonly width: number } | null {
  let left = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  for (const chunk of measurement.row.chunks) {
    const measured = measuredChunkContentsRect(measurement, chunk)
    if (!measured) continue

    left = Math.min(left, measured.left)
    right = Math.max(right, measured.left + measured.width)
  }
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null

  return { left, width: Math.max(0, right - left) }
}

/**
 * One union rect per text chunk. Selecting the row element itself would also select its absolute
 * selection/hidden-character layers and trailing fold placeholder, making paint state part of the
 * source text's extent.
 */
function measuredChunkContentsRect(
  measurement: RowMeasurementContext,
  chunk: VirtualizedTextChunk,
): { readonly left: number; readonly width: number } | null {
  const first = chunk.parts[0]
  let lastIndex = chunk.parts.length - 1
  if (measurement.trimSpaces) {
    while (lastIndex >= 0) {
      const part = chunk.parts[lastIndex]!
      if (part.kind !== 'text' || part.node.data.replace(/[ \t]+$/, '').length > 0) break
      lastIndex -= 1
    }
  }
  const last = chunk.parts[lastIndex]
  if (!first || !last) return null

  const scratch = measurementScratchFor(measurement.row.element.ownerDocument)
  scratch.range.setStartBefore(renderedPartNode(first))
  if (measurement.trimSpaces && last.kind === 'text') {
    scratch.range.setEnd(last.node, last.node.data.replace(/[ \t]+$/, '').length)
  } else {
    scratch.range.setEndAfter(renderedPartNode(last))
  }
  const rect = scratch.range.getBoundingClientRect()
  scratch.range.selectNodeContents(scratch.parking)
  if (rect.width <= 0) return null

  return rowLocalRect(measurement, rect)
}

export function measurementScratchFor(document: Document): MeasurementScratch {
  const current = measurementScratch
  if (current?.document === document) return current

  const scratch = {
    document,
    range: document.createRange(),
    parking: document.createTextNode(''),
  }
  measurementScratch = scratch
  return scratch
}

function measuredRangeRect(
  measurement: RowMeasurementContext,
  range: Range,
): { readonly left: number; readonly width: number } | null {
  const rect = firstRangeRect(range)
  if (!rect || rect.width <= 0) return null

  return rowLocalRect(measurement, rect)
}

export function measuredElementRect(
  measurement: RowMeasurementContext,
  element: HTMLElement,
): { readonly left: number; readonly width: number } | null {
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0) return null

  return rowLocalRect(measurement, rect)
}

export function rowLocalRect(
  measurement: RowMeasurementContext,
  rect: DOMRect,
): { readonly left: number; readonly width: number } {
  const left = rect.left - measuredRowRect(measurement.row).left
  return { left: left / measurement.scale, width: rect.width / measurement.scale }
}

/**
 * Client rects arrive in the host's own space, so a row rendered under a CSS transform reports
 * advances the transform has already scaled — while the caret translations and selection rects they
 * feed are written back in the row's untransformed space. `offsetWidth` is the same box before the
 * transform, so the two together recover the factor and take measurements back to where they are
 * consumed.
 *
 * `offsetWidth` is rounded to whole pixels though, so a ratio small enough to be explained by that
 * rounding is noise, not a transform: dividing by it would bend every measured x on a host that has
 * no transform at all.
 */
export function rowClientRectScale(row: ReadonlyMountedVirtualizedTextRow): number {
  const cached = measuredRowScales?.get(row.element)
  if (cached !== undefined) return cached

  const scale = readRowClientRectScale(row)
  measuredRowScales?.set(row.element, scale)
  return scale
}

function readRowClientRectScale(row: ReadonlyMountedVirtualizedTextRow): number {
  const layoutWidth = row.element.offsetWidth
  return normalizedRowClientRectScale(measuredRowRect(row).width, layoutWidth)
}

export function normalizedRowClientRectScale(clientWidth: number, layoutWidth: number): number {
  if (layoutWidth <= 0) return 1

  const scale = clientWidth / layoutWidth
  if (!Number.isFinite(scale) || scale <= 0) return 1
  if (Math.abs(scale - 1) * layoutWidth <= 1) return 1
  return scale
}

/**
 * A measured row asks for its own rect once per grapheme and once per control
 * glyph, because that rect is the origin every part of the row is measured
 * against — the same layout read, repeated for the length of the row. Between
 * `beginRowRectMeasurements` and `endRowRectMeasurements` it is read once per
 * row instead, on the caller's promise that it reports anything moving a row —
 * a write to row DOM, a scroll — through `invalidateRowRectMeasurements`.
 * Outside that window nothing is remembered, so a caller that cannot make the
 * promise simply does not open one.
 */
export function beginRowRectMeasurements(): void {
  rowRectMeasurementDepth += 1
  measuredRowRects ??= new Map()
  measuredRowScales ??= new Map()
}

export function invalidateRowRectMeasurements(): void {
  measuredRowRects?.clear()
  measuredRowScales?.clear()
}

export function endRowRectMeasurements(): void {
  rowRectMeasurementDepth = Math.max(0, rowRectMeasurementDepth - 1)
  if (rowRectMeasurementDepth > 0) return

  measuredRowRects = null
  measuredRowScales = null
}

function measuredRowRect(row: ReadonlyMountedVirtualizedTextRow): DOMRect {
  const cached = measuredRowRects?.get(row.element)
  if (cached) return cached

  const rect = row.element.getBoundingClientRect()
  measuredRowRects?.set(row.element, rect)
  return rect
}

function firstRangeRect(range: Range): DOMRect | null {
  const rects = range.getClientRects()
  const first = rects.item(0)
  if (first) return first

  const rect = range.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  return rect
}
