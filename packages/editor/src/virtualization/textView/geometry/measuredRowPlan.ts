import { BIDI_CONTROL_CODE_POINTS, RTL_BIDI_CHARACTER } from '@singapore-editor/core/internals'
import { segmentGraphemes, type TextSegment } from '@singapore-editor/core'

import { clamp } from '../../../style-utils'

import {
  rowLocalIndexForOffset,
  rowOffsetForLocalIndex,
} from '../../virtualizedTextViewInlineMapping'
import type {
  ReadonlyMountedVirtualizedTextRow,
  VirtualizedBidiRun,
  VirtualizedTextChunk,
  VirtualizedTextChunkPart,
  VirtualizedTextChunkTextPart,
} from '../../virtualizedTextViewTypes'
import { memoizedContainsRTL } from '../../virtualizedTextViewBidi'
import {
  measuredElementRect,
  measuredTextSegmentRect,
  measurementScratchFor,
  rowClientRectScale,
  rowLocalRect,
  type RowMeasurementContext,
} from './rowMeasurement'
import { type DomBoundary, domBoundaryForOffset, elementBoundary } from './chunkDom'
import {
  estimatedLocalRangeWidth,
  estimatedPrefixWidth,
  type DisplayCellMetrics,
} from './displayCellEstimates'

// Unicode bidirectional formatting characters (UAX #9).
const BidiControl = {
  ALM: 0x061c,
  LRM: 0x200e,
  RLM: 0x200f,
  LRE: 0x202a,
  RLE: 0x202b,
  PDF: 0x202c,
  LRO: 0x202d,
  RLO: 0x202e,
  LRI: 0x2066,
  RLI: 0x2067,
  FSI: 0x2068,
  PDI: 0x2069,
} as const

type MeasuredRowView = {
  readonly viewport: DisplayCellMetrics
  readonly rows: { readonly textRevision: number }
}

export const BIDI_BOUNDARY_EPSILON = 0.9

const BIDI_RECOVERED_SEAM_EPSILON = 1.1

const UNREAD_DIRECTIONAL_CARRIER = -2

const NO_DIRECTIONAL_CARRIER = -1

/**
 * Boundaries as two parallel arrays rather than one object per boundary: a row is rebuilt on every
 * scroll frame that remounts it, and a character-length object array plus a sorted copy of it is
 * garbage the collector pays for while the user is dragging.
 *
 * `offsets` ascends by construction. `xs` ascends with it for every row whose parts all measured,
 * so both directions binary-search the pair in place; `xOrder` carries the x ordering only for the
 * rows that interleave measured and estimated widths and can therefore step backwards.
 */
export type RowGeometry = {
  readonly offsets: Float64Array
  readonly xs: Float64Array
  /**
   * What is still owed on `xs`, or null once nothing is. A caret asks one row for one column, so
   * reading the row's every advance to answer it is the whole row's cost spent on a hundredth of
   * it. The plan holds what a boundary would be read from, and `xs` starts as sentinels that the
   * boundaries somebody actually asks about replace.
   */
  plan: MeasuredRowPlan | null
  /** Retained after a whole-row resolve so one-glyph consumers can reuse the measured unit box. */
  readonly unitPlan: MeasuredRowPlan | null
  xOrder: Uint32Array | null
  width: number
  /**
   * Flattened (x, visual column) pairs, ascending, that a calculated row extrapolated from — null
   * when it extrapolated from column zero alone. The inverse mapping has to start from the same
   * anchor the boundary did, or a hit test and the caret it places disagree about the same column.
   */
  readonly anchors: Float64Array | null
  bidiRuns: readonly VirtualizedBidiRun[] | null | undefined
}

/** No advance is ever NaN, so it is free to stand for a boundary that has not been read yet. */
const UNREAD = Number.NaN

const LOGICAL_START = 0

const LOGICAL_END = 1

type MeasuredUnitKind = 'text' | 'control' | 'widget'

/**
 * One advance a measured row is assembled from: a grapheme of a text part, a control glyph, or a
 * mounted replacement. Which offsets it spans follows from the text alone and costs no layout, so a
 * row can be laid out in units in full while none of them has been measured.
 */
type MeasuredUnit = {
  readonly kind: MeasuredUnitKind
  readonly node: Text | null
  readonly nodeOffset: number
  readonly nodeLength: number
  readonly element: HTMLElement | null
  readonly widthCells: number
  readonly localStart: number
  readonly localEnd: number
  /**
   * The unit this one follows inside its chunk, or -1 at a chunk's first. Only a unit that fails to
   * measure — or a replacement, which is placed rather than measured — needs it: it stands where
   * whatever precedes it ended, and that is the one direction a lazy read has to chase.
   */
  readonly previous: number
  /** Where the chunk begins, for a unit with nothing before it to stand after. */
  readonly chunkX: number
}

export type MeasuredRowPlan = {
  readonly view: MeasuredRowView
  readonly row: ReadonlyMountedVirtualizedTextRow
  readonly baseDirection: MeasuredUnitDirection
  readonly units: readonly MeasuredUnit[]
  readonly lefts: Float64Array
  readonly widths: Float64Array
  /** Per boundary: the unit whose edge stands there, or -1 for one no unit reaches. */
  readonly writerUnit: Int32Array
  readonly writerSide: Uint8Array
  readonly writerX: Float64Array
  readonly mightContainRTL: boolean
  measurement: RowMeasurementContext | null
  bidiFormattingStates: readonly BidiFormattingState[] | null
  readonly bidiUnitDirections: (MeasuredUnitDirection | null | undefined)[]
  readonly backwardDirectionalCarriers: Int32Array
  readonly forwardDirectionalCarriers: Int32Array
}

type PlanBuffer = {
  readonly offsets: Float64Array
  readonly writerUnit: Int32Array
  readonly writerSide: Uint8Array
  readonly writerX: Float64Array
  length: number
}

export type MeasuredUnitDirection = VirtualizedBidiRun['direction']

type DirectionalBoundaryUnit = {
  readonly direction: MeasuredUnitDirection
  readonly logicalEdge: 'start' | 'end'
  readonly unitIndex: number
}

type BidiFormattingState = {
  readonly kind: 'embedding' | 'isolate'
  readonly direction: MeasuredUnitDirection
  readonly override: MeasuredUnitDirection | null
}

type BidiDirectionalControlKind = 'none' | 'embedding-opener' | 'isolate-opener' | 'closer'

const dualCollapsedBidiPositionSupport = new WeakMap<
  Document,
  { readonly getClientRects: Range['getClientRects'] | undefined; readonly supported: boolean }
>()

/**
 * Kept per element rather than per row: a mounted replacement outlives the rows it is painted into,
 * and its advance is a property of the node, not of whichever row currently hosts it.
 */
const inlineWidgetWidths = new WeakMap<HTMLElement, number>()

/**
 * Bumped whenever any of those advances moves, and carried in the row geometry key so that a row
 * hosting a replacement retires everything keyed against it. Global rather than per element,
 * because the key is built from the row and a row does not know which nodes it is standing on.
 */
export let inlineWidgetWidthRevision = 0

/**
 * Reports whether the advance changed, so a caller that has just measured can tell whether anything
 * that already read this width has to read it again.
 */
export function setInlineWidgetMeasuredWidth(element: HTMLElement, width: number): boolean {
  if (inlineWidgetWidths.get(element) === width) return false

  inlineWidgetWidths.set(element, width)
  inlineWidgetWidthRevision += 1
  return true
}

export function rowMightContainRTL(
  view: MeasuredRowView,
  row: ReadonlyMountedVirtualizedTextRow,
): boolean {
  return memoizedContainsRTL(view, row)
}

export function boundaryPositionXsAtIndex(
  row: ReadonlyMountedVirtualizedTextRow,
  geometry: RowGeometry,
  index: number,
): readonly number[] {
  const offset = geometry.offsets[index]!
  const plan = geometry.unitPlan
  const boundaries = plan ? domBoundariesForGeometryIndex(row, plan, index, offset) : []
  const xs = plan ? collapsedBoundaryPositionXs(planMeasurement(plan), boundaries) : []
  if (xs.length > 0) return recoveredBidiBoundaryPositionXs(plan, index, offset, xs)
  if (plan) {
    const fallback = zeroRectBoundaryX(plan, index, offset)
    geometry.xs[index] = fallback
    return [fallback]
  }
  return [boundaryX(geometry, index)]
}

export function isBidiControlAtLocalIndex(
  row: ReadonlyMountedVirtualizedTextRow,
  local: number,
): boolean {
  const codePoint = row.text.codePointAt(local)
  return isBidiControlCodePoint(codePoint)
}

export function isBidiControlCodePoint(codePoint: number | undefined): boolean {
  return BIDI_CONTROL_CODE_POINTS.some((candidate) => candidate === codePoint)
}

function domBoundariesForGeometryIndex(
  row: ReadonlyMountedVirtualizedTextRow,
  plan: MeasuredRowPlan,
  geometryIndex: number,
  offset: number,
): readonly DomBoundary[] {
  const local = clamp(rowLocalIndexForOffset(row, offset), 0, row.text.length)
  const boundaries: DomBoundary[] = []
  const writer = plan.writerUnit[geometryIndex] ?? -1
  for (let unitIndex = writer - 1; unitIndex <= writer + 1; unitIndex += 1) {
    appendUnitDomBoundariesAtLocal(boundaries, plan.units[unitIndex], local)
  }
  if (boundaries.length > 0) return boundaries

  appendDomBoundary(boundaries, domBoundaryForOffset(row, offset))
  return boundaries
}

function appendUnitDomBoundariesAtLocal(
  boundaries: DomBoundary[],
  unit: MeasuredUnit | undefined,
  local: number,
): void {
  if (!unit) return
  if (unit.localStart === local) appendDomBoundary(boundaries, measuredUnitBoundary(unit, 'before'))
  if (unit.localEnd === local) appendDomBoundary(boundaries, measuredUnitBoundary(unit, 'after'))
}

function measuredUnitBoundary(unit: MeasuredUnit, side: 'before' | 'after'): DomBoundary | null {
  if (unit.node) {
    const offset = unit.nodeOffset + (side === 'after' ? unit.nodeLength : 0)
    return { node: unit.node, offset }
  }
  if (!unit.element) return null
  return elementBoundary(unit.element, side)
}

function appendDomBoundary(boundaries: DomBoundary[], candidate: DomBoundary | null): void {
  if (!candidate) return
  const duplicate = boundaries.some(
    (boundary) => boundary.node === candidate.node && boundary.offset === candidate.offset,
  )
  if (!duplicate) boundaries.push(candidate)
}

/**
 * Lays the row out in units without reading a single advance. Everything expensive is deferred to
 * `boundaryX`, which reads the one unit the asked-for boundary stands on — a caret on a paragraph
 * row costs one segment rect instead of one per grapheme in the paragraph.
 */
export function buildMeasuredRowGeometry(
  view: MeasuredRowView,
  row: ReadonlyMountedVirtualizedTextRow,
): RowGeometry {
  const buffer = createPlanBuffer(row)
  const units: MeasuredUnit[] = []
  for (const chunk of row.chunks) appendChunkPlan(buffer, units, view, row, chunk)
  if (buffer.length === 0) appendPlanBoundary(buffer, row.startOffset, -1, LOGICAL_START, 0)
  const mightContainRTL = rowMightContainRTL(view, row)

  const plan: MeasuredRowPlan = {
    view,
    row,
    baseDirection: mightContainRTL ? measuredRowBaseDirection(row) : 'ltr',
    units,
    lefts: new Float64Array(units.length).fill(UNREAD),
    widths: new Float64Array(units.length).fill(UNREAD),
    writerUnit: buffer.writerUnit.subarray(0, buffer.length),
    writerSide: buffer.writerSide.subarray(0, buffer.length),
    writerX: buffer.writerX.subarray(0, buffer.length),
    mightContainRTL,
    measurement: null,
    bidiFormattingStates: null,
    bidiUnitDirections: Array.from({ length: units.length }),
    backwardDirectionalCarriers: new Int32Array(units.length).fill(UNREAD_DIRECTIONAL_CARRIER),
    forwardDirectionalCarriers: new Int32Array(units.length).fill(UNREAD_DIRECTIONAL_CARRIER),
  }

  return {
    offsets: buffer.offsets.subarray(0, buffer.length),
    xs: new Float64Array(buffer.length).fill(UNREAD),
    plan,
    unitPlan: plan,
    xOrder: null,
    width: UNREAD,
    anchors: null,
    bidiRuns: undefined,
  }
}

function appendChunkPlan(
  buffer: PlanBuffer,
  units: MeasuredUnit[],
  view: MeasuredRowView,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
): void {
  const chunkX = estimatedPrefixWidth(view.viewport, row, chunk.localStart)
  appendPlanBoundary(
    buffer,
    rowOffsetForLocalIndex(row, chunk.localStart),
    -1,
    LOGICAL_START,
    chunkX,
  )

  let previous = -1
  for (const part of chunk.parts) {
    previous = appendPartPlan(buffer, units, row, part, previous, chunkX)
  }

  // A chunk that rendered nothing still ends where it began; one that rendered something ends where
  // its last unit does, which is the same edge that unit already wrote.
  appendPlanBoundary(
    buffer,
    rowOffsetForLocalIndex(row, chunk.localEnd),
    previous,
    LOGICAL_END,
    chunkX,
  )
}

function appendPartPlan(
  buffer: PlanBuffer,
  units: MeasuredUnit[],
  row: ReadonlyMountedVirtualizedTextRow,
  part: VirtualizedTextChunkPart,
  previous: number,
  chunkX: number,
): number {
  if (part.kind === 'text') {
    let last = previous
    for (const segment of segmentGraphemes(part.node.data)) {
      last = appendUnitPlan(buffer, units, row, textUnit(part, segment, last, chunkX))
    }

    return last
  }

  if (part.kind === 'control') {
    return appendUnitPlan(buffer, units, row, {
      kind: 'control',
      node: null,
      nodeOffset: 0,
      nodeLength: 0,
      element: part.element,
      widthCells: part.widthCells,
      localStart: part.localStart,
      localEnd: part.localEnd,
      previous,
      chunkX,
    })
  }

  return appendUnitPlan(buffer, units, row, {
    kind: 'widget',
    node: null,
    nodeOffset: 0,
    nodeLength: 0,
    element: part.element,
    widthCells: 0,
    localStart: part.localStart,
    localEnd: part.localEnd,
    previous,
    chunkX,
  })
}

function textUnit(
  part: VirtualizedTextChunkTextPart,
  segment: TextSegment,
  previous: number,
  chunkX: number,
): MeasuredUnit {
  const localStart = part.localStart + segment.index
  return {
    kind: 'text',
    node: part.node,
    nodeOffset: segment.index,
    nodeLength: segment.segment.length,
    element: null,
    widthCells: 0,
    localStart,
    localEnd: localStart + segment.segment.length,
    previous,
    chunkX,
  }
}

function appendUnitPlan(
  buffer: PlanBuffer,
  units: MeasuredUnit[],
  row: ReadonlyMountedVirtualizedTextRow,
  unit: MeasuredUnit,
): number {
  const index = units.length
  units.push(unit)
  appendPlanBoundary(
    buffer,
    rowOffsetForLocalIndex(row, unit.localStart),
    index,
    LOGICAL_START,
    UNREAD,
  )
  appendPlanBoundary(buffer, rowOffsetForLocalIndex(row, unit.localEnd), index, LOGICAL_END, UNREAD)
  return index
}

/** Sized once against the same bound `createBoundaryBuffer` is, and appended to the same way. */
function createPlanBuffer(row: ReadonlyMountedVirtualizedTextRow): PlanBuffer {
  const capacity = mountedBoundaryCapacity(row)
  return {
    offsets: new Float64Array(capacity),
    writerUnit: new Int32Array(capacity),
    writerSide: new Uint8Array(capacity),
    writerX: new Float64Array(capacity),
    length: 0,
  }
}

/**
 * Where two units meet, the later unit addresses the boundary from the character that starts there.
 * This is observable at a text-node seam inside a BiDi run: the end of the earlier node and the
 * start of the later one are the same logical offset but can be different legitimate visual edges.
 */
function appendPlanBoundary(
  buffer: PlanBuffer,
  offset: number,
  unit: number,
  side: number,
  x: number,
): void {
  const last = buffer.length - 1
  const at = last >= 0 && buffer.offsets[last] === offset ? last : buffer.length
  buffer.offsets[at] = offset
  buffer.writerUnit[at] = unit
  buffer.writerSide[at] = side
  buffer.writerX[at] = x
  if (at === buffer.length) buffer.length += 1
}

export function boundaryX(geometry: RowGeometry, index: number): number {
  const cached = geometry.xs[index]
  if (cached === undefined) return 0
  if (!Number.isNaN(cached)) return cached

  const plan = geometry.plan
  if (!plan) return 0

  if (plan.mightContainRTL) {
    const browserX = browserBoundaryX(plan, geometry.offsets[index]!, index)
    geometry.xs[index] = browserX
    return browserX
  }

  const unit = plan.writerUnit[index]!
  const x =
    unit < 0
      ? plan.writerX[index]!
      : resolvedUnitLogicalEdge(plan, unit, plan.writerSide[index] === LOGICAL_END)
  geometry.xs[index] = x
  return x
}

function resolvedUnitLogicalEdge(plan: MeasuredRowPlan, unit: number, logicalEnd: boolean): number {
  resolveUnit(plan, unit)
  const left = plan.lefts[unit]!
  return logicalEnd ? left + plan.widths[unit]! : left
}

function browserBoundaryX(plan: MeasuredRowPlan, offset: number, index: number): number {
  const boundary = domBoundaryForOffset(plan.row, offset)
  const xs = boundary ? collapsedBoundaryXs(planMeasurement(plan), boundary) : []
  if (xs.length > 0) return Math.min(...xs)
  return zeroRectBoundaryX(plan, index, offset)
}

function collapsedBoundaryXs(
  measurement: RowMeasurementContext,
  boundary: DomBoundary,
): readonly number[] {
  const scratch = measurementScratchFor(
    boundary.node.ownerDocument ?? measurement.row.element.ownerDocument,
  )
  scratch.range.setStart(boundary.node, boundary.offset)
  scratch.range.collapse(true)
  const xs = Array.from(
    scratch.range.getClientRects(),
    (rect) => rowLocalRect(measurement, rect).left,
  )
  scratch.range.selectNodeContents(scratch.parking)
  return xs
}

function collapsedBoundaryPositionXs(
  measurement: RowMeasurementContext,
  boundaries: readonly DomBoundary[],
): readonly number[] {
  const positions: number[] = []
  for (const boundary of boundaries) {
    appendDistinctBoundaryPositions(positions, collapsedBoundaryXs(measurement, boundary))
  }
  positions.sort((left, right) => left - right)
  return positions
}

function appendDistinctBoundaryPositions(positions: number[], candidates: readonly number[]): void {
  for (const candidate of candidates) appendDistinctBoundaryPosition(positions, candidate)
}

function appendDistinctBoundaryPosition(positions: number[], candidate: number): void {
  if (positions.some((position) => Math.abs(position - candidate) <= BIDI_BOUNDARY_EPSILON)) return
  positions.push(candidate)
}

/**
 * Chromium exposes both visual caret positions at a logical BiDi boundary from one collapsed Range.
 * Gecko and WebKit expose only one. A non-empty grapheme Range is consistent across those engines,
 * so recover the missing position from the logical edge of the units on either side. Ordinary
 * boundaries still collapse to one position because both units resolve to the same direction.
 */
function recoveredBidiBoundaryPositionXs(
  plan: MeasuredRowPlan | null,
  geometryIndex: number,
  offset: number,
  collapsedXs: readonly number[],
): readonly number[] {
  if (!plan?.mightContainRTL || collapsedXs.length !== 1) return collapsedXs
  if (engineSupportsDualCollapsedBidiPositions(plan.row.element.ownerDocument)) return collapsedXs

  const local = rowLocalIndexForOffset(plan.row, offset)
  const precedingIndex = unitIndexAtBoundarySide(plan, geometryIndex, local, 'preceding')
  const followingIndex = unitIndexAtBoundarySide(plan, geometryIndex, local, 'following')
  if (precedingIndex === null || followingIndex === null) return collapsedXs
  if (plan.units[precedingIndex]!.kind === 'widget') return collapsedXs
  if (plan.units[followingIndex]!.kind === 'widget') return collapsedXs

  const preceding = directionalBoundaryUnit(plan, precedingIndex, 'preceding')
  const following = directionalBoundaryUnit(plan, followingIndex, 'following')
  if (!preceding || !following) return collapsedXs

  const positions: number[] = []
  appendDirectionalBoundaryEdge(positions, plan, preceding)
  appendDirectionalBoundaryEdge(positions, plan, following)
  if (positions.length === 0) return collapsedXs
  if (recoveredEdgesShareSeam(preceding, following, positions)) {
    return recoveredSameDirectionSeamXs(positions, collapsedXs)
  }
  positions.sort((left, right) => left - right)
  return positions
}

function recoveredEdgesShareSeam(
  preceding: DirectionalBoundaryUnit,
  following: DirectionalBoundaryUnit,
  positions: readonly number[],
): boolean {
  if (preceding.direction !== following.direction || positions.length !== 2) return false
  return Math.abs(positions[0]! - positions[1]!) <= BIDI_RECOVERED_SEAM_EPSILON
}

function recoveredSameDirectionSeamXs(
  derived: readonly number[],
  collapsed: readonly number[],
): readonly number[] {
  const raw = collapsed[0]!
  const rawMatches = derived.some(
    (candidate) => Math.abs(candidate - raw) <= BIDI_RECOVERED_SEAM_EPSILON,
  )
  return rawMatches ? collapsed : [derived[0]!]
}

export function engineSupportsDualCollapsedBidiPositions(document: Document): boolean {
  const getClientRects = document.defaultView?.Range.prototype.getClientRects
  const cached = dualCollapsedBidiPositionSupport.get(document)
  if (cached && cached.getClientRects === getClientRects) return cached.supported

  const parent = document.body ?? document.documentElement
  if (!parent) return true

  const probe = document.createElement('span')
  const node = document.createTextNode('aאb')
  probe.style.cssText =
    'position:absolute;left:-10000px;top:-10000px;visibility:hidden;white-space:pre;direction:ltr'
  probe.append(node)
  parent.append(probe)

  const range = document.createRange()
  range.setStart(node, 1)
  range.collapse(true)
  const supported = range.getClientRects().length >= 2
  probe.remove()
  dualCollapsedBidiPositionSupport.set(document, { getClientRects, supported })
  return supported
}

function measuredRowBaseDirection(row: ReadonlyMountedVirtualizedTextRow): MeasuredUnitDirection {
  const window = row.element.ownerDocument.defaultView
  if (!window) return 'ltr'
  return window.getComputedStyle(row.element).direction === 'rtl' ? 'rtl' : 'ltr'
}

function directionalBoundaryUnit(
  plan: MeasuredRowPlan,
  immediate: number,
  side: 'preceding' | 'following',
): DirectionalBoundaryUnit | null {
  const direction = measuredUnitDirection(plan, immediate)
  if (!direction) return null

  const immediateUnit = plan.units[immediate]!
  const control = bidiDirectionalControlKind(plan.row, immediateUnit)
  const step = directionalCarrierStep(control, side)
  const unitIndex = directionalEdgeCarrierIndex(plan, immediate, step, direction)
  if (unitIndex === null) return null

  const logicalEdge = directionalCarrierLogicalEdge(control, side)
  return { direction, logicalEdge, unitIndex }
}

function directionalCarrierStep(
  control: BidiDirectionalControlKind,
  side: 'preceding' | 'following',
): -1 | 1 {
  if (control === 'isolate-opener') return -1
  if (control !== 'none') return 1
  return side === 'preceding' ? -1 : 1
}

function directionalCarrierLogicalEdge(
  control: BidiDirectionalControlKind,
  side: 'preceding' | 'following',
): 'start' | 'end' {
  if (control === 'isolate-opener') return 'end'
  if (control !== 'none') return 'start'
  return side === 'preceding' ? 'end' : 'start'
}

function unitIndexAtBoundarySide(
  plan: MeasuredRowPlan,
  geometryIndex: number,
  local: number,
  side: 'preceding' | 'following',
): number | null {
  const writer = plan.writerUnit[geometryIndex] ?? -1
  for (let unitIndex = writer - 1; unitIndex <= writer + 1; unitIndex += 1) {
    const unit = plan.units[unitIndex]
    if (!unit) continue
    if (side === 'preceding' && unit.localEnd === local) return unitIndex
    if (side === 'following' && unit.localStart === local) return unitIndex
  }
  return null
}

function directionalEdgeCarrierIndex(
  plan: MeasuredRowPlan,
  start: number,
  step: -1 | 1,
  direction: MeasuredUnitDirection,
): number | null {
  if (measuredUnitDirection(plan, start) !== direction) return null

  const carriers = step === -1 ? plan.backwardDirectionalCarriers : plan.forwardDirectionalCarriers
  const cached = carriers[start]!
  if (cached !== UNREAD_DIRECTIONAL_CARRIER) {
    return cached === NO_DIRECTIONAL_CARRIER ? null : cached
  }

  return resolveDirectionalCarrier(plan, start, step, direction, carriers)
}

function resolveDirectionalCarrier(
  plan: MeasuredRowPlan,
  start: number,
  step: -1 | 1,
  direction: MeasuredUnitDirection,
  carriers: Int32Array,
): number | null {
  const visited: number[] = []
  let result = NO_DIRECTIONAL_CARRIER
  for (let unitIndex = start; unitIndex >= 0 && unitIndex < plan.units.length; unitIndex += step) {
    if (measuredUnitDirection(plan, unitIndex) !== direction) break

    const cached = carriers[unitIndex]!
    if (cached !== UNREAD_DIRECTIONAL_CARRIER) {
      result = cached
      break
    }

    visited.push(unitIndex)
    if (!directionalUnitRect(plan, unitIndex)) continue
    result = unitIndex
    break
  }
  for (const unitIndex of visited) carriers[unitIndex] = result
  return result === NO_DIRECTIONAL_CARRIER ? null : result
}

function appendDirectionalBoundaryEdge(
  positions: number[],
  plan: MeasuredRowPlan,
  unit: DirectionalBoundaryUnit,
): void {
  const rect = directionalUnitRect(plan, unit.unitIndex)
  if (!rect) return

  const logicalEnd = unit.logicalEdge === 'end'
  const physicalRight = logicalEnd === (unit.direction === 'ltr')
  appendDistinctBoundaryPosition(positions, physicalRight ? rect.right : rect.left)
}

export function measuredUnitDirection(
  plan: MeasuredRowPlan,
  unitIndex: number,
): MeasuredUnitDirection | null {
  const cached = plan.bidiUnitDirections[unitIndex]
  if (cached !== undefined) return cached

  const direction = resolveMeasuredUnitDirection(plan, unitIndex)
  plan.bidiUnitDirections[unitIndex] = direction
  return direction
}

function resolveMeasuredUnitDirection(
  plan: MeasuredRowPlan,
  unitIndex: number,
): MeasuredUnitDirection | null {
  const unit = plan.units[unitIndex]
  if (!unit) return null

  const formatting = bidiFormattingStateForUnit(plan, unitIndex)
  const control = bidiDirectionalControlKind(plan.row, unit)
  const formatted = control === 'none' ? formatting.override : formatting.direction
  const intrinsic = formatted ?? intrinsicMeasuredUnitDirection(plan.row, unit)
  const topology = measuredUnitTopologyDirection(plan, unitIndex)
  if (!intrinsic && !topology) return formatting.direction
  if (!topology || topology === intrinsic) return intrinsic ?? topology
  if (!intrinsic) return topology
  if (hasTopologyPeerWithDirection(plan, unitIndex, topology, intrinsic)) return topology
  return intrinsic
}

function bidiFormattingStateForUnit(plan: MeasuredRowPlan, unitIndex: number): BidiFormattingState {
  const states = plan.bidiFormattingStates ?? buildBidiFormattingStates(plan)
  plan.bidiFormattingStates = states
  return states[unitIndex] ?? baseBidiFormattingState(plan)
}

function buildBidiFormattingStates(plan: MeasuredRowPlan): readonly BidiFormattingState[] {
  const stack: BidiFormattingState[] = []
  const isolateIndexes: number[] = []
  const states: BidiFormattingState[] = []
  const fsiDirections = buildFsiDirections(plan)
  for (let unitIndex = 0; unitIndex < plan.units.length; unitIndex += 1) {
    appendBidiFormattingState(states, stack, isolateIndexes, plan, fsiDirections, unitIndex)
  }
  return states
}

function appendBidiFormattingState(
  states: BidiFormattingState[],
  stack: BidiFormattingState[],
  isolateIndexes: number[],
  plan: MeasuredRowPlan,
  fsiDirections: readonly (MeasuredUnitDirection | null)[],
  unitIndex: number,
): void {
  const unit = plan.units[unitIndex]!
  const codePoint = measuredUnitCodePoint(plan.row, unit)
  if (codePoint === BidiControl.PDF) popBidiEmbedding(stack)
  if (codePoint === BidiControl.PDI) popBidiIsolate(stack, isolateIndexes)

  const outer = stack.at(-1) ?? baseBidiFormattingState(plan)
  const opener = bidiFormattingOpener(plan, fsiDirections, unitIndex, codePoint)
  const current = opener?.kind === 'embedding' ? opener : outer
  states.push(current)
  if (!opener) return
  if (opener.kind === 'isolate') isolateIndexes.push(stack.length)
  stack.push(opener)
}

function baseBidiFormattingState(plan: MeasuredRowPlan): BidiFormattingState {
  return { kind: 'embedding', direction: plan.baseDirection, override: null }
}

function bidiFormattingOpener(
  plan: MeasuredRowPlan,
  fsiDirections: readonly (MeasuredUnitDirection | null)[],
  unitIndex: number,
  codePoint: number | undefined,
): BidiFormattingState | null {
  if (codePoint === BidiControl.LRE) return { kind: 'embedding', direction: 'ltr', override: null }
  if (codePoint === BidiControl.RLE) return { kind: 'embedding', direction: 'rtl', override: null }
  if (codePoint === BidiControl.LRO) return { kind: 'embedding', direction: 'ltr', override: 'ltr' }
  if (codePoint === BidiControl.RLO) return { kind: 'embedding', direction: 'rtl', override: 'rtl' }
  if (codePoint === BidiControl.LRI) return { kind: 'isolate', direction: 'ltr', override: null }
  if (codePoint === BidiControl.RLI) return { kind: 'isolate', direction: 'rtl', override: null }
  if (codePoint !== BidiControl.FSI) return null

  const direction = fsiDirections[unitIndex] ?? plan.baseDirection
  return { kind: 'isolate', direction, override: null }
}

function buildFsiDirections(plan: MeasuredRowPlan): readonly (MeasuredUnitDirection | null)[] {
  const directions: (MeasuredUnitDirection | null)[] = Array.from(
    { length: plan.units.length },
    () => null,
  )
  const isolates: (number | null)[] = []
  for (let unitIndex = 0; unitIndex < plan.units.length; unitIndex += 1) {
    const unit = plan.units[unitIndex]!
    const codePoint = measuredUnitCodePoint(plan.row, unit)
    if (codePoint === BidiControl.PDI) {
      isolates.pop()
      continue
    }
    if (
      codePoint === BidiControl.LRI ||
      codePoint === BidiControl.RLI ||
      codePoint === BidiControl.FSI
    ) {
      isolates.push(codePoint === BidiControl.FSI ? unitIndex : null)
      continue
    }

    const fsiIndex = isolates.at(-1)
    if (fsiIndex === undefined || fsiIndex === null || directions[fsiIndex]) continue
    directions[fsiIndex] = directStrongDirection(codePoint)
  }
  return directions
}

function directStrongDirection(codePoint: number | undefined): MeasuredUnitDirection | null {
  if (codePoint === undefined) return null
  const character = String.fromCodePoint(codePoint)
  if (RTL_BIDI_CHARACTER.test(character)) return 'rtl'
  if (codePoint === BidiControl.LRM || /\p{Letter}/u.test(character)) return 'ltr'
  return null
}

function measuredUnitCodePoint(
  row: ReadonlyMountedVirtualizedTextRow,
  unit: MeasuredUnit,
): number | undefined {
  if (unit.kind !== 'text') return undefined
  return row.text.codePointAt(unit.localStart)
}

function popBidiEmbedding(stack: BidiFormattingState[]): void {
  if (stack.at(-1)?.kind === 'embedding') stack.pop()
}

function popBidiIsolate(stack: BidiFormattingState[], isolateIndexes: number[]): void {
  const index = isolateIndexes.pop()
  if (index !== undefined) stack.length = index
}

function bidiDirectionalControlKind(
  row: ReadonlyMountedVirtualizedTextRow,
  unit: MeasuredUnit,
): BidiDirectionalControlKind {
  const codePoint = measuredUnitCodePoint(row, unit)
  if (codePoint === BidiControl.PDF || codePoint === BidiControl.PDI) return 'closer'
  if (
    codePoint === BidiControl.LRI ||
    codePoint === BidiControl.RLI ||
    codePoint === BidiControl.FSI
  ) {
    return 'isolate-opener'
  }
  if (codePoint === BidiControl.LRE || codePoint === BidiControl.RLE) return 'embedding-opener'
  if (codePoint === BidiControl.LRO || codePoint === BidiControl.RLO) return 'embedding-opener'
  return 'none'
}

function measuredUnitTopologyDirection(
  plan: MeasuredRowPlan,
  unitIndex: number,
): MeasuredUnitDirection | null {
  const previous = topologyDirectionBetweenUnits(plan, unitIndex - 1, unitIndex)
  const following = topologyDirectionBetweenUnits(plan, unitIndex, unitIndex + 1)
  if (!previous) return following
  if (!following || following === previous) return previous
  return null
}

function hasTopologyPeerWithDirection(
  plan: MeasuredRowPlan,
  unitIndex: number,
  topology: MeasuredUnitDirection,
  intrinsic: MeasuredUnitDirection,
): boolean {
  return (
    isTopologyPeerWithDirection(plan, unitIndex, unitIndex - 1, topology, intrinsic) ||
    isTopologyPeerWithDirection(plan, unitIndex, unitIndex + 1, topology, intrinsic)
  )
}

function isTopologyPeerWithDirection(
  plan: MeasuredRowPlan,
  unitIndex: number,
  peerIndex: number,
  topology: MeasuredUnitDirection,
  intrinsic: MeasuredUnitDirection,
): boolean {
  const leftIndex = Math.min(unitIndex, peerIndex)
  const rightIndex = Math.max(unitIndex, peerIndex)
  if (topologyDirectionBetweenUnits(plan, leftIndex, rightIndex) !== topology) return false
  if (peerIndex < 0 || peerIndex >= plan.units.length) return false
  return intrinsicMeasuredUnitDirection(plan.row, plan.units[peerIndex]!) === intrinsic
}

function topologyDirectionBetweenUnits(
  plan: MeasuredRowPlan,
  leftIndex: number,
  rightIndex: number,
): MeasuredUnitDirection | null {
  const left = directionalUnitRect(plan, leftIndex)
  const right = directionalUnitRect(plan, rightIndex)
  if (!left || !right) return null

  const ltrDistance = Math.abs(left.right - right.left)
  const rtlDistance = Math.abs(right.right - left.left)
  const closest = Math.min(ltrDistance, rtlDistance)
  if (closest > BIDI_BOUNDARY_EPSILON * 2) return null
  if (Math.abs(ltrDistance - rtlDistance) <= BIDI_BOUNDARY_EPSILON) return null
  return ltrDistance < rtlDistance ? 'ltr' : 'rtl'
}

function directionalUnitRect(
  plan: MeasuredRowPlan,
  unitIndex: number,
): { readonly left: number; readonly right: number } | null {
  const unit = plan.units[unitIndex]
  if (!unit || isBidiControlAtLocalIndex(plan.row, unit.localStart)) return null

  const elementRect =
    unit.kind === 'widget' && unit.element
      ? measuredElementRect(planMeasurement(plan), unit.element)
      : null
  if (elementRect) return { left: elementRect.left, right: elementRect.left + elementRect.width }

  resolveUnit(plan, unitIndex)
  const left = plan.lefts[unitIndex]!
  const width = plan.widths[unitIndex]!
  if (!Number.isFinite(left) || width <= BIDI_BOUNDARY_EPSILON) return null
  return { left, right: left + width }
}

function intrinsicMeasuredUnitDirection(
  row: ReadonlyMountedVirtualizedTextRow,
  unit: MeasuredUnit,
): MeasuredUnitDirection | null {
  if (unit.kind !== 'text') return null

  const text = row.text.slice(unit.localStart, unit.localEnd)
  if (RTL_BIDI_CHARACTER.test(text)) return 'rtl'
  if (/[\p{Letter}\p{Number}]/u.test(text)) return 'ltr'
  return bidiControlDirection(text.codePointAt(0))
}

function bidiControlDirection(codePoint: number | undefined): MeasuredUnitDirection | null {
  if (codePoint === BidiControl.ALM || codePoint === BidiControl.RLM) return 'rtl'
  if (
    codePoint === BidiControl.RLE ||
    codePoint === BidiControl.RLO ||
    codePoint === BidiControl.RLI
  )
    return 'rtl'
  if (codePoint === BidiControl.LRM || codePoint === BidiControl.LRE) return 'ltr'
  if (codePoint === BidiControl.LRO || codePoint === BidiControl.LRI) return 'ltr'
  return null
}

function zeroRectBoundaryX(plan: MeasuredRowPlan, index: number, offset: number): number {
  const local = rowLocalIndexForOffset(plan.row, offset)
  const preceding = adjacentTextBoundary(plan, index, local, 'preceding')
  if (preceding !== null) return preceding

  const following = adjacentTextBoundary(plan, index, local, 'following')
  if (following !== null) return following

  const unitIndex = plan.writerUnit[index]!
  const unit = unitIndex >= 0 ? plan.units[unitIndex] : null
  const measured = unit?.element ? measuredElementRect(planMeasurement(plan), unit.element) : null
  if (measured)
    return plan.writerSide[index] === LOGICAL_END ? measured.left + measured.width : measured.left
  return plan.writerX[index] ?? 0
}

function adjacentTextBoundary(
  plan: MeasuredRowPlan,
  geometryIndex: number,
  local: number,
  side: 'preceding' | 'following',
): number | null {
  const writer = plan.writerUnit[geometryIndex] ?? -1
  for (let unitIndex = writer - 1; unitIndex <= writer + 1; unitIndex += 1) {
    const unit = plan.units[unitIndex]
    if (!isAdjacentTextUnit(unit, local, side)) continue
    return collapsedTextBoundaryX(plan, unit, side)
  }
  return null
}

function isAdjacentTextUnit(
  unit: MeasuredUnit | undefined,
  local: number,
  side: 'preceding' | 'following',
): unit is MeasuredUnit & { readonly node: Text } {
  if (unit?.kind !== 'text' || !unit.node) return false
  return side === 'preceding' ? unit.localEnd === local : unit.localStart === local
}

function collapsedTextBoundaryX(
  plan: MeasuredRowPlan,
  unit: MeasuredUnit & { readonly node: Text },
  side: 'preceding' | 'following',
): number | null {
  const offset = side === 'preceding' ? unit.nodeOffset + unit.nodeLength : unit.nodeOffset
  const xs = collapsedBoundaryXs(planMeasurement(plan), { node: unit.node, offset })
  return xs.length > 0 ? Math.min(...xs) : null
}

/**
 * A measured advance stands at an absolute position in the row, so almost every unit answers from
 * its own rect alone. Only the ones with no rect to read — a replacement, whose drawn width is a
 * property of the mounted node rather than of the span it covers, or a segment the engine reports
 * empty — stand after whatever precedes them, and those walk backwards until something does.
 */
export function resolveUnit(plan: MeasuredRowPlan, index: number): void {
  if (!Number.isNaN(plan.lefts[index]!)) return

  const placed: number[] = []
  let current = index
  while (current >= 0 && Number.isNaN(plan.lefts[current]!)) {
    const measured = measuredUnitRect(plan, plan.units[current]!)
    if (measured) {
      plan.lefts[current] = measured.left
      plan.widths[current] = measured.width
      break
    }

    placed.push(current)
    current = plan.units[current]!.previous
  }

  for (let at = placed.length - 1; at >= 0; at -= 1) {
    const unitIndex = placed[at]!
    const unit = plan.units[unitIndex]!
    plan.lefts[unitIndex] =
      unit.previous >= 0 ? plan.lefts[unit.previous]! + plan.widths[unit.previous]! : unit.chunkX
    plan.widths[unitIndex] = estimatedUnitWidth(plan, unit)
  }
}

function measuredUnitRect(
  plan: MeasuredRowPlan,
  unit: MeasuredUnit,
): { readonly left: number; readonly width: number } | null {
  if (unit.kind === 'widget') return null
  if (unit.kind === 'control') return measuredElementRect(planMeasurement(plan), unit.element!)
  return measuredTextSegmentRect(
    planMeasurement(plan),
    unit.node!,
    unit.nodeOffset,
    unit.nodeLength,
  )
}

/**
 * What a unit advances by when it has no rect of its own. A rendered replacement is the interesting
 * one: the columns it covers say nothing about how wide it draws, so its advance is the width the
 * mount observed — one rect per resize rather than one per read, and a width even while the row is
 * off-screen. Until something has measured it at all, the placeholder text's own width stands in.
 */
function estimatedUnitWidth(plan: MeasuredRowPlan, unit: MeasuredUnit): number {
  const { view, row } = plan
  if (unit.kind === 'control') return unit.widthCells * view.viewport.metrics.characterWidth

  const estimated = estimatedLocalRangeWidth(view.viewport, row, unit.localStart, unit.localEnd)
  if (unit.kind !== 'widget') return estimated
  return inlineWidgetWidths.get(unit.element!) ?? estimated
}

/**
 * Sampled at the first advance the row is asked for rather than when the plan is laid out, so a row
 * nobody measures into never reads a layout box at all. The factor is a ratio of two boxes and so
 * survives the row being scrolled, which is the only thing that moves it without retiring the plan.
 */
function planMeasurement(plan: MeasuredRowPlan): RowMeasurementContext {
  const current = plan.measurement
  if (current) return current

  const measurement = { row: plan.row, scale: rowClientRectScale(plan.row) }
  plan.measurement = measurement
  return measurement
}

// Text parts contribute at most one boundary per UTF-16 unit plus their end.
// Widgets and gaps between chunks contribute endpoints without allocating for offscreen text.
export function mountedBoundaryCapacity(row: ReadonlyMountedVirtualizedTextRow): number {
  let capacity = 1
  for (const chunk of row.chunks) {
    capacity += 2
    for (const part of chunk.parts) {
      capacity += part.kind === 'text' ? part.node.length + 1 : 2
    }
  }
  return capacity
}
