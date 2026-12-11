import { PROPORTIONAL_INTACT_NODE_CEILING } from './nativeCarets'
import {
  type TextContent,
  SelectionAffinity,
  bufferColumnToVisualColumn,
  visualColumnToBufferColumn,
  codePointLength,
  isCombiningMark,
  isVariationSelector,
  nextGraphemeBoundary,
  previousGraphemeBoundary,
  recordEditorPerformanceDiagnostic,
} from '@singapore-editor/core'
import { isSimpleRowText, RTL_BIDI_CHARACTER } from '@singapore-editor/core/internals'

import { clamp } from '../style-utils'

import { rowLocalIndexForOffset, rowOffsetForLocalIndex } from './virtualizedTextViewInlineMapping'
import type { VirtualizedBidiRun, VirtualizedTextChunk } from './virtualizedTextViewTypes'
import type {
  ReadonlyMountedVirtualizedTextRow,
  ReadonlyVirtualizedView,
  RowsDomainView,
} from './virtualizedTextViewInternals'
import { bidiVisualRunIndexAt } from './virtualizedTextViewBidi'
import { pixelsBeforeColumn } from './proportionalRows'
import {
  BIDI_BOUNDARY_EPSILON,
  boundaryPositionXsAtIndex,
  boundaryX,
  buildMeasuredRowGeometry,
  engineSupportsDualCollapsedBidiPositions,
  inlineWidgetWidthRevision,
  isBidiControlAtLocalIndex,
  isBidiControlCodePoint,
  type MeasuredRowPlan,
  measuredUnitDirection,
  type MeasuredUnitDirection,
  mountedBoundaryCapacity,
  resolveUnit,
  type RowGeometry,
  rowMightContainRTL,
} from './textView/geometry/measuredRowPlan'
import {
  measuredRowContentsRect,
  measuredTextSegmentRect,
  nativeRowCarets,
  normalizedRowClientRectScale,
  rowClientRectScale,
  rowLocalRect,
  type RowMeasurementContext,
} from './textView/geometry/rowMeasurement'
import { estimatedRowContentWidth } from './textView/geometry/displayCellEstimates'
import { createDomRangeForChunkRange } from './textView/geometry/chunkDom'
import { VirtualizedTextRenderMode } from './virtualizedTextViewTypes'
import { HorizontalDirection } from '../text/horizontalDirection'
export {
  type RenderedChunkParts,
  type InlineWidgetPlacement,
  createTextChunkParts,
  createRenderedChunkParts,
  createDomRangeForChunkLocalRange,
  createDomRangeForChunkRange,
  createStaticRangeForChunkRange,
  domBoundaryForOffset,
  domBoundaryForRowLocalOffset,
  localOffsetFromDomBoundary,
  offsetFromDomBoundary,
} from './textView/geometry/chunkDom'
export {
  setInlineWidgetMeasuredWidth,
  rowMightContainRTL,
} from './textView/geometry/measuredRowPlan'
export {
  releaseNativeRowGeometry,
  beginRowRectMeasurements,
  invalidateRowRectMeasurements,
  endRowRectMeasurements,
} from './textView/geometry/rowMeasurement'
export {
  estimatedDisplayCellForColumn,
  estimatedColumnToBufferColumn,
} from './textView/geometry/displayCellEstimates'

/**
 * How many columns of pure arithmetic are allowed between two measured anchors on a calculated row.
 * `characterWidth` is an average taken over a probe string, so it sits a fraction of a pixel away
 * from any real advance, and multiplying it by a column index carries that error along with it —
 * unbounded in the line's length, which is why a caret drifts further from its glyph the further
 * right it goes. Re-reading a real advance every so often caps the error at whatever accumulates
 * over this many columns, for one layout read per anchor.
 */
const KEY_COLUMN_DISTANCE = 300

const COLUMN_EPSILON = 1e-9

const RANGE_RECT_MERGE_EPSILON = 0.9

type BoundaryBuffer = {
  offsets: Float64Array
  xs: Float64Array
  length: number
}

type RowGeometryCache = {
  readonly key: string
  readonly geometry: RowGeometry
}

type MutableRowGeometryCache = ReadonlyMountedVirtualizedTextRow & {
  geometryCache: RowGeometryCache | null
}

type HomogeneousRtlTextCache = {
  readonly textRevision: number
  readonly chunkKey: string
  readonly startOffset: number
  readonly textLength: number
  readonly classification: RtlTextClassification
}

type RtlTextClassification = 'controls-only' | 'homogeneous' | 'other'

type RowContentWidthCache = {
  readonly key: string
  readonly width: number
  readonly extent: RowTextExtent
}

export type RowTextExtent = {
  readonly left: number
  readonly right: number
}

type GeometryRangeSegment = {
  readonly left: number
  readonly width: number
}

type BidiRunBoundary = {
  readonly geometryIndex: number
  readonly offset: number
  readonly positions: readonly number[]
}

type BidiRunProbe = {
  readonly boundaries: readonly BidiRunBoundary[]
  readonly singleXs: Float64Array
}

type PositionedBidiRun = {
  readonly run: VirtualizedBidiRun
  readonly left: number
  readonly right: number
}

type PositionedMeasuredUnit = {
  readonly direction: MeasuredUnitDirection | null
  readonly left: number
  readonly start: number
  readonly end: number
}

type BidiRunEdges = {
  readonly start: number
  readonly end: number
}

export type VisualCaretTarget = {
  readonly offset: number
  readonly affinity: SelectionAffinity
}

export type VisualRowCaretMove = VisualCaretTarget | { readonly kind: 'row-edge' }

const measuredRowWidths = new WeakMap<HTMLElement, RowContentWidthCache>()

const measuredScrollWidths = new WeakMap<HTMLElement, Pick<RowContentWidthCache, 'key' | 'width'>>()

const bidiMeasurementRefusals = new WeakMap<
  HTMLElement,
  { readonly key: string; readonly refused: boolean }
>()

const homogeneousRtlTextCaches = new WeakMap<
  ReadonlyMountedVirtualizedTextRow,
  HomogeneousRtlTextCache
>()

let rowGeometrySweepCount = 0

let rtlTextClassificationScanCount = 0

/** Why a row's geometry is built the way it is; every value but `calculated` measures the DOM. */
type RowGeometryPath =
  | 'row-decoration'
  | 'calculated'
  | 'inline-mapping'
  | 'non-simple-text'
  | 'proportional-font'
  | 'tab'

export function clearRowGeometryCache(row: ReadonlyMountedVirtualizedTextRow): void {
  ;(row as MutableRowGeometryCache).geometryCache = null
}

export function clearRowGeometryCaches(view: RowsDomainView): void {
  for (const row of view.rows.rowElements.values()) clearRowGeometryCache(row)
  for (const row of view.rows.rowPool) clearRowGeometryCache(row)
}

export function offsetToX(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
): number {
  const native = nativeRowCarets(view.viewport, row)
  if (native) return native.position(clamp(offset - row.startOffset, 0, row.text.length))
  const geometry = ensureRowGeometry(view, row)
  const clamped = clamp(offset, row.startOffset, row.endOffset)
  return xForOffset(geometry, clamped)
}

export function xToOffset(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  x: number,
  scale?: number,
): number {
  const native = nativeRowCarets(view.viewport, row)
  if (native) {
    const before = native.columnAt(x, 'before')
    const after = Math.min(row.text.length, before + 1)
    const column = x - native.position(before) < native.position(after) - x ? before : after
    return row.startOffset + column
  }
  if (rowUsesCalculatedGeometry(view, row)) return calculatedXToOffset(view, row, x, scale)

  const geometry = ensureRowGeometry(view, row)
  return offsetForX(view, geometry, Math.max(0, x))
}

/** Intact proportional rows settle their native end once; other measured paths can return null. */
export function knownRowContentWidth(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): number | null {
  const native = nativeRowCarets(view.viewport, row)
  if (native) return native.position(row.text.length)
  // A mounted window cannot supply the complete scroll extent of an approximate source row.
  if (
    !view.viewport.monospace &&
    !row.inlineMapping &&
    view.viewport.glyphs &&
    row.text.length >= PROPORTIONAL_INTACT_NODE_CEILING &&
    isSimpleRowText(row)
  )
    return pixelsBeforeColumn(
      row.text,
      row.text.length,
      view.viewport.glyphs,
      view.viewport.tabSize,
    )
  const key = rowGeometryCacheKey(view, row)
  const cached = row.geometryCache as RowGeometryCache | null
  if (cached?.key === key && !cached.geometry.plan && Number.isFinite(cached.geometry.width))
    return cached.geometry.width
  if (rowUsesCalculatedGeometry(view, row)) return calculatedRowWidth(view, row)

  const measured = measuredRowWidths.get(row.element)
  return measured?.key === key ? measured.width : null
}

/** Hanging wrap spaces retain caret geometry but contribute no scrolling width. */
export function knownRowScrollWidth(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): number | null {
  if (!rowHasFullWidthDom(row)) return null
  if (!view.viewport.wrapEnabled || !/[ \t]$/.test(row.text.slice(-1))) {
    return knownRowContentWidth(view, row)
  }
  const cached = measuredScrollWidths.get(row.element)
  return cached?.key === rowGeometryCacheKey(view, row) ? cached.width : null
}

export function rowHasFullWidthDom(row: ReadonlyMountedVirtualizedTextRow): boolean {
  if (row.textRenderMode === VirtualizedTextRenderMode.chunked) return false
  const first = row.chunks[0]
  return (
    first !== undefined && first.localStart === 0 && row.chunks.at(-1)?.localEnd === row.text.length
  )
}

export function measureRowScrollWidth(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): number {
  if (!view.viewport.wrapEnabled || !/[ \t]$/.test(row.text.slice(-1))) {
    return measureRowContentWidth(view, row)
  }
  const key = rowGeometryCacheKey(view, row)
  const cached = measuredScrollWidths.get(row.element)
  if (cached?.key === key) return cached.width
  const measured = measuredRowContentsRect({
    row,
    scale: rowClientRectScale(row),
    trimSpaces: true,
  })
  const width = measured ? measured.left + measured.width : 0
  measuredScrollWidths.set(row.element, { key, width })
  return width
}

/**
 * Pays that price: one rect per chunk, against the one per grapheme a geometry build spends. What
 * comes back is kept against the key that retires the row's geometry, so even a row whose rects all
 * read empty is asked once rather than once per frame.
 */
export function measureRowContentWidth(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): number {
  return measuredRowContent(view, row).width
}

export function rowTextExtent(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): RowTextExtent {
  return measuredRowContent(view, row).extent
}

export function rowLocalXFromClientPoint(
  row: ReadonlyMountedVirtualizedTextRow,
  clientX: number,
): number {
  const rect = row.element.getBoundingClientRect()
  const scale = normalizedRowClientRectScale(rect.width, row.element.offsetWidth)
  return (clientX - rect.left) / scale
}

function measuredRowContent(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): RowContentWidthCache {
  const key = rowGeometryCacheKey(view, row)
  const cached = measuredRowWidths.get(row.element)
  if (cached?.key === key) return cached

  const known = knownRowContentWidth(view, row)
  if (known !== null) {
    return { key, width: known, extent: { left: 0, right: known } }
  }

  const measurement = { row, scale: rowClientRectScale(row) }
  const measured = measuredRowContentsRect(measurement)
  const contentRight = measured ? measured.left + measured.width : 0
  const width = measured ? contentRight : estimatedRowContentWidth(view.viewport, row)
  const extent = measured ? { left: measured.left, right: contentRight } : { left: 0, right: width }
  const content = { key, width, extent }
  measuredRowWidths.set(row.element, content)
  return content
}

export function boundaryPositionXs(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
): readonly number[] {
  const geometry = ensureRowGeometry(view, row)
  const clamped = clamp(offset, row.startOffset, row.endOffset)
  const index = firstBoundaryAtOrAfterOffset(geometry.offsets, clamped)
  if (geometry.offsets[index] !== clamped) return [xForOffset(geometry, clamped)]

  return boundaryPositionXsAtIndex(row, geometry, index)
}

/** Null means no engine result is available, so callers must keep the logical path. */
export function bidiRunsForRow(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): readonly VirtualizedBidiRun[] | null {
  if (!rowMightContainRTL(view, row)) return null

  const cached = cachedRowGeometry(view, row)
  if (cached?.bidiRuns !== undefined) return cached.bidiRuns
  if (isBidiMeasurementRefusalRow(view, row)) return null

  const homogeneous = homogeneousRtlRun(row)
  if (homogeneous) return homogeneous

  const geometry = cached ?? ensureRowGeometry(view, row)
  geometry.bidiRuns = buildBidiRuns(view, row, geometry)
  return geometry.bidiRuns
}

function homogeneousRtlRun(
  row: ReadonlyMountedVirtualizedTextRow,
): readonly VirtualizedBidiRun[] | null {
  if (row.inlineMapping || row.text.length === 0) return null
  if (!hasHomogeneousRtlText(row)) return null

  return [{ startOffset: row.startOffset, endOffset: row.endOffset, direction: 'rtl' }]
}

function hasHomogeneousRtlText(row: ReadonlyMountedVirtualizedTextRow): boolean {
  return rtlTextClassification(row) === 'homogeneous'
}

export function rowHasOnlyBidiControls(row: ReadonlyMountedVirtualizedTextRow): boolean {
  if (row.inlineMapping || row.text.length === 0) return false
  return rtlTextClassification(row) === 'controls-only'
}

function rtlTextClassification(row: ReadonlyMountedVirtualizedTextRow): RtlTextClassification {
  const cached = homogeneousRtlTextCaches.get(row)
  if (
    cached?.textRevision === row.textRevision &&
    cached.chunkKey === row.chunkKey &&
    cached.startOffset === row.startOffset &&
    cached.textLength === row.text.length
  ) {
    return cached.classification
  }

  const classification = classifyRtlText(row.text)
  homogeneousRtlTextCaches.set(row, {
    textRevision: row.textRevision,
    chunkKey: row.chunkKey,
    startOffset: row.startOffset,
    textLength: row.text.length,
    classification,
  })
  return classification
}

function classifyRtlText(text: TextContent): RtlTextClassification {
  rtlTextClassificationScanCount += 1
  let hasStrongCharacter = false
  let hasBidiControl = false
  let hasNonControl = false
  for (let index = 0; index < text.length; index += codePointLength(text, index)) {
    const codePoint = text.codePointAt(index)!
    if (isBidiControlCodePoint(codePoint)) {
      hasBidiControl = true
      continue
    }
    hasNonControl = true
    if (RTL_BIDI_CHARACTER.test(String.fromCodePoint(codePoint))) {
      hasStrongCharacter = true
      continue
    }
    const inheritsDirection = isCombiningMark(codePoint) || isVariationSelector(codePoint)
    if (inheritsDirection && !hasStrongCharacter) return 'other'
    if (inheritsDirection) continue
    return 'other'
  }
  if (hasBidiControl && !hasNonControl) return 'controls-only'
  if (hasBidiControl) return 'other'
  return hasStrongCharacter ? 'homogeneous' : 'other'
}

export function visualCaretMoveInRow(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  affinity: SelectionAffinity,
  direction: 'left' | 'right',
): VisualRowCaretMove | null {
  const homogeneous = homogeneousRtlCaretMoveInRow(view, row, offset, direction)
  if (homogeneous) return homogeneous

  const runs = bidiRunsForRow(view, row)
  if (!runs) return plainCaretMoveInRow(view, row, offset, direction)

  const clamped = clamp(offset, row.startOffset, row.endOffset)
  const normalized = normalizedBoundaryAffinity(row, clamped, affinity)
  let current = { offset: clamped, affinity: normalized }
  let currentX = strongCaretX(view, row, current)
  for (let steps = 0; steps <= row.text.length + runs.length; steps += 1) {
    const next = nextBidiCaretMove(row, runs, current, direction)
    if (!next || 'kind' in next) return next

    const nextX = strongCaretX(view, row, next)
    if (Math.abs(nextX - currentX) > BIDI_BOUNDARY_EPSILON) return next

    current = next
    currentX = nextX
  }

  return { kind: 'row-edge' }
}

export function homogeneousRtlCaretMoveInRow(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  direction: 'left' | 'right',
): VisualRowCaretMove | null {
  if (!rowMightContainRTL(view, row)) return null
  if (isBidiMeasurementRefusalRow(view, row)) return null
  if (!homogeneousRtlRun(row)) return null
  return homogeneousRtlCaretMove(row, offset, direction)
}

export function homogeneousRtlCaretAtRowEdge(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  edge: 'left' | 'right',
): VisualCaretTarget | null {
  if (!rowMightContainRTL(view, row)) return null
  if (isBidiMeasurementRefusalRow(view, row)) return null
  if (!homogeneousRtlRun(row)) return null
  if (edge === HorizontalDirection.left) return { offset: row.endOffset, affinity: 'before' }
  return { offset: row.startOffset, affinity: 'after' }
}

function homogeneousRtlCaretMove(
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  direction: 'left' | 'right',
): VisualRowCaretMove {
  const clamped = clamp(offset, row.startOffset, row.endOffset)
  const logicalDirection = direction === HorizontalDirection.right ? 'backward' : 'forward'
  const target = rowUnitOffset(row, clamped, logicalDirection)
  if (target === clamped) return { kind: 'row-edge' }

  return {
    offset: target,
    affinity: logicalDirection === 'forward' ? 'before' : 'after',
  }
}

function plainCaretMoveInRow(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  direction: 'left' | 'right',
): VisualRowCaretMove | null {
  if (rowMightContainRTL(view, row)) return null

  const clamped = clamp(offset, row.startOffset, row.endOffset)
  const logicalDirection = direction === HorizontalDirection.left ? 'backward' : 'forward'
  const target = rowUnitOffset(row, clamped, logicalDirection)
  if (target === clamped) return { kind: 'row-edge' }

  return {
    offset: target,
    affinity: logicalDirection === 'forward' ? 'before' : 'after',
  }
}

function nextBidiCaretMove(
  row: ReadonlyMountedVirtualizedTextRow,
  runs: readonly VirtualizedBidiRun[],
  current: VisualCaretTarget,
  direction: 'left' | 'right',
): VisualRowCaretMove | null {
  const runIndex = bidiVisualRunIndexAt(runs, current.offset, current.affinity)
  if (runIndex === null) return null

  const run = runs[runIndex]!
  const target = moveOneBidiUnit(row, run, current.offset, direction)
  if (target) return target

  const adjacentIndex = runIndex + (direction === HorizontalDirection.left ? -1 : 1)
  const adjacent = runs[adjacentIndex]
  if (!adjacent) return { kind: 'row-edge' }

  const entryEdge = direction === HorizontalDirection.left ? 'right' : 'left'
  const entry = visualRunEdgeTarget(adjacent, entryEdge)
  return moveOneBidiUnit(row, adjacent, entry.offset, direction) ?? entry
}

function strongCaretX(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  target: VisualCaretTarget,
): number {
  return boundaryPositionXsForAffinity(view, row, target.offset, target.affinity)[0]!
}

export function visualCaretAtRowEdge(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  edge: 'left' | 'right',
): VisualCaretTarget | null {
  const runs = bidiRunsForRow(view, row)
  if (!runs) return plainCaretAtRowEdge(view, row, edge)

  const run = edge === HorizontalDirection.left ? runs[0] : runs.at(-1)
  return run ? visualRunEdgeTarget(run, edge) : null
}

function plainCaretAtRowEdge(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  edge: 'left' | 'right',
): VisualCaretTarget | null {
  if (rowMightContainRTL(view, row)) return null
  if (edge === HorizontalDirection.left) return { offset: row.startOffset, affinity: 'after' }
  return { offset: row.endOffset, affinity: 'before' }
}

function moveOneBidiUnit(
  row: ReadonlyMountedVirtualizedTextRow,
  run: VirtualizedBidiRun,
  offset: number,
  direction: 'left' | 'right',
): VisualCaretTarget | null {
  const logicalDirection = logicalDirectionForVisualMove(run.direction, direction)
  const target = rowUnitOffset(row, offset, logicalDirection)
  if (target === offset) return null
  if (target < run.startOffset || target > run.endOffset) return null

  return {
    offset: target,
    affinity: logicalDirection === 'forward' ? 'before' : 'after',
  }
}

function logicalDirectionForVisualMove(
  runDirection: VirtualizedBidiRun['direction'],
  direction: 'left' | 'right',
): 'backward' | 'forward' {
  if (direction === HorizontalDirection.right)
    return runDirection === 'ltr' ? 'forward' : 'backward'
  return runDirection === 'ltr' ? 'backward' : 'forward'
}

function visualRunEdgeTarget(run: VirtualizedBidiRun, edge: 'left' | 'right'): VisualCaretTarget {
  if (edge === HorizontalDirection.left && run.direction === 'ltr') {
    return { offset: run.startOffset, affinity: 'after' }
  }
  if (edge === HorizontalDirection.left) return { offset: run.endOffset, affinity: 'before' }
  if (run.direction === 'ltr') return { offset: run.endOffset, affinity: 'before' }
  return { offset: run.startOffset, affinity: 'after' }
}

function buildBidiRuns(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  geometry: RowGeometry,
): readonly VirtualizedBidiRun[] | null {
  const probe = probeBidiRunBoundaries(row, geometry)
  const boundaries = probe.boundaries
  const positioned: PositionedBidiRun[] = []
  for (let index = 1; index < boundaries.length; index += 1) {
    const start = boundaries[index - 1]!
    const end = boundaries[index]!
    const candidate = positionedBidiRun(view, row, geometry, probe.singleXs, start, end)
    if (candidate) positioned.push(candidate)
  }
  if (positioned.length === 0) return null

  positioned.sort(comparePositionedBidiRuns)
  return positioned.map((entry) => entry.run)
}

function probeBidiRunBoundaries(
  row: ReadonlyMountedVirtualizedTextRow,
  geometry: RowGeometry,
): BidiRunProbe {
  const boundaries: BidiRunBoundary[] = []
  const singleXs = new Float64Array(geometry.offsets.length).fill(Number.NaN)
  const lastIndex = geometry.offsets.length - 1
  const trustSingleXs = engineSupportsDualCollapsedBidiPositions(row.element.ownerDocument)
  for (let index = 0; index <= lastIndex; index += 1) {
    const positions = boundaryPositionXsAtIndex(row, geometry, index)
    if (trustSingleXs && positions.length === 1) singleXs[index] = positions[0]!
    const endpoint = index === 0 || index === lastIndex
    if (!endpoint && positions.length < 2) continue
    boundaries.push({ geometryIndex: index, offset: geometry.offsets[index]!, positions })
  }
  return { boundaries, singleXs }
}

function positionedBidiRun(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  geometry: RowGeometry,
  singleXs: Float64Array,
  start: BidiRunBoundary,
  end: BidiRunBoundary,
): PositionedBidiRun | null {
  if (end.offset <= start.offset) return null

  const edges = bidiRunEdges(view, row, start, end)
  const direction = bidiRunDirection(view, row, geometry, singleXs, start, end, edges)
  return {
    run: { startOffset: start.offset, endOffset: end.offset, direction },
    left: Math.min(edges.start, edges.end),
    right: Math.max(edges.start, edges.end),
  }
}

function bidiRunEdges(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  start: BidiRunBoundary,
  end: BidiRunBoundary,
): BidiRunEdges {
  return {
    start: boundaryPositionXsForAffinity(view, row, start.offset, 'after', start.positions)[0]!,
    end: boundaryPositionXsForAffinity(view, row, end.offset, 'before', end.positions)[0]!,
  }
}

function bidiRunDirection(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  geometry: RowGeometry,
  singleXs: Float64Array,
  start: BidiRunBoundary,
  end: BidiRunBoundary,
  edges: BidiRunEdges,
): VirtualizedBidiRun['direction'] {
  const interior = directionFromInteriorBoundaries(singleXs, start, end)
  if (interior) return interior

  const plan = geometry.unitPlan
  if (!plan) return directionFromRunEdges(edges)

  let first: PositionedMeasuredUnit | null = null
  const firstUnit = Math.max(0, plan.writerUnit[start.geometryIndex] ?? 0)
  for (let index = firstUnit; index < plan.units.length; index += 1) {
    const planUnit = plan.units[index]
    if (!planUnit) break
    const unitStart = rowOffsetForLocalIndex(row, planUnit.localStart)
    if (unitStart >= end.offset) break

    const unit = visibleUnitInRun(plan, index, start.offset, end.offset)
    if (!unit) continue
    if (!first) {
      first = unit
      continue
    }

    const delta = unit.left - first.left
    if (Math.abs(delta) <= BIDI_BOUNDARY_EPSILON) continue
    return delta < 0 ? 'rtl' : 'ltr'
  }
  if (!first) return directionFromRunEdges(edges)
  if (first.direction) return first.direction
  return directionFromUnit(view, row, first)
}

function directionFromInteriorBoundaries(
  singleXs: Float64Array,
  start: BidiRunBoundary,
  end: BidiRunBoundary,
): VirtualizedBidiRun['direction'] | null {
  let first = Number.NaN
  for (let index = start.geometryIndex + 1; index < end.geometryIndex; index += 1) {
    const x = singleXs[index]!
    if (Number.isNaN(x)) continue
    if (Number.isNaN(first)) {
      first = x
      continue
    }

    const delta = x - first
    if (Math.abs(delta) <= BIDI_BOUNDARY_EPSILON) continue
    return delta < 0 ? 'rtl' : 'ltr'
  }
  return null
}

function visibleUnitInRun(
  plan: MeasuredRowPlan,
  index: number,
  runStart: number,
  runEnd: number,
): PositionedMeasuredUnit | null {
  const unit = plan.units[index]
  if (!unit) return null

  const start = rowOffsetForLocalIndex(plan.row, unit.localStart)
  const end = rowOffsetForLocalIndex(plan.row, unit.localEnd)
  if (start < runStart) return null
  if (end > runEnd) return null
  if (start >= runEnd) return null
  if (unit.kind === 'widget') return null
  if (isBidiControlAtLocalIndex(plan.row, unit.localStart)) return null

  resolveUnit(plan, index)
  if (plan.widths[index]! <= BIDI_BOUNDARY_EPSILON) return null
  return { direction: measuredUnitDirection(plan, index), left: plan.lefts[index]!, start, end }
}

function directionFromUnit(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  unit: { readonly start: number; readonly end: number },
): VirtualizedBidiRun['direction'] {
  const start = boundaryPositionXsForAffinity(view, row, unit.start, 'after')[0]!
  const end = boundaryPositionXsForAffinity(view, row, unit.end, 'before')[0]!
  return end < start ? 'rtl' : 'ltr'
}

function directionFromRunEdges(edges: BidiRunEdges): VirtualizedBidiRun['direction'] {
  return edges.end < edges.start ? 'rtl' : 'ltr'
}

function comparePositionedBidiRuns(left: PositionedBidiRun, right: PositionedBidiRun): number {
  return (
    left.left - right.left ||
    left.right - right.right ||
    left.run.startOffset - right.run.startOffset
  )
}

export function isBidiMeasurementRefusalRow(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): boolean {
  const key = rowGeometryCacheKey(view, row)
  const cached = bidiMeasurementRefusals.get(row.element)
  if (cached?.key === key) return cached.refused

  const refused = row.element.querySelector('[data-editor-bidi-measurement-refusal]') !== null
  bidiMeasurementRefusals.set(row.element, { key, refused })
  return refused
}

export function resetRowGeometrySweepCount(): void {
  rowGeometrySweepCount = 0
}

export function getRowGeometrySweepCount(): number {
  return rowGeometrySweepCount
}

export function resetRtlTextClassificationScanCount(): void {
  rtlTextClassificationScanCount = 0
}

export function getRtlTextClassificationScanCount(): number {
  return rtlTextClassificationScanCount
}

export function unitRectForOffset(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
): { readonly left: number; readonly width: number } | null {
  const geometry = ensureRowGeometry(view, row)
  const plan = geometry.unitPlan
  if (!plan) return calculatedUnitRect(view, row, offset)

  const boundary = firstBoundaryAtOrAfterOffset(geometry.offsets, offset)
  if (geometry.offsets[boundary] !== offset) return null

  const unitIndex = plan.writerUnit[boundary]
  if (unitIndex === undefined || unitIndex < 0) return null

  const unit = plan.units[unitIndex]
  if (!unit || rowOffsetForLocalIndex(row, unit.localStart) !== offset) return null

  resolveUnit(plan, unitIndex)
  return { left: plan.lefts[unitIndex]!, width: plan.widths[unitIndex]! }
}

export function boundaryPositionXsForAffinity(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  affinity: SelectionAffinity,
  positions?: readonly number[],
): readonly number[] {
  if (!rowMightContainRTL(view, row)) return [offsetToX(view, row, offset)]

  const candidates = positions ?? boundaryPositionXs(view, row, offset)
  if (candidates.length !== 2) return candidates

  const normalized = normalizedBoundaryAffinity(row, offset, affinity)
  const before = preferredBoundaryPositionIndex(view, row, offset, candidates, 'before')
  const after = preferredBoundaryPositionIndex(view, row, offset, candidates, 'after')
  return orderBoundaryPositionsForAffinity(candidates, normalized, before, after)
}

export function boundaryAffinityForX(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  x: number,
  positions?: readonly number[],
): SelectionAffinity {
  const endpoint = normalizedBoundaryAffinity(row, offset, 'after')
  if (!rowMightContainRTL(view, row)) return endpoint

  const candidates = positions ?? boundaryPositionXs(view, row, offset)
  if (candidates.length !== 2) return endpoint

  const beforeIndex = preferredBoundaryPositionIndex(view, row, offset, candidates, 'before')
  const afterIndex = preferredBoundaryPositionIndex(view, row, offset, candidates, 'after')
  const before = orderBoundaryPositionsForAffinity(
    candidates,
    'before',
    beforeIndex,
    afterIndex,
  )[0]!
  const after = orderBoundaryPositionsForAffinity(candidates, 'after', beforeIndex, afterIndex)[0]!
  if (before === after) return endpoint
  return Math.abs(x - before) < Math.abs(x - after) ? 'before' : 'after'
}

function orderBoundaryPositionsForAffinity(
  positions: readonly number[],
  affinity: SelectionAffinity,
  before: number | null,
  after: number | null,
): readonly number[] {
  const preferred = affinity === SelectionAffinity.before ? before : after
  if (preferred !== null) return [positions[preferred]!, positions[1 - preferred]!]

  const other = affinity === SelectionAffinity.before ? after : before
  if (other !== null) return [positions[1 - other]!, positions[other]!]
  return positions
}

function preferredBoundaryPositionIndex(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  positions: readonly number[],
  affinity: SelectionAffinity,
): number | null {
  const coincident = coincidentUnitBoundaryIndex(view, row, offset, positions, affinity)
  if (coincident !== null) return coincident

  const unitOffset =
    affinity === SelectionAffinity.before ? previousRowUnitOffset(row, offset) : offset
  const rect = unitRectForOffset(view, row, unitOffset)
  if (!rect) return null

  const first = unitEdgeDistance(rect, positions[0]!)
  const second = unitEdgeDistance(rect, positions[1]!)
  if (Math.abs(first - second) <= 1) return null
  return first < second ? 0 : 1
}

function coincidentUnitBoundaryIndex(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  positions: readonly number[],
  affinity: SelectionAffinity,
): number | null {
  const unitOffset =
    affinity === SelectionAffinity.before ? previousRowUnitOffset(row, offset) : offset
  if (!isBidiControlAtOffset(row, unitOffset)) return null

  // Chromium gives an invisible BiDi control's nonempty range a neighbor's box. Its collapsed far
  // boundary is the trustworthy zero-advance signal.
  const adjacentOffset =
    affinity === SelectionAffinity.before
      ? previousRowUnitOffset(row, offset)
      : nextRowUnitOffset(row, offset)
  if (adjacentOffset === offset) return null

  const adjacent = boundaryPositionXs(view, row, adjacentOffset)
  const matches = positions.map((position) =>
    adjacent.some((candidate) => Math.abs(candidate - position) <= BIDI_BOUNDARY_EPSILON),
  )
  if (matches[0] === matches[1]) return null
  return matches[0] ? 0 : 1
}

function isBidiControlAtOffset(row: ReadonlyMountedVirtualizedTextRow, offset: number): boolean {
  const local = rowLocalIndexForOffset(row, offset, 'after')
  return isBidiControlAtLocalIndex(row, local)
}

function normalizedBoundaryAffinity(
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  affinity: SelectionAffinity,
): SelectionAffinity {
  if (offset <= row.startOffset) return 'after'
  if (offset >= row.endOffset) return 'before'
  return affinity
}

function previousRowUnitOffset(row: ReadonlyMountedVirtualizedTextRow, offset: number): number {
  let local = rowLocalIndexForOffset(row, offset, 'before')
  while (local > 0) {
    const previous = previousGraphemeBoundary(row.text, local)
    if (previous === local) return offset

    const target = rowOffsetForLocalIndex(row, previous, 'before')
    if (target !== offset) return target
    local = previous
  }

  return offset
}

function nextRowUnitOffset(row: ReadonlyMountedVirtualizedTextRow, offset: number): number {
  let local = rowLocalIndexForOffset(row, offset, 'after')
  while (local < row.text.length) {
    const next = nextGraphemeBoundary(row.text, local)
    if (next === local) return offset

    const target = rowOffsetForLocalIndex(row, next, 'after')
    if (target !== offset) return target
    local = next
  }

  return offset
}

function rowUnitOffset(
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
  direction: 'backward' | 'forward',
): number {
  if (direction === 'backward') return previousRowUnitOffset(row, offset)
  return nextRowUnitOffset(row, offset)
}

function unitEdgeDistance(
  rect: { readonly left: number; readonly width: number },
  x: number,
): number {
  return Math.min(Math.abs(rect.left - x), Math.abs(rect.left + rect.width - x))
}

function calculatedUnitRect(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
): { readonly left: number; readonly width: number } | null {
  const local = rowLocalIndexForOffset(row, offset)
  if (local < 0 || local >= row.text.length) return null

  const end = rowOffsetForLocalIndex(row, local + 1)
  if (end <= offset) return null

  const left = offsetToX(view, row, offset)
  const right = offsetToX(view, row, end)
  return { left: Math.min(left, right), width: Math.abs(right - left) }
}

export function rangeSegments(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  start: number,
  end: number,
): readonly GeometryRangeSegment[] {
  if (row.kind !== 'text') return []
  if (row.source === 'injected') return []
  if (end <= start) return []

  const segments: GeometryRangeSegment[] = []
  for (const chunk of row.chunks) {
    appendRangeSegmentForChunk(segments, view, row, chunk, start, end)
  }

  return mergeGeometryRangeSegments(segments)
}

function ensureRowGeometry(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): RowGeometry {
  const cached = cachedRowGeometry(view, row)
  if (cached) return cached

  const key = rowGeometryCacheKey(view, row)
  const geometry = buildRowGeometry(view, row)
  ;(row as MutableRowGeometryCache).geometryCache = { key, geometry }
  return geometry
}

function cachedRowGeometry(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): RowGeometry | null {
  const key = rowGeometryCacheKey(view, row)
  const cached = row.geometryCache as RowGeometryCache | null
  return cached?.key === key ? cached.geometry : null
}

function rowGeometryCacheKey(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): string {
  return [
    row.textRevision,
    row.tokenDomRevision,
    // Display text and source spans can stay equal while a fresh inline projection changes the
    // rendered glyphs or turns a row into an endpoint-only refusal placeholder.
    view.rows.displayProjectionRevision,
    row.chunkKey,
    // Pins the key to a line: a row's element and its record are both recycled onto whatever line
    // scrolls into their place, and every other part of this key survives that move intact.
    row.startOffset,
    row.text.length,
    row.foldMarkerKey,
    row.rowDecorationKey,
    // Inline-kind classes restyle the row's font, so measured boundaries die with them.
    row.inlineKindsClassName,
    // A replacement that settles on its real size moves every column after it, and the row's own
    // text is unchanged when it does — nothing else in this key notices.
    inlineWidgetWidthRevision,
    view.viewport.tabSize,
    view.viewport.metrics.characterWidth,
  ].join(':')
}

function buildRowGeometry(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): RowGeometry {
  const path = rowGeometryPath(view, row)
  recordEditorPerformanceDiagnostic('view.rowGeometry', () => ({
    path,
    length: row.text.length,
  }))
  if (path === 'calculated') return buildCalculatedRowGeometry(view, row)
  return buildMeasuredRowGeometry(view, row)
}

function rowUsesCalculatedGeometry(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): boolean {
  return rowGeometryPath(view, row) === 'calculated'
}

/**
 * Calculated geometry multiplies the global character width, which assumes every row renders in the
 * editor's base font. Rows with inline replacements can be restyled per replacement kind — a
 * markdown heading row is bold and larger — so their advance widths only exist in the DOM.
 */
function rowGeometryPath(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): RowGeometryPath {
  if (row.inlineMapping) return 'inline-mapping'
  if (row.rowDecorationAffectsMetrics) return 'row-decoration'
  if (!isSimpleRowText(row)) return 'non-simple-text'
  if (!view.viewport.monospace) return 'proportional-font'
  // CSS tab stops can disagree with the estimated cell grid after a horizontal spacer.
  const hasTabs =
    row.measurements?.hasTabs ?? (typeof row.text === 'string' && row.text.includes('\t'))
  return hasTabs ? 'tab' : 'calculated'
}

function buildCalculatedRowGeometry(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): RowGeometry {
  const boundaries = createBoundaryBuffer(row)
  const anchors: number[] = []
  // Read whether or not this row will re-anchor on anything: the boundaries below are written in
  // the row's own space either way, and the inverse mapping reads them back in it.
  const scale = rowClientRectScale(row)
  const measurement = row.text.length > KEY_COLUMN_DISTANCE ? { row, scale } : null
  const cellWidth = cellWidthInRowSpace(view, scale)
  for (const chunk of row.chunks) {
    appendCalculatedChunkBoundaries(boundaries, view, row, chunk, cellWidth, measurement, anchors)
  }

  return geometryFromBoundaries(row, boundaries, calculatedRowWidth(view, row), anchors)
}

function calculatedRowWidth(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): number {
  const columns = bufferColumnToVisualColumn(row, row.text.length, view.viewport.tabSize)
  return columns * view.viewport.metrics.characterWidth
}

function calculatedXToOffset(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  x: number,
  scale?: number,
): number {
  const anchor = calculatedRowAnchorForX(view, row, x)
  // Undoing the anchor's own offset costs a few bits, so a column's exact left edge can come back a
  // hair under the whole number it was built from and fall into the cell before it. The tolerance
  // is orders of magnitude below a pixel, so it can only reclaim that.
  const cells =
    (x - anchor.x) / Math.max(1, cellWidthInRowSpace(view, scale ?? rowClientRectScale(row))) +
    COLUMN_EPSILON
  // Each anchor speaks only for its own columns. Re-anchoring on a measured
  // advance leaves a gap wherever the measured position and the extrapolated
  // one disagree, and an x inside that gap extrapolates past the span into
  // columns the next anchor owns — a click landing a character or two right of
  // where the caret is drawn, and not even monotonically.
  const visualColumn = clamp(anchor.column + Math.floor(cells), anchor.column, anchor.lastColumn)
  const local = visualColumnToBufferColumn(row, visualColumn, 'nearest', view.viewport.tabSize)
  return rowOffsetForLocalIndex(row, clampLocalOffsetToMountedChunks(row, local))
}

type CalculatedRowAnchor = {
  readonly x: number
  readonly column: number
  readonly lastColumn: number
}

function calculatedRowAnchorForX(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  x: number,
): CalculatedRowAnchor {
  const lastColumn = bufferColumnToVisualColumn(row, row.text.length, view.viewport.tabSize)
  const base = { x: 0, column: 0, lastColumn }
  if (row.text.length <= KEY_COLUMN_DISTANCE) return base

  const anchors = ensureRowGeometry(view, row).anchors
  if (!anchors) return base

  let anchor = base
  for (let index = 0; index + 1 < anchors.length; index += 2) {
    const anchorX = anchors[index]!
    const anchorColumn = anchors[index + 1]!
    if (anchorX > x) return { ...anchor, lastColumn: Math.max(anchor.column, anchorColumn - 1) }

    anchor = { x: anchorX, column: anchorColumn, lastColumn }
  }

  return anchor
}

// The measured advances an anchor is built from are read back in the row's own
// space, so the estimate they are extended with has to be too: metrics are
// probed through the host, which may scale everything it contains.
function cellWidthInRowSpace(view: ReadonlyVirtualizedView, scale: number): number {
  return view.viewport.metrics.characterWidth / scale
}

function clampLocalOffsetToMountedChunks(
  row: ReadonlyMountedVirtualizedTextRow,
  localOffset: number,
): number {
  const first = row.chunks[0]
  const last = row.chunks.at(-1)
  if (!first || !last) return clamp(localOffset, 0, row.text.length)
  return clamp(localOffset, first.localStart, last.localEnd)
}

function appendCalculatedChunkBoundaries(
  boundaries: BoundaryBuffer,
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  cellWidth: number,
  measurement: RowMeasurementContext | null,
  anchors: number[],
): void {
  // Column zero is the anchor an unanchored row extrapolates from, so a row that measures nothing
  // keeps the plain multiplication it had.
  let anchorColumn = 0
  let anchorX = 0
  let nextAnchorLocal = chunk.localStart

  let column = bufferColumnToVisualColumn(row, chunk.localStart, view.viewport.tabSize)
  for (let local = chunk.localStart; local <= chunk.localEnd; local += 1) {
    if (measurement && local >= nextAnchorLocal) {
      nextAnchorLocal = local + KEY_COLUMN_DISTANCE
      const measured = keyColumnX(measurement, chunk, local)
      if (measured !== null) {
        anchorColumn = column
        anchorX = measured
        anchors.push(measured, column)
      }
    }

    appendBoundary(
      boundaries,
      rowOffsetForLocalIndex(row, local),
      anchorX + (column - anchorColumn) * cellWidth,
    )
    column +=
      row.text.charCodeAt(local) === 9
        ? view.viewport.tabSize - (column % view.viewport.tabSize)
        : 1
  }
}

/**
 * Null when nothing in the chunk renders `local` as text — a control glyph stands there, or the
 * column belongs to a chunk that is not mounted. There is no advance to re-anchor on, so the caller
 * keeps extending the anchor it already has.
 */
function keyColumnX(
  measurement: RowMeasurementContext,
  chunk: VirtualizedTextChunk,
  local: number,
): number | null {
  for (const part of chunk.parts) {
    if (part.kind !== 'text') continue
    if (local < part.localStart || local >= part.localEnd) continue

    return measuredTextSegmentRect(measurement, part.node, local - part.localStart, 1)?.left ?? null
  }

  return null
}

/**
 * Reading a row's every boundary is what the plan exists to avoid, so this is only for the two
 * questions that genuinely need the whole row: which offset an x falls on, and how wide the row
 * draws. Both search across boundaries rather than at one, and neither can bound where it looks.
 */
function resolveRowGeometry(view: ReadonlyVirtualizedView, geometry: RowGeometry): RowGeometry {
  const plan = geometry.plan
  if (!plan) return geometry

  rowGeometrySweepCount += 1
  recordEditorPerformanceDiagnostic('view.rowGeometry.sweep', () => ({
    boundaries: geometry.offsets.length,
  }))

  const { offsets, xs } = geometry
  let ascending = true
  for (let index = 0; index < xs.length; index += 1) {
    const x = boundaryX(geometry, index)
    if (index > 0 && x < xs[index - 1]!) ascending = false
  }

  geometry.plan = null
  geometry.xOrder = ascending ? null : boundaryOrderByX(offsets, xs)
  geometry.width = measureRowContentWidth(view, plan.row)
  return geometry
}

function createBoundaryBuffer(row: ReadonlyMountedVirtualizedTextRow): BoundaryBuffer {
  const capacity = mountedBoundaryCapacity(row)
  return { offsets: new Float64Array(capacity), xs: new Float64Array(capacity), length: 0 }
}

function appendBoundary(boundaries: BoundaryBuffer, offset: number, x: number): void {
  const last = boundaries.length - 1
  if (last >= 0 && boundaries.offsets[last] === offset) {
    boundaries.xs[last] = x
    return
  }

  boundaries.offsets[boundaries.length] = offset
  boundaries.xs[boundaries.length] = x
  boundaries.length += 1
}

function geometryFromBoundaries(
  row: ReadonlyMountedVirtualizedTextRow,
  boundaries: BoundaryBuffer,
  fallbackWidth: number,
  anchors: readonly number[] | null,
): RowGeometry {
  if (boundaries.length === 0) appendBoundary(boundaries, row.startOffset, 0)

  const offsets = boundaries.offsets.subarray(0, boundaries.length)
  const xs = boundaries.xs.subarray(0, boundaries.length)
  let contentRight = 0
  let ascending = true
  for (let index = 0; index < xs.length; index += 1) {
    const x = xs[index]!
    if (x > contentRight) contentRight = x
    if (index > 0 && x < xs[index - 1]!) ascending = false
  }

  return {
    offsets,
    xs,
    plan: null,
    unitPlan: null,
    xOrder: ascending ? null : boundaryOrderByX(offsets, xs),
    width: Math.max(fallbackWidth, contentRight),
    anchors: anchors && anchors.length > 0 ? Float64Array.from(anchors) : null,
    bidiRuns: null,
  }
}

function boundaryOrderByX(offsets: Float64Array, xs: Float64Array): Uint32Array {
  const order = new Uint32Array(offsets.length)
  for (let index = 0; index < order.length; index += 1) order[index] = index
  order.sort((left, right) => xs[left]! - xs[right]! || offsets[left]! - offsets[right]!)
  return order
}

function appendRangeSegmentForChunk(
  segments: GeometryRangeSegment[],
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  start: number,
  end: number,
): void {
  if (end <= chunk.startOffset || start >= chunk.endOffset) return

  const range = createDomRangeForChunkRange(row.element.ownerDocument, row, chunk, start, end)
  if (!range) return

  const measurement = { row, scale: rowClientRectScale(row) }
  const rects = range.getClientRects()
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects.item(index)
    if (!rect) continue
    segments.push(rowLocalRect(measurement, rect))
  }
  if (rects.length === 0) appendUnmeasuredRangeSegment(segments, view, row, chunk, start, end)
}

/**
 * A mounted browser row answers non-empty ranges, including an invisible bidi control, with at
 * least one client rect. DOM-only test environments answer with an empty list for every range;
 * retaining the old boundary box there keeps non-geometry tests meaningful without hiding any
 * real-browser result behind arithmetic.
 */
function appendUnmeasuredRangeSegment(
  segments: GeometryRangeSegment[],
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  start: number,
  end: number,
): void {
  const segmentStart = Math.max(start, chunk.startOffset)
  const segmentEnd = Math.min(end, chunk.endOffset)
  const startX = offsetToX(view, row, segmentStart)
  const endX = offsetToX(view, row, segmentEnd)
  segments.push({
    left: Math.min(startX, endX),
    width: Math.abs(endX - startX),
  })
}

function mergeGeometryRangeSegments(
  segments: GeometryRangeSegment[],
): readonly GeometryRangeSegment[] {
  segments.sort((left, right) => left.left - right.left || left.width - right.width)
  const merged: GeometryRangeSegment[] = []
  for (const segment of segments) appendMergedGeometrySegment(merged, segment)
  return merged
}

function appendMergedGeometrySegment(
  merged: GeometryRangeSegment[],
  segment: GeometryRangeSegment,
): void {
  const previous = merged.at(-1)
  if (!previous || segment.left > previous.left + previous.width + RANGE_RECT_MERGE_EPSILON) {
    merged.push(segment)
    return
  }

  const right = Math.max(previous.left + previous.width, segment.left + segment.width)
  merged[merged.length - 1] = { left: previous.left, width: right - previous.left }
}

function xForOffset(geometry: RowGeometry, offset: number): number {
  const { offsets } = geometry
  const index = firstBoundaryAtOrAfterOffset(offsets, offset)
  if (offsets[index] === offset) return boundaryX(geometry, index)
  return boundaryX(geometry, clamp(index, 0, offsets.length - 1))
}

function firstBoundaryAtOrAfterOffset(offsets: Float64Array, offset: number): number {
  let low = 0
  let high = offsets.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (offsets[middle]! >= offset) {
      high = middle
      continue
    }

    low = middle + 1
  }

  return low
}

function offsetForX(view: ReadonlyVirtualizedView, lazy: RowGeometry, x: number): number {
  const geometry = resolveRowGeometry(view, lazy)
  const { offsets, xs, xOrder } = geometry
  const first = boundaryAtXRank(xOrder, 0)
  const last = boundaryAtXRank(xOrder, offsets.length - 1)
  if (x <= xs[first]!) return offsets[first]!
  if (x >= xs[last]!) return offsets[last]!

  const rank = firstBoundaryAtOrAfterX(xs, xOrder, x)
  const previous = boundaryAtXRank(xOrder, rank - 1)
  const next = boundaryAtXRank(xOrder, rank)
  if (x - xs[previous]! <= xs[next]! - x) return offsets[previous]!
  return offsets[next]!
}

const boundaryAtXRank = (xOrder: Uint32Array | null, rank: number): number =>
  xOrder ? xOrder[Math.max(0, rank)]! : Math.max(0, rank)

function firstBoundaryAtOrAfterX(xs: Float64Array, xOrder: Uint32Array | null, x: number): number {
  let low = 0
  let high = xs.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (xs[boundaryAtXRank(xOrder, middle)]! >= x) {
      high = middle
      continue
    }

    low = middle + 1
  }

  return low
}
