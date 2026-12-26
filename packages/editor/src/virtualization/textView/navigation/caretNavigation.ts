import type { EditorMarkerHit, EditorPointHit } from '../../../pointQueries'
import { markerAtRowX } from '../../virtualizedTextViewHiddenCharacters'
import { clamp } from '../../../style-utils'
import { contentReadingBounds } from '../../viewport/contentLayout'
import { isElementNode } from '../../../dom'
import { pointViewport } from '../../viewport/pointViewport'
import {
  type TextContent,
  SelectionAffinity,
  nextGraphemeBoundary,
  previousGraphemeBoundary,
} from '@singapore-editor/core'
import {
  SelectionGoal,
  BIDI_CONTROL_CODE_POINTS,
  isSimpleRowText,
} from '@singapore-editor/core/internals'

import { hitTestBoundaryFromPoint } from '../../virtualizedTextViewHelpers'
import {
  lineEndOffset,
  lineStartOffset,
  offsetForViewportColumn,
  rowForCaretPosition,
  rowForViewportY,
  scrollOffsetForPoint,
  rowTop,
  visualColumnForOffset,
} from '../../virtualizedTextViewLayout'
import {
  boundaryAffinityForX,
  boundaryPositionXs,
  boundaryPositionXsForAffinity,
  homogeneousRtlCaretAtRowEdge,
  homogeneousRtlCaretMoveInRow,
  isBidiMeasurementRefusalRow,
  offsetFromDomBoundary,
  rowLocalXFromClientPoint,
  rowHasOnlyBidiControls,
  rowMightContainRTL,
  rowTextExtent,
  unitRectForOffset,
  visualCaretAtRowEdge,
  visualCaretMoveInRow,
  xToOffset,
  type VisualCaretTarget,
  type VisualRowCaretMove,
} from '../../virtualizedTextViewGeometry'
import {
  rowLocalIndexForOffset,
  rowOffsetForLocalIndex,
} from '../../virtualizedTextViewInlineMapping'

import {
  gutterWidth,
  viewportPointMetrics,
  visibleGutterWidth,
} from '../../virtualizedTextViewRows'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import type {
  DocumentWithCaretHitTesting,
  MountedVirtualizedTextRow,
  VirtualizedBidiSelectionAnchor,
  VirtualizedTextHitPosition,
} from '../../virtualizedTextViewTypes'
import { VirtualizedTextViewScrollMode } from '../../virtualizedTextViewTypes'
import { HorizontalDirection } from '../../../text/horizontalDirection'
import { CssKeyword } from '../../../runtime/cssKeywords'

export type VerticalSelectionGoal = Exclude<SelectionGoal, { readonly kind: 'none' }>

type BidiExtremalBoundaryCache = {
  readonly geometry: unknown
  readonly left: number
  readonly right: number
}

type BidiVisualOrientationCache = {
  readonly geometry: unknown
  readonly startOnLeft: boolean
}

const bidiExtremalBoundaryCaches = new WeakMap<HTMLElement, BidiExtremalBoundaryCache>()

const bidiVisualOrientationCaches = new WeakMap<HTMLElement, BidiVisualOrientationCache>()

const BIDI_WINDOWED_VISUAL_MOVE_MIN_TEXT_LENGTH = 64

const BIDI_VISUAL_MOVE_EPSILON = 0.9

const BIDI_VISUAL_PROBE_INITIAL_DELTA = 0.5

const BIDI_VISUAL_PROBE_MAX_STEPS = 24

const BIDI_VISUAL_PROBE_REFINEMENTS = 4

const BIDI_VISUAL_PROBE_VIEWPORT_INSET = 2

const AUXILIARY_CARET_HIT_SELECTOR = [
  '.editor-virtualized-caret',
  '.editor-virtualized-caret-layer',
  '.editor-virtualized-selection-layer',
  '.editor-virtualized-hidden-character-layer',
  '.editor-virtualized-fold-placeholder',
].join(',')

type HiddenCaretHitElement = {
  readonly element: HTMLElement
  readonly visibility: string
}

type BidiVisualProbeContext = {
  readonly view: VirtualizedTextViewInternal
  readonly row: MountedVirtualizedTextRow
  readonly positionsByOffset: Map<number, readonly number[]>
  readonly originOffset: number
  readonly originX: number
  readonly direction: 'left' | 'right'
}

type BidiVisualProbe = {
  readonly target: VisualCaretTarget
  readonly x: number
}

export function locatePoint(
  view: VirtualizedTextViewInternal,
  clientX: number,
  clientY: number,
  clamp = false,
) {
  if (view.provisional) return null
  const bounds = pointViewport(view.scrollElement)
  const readingBounds =
    view.viewport.scrollMode === VirtualizedTextViewScrollMode.content
      ? contentReadingBounds(view.scrollElement)
      : bounds
  if (
    !clamp &&
    (clientX < readingBounds.left ||
      clientX >= readingBounds.right ||
      clientY < Math.max(bounds.top, readingBounds.top) ||
      clientY >= Math.min(bounds.bottom, readingBounds.bottom))
  )
    return null
  const metrics = viewportPointMetrics(view, clientX, clientY)
  const index = rowForViewportY(view, metrics.y)
  const y = scrollOffsetForPoint(view) + metrics.y
  if (
    !clamp &&
    (y < rowTop(view, index) || y >= rowTop(view, index) + view.viewport.metrics.rowHeight)
  )
    return null
  const row = view.rows.model.projection.getRowMetrics(index)
  return row ? { bounds, metrics, row } : null
}

type ViewportPointMetrics = ReturnType<typeof viewportPointMetrics>

function textHitPosition(
  offset: number,
  affinity: SelectionAffinity,
  displayRow: number,
  rowX: number,
): VirtualizedTextHitPosition {
  return { offset, affinity, displayRow, rowX }
}

function textHitPositionAtRowX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  rowX: number,
): VirtualizedTextHitPosition | null {
  if (rowMightContainRTL(view, row)) return bidiTextHitPositionAtRowX(view, row, rowX)

  const hit = initialTextOffsetAtRowX(view, row, rowX)
  if (hit === null) return null

  const offset = closestTextOffsetNearHit(view, row, hit, rowX)
  return textHitPosition(offset, endpointAffinity(row, offset), row.index, rowX)
}

function initialTextOffsetAtRowX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  rowX: number,
): number | null {
  // Calculated rows answer without touching layout. Measured rows must not fall through to xToOffset:
  // resolving that inverse reads every boundary in the row, while the browser already has the hit.
  if (!row.inlineMapping && isSimpleRowText(row)) return xToOffset(view, row, rowX)
  return hitTestBidiVisualProbeAtLocalX(view, row, rowX)
}

function closestTextOffsetNearHit(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  hit: number,
  rowX: number,
): number {
  const localHit = rowLocalIndexForOffset(row, hit)
  let closest = hit
  let distance = Number.POSITIVE_INFINITY
  for (const local of candidateGraphemeOffsets(row.text, localHit)) {
    const candidate = rowOffsetForLocalIndex(row, local)
    const candidateDistance = closestBoundaryDistance(view, row, candidate, rowX)
    if (candidateDistance >= distance) continue

    closest = candidate
    distance = candidateDistance
  }
  return closest
}

function bidiTextHitPosition(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  point: ViewportPointMetrics,
): VirtualizedTextHitPosition | null {
  const offset = bidiOffsetFromViewportPoint(view, row, point)
  const rowX = rowLocalXFromClientPoint(row, point.clientX)
  return bidiTextHitPositionForOffset(view, row, offset, rowX)
}

function bidiTextHitPositionAtRowX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  rowX: number,
): VirtualizedTextHitPosition | null {
  const offset = bidiOffsetFromRowX(view, row, rowX)
  return bidiTextHitPositionForOffset(view, row, offset, rowX)
}

function bidiTextHitPositionForOffset(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number | null,
  rowX: number,
): VirtualizedTextHitPosition | null {
  if (offset === null) return null

  const affinity = bidiPointAffinity(view, row, offset, rowX)
  return textHitPosition(offset, affinity, row.index, rowX)
}

function bidiPointAffinity(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  rowX: number,
): SelectionAffinity {
  const positions = boundaryPositionXs(view, row, offset)
  return bidiPointAffinityForPositions(view, row, offset, rowX, positions)
}

function bidiPointAffinityForPositions(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  rowX: number,
  positions: readonly number[],
): SelectionAffinity {
  const boundaryX = closestPositionX(positions, rowX)
  return boundaryAffinityForX(view, row, offset, boundaryX, positions)
}

function endpointAffinity(row: MountedVirtualizedTextRow, offset: number): SelectionAffinity {
  return offset >= row.endOffset ? 'before' : 'after'
}

function closestPositionX(positions: readonly number[], target: number): number {
  let closest = positions[0] ?? target
  let distance = Math.abs(closest - target)
  for (const position of positions.slice(1)) {
    const candidateDistance = Math.abs(position - target)
    if (candidateDistance >= distance) continue

    closest = position
    distance = candidateDistance
  }
  return closest
}

function alternateBoundaryOffset(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  positions: readonly number[],
): number | null {
  for (const position of positions) {
    const candidate = hitTestRowOffsetAtLocalX(row, position)
    if (candidate === null || candidate === offset) continue
    if (!boundarySharesPositions(view, row, candidate, positions)) continue
    return candidate
  }
  return null
}

function boundarySharesPositions(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  expected: readonly number[],
): boolean {
  const actual = boundaryPositionXs(view, row, offset)
  if (actual.length !== expected.length) return false
  return expected.every((position) =>
    actual.some((candidate) => Math.abs(candidate - position) <= 1),
  )
}

type BidiTwinIntervalDirection = 'ltr' | 'rtl'

function bidiTwinIntervalDirection(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  intervalStart: number,
  intervalEnd: number,
): BidiTwinIntervalDirection | null {
  const next = nextRowUnitOffset(row, intervalStart)
  if (next <= intervalStart || next > intervalEnd) return null

  const rect = unitRectForOffset(view, row, intervalStart)
  if (!rect || rect.width <= 1) return null

  const left = hitTestRowOffsetAtLocalX(row, rect.left + rect.width * 0.25)
  const right = hitTestRowOffsetAtLocalX(row, rect.left + rect.width * 0.75)
  const leftAtStart = hitRepresentsBoundary(view, row, left, intervalStart)
  const leftAtNext = hitRepresentsBoundary(view, row, left, next)
  const rightAtStart = hitRepresentsBoundary(view, row, right, intervalStart)
  const rightAtNext = hitRepresentsBoundary(view, row, right, next)
  if (leftAtStart && rightAtNext) return 'ltr'
  if (leftAtNext && rightAtStart) return 'rtl'
  return null
}

function hitRepresentsBoundary(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  hit: number | null,
  expected: number,
): boolean {
  if (hit === expected) return true
  if (hit === null) return false
  return boundarySharesPositions(view, row, hit, boundaryPositionXs(view, row, expected))
}

function previousRowUnitOffset(row: MountedVirtualizedTextRow, offset: number): number {
  let local = rowLocalIndexForOffset(row, offset, 'before')
  while (local > 0) {
    const previous = previousGraphemeBoundary(row.text, local)
    if (previous === local) return offset

    // An insertion or replacement can paint several graphemes at one source point. Keep walking until
    // motion reaches a distinct document offset instead of reporting the same caret as its neighbor.
    const target = rowOffsetForLocalIndex(row, previous, 'before')
    if (target !== offset) return target
    local = previous
  }
  return offset
}

function nextRowUnitOffset(row: MountedVirtualizedTextRow, offset: number): number {
  let local = rowLocalIndexForOffset(row, offset, 'after')
  while (local < row.text.length) {
    const next = nextGraphemeBoundary(row.text, local)
    if (next === local) return offset

    // See previousRowUnitOffset: projected display units sharing one source point are atomic to motion.
    const target = rowOffsetForLocalIndex(row, next, 'after')
    if (target !== offset) return target
    local = next
  }
  return offset
}

function bidiTwinAnchorMappings(
  intervalStart: number,
  intervalEnd: number,
  direction: BidiTwinIntervalDirection,
  anchorAtLeft: boolean,
): Pick<
  VirtualizedBidiSelectionAnchor,
  'insideOffset' | 'outsideOffset' | 'leftOffset' | 'rightOffset'
> {
  if (direction === 'ltr') {
    return anchorAtLeft
      ? {
          insideOffset: intervalStart,
          outsideOffset: intervalEnd,
          leftOffset: intervalEnd,
          rightOffset: intervalStart,
        }
      : {
          insideOffset: intervalEnd,
          outsideOffset: intervalStart,
          leftOffset: intervalEnd,
          rightOffset: intervalStart,
        }
  }

  return anchorAtLeft
    ? {
        insideOffset: intervalEnd,
        outsideOffset: intervalStart,
        leftOffset: intervalStart,
        rightOffset: intervalEnd,
      }
    : {
        insideOffset: intervalStart,
        outsideOffset: intervalEnd,
        leftOffset: intervalStart,
        rightOffset: intervalEnd,
      }
}

function bidiHeadInsideTwinInterval(
  anchor: VirtualizedBidiSelectionAnchor,
  head: VirtualizedTextHitPosition,
): boolean {
  if (head.offset > anchor.intervalStart && head.offset < anchor.intervalEnd) return true
  if (head.offset === anchor.intervalStart) return head.affinity === SelectionAffinity.after
  if (head.offset === anchor.intervalEnd) return head.affinity === SelectionAffinity.before
  return false
}

function bidiOffsetFromViewportPoint(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  point: ViewportPointMetrics,
): number | null {
  const offset = hitTestRowOffset(row, point.clientX, point.clientY)
  const localX = rowLocalXFromClientPoint(row, point.clientX)
  return bidiOffsetAtRowX(view, row, localX, offset)
}

function bidiOffsetFromRowX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  rowX: number,
): number | null {
  const offset = hitTestRowOffsetAtLocalX(row, rowX)
  return bidiOffsetAtRowX(view, row, rowX, offset)
}

function bidiOffsetAtRowX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  rowX: number,
  offset: number | null,
): number | null {
  const advance = rowCharacterAdvance(view, row)
  const edgeOffset = bidiEdgeOffset(view, row, rowX, advance)
  if (edgeOffset !== null) return edgeOffset
  if (offset !== null) return offset

  const interpolated = interpolatedBidiOffset(view, row, rowX, advance)
  return interpolated ?? xToOffset(view, row, rowX)
}

function bidiEdgeOffset(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  x: number,
  advance: number,
): number | null {
  const extent = rowTextExtent(view, row)
  const halfAdvance = advance / 2
  if (x > extent.left + halfAdvance && x < extent.right - halfAdvance) return null

  const extremal = bidiExtremalBoundaries(view, row, advance)
  const leftBand = bidiEdgeBoundaryHalfWidth(view, row, extremal.left, extent.left, halfAdvance)
  if (x <= extent.left + leftBand) return extremal.left

  const rightBand = bidiEdgeBoundaryHalfWidth(view, row, extremal.right, extent.right, halfAdvance)
  if (x >= extent.right - rightBand) return extremal.right
  return null
}

function bidiEdgeBoundaryHalfWidth(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  boundary: number,
  edge: number,
  fallback: number,
): number {
  const minimum = fallback / 2
  const local = rowLocalIndexForOffset(row, boundary)
  const previous = previousGraphemeBoundary(row.text, local)
  const candidates = new Set([local, previous])
  for (const candidateLocal of candidates) {
    const candidate = rowOffsetForLocalIndex(row, candidateLocal)
    const rect = unitRectForOffset(view, row, candidate)
    if (!rect) continue

    const touchesEdge =
      Math.abs(rect.left - edge) <= 1 || Math.abs(rect.left + rect.width - edge) <= 1
    if (!touchesEdge) continue
    // RTL fallback glyphs are not guaranteed to fill the editor's Latin monospace advance. Keep
    // the outer quarter-advance in the repair band even when that glyph's own box is narrower.
    return Math.max(minimum, Math.min(fallback, rect.width / 2))
  }
  return fallback
}

function bidiExtremalBoundaries(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  advance: number,
): { readonly left: number; readonly right: number } {
  const cached = bidiExtremalBoundaryCaches.get(row.element)
  if (cached && row.geometryCache !== null && cached.geometry === row.geometryCache) return cached

  const extent = rowTextExtent(view, row)
  const left = resolveExtremalBoundary(view, row, extent.left, extent.left + advance * 0.75)
  const right = resolveExtremalBoundary(view, row, extent.right, extent.right - advance * 0.75)
  const geometry = row.geometryCache
  if (geometry !== null) bidiExtremalBoundaryCaches.set(row.element, { geometry, left, right })
  return { left, right }
}

function resolveExtremalBoundary(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  edge: number,
  sampleX: number,
): number {
  const offset = hitTestBidiVisualProbeAtLocalX(view, row, sampleX)
  if (offset === null) return closestRowEndpointToX(view, row, edge)

  const candidates = [offset, offset - 1, offset + 1]
  for (const candidate of candidates) {
    if (candidate < row.startOffset || candidate > row.endOffset) continue
    const positions = boundaryPositionXs(view, row, candidate)
    if (positions.some((x) => Math.abs(x - edge) <= 1)) return candidate
  }
  return offset
}

function closestRowEndpointToX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  x: number,
): number {
  const startDistance = closestBoundaryDistance(view, row, row.startOffset, x)
  const endDistance = closestBoundaryDistance(view, row, row.endOffset, x)
  return startDistance <= endDistance ? row.startOffset : row.endOffset
}

function closestBoundaryDistance(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  x: number,
): number {
  const positions = boundaryPositionXs(view, row, offset)
  return Math.min(...positions.map((position) => Math.abs(position - x)))
}

function hitTestRowOffsetAtLocalX(row: MountedVirtualizedTextRow, localX: number): number | null {
  const point = rowClientPointAtLocalX(row, localX)
  return hitTestRowOffset(row, point.x, point.y)
}

function rowClientPointAtLocalX(
  row: MountedVirtualizedTextRow,
  localX: number,
): {
  readonly x: number
  readonly y: number
  readonly scale: number
  readonly top: number
  readonly bottom: number
} {
  const rect = row.element.getBoundingClientRect()
  const scale = row.element.offsetWidth > 0 ? rect.width / row.element.offsetWidth : 1
  return {
    x: rect.left + localX * scale,
    y: rect.top + rect.height / 2,
    scale,
    top: rect.top,
    bottom: rect.bottom,
  }
}

function hitTestBidiVisualProbeAtLocalX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  localX: number,
): number | null {
  const point = rowClientPointAtLocalX(row, localX)
  const viewport = bidiVisualProbeViewport(view, point)
  if (viewport === null) return null

  const probe = { x: point.x, y: viewport.y, scale: point.scale }
  // Native caret APIs can return a nearby row for a point outside its scrollport.
  if (point.x >= viewport.left && point.x <= viewport.right) {
    const hit = hitTestRowOffset(row, probe.x, probe.y)
    if (hit !== null) return hit
  }
  return hitTestBidiVisualProbeWithTranslatedRow(row, probe, (viewport.left + viewport.right) / 2)
}

function bidiVisualProbeViewport(
  view: VirtualizedTextViewInternal,
  point: { readonly y: number; readonly top: number; readonly bottom: number },
): { readonly left: number; readonly right: number; readonly y: number } | null {
  const element = view.scrollElement
  const rect = element.getBoundingClientRect()
  const scale = element.offsetWidth > 0 ? rect.width / element.offsetWidth : 1
  const viewportLeft = rect.left + element.clientLeft * scale
  const viewportTop = rect.top + element.clientTop * scale
  const viewportRight = viewportLeft + element.clientWidth * scale
  const viewportBottom = viewportTop + element.clientHeight * scale
  const documentViewport = bidiVisualProbeDocumentViewport(element.ownerDocument)
  const top = Math.max(viewportTop, documentViewport.top, point.top)
  const bottom = Math.min(viewportBottom, documentViewport.bottom, point.bottom)
  if (bottom <= top) return null
  const inset = Math.min(BIDI_VISUAL_PROBE_VIEWPORT_INSET, (bottom - top) / 2)
  const y = Math.max(top + inset, Math.min(point.y, bottom - inset))

  const gutterRight = gutterWidth(view) > 0 ? view.gutterElement.getBoundingClientRect().right : 0
  const left =
    Math.max(viewportLeft, documentViewport.left, gutterRight) + BIDI_VISUAL_PROBE_VIEWPORT_INSET
  const right = Math.min(viewportRight, documentViewport.right) - BIDI_VISUAL_PROBE_VIEWPORT_INSET
  if (right <= left) return null
  return { left, right, y }
}

function bidiVisualProbeDocumentViewport(document: Document): {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
} {
  const window = document.defaultView
  if (!window) {
    return { left: 0, top: 0, right: Number.POSITIVE_INFINITY, bottom: Number.POSITIVE_INFINITY }
  }

  const visual = window.visualViewport
  const left = visual?.offsetLeft ?? 0
  const top = visual?.offsetTop ?? 0
  const width = visual?.width ?? window.innerWidth
  const height = visual?.height ?? window.innerHeight
  return { left, top, right: left + width, bottom: top + height }
}

function hitTestBidiVisualProbeWithTranslatedRow(
  row: MountedVirtualizedTextRow,
  point: { readonly x: number; readonly y: number; readonly scale: number },
  clientX: number,
): number | null {
  if (!Number.isFinite(point.scale) || point.scale <= 0) return null

  const translate = row.element.style.getPropertyValue('translate')
  const priority = row.element.style.getPropertyPriority('translate')
  const delta = (clientX - point.x) / point.scale
  const probeTranslate = translatedBidiProbeStyle(row.element, delta)
  row.element.style.setProperty('translate', probeTranslate, 'important')
  try {
    return hitTestRowOffset(row, clientX, point.y)
  } finally {
    restoreInlineStyleProperty(row.element.style, 'translate', translate, priority)
  }
}

function translatedBidiProbeStyle(element: HTMLElement, delta: number): string {
  const computed = element.ownerDocument.defaultView
    ?.getComputedStyle(element)
    .getPropertyValue('translate')
    .trim()
  if (!computed || computed === CssKeyword.none) return `${delta}px 0px`

  const [x = '0px', y = '0px', z] = computed.split(/\s+/)
  const translatedX = `calc(${x} + ${delta}px)`
  return z ? `${translatedX} ${y} ${z}` : `${translatedX} ${y}`
}

function restoreInlineStyleProperty(
  style: CSSStyleDeclaration,
  name: string,
  value: string,
  priority: string,
): void {
  if (value) {
    style.setProperty(name, value, priority)
    return
  }
  style.removeProperty(name)
}

function hitTestRowOffset(
  row: MountedVirtualizedTextRow,
  clientX: number,
  clientY: number,
): number | null {
  const documentWithCaret = row.element.ownerDocument as DocumentWithCaretHitTesting
  const hit = hitTestBoundaryFromPoint(documentWithCaret, clientX, clientY)
  if (!hit) return null

  const offset = rowOffsetFromCaretHit(row, hit)
  if (offset !== null) return offset
  return hitTestBelowAuxiliaryElement(row, hit.node, clientX, clientY)
}

function hitTestBelowAuxiliaryElement(
  row: MountedVirtualizedTextRow,
  node: Node,
  clientX: number,
  clientY: number,
): number | null {
  const first = auxiliaryCaretHitElement(node)
  if (!first) return null

  const hidden = [hideCaretHitElement(first)]
  try {
    return hitTestWithAuxiliaryElementsHidden(row, clientX, clientY, hidden)
  } finally {
    for (const entry of hidden) restoreCaretHitElement(entry)
  }
}

function hitTestWithAuxiliaryElementsHidden(
  row: MountedVirtualizedTextRow,
  clientX: number,
  clientY: number,
  hidden: HiddenCaretHitElement[],
): number | null {
  const documentWithCaret = row.element.ownerDocument as DocumentWithCaretHitTesting
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const hit = hitTestBoundaryFromPoint(documentWithCaret, clientX, clientY)
    if (!hit) return null

    const offset = rowOffsetFromCaretHit(row, hit)
    if (offset !== null) return offset

    const auxiliary = auxiliaryCaretHitElement(hit.node)
    if (!auxiliary || hidden.some((entry) => entry.element === auxiliary)) return null
    hidden.push(hideCaretHitElement(auxiliary))
  }
  return null
}

function interpolatedBidiOffset(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  x: number,
  advance: number,
): number | null {
  const extent = rowTextExtent(view, row)
  const width = extent.right - extent.left
  if (width <= 0 || row.text.length === 0) return null

  const startOnLeft = rowStartsOnVisualLeft(view, row, extent.left)
  const visualFraction = Math.max(0, Math.min(1, (x - extent.left) / width))
  const logicalFraction = startOnLeft ? visualFraction : 1 - visualFraction
  const localGuess = Math.round(logicalFraction * row.text.length)
  let closest: number | null = null
  let closestDistance = Number.POSITIVE_INFINITY
  for (const local of candidateGraphemeOffsets(row.text, localGuess)) {
    const candidate = fallbackBidiOffsetForLocalIndex(row, local)
    const distance = closestBoundaryDistance(view, row, candidate, x)
    if (distance >= closestDistance) continue

    closest = candidate
    closestDistance = distance
  }
  return closestDistance <= advance ? closest : null
}

function fallbackBidiOffsetForLocalIndex(
  row: MountedVirtualizedTextRow,
  localIndex: number,
): number {
  const local = clamp(localIndex, 0, row.text.length)
  const mapped = rowOffsetForLocalIndex(row, local, 'nearest')
  return clamp(mapped, row.startOffset, row.endOffset)
}

function rowStartsOnVisualLeft(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  left: number,
): boolean {
  const cached = bidiVisualOrientationCaches.get(row.element)
  if (cached && row.geometryCache !== null && cached.geometry === row.geometryCache) {
    return cached.startOnLeft
  }

  const startOnLeft =
    closestBoundaryDistance(view, row, row.startOffset, left) <=
    closestBoundaryDistance(view, row, row.endOffset, left)
  const geometry = row.geometryCache
  if (geometry !== null) bidiVisualOrientationCaches.set(row.element, { geometry, startOnLeft })
  return startOnLeft
}

function candidateGraphemeOffsets(text: TextContent, localGuess: number): ReadonlySet<number> {
  const offsets = new Set<number>()
  const local = Math.max(0, Math.min(text.length, localGuess))
  const previous = previousGraphemeBoundary(text, local)
  offsets.add(previous)
  const current = nextGraphemeBoundary(text, previous)
  offsets.add(current)
  if (current !== local) return offsets

  offsets.add(nextGraphemeBoundary(text, local))
  return offsets
}

function rowOffsetFromCaretHit(
  row: MountedVirtualizedTextRow,
  hit: { readonly node: Node; readonly offset: number },
): number | null {
  if (!row.element.contains(hit.node)) return null
  return offsetFromDomBoundary(row, hit.node, hit.offset)
}

function auxiliaryCaretHitElement(node: Node): HTMLElement | null {
  const element = isElementNode(node) ? node : node.parentElement
  return element?.closest<HTMLElement>(AUXILIARY_CARET_HIT_SELECTOR) ?? null
}

function hideCaretHitElement(element: HTMLElement): HiddenCaretHitElement {
  const visibility = element.style.visibility
  element.style.visibility = 'hidden'
  return { element, visibility }
}

function restoreCaretHitElement(entry: HiddenCaretHitElement): void {
  entry.element.style.visibility = entry.visibility
}

function rowCharacterAdvance(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): number {
  const rect = row.element.getBoundingClientRect()
  const scale = row.element.offsetWidth > 0 ? rect.width / row.element.offsetWidth : 1
  if (!Number.isFinite(scale) || scale <= 0)
    return Math.max(1, view.viewport.metrics.characterWidth)
  return Math.max(1, view.viewport.metrics.characterWidth / scale)
}

export function documentTextRowByDisplayDelta(
  view: VirtualizedTextViewInternal,
  row: number,
  rowDelta: number,
): number {
  if (rowDelta === 0) return row

  const step = rowDelta > 0 ? 1 : -1
  let remaining = Math.abs(rowDelta)
  let current = row
  while (remaining > 0) {
    const next = nextDocumentTextRow(view, current, step)
    if (next === current) return current

    current = next
    remaining -= 1
  }

  return current
}

export function caretXForOffset(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity: SelectionAffinity,
): number {
  const rowIndex = rowForCaretPosition(view, offset, affinity)
  const row = view.rows.rowElements.get(rowIndex)
  const measured = row?.source === 'document' ? mountedCaretX(view, row, offset, affinity) : null
  if (measured !== null) return measured

  const column = visualColumnForOffset(view, offset, affinity)
  return column * Math.max(1, view.viewport.metrics.characterWidth)
}

function mountedCaretX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  affinity: SelectionAffinity,
): number | null {
  if (!rowSupportsVerticalGeometry(view, row)) return null
  return boundaryPositionXsForAffinity(view, row, offset, affinity)[0] ?? null
}

export function verticalCaretTarget(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity: SelectionAffinity,
  rowDelta: number,
  goal: VerticalSelectionGoal,
): VisualCaretTarget {
  const sourceRow = rowForCaretPosition(view, offset, affinity)
  const targetRowIndex = documentTextRowByDisplayDelta(view, sourceRow, rowDelta)
  if (targetRowIndex === sourceRow) return { offset, affinity }
  if (goal.kind === SelectionGoal.kind.lineEnd) {
    return { offset: lineEndOffset(view, targetRowIndex), affinity: 'before' }
  }

  const row = view.rows.rowElements.get(targetRowIndex)
  if (row?.source === 'document' && rowSupportsVerticalGeometry(view, row)) {
    const measured = textHitPositionAtRowX(view, row, goal.x)
    if (measured) return { offset: measured.offset, affinity: measured.affinity }
  }

  return fallbackVerticalCaretTarget(view, targetRowIndex, goal.x)
}

function rowSupportsVerticalGeometry(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): boolean {
  if (!rowMightContainRTL(view, row)) return true
  return !isBidiMeasurementRefusalRow(view, row)
}

function fallbackVerticalCaretTarget(
  view: VirtualizedTextViewInternal,
  row: number,
  x: number,
): VisualCaretTarget {
  const column = x / Math.max(1, view.viewport.metrics.characterWidth)
  const offset = offsetForViewportColumn(view, row, column)
  const affinity = offset >= lineEndOffset(view, row) ? 'before' : 'after'
  return { offset, affinity }
}

export function visualHorizontalTarget(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity: SelectionAffinity,
  direction: 'left' | 'right',
): VisualCaretTarget | null {
  const rowIndex = rowForCaretPosition(view, offset, affinity)
  const row = view.rows.rowElements.get(rowIndex)
  if (!row || row.source !== 'document') return null

  const move = horizontalCaretMoveInRow(view, row, offset, affinity, direction)
  if (!move) return null
  if (!('kind' in move)) return move

  return visualTargetAcrossDisplayRows(view, rowIndex, { offset, affinity }, direction)
}

function horizontalCaretMoveInRow(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  affinity: SelectionAffinity,
  direction: 'left' | 'right',
): VisualRowCaretMove | null {
  const homogeneous = homogeneousRtlCaretMoveInRow(view, row, offset, direction)
  if (homogeneous) return homogeneous
  if (row.text.length <= BIDI_WINDOWED_VISUAL_MOVE_MIN_TEXT_LENGTH) {
    return visualCaretMoveInRow(view, row, offset, affinity, direction)
  }
  if (!rowMightContainRTL(view, row)) {
    return visualCaretMoveInRow(view, row, offset, affinity, direction)
  }
  if (rowHasOnlyBidiControls(row)) return null
  if (isBidiMeasurementRefusalRow(view, row)) return null
  return windowedBidiVisualCaretMove(view, row, offset, affinity, direction)
}

function windowedBidiVisualCaretMove(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  affinity: SelectionAffinity,
  direction: 'left' | 'right',
): VisualRowCaretMove | null {
  if (!hasCaretHitTesting(row)) return null

  const origin = normalizedRowCaretTarget(row, offset, affinity)
  const originPositions = boundaryPositionXs(view, row, origin.offset)
  const originX = boundaryPositionXsForAffinity(
    view,
    row,
    origin.offset,
    origin.affinity,
    originPositions,
  )[0]
  if (originX === undefined || !Number.isFinite(originX)) return null

  const affinityTarget = adjacentOriginAffinityTarget(
    view,
    row,
    origin,
    originPositions,
    originX,
    direction,
  )
  if (affinityTarget) return affinityTarget

  const extent = rowTextExtent(view, row)
  const edge = direction === HorizontalDirection.left ? extent.left : extent.right
  const edgeDistance = Math.abs(edge - originX)
  if (edgeDistance <= BIDI_VISUAL_MOVE_EPSILON) return { kind: 'row-edge' }

  const positionsByOffset = new Map([[origin.offset, originPositions]])
  const context = { view, row, positionsByOffset, originOffset: origin.offset, originX, direction }
  return probeBidiVisualCaretMove(context, edgeDistance)
}

function adjacentOriginAffinityTarget(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  origin: VisualCaretTarget,
  originPositions: readonly number[],
  originX: number,
  direction: 'left' | 'right',
): VisualCaretTarget | null {
  if (originPositions.length !== 2) return null

  const affinity = origin.affinity === SelectionAffinity.before ? 'after' : 'before'
  const targetX = boundaryPositionXsForAffinity(
    view,
    row,
    origin.offset,
    affinity,
    originPositions,
  )[0]
  if (targetX === undefined || !xAdvancesInDirection(originX, targetX, direction)) return null

  const unitOffset =
    origin.affinity === SelectionAffinity.before
      ? origin.offset
      : previousRowUnitOffset(row, origin.offset)
  const rect = unitRectForOffset(view, row, unitOffset)
  if (!rect || !rectHasEdgesAtXs(rect, originX, targetX)) return null
  return { offset: origin.offset, affinity }
}

function xAdvancesInDirection(
  originX: number,
  targetX: number,
  direction: 'left' | 'right',
): boolean {
  const delta = targetX - originX
  if (direction === HorizontalDirection.left) return delta < -BIDI_VISUAL_MOVE_EPSILON
  return delta > BIDI_VISUAL_MOVE_EPSILON
}

function rectHasEdgesAtXs(
  rect: { readonly left: number; readonly width: number },
  firstX: number,
  secondX: number,
): boolean {
  const right = rect.left + rect.width
  const firstMatches =
    Math.abs(rect.left - firstX) <= BIDI_VISUAL_MOVE_EPSILON ||
    Math.abs(right - firstX) <= BIDI_VISUAL_MOVE_EPSILON
  if (!firstMatches) return false
  return (
    Math.abs(rect.left - secondX) <= BIDI_VISUAL_MOVE_EPSILON ||
    Math.abs(right - secondX) <= BIDI_VISUAL_MOVE_EPSILON
  )
}

function probeBidiVisualCaretMove(
  context: BidiVisualProbeContext,
  edgeDistance: number,
): VisualRowCaretMove | null {
  const sign = context.direction === HorizontalDirection.left ? -1 : 1
  let stationaryX = context.originX
  let delta = BIDI_VISUAL_PROBE_INITIAL_DELTA
  for (let step = 0; step < BIDI_VISUAL_PROBE_MAX_STEPS; step += 1) {
    const distance = Math.min(delta, edgeDistance)
    const sampleX = context.originX + sign * distance
    const probe = bidiVisualProbeAtX(context, sampleX)
    if (!probe) return null
    if (bidiVisualProbeAdvances(context, probe)) {
      return refineBidiVisualProbe(context, stationaryX, sampleX, probe)
    }

    stationaryX = sampleX
    if (distance >= edgeDistance) return { kind: 'row-edge' }
    delta *= 2
  }
  return null
}

function refineBidiVisualProbe(
  context: BidiVisualProbeContext,
  stationaryX: number,
  advancedX: number,
  initial: BidiVisualProbe,
): VisualCaretTarget {
  let stationary = stationaryX
  let advanced = advancedX
  let best = initial
  for (let step = 0; step < BIDI_VISUAL_PROBE_REFINEMENTS; step += 1) {
    const middle = (stationary + advanced) / 2
    const probe = bidiVisualProbeAtX(context, middle)
    if (!probe) return canonicalBidiVisualProbeTarget(context, best)
    if (!bidiVisualProbeAdvances(context, probe)) {
      stationary = middle
      continue
    }

    advanced = middle
    best = probe
  }
  return canonicalBidiVisualProbeTarget(context, best)
}

function canonicalBidiVisualProbeTarget(
  context: BidiVisualProbeContext,
  probe: BidiVisualProbe,
): VisualCaretTarget {
  return originAdjacentBidiVisualTarget(context, probe.x) ?? probe.target
}

function originAdjacentBidiVisualTarget(
  context: BidiVisualProbeContext,
  targetX: number,
): VisualCaretTarget | null {
  const midpoint = (context.originX + targetX) / 2
  const previousOffset = previousRowUnitOffset(context.row, context.originOffset)
  const nextOffset = nextRowUnitOffset(context.row, context.originOffset)
  const previous = unitRectForOffset(context.view, context.row, previousOffset)
  const current = unitRectForOffset(context.view, context.row, context.originOffset)
  const crossesPrevious =
    previousOffset !== context.originOffset && rectContainsX(previous, midpoint)
  const crossesCurrent = nextOffset !== context.originOffset && rectContainsX(current, midpoint)
  if (crossesPrevious === crossesCurrent) return null

  const target = crossesPrevious
    ? { offset: previousOffset, affinity: 'after' as const }
    : { offset: nextOffset, affinity: 'before' as const }
  const canonicalX = boundaryPositionXsForAffinity(
    context.view,
    context.row,
    target.offset,
    target.affinity,
  )[0]
  if (canonicalX === undefined || Math.abs(canonicalX - targetX) > BIDI_VISUAL_MOVE_EPSILON) {
    return null
  }
  return target
}

function bidiVisualProbeAtX(context: BidiVisualProbeContext, rowX: number): BidiVisualProbe | null {
  const { view, row, positionsByOffset } = context
  const offset = hitTestBidiVisualProbeAtLocalX(view, row, rowX)
  if (offset === null) return null

  let positions = positionsByOffset.get(offset)
  if (!positions) {
    positions = boundaryPositionXs(view, row, offset)
    positionsByOffset.set(offset, positions)
  }
  const affinity = bidiVisualProbeAffinity(context, offset, rowX, positions)
  const target = { offset, affinity }
  const x = boundaryPositionXsForAffinity(view, row, offset, affinity, positions)[0]
  if (x === undefined || !Number.isFinite(x)) return null
  return { target, x }
}

function bidiVisualProbeAffinity(
  context: BidiVisualProbeContext,
  offset: number,
  rowX: number,
  positions: readonly number[],
): SelectionAffinity {
  if (positions.length !== 1 || offset === context.originOffset) {
    return bidiPointAffinityForPositions(context.view, context.row, offset, rowX, positions)
  }

  const unitAffinity = bidiVisualUnitAffinity(context, offset, positions[0]!)
  if (unitAffinity) return unitAffinity
  return bidiPointAffinityForPositions(context.view, context.row, offset, rowX, positions)
}

function bidiVisualUnitAffinity(
  context: BidiVisualProbeContext,
  offset: number,
  targetX: number,
): SelectionAffinity | null {
  const midpoint = (context.originX + targetX) / 2
  const previousOffset = previousRowUnitOffset(context.row, offset)
  const previous = unitRectForOffset(context.view, context.row, previousOffset)
  const current = unitRectForOffset(context.view, context.row, offset)
  const crossesPrevious = previousOffset !== offset && rectContainsX(previous, midpoint)
  const crossesCurrent = rectContainsX(current, midpoint)
  if (crossesPrevious === crossesCurrent) return null
  return crossesPrevious ? 'before' : 'after'
}

function rectContainsX(
  rect: { readonly left: number; readonly width: number } | null,
  x: number,
): boolean {
  if (!rect) return false
  return (
    x >= rect.left - BIDI_VISUAL_MOVE_EPSILON &&
    x <= rect.left + rect.width + BIDI_VISUAL_MOVE_EPSILON
  )
}

function bidiVisualProbeAdvances(context: BidiVisualProbeContext, probe: BidiVisualProbe): boolean {
  const delta = probe.x - context.originX
  if (context.direction === HorizontalDirection.left) return delta < -BIDI_VISUAL_MOVE_EPSILON
  return delta > BIDI_VISUAL_MOVE_EPSILON
}

function hasCaretHitTesting(row: MountedVirtualizedTextRow): boolean {
  const documentWithCaret = row.element.ownerDocument as DocumentWithCaretHitTesting
  if (typeof documentWithCaret.caretPositionFromPoint === 'function') return true
  return typeof documentWithCaret.caretRangeFromPoint === 'function'
}

function normalizedRowCaretTarget(
  row: MountedVirtualizedTextRow,
  offset: number,
  affinity: SelectionAffinity,
): VisualCaretTarget {
  const clamped = clamp(offset, row.startOffset, row.endOffset)
  if (clamped <= row.startOffset) return { offset: clamped, affinity: 'after' }
  if (clamped >= row.endOffset) return { offset: clamped, affinity: 'before' }
  return { offset: clamped, affinity }
}

function visualTargetAcrossDisplayRows(
  view: VirtualizedTextViewInternal,
  sourceRow: number,
  origin: VisualCaretTarget,
  direction: 'left' | 'right',
): VisualCaretTarget | null {
  const rowDelta = direction === HorizontalDirection.left ? -1 : 1
  const targetRowIndex = documentTextRowByDisplayDelta(view, sourceRow, rowDelta)
  if (targetRowIndex === sourceRow) return origin

  const targetRow = view.rows.rowElements.get(targetRowIndex)
  if (!targetRow || targetRow.source !== 'document') return null

  const edge = direction === HorizontalDirection.left ? 'right' : 'left'
  const edgeTarget = horizontalCaretAtRowEdge(view, targetRow, edge)
  if (!edgeTarget) return null
  if (!displayRowsShareBoundary(view, sourceRow, targetRowIndex, direction)) return edgeTarget

  const move = horizontalCaretMoveInRow(
    view,
    targetRow,
    edgeTarget.offset,
    edgeTarget.affinity,
    direction,
  )
  if (!move) return null
  return 'kind' in move ? edgeTarget : move
}

function horizontalCaretAtRowEdge(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  edge: 'left' | 'right',
): VisualCaretTarget | null {
  const homogeneous = homogeneousRtlCaretAtRowEdge(view, row, edge)
  if (homogeneous) return homogeneous
  if (row.text.length <= BIDI_WINDOWED_VISUAL_MOVE_MIN_TEXT_LENGTH) {
    return visualCaretAtRowEdge(view, row, edge)
  }
  if (!rowMightContainRTL(view, row)) return visualCaretAtRowEdge(view, row, edge)
  if (rowHasOnlyBidiControls(row)) return null
  if (isBidiMeasurementRefusalRow(view, row)) return null
  if (!hasCaretHitTesting(row)) return null

  const extent = rowTextExtent(view, row)
  const width = Math.max(0, extent.right - extent.left)
  const inset = Math.min(BIDI_VISUAL_PROBE_INITIAL_DELTA, width / 4)
  const rowX = edge === HorizontalDirection.left ? extent.left + inset : extent.right - inset
  return nativeBidiCaretTargetAtRowX(view, row, rowX)
}

function nativeBidiCaretTargetAtRowX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  rowX: number,
): VisualCaretTarget | null {
  const advance = rowCharacterAdvance(view, row)
  const offset =
    bidiEdgeOffset(view, row, rowX, advance) ?? hitTestBidiVisualProbeAtLocalX(view, row, rowX)
  if (offset === null) return null

  const controlTarget = precedingBidiControlTargetAtRowX(view, row, offset, rowX)
  if (controlTarget) return controlTarget

  const positions = boundaryPositionXs(view, row, offset)
  const affinity = bidiPointAffinityForPositions(view, row, offset, rowX, positions)
  return { offset, affinity }
}

function precedingBidiControlTargetAtRowX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  offset: number,
  rowX: number,
): VisualCaretTarget | null {
  const previous = previousRowUnitOffset(row, offset)
  if (previous === offset || !rowUnitIsBidiControl(row, previous)) return null

  const x = boundaryPositionXsForAffinity(view, row, previous, 'after')[0]
  if (x === undefined || Math.abs(x - rowX) > BIDI_VISUAL_MOVE_EPSILON) return null
  return { offset: previous, affinity: 'after' }
}

function rowUnitIsBidiControl(row: MountedVirtualizedTextRow, offset: number): boolean {
  const local = rowLocalIndexForOffset(row, offset, 'after')
  const codePoint = row.text.codePointAt(local)
  return BIDI_CONTROL_CODE_POINTS.some((candidate) => candidate === codePoint)
}

function displayRowsShareBoundary(
  view: VirtualizedTextViewInternal,
  sourceRow: number,
  targetRow: number,
  direction: 'left' | 'right',
): boolean {
  if (direction === HorizontalDirection.right) {
    return lineEndOffset(view, sourceRow) === lineStartOffset(view, targetRow)
  }
  return lineStartOffset(view, sourceRow) === lineEndOffset(view, targetRow)
}

function nextDocumentTextRow(view: VirtualizedTextViewInternal, row: number, step: 1 | -1): number {
  return view.rows.model.projection.nextDocumentRow(row, step) ?? row
}

export function textPositionAt(
  view: VirtualizedTextViewInternal,
  point: NonNullable<ReturnType<typeof locatePoint>>,
  includeAffinity: boolean,
): VirtualizedTextHitPosition | null {
  const { metrics } = point
  const row = point.row.index
  if (metrics.verticalDirection < 0) {
    return textHitPosition(lineStartOffset(view, row), 'after', row, metrics.x)
  }
  if (metrics.verticalDirection > 0) {
    return textHitPosition(lineEndOffset(view, row), 'before', row, metrics.x)
  }
  if (point.row.source !== 'document') return null

  const mounted = view.rows.rowElements.get(row)
  if (mounted?.kind === 'text' && rowMightContainRTL(view, mounted)) {
    if (includeAffinity) return bidiTextHitPosition(view, mounted, metrics)
    const offset = bidiOffsetFromViewportPoint(view, mounted, metrics)
    return offset === null ? null : textHitPosition(offset, 'after', row, metrics.x)
  }
  if (mounted?.kind === 'text') {
    const offset = xToOffset(view, mounted, metrics.x, metrics.scale)
    return textHitPosition(offset, endpointAffinity(mounted, offset), row, metrics.x)
  }

  const column = Math.floor(metrics.x / Math.max(1, view.viewport.metrics.characterWidth))
  const offset = offsetForViewportColumn(view, row, column)
  const affinity = offset === lineEndOffset(view, row) ? 'before' : 'after'
  return textHitPosition(offset, affinity, row, metrics.x)
}

export function createBidiSelectionAnchor(
  view: VirtualizedTextViewInternal,
  position: VirtualizedTextHitPosition,
): VirtualizedBidiSelectionAnchor | null {
  const row = view.rows.rowElements.get(position.displayRow)
  if (row?.kind !== 'text') return null
  if (!rowMightContainRTL(view, row)) return null

  const positions = boundaryPositionXs(view, row, position.offset)
  if (positions.length !== 2) return null
  if (positions[1]! - positions[0]! <= 1) return null

  const alternate = alternateBoundaryOffset(view, row, position.offset, positions)
  if (alternate === null) return null

  const intervalStart = Math.min(position.offset, alternate)
  const intervalEnd = Math.max(position.offset, alternate)
  const direction = bidiTwinIntervalDirection(view, row, intervalStart, intervalEnd)
  if (!direction) return null

  const anchorAtLeft = closestPositionX(positions, position.rowX) === positions[0]
  const mappings = bidiTwinAnchorMappings(intervalStart, intervalEnd, direction, anchorAtLeft)
  return {
    displayRow: position.displayRow,
    displayProjectionRevision: view.rows.displayProjectionRevision,
    textRevision: view.rows.textRevision,
    rawOffset: position.offset,
    rawAffinity: position.affinity,
    intervalStart,
    intervalEnd,
    ...mappings,
  }
}

export function resolveBidiSelectionAnchor(
  view: {
    readonly rows: Pick<
      VirtualizedTextViewInternal['rows'],
      'textRevision' | 'displayProjectionRevision'
    >
  },
  anchor: VirtualizedBidiSelectionAnchor,
  head: VirtualizedTextHitPosition,
): number {
  if (anchor.textRevision !== view.rows.textRevision) return anchor.rawOffset
  if (anchor.displayProjectionRevision !== view.rows.displayProjectionRevision) {
    return anchor.rawOffset
  }
  if (head.displayRow < anchor.displayRow) return anchor.rightOffset
  if (head.displayRow > anchor.displayRow) return anchor.leftOffset
  if (head.offset === anchor.rawOffset && head.affinity === anchor.rawAffinity) {
    return anchor.rawOffset
  }
  if (bidiHeadInsideTwinInterval(anchor, head)) return anchor.insideOffset
  return anchor.outsideOffset
}

export function rowAtPoint(
  view: VirtualizedTextViewInternal,
  clientX: number,
  clientY: number,
): EditorPointHit | null {
  const point = locatePoint(view, clientX, clientY)
  if (!point) return null
  const { bounds, metrics, row } = point
  const displayRow = row.index
  const base = {
    bufferRow: row.bufferRow,
    displayRow,
    source: row.source,
    ...(row.source === 'injected' ? { injectedTextRowId: row.id } : {}),
  }
  if (
    (clientX - bounds.left) / bounds.scale <
    visibleGutterWidth(view, view.scrollElement.scrollLeft)
  )
    return { ...base, region: 'gutter', offset: null }
  const mounted = view.rows.rowElements.get(displayRow)
  const extent =
    mounted?.kind === 'text'
      ? rowTextExtent(view, mounted).right
      : ((row.displayEndColumn - row.displayStartColumn) * view.viewport.metrics.characterWidth) /
        metrics.scale
  if (metrics.x > extent) return { ...base, region: 'trailing', offset: null }
  const offset = textPositionAt(view, point, false)?.offset ?? null
  return { ...base, region: 'text', offset }
}

export function markerAtPoint(
  view: VirtualizedTextViewInternal,
  clientX: number,
  clientY: number,
): EditorMarkerHit | null {
  const point = locatePoint(view, clientX, clientY)
  if (!point) return null
  if (
    (clientX - point.bounds.left) / point.bounds.scale <
    visibleGutterWidth(view, view.scrollElement.scrollLeft)
  )
    return null
  const row = view.rows.rowElements.get(point.row.index)
  return row?.kind === 'text' ? markerAtRowX(row, point.metrics.x) : null
}
