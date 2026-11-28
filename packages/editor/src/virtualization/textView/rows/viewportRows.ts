import { pointViewport } from '../../viewport/pointViewport'
import type { MeasuredText } from '../../../text/textMeasurements'
import { isSimpleRowText } from '../../../text/textCharacters'
import {
  isDocumentTextDisplayRow,
  bufferColumnToVisualColumn,
  visualColumnLength,
} from '../../../text/displayTransforms'
import { clamp } from '../../../style-utils'
import type { SelectionAffinity } from '../../../text/selections'
import type {
  FixedRowVirtualItem,
  FixedRowVirtualizerSnapshot,
} from '../../viewport/fixedRowVirtualizer'
import {
  rangesIntersectInclusive,
  rowElementFromNode,
  setStyleValue,
} from '../../virtualizedTextViewHelpers'
import {
  getRowHeight,
  lineStartOffset,
  lineContent,
  rowForCaretPosition,
  rowForOffset,
  rowTop,
  scrollableHeight,
  visibleLineCount,
} from '../../virtualizedTextViewLayout'
import type {
  MountedVirtualizedTextRow,
  VirtualizedCaretPosition,
  VirtualizedCaretPositions,
} from '../../virtualizedTextViewTypes'
import type { RevealBlock } from '../../revealBlock'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import {
  boundaryPositionXsForAffinity,
  domBoundaryForOffset,
  estimatedDisplayCellForColumn,
  offsetFromDomBoundary,
  knownRowScrollWidth,
  offsetToX,
} from '../../virtualizedTextViewGeometry'
import { memoizedContainsRTL } from '../../virtualizedTextViewBidi'
import { pixelsBeforeColumn } from '../../proportionalRows'
import { PROPORTIONAL_INTACT_NODE_CEILING } from '../../nativeCarets'

export function shouldChunkLine(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  inline = false,
): boolean {
  const { text } = content
  if (!view.monospace) {
    if (text.length >= PROPORTIONAL_INTACT_NODE_CEILING) return !memoizedContainsRTL(view, content)
    if (!inline) return false
  }
  if (typeof text !== 'string') return !memoizedContainsRTL(view, content)
  if (view.wrapEnabled) return false
  if (text.length <= view.longLineChunkThreshold) return false
  return !memoizedContainsRTL(view, content)
}

export function positionRowElement(
  view: VirtualizedTextViewInternal,
  element: HTMLElement,
  top: number,
): void {
  const paintTop = top + view.viewport.paintOffsetY
  if (view.rowPositioning === 'top') {
    element.style.transform = ''
    element.style.top = `${paintTop}px`
    return
  }

  element.style.top = '0px'
  element.style.transform = `translateY(${paintTop}px)`
}

export function resetContentWidthScan(view: VirtualizedTextViewInternal): void {
  view.contentWidth = 0
  view.maxVisualColumnsSeen = 0
  view.lastWidthScanStart = 0
  view.lastWidthScanEnd = -1
}

export function updateContentWidth(
  view: VirtualizedTextViewInternal,
  items: readonly FixedRowVirtualItem[],
): void {
  const first = items[0]
  const last = items.at(-1)
  if (view.wrapEnabled) view.maxVisualColumnsSeen = 0
  if (!first || !last) {
    applyContentWidth(view, view.maxVisualColumnsSeen)
    return
  }

  if (view.wrapEnabled || !view.monospace) scanVisualColumns(view, first.index, last.index)
  else scanVisualWidthRange(view, first.index, last.index)
  applyContentWidth(view, view.maxVisualColumnsSeen)
}

function scanVisualWidthRange(
  view: VirtualizedTextViewInternal,
  startIndex: number,
  endIndex: number,
): void {
  const overlapsLastScan = rangesIntersectInclusive(
    startIndex,
    endIndex,
    view.lastWidthScanStart,
    view.lastWidthScanEnd,
  )
  if (!overlapsLastScan) {
    scanVisualColumns(view, startIndex, endIndex)
    view.lastWidthScanStart = startIndex
    view.lastWidthScanEnd = endIndex
    return
  }

  if (startIndex < view.lastWidthScanStart) {
    scanVisualColumns(view, startIndex, view.lastWidthScanStart - 1)
  }
  if (endIndex > view.lastWidthScanEnd) {
    scanVisualColumns(view, view.lastWidthScanEnd + 1, endIndex)
  }

  view.lastWidthScanStart = startIndex
  view.lastWidthScanEnd = endIndex
}

function scanVisualColumns(
  view: VirtualizedTextViewInternal,
  startIndex: number,
  endIndex: number,
): void {
  for (let row = startIndex; row <= endIndex; row += 1) {
    view.maxVisualColumnsSeen = Math.max(
      view.maxVisualColumnsSeen,
      estimatedDisplayRowColumns(view, row),
    )
  }
}

// Only document text contributes to the horizontal extent; injected rows are measured for real
// once they mount. A proportional row counts in average-width columns of its measured advances.
function estimatedDisplayRowColumns(view: VirtualizedTextViewInternal, rowIndex: number): number {
  const mounted = view.rowElements.get(rowIndex)
  if (mounted?.kind === 'text' && (view.wrapEnabled || !view.monospace)) {
    const width = knownRowScrollWidth(view, mounted)
    if (width !== null) return width / characterWidth(view)
  }
  const displayRow = view.model.projection.getRow(rowIndex)
  if (!isDocumentTextDisplayRow(displayRow)) return 0
  const glyphs = view.wrapEnabled ? (view.wrapAdvance ?? view.glyphs) : view.glyphs
  const { text } = displayRow
  let end = text.length
  if (view.wrapEnabled) {
    while (end > 0) {
      const code = text.charCodeAt(end - 1)
      if (code !== 32 && code !== 9) break
      end -= 1
    }
  }
  if (!glyphs) {
    if (end === text.length) return visualColumnLength(displayRow, view.tabSize)
    return bufferColumnToVisualColumn(displayRow, end, view.tabSize)
  }
  return pixelsBeforeColumn(text, end, glyphs, view.tabSize) / characterWidth(view)
}

function applyContentWidth(view: VirtualizedTextViewInternal, visualColumns: number): void {
  const charWidth = characterWidth(view)
  const width = Math.ceil(Math.max(charWidth, visualColumns * charWidth))
  if (width !== view.contentWidth) view.contentWidth = width

  applySpacerWidth(view)
}

export function applySpacerWidth(
  view: VirtualizedTextViewInternal,
  viewportWidth = view.virtualizer.getSnapshot().viewportWidth,
): void {
  view.viewport.setDocumentWidth(spacerWidth(view, viewportWidth))
}

export function updateSpacerWidth(view: VirtualizedTextViewInternal, viewportWidth?: number): void {
  if (view.provisional) return
  applySpacerWidth(view, viewportWidth)
}

export function updateSpacerHeight(
  view: VirtualizedTextViewInternal,
  snapshot: FixedRowVirtualizerSnapshot,
): void {
  if (view.provisional) return
  applyTotalHeight(view, snapshot)
}

export function visibleGutterWidth(
  view: VirtualizedTextViewInternal,
  scrollLeft = view.virtualizer.getSnapshot().scrollLeft,
): number {
  return view.viewport.visibleGutterWidth(gutterWidth(view), scrollLeft)
}

export function spacerWidth(view: VirtualizedTextViewInternal, viewportWidth: number): number {
  if (view.scrollMode === 'content') return viewportWidth
  const width = view.contentWidth + gutterWidth(view) + characterWidth(view)
  return Math.max(viewportWidth, view.monospace ? width : Math.ceil(width))
}

export function applyRowHeight(view: VirtualizedTextViewInternal, rowHeight: number): void {
  setStyleValue(view.scrollElement, '--editor-row-height', `${rowHeight}px`)
}

export function applyTotalHeight(
  view: VirtualizedTextViewInternal,
  snapshot: FixedRowVirtualizerSnapshot,
): void {
  const originChanged = view.viewport.setDocumentHeight(
    snapshot.nativeScrollHeight,
    snapshot.nativeScrollTop - snapshot.scrollTop,
    snapshot.scrollTop,
    snapshot.nativeScrollHeight < snapshot.scrollHeight,
  )
  if (!originChanged) return

  for (const row of view.rowElements.values()) {
    positionRowElement(view, row.element, row.top)
    positionRowElement(view, row.gutterElement, row.top)
  }
  view.lastRenderedRowsKey = ''
}

export function getMountedRows(
  view: VirtualizedTextViewInternal,
): readonly MountedVirtualizedTextRow[] {
  return Array.from(view.rowElements.values()).sort((a, b) => a.index - b.index)
}

export function textOffsetFromDomBoundary(
  view: VirtualizedTextViewInternal,
  node: Node,
  offset: number,
): number | null {
  const row = rowFromDomBoundary(view, node)
  if (!row) return null
  if (row.source === 'injected') return null
  const mapped = offsetFromDomBoundary(row, node, offset)
  if (mapped !== null) return mapped
  if (!row.element.contains(node)) return null
  return row.endOffset
}

function rowFromDomBoundary(
  view: VirtualizedTextViewInternal,
  node: Node,
): MountedVirtualizedTextRow | null {
  const element = rowElementFromNode(node, view.scrollElement)
  if (!element) return null

  const rowIndex = Number(element.dataset.editorVirtualRow)
  if (!Number.isInteger(rowIndex)) return null
  return view.rowElements.get(rowIndex) ?? null
}

export function ensureOffsetMounted(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity?: SelectionAffinity,
): void {
  if (resolveMountedOffset(view, offset, affinity)) return

  const row = rowForOptionalAffinity(view, offset, affinity)
  scrollToRow(view, row)
  if (resolveMountedOffset(view, offset, affinity)) return

  scrollHorizontallyToOffset(view, row, offset, affinity)
  syncVirtualizerMetricsFromScrollElement(view)
}

function scrollHorizontallyToOffset(
  view: VirtualizedTextViewInternal,
  row: number,
  offset: number,
  affinity?: SelectionAffinity,
): void {
  const content = lineContent(view, row)
  if (!shouldChunkLine(view, content)) return

  const snapshot = view.virtualizer.getSnapshot()
  const targetLeft = gutterWidth(view) + rowTextLeftForOffset(view, row, offset, affinity)
  const viewportRight = snapshot.scrollLeft + snapshot.viewportWidth
  if (targetLeft >= snapshot.scrollLeft && targetLeft <= viewportRight) return

  view.scrollElement.scrollLeft = Math.max(0, targetLeft - gutterWidth(view))
}

/**
 * Moves the hidden input under the caret.
 *
 * An IME anchors its candidate window on the box of the element being typed into, not on the text
 * the reader can see, so an input parked in a corner of the viewport takes the candidate list there
 * with it — as do the accent and emoji pickers, which never announce themselves through a
 * composition event at all. A caret nobody can see has no box worth pointing at, and an input moved
 * outside the viewport invites the browser to scroll it back into view, so the corner stands in.
 */
export function positionInputAtCaret(
  view: VirtualizedTextViewInternal,
  knownPosition?: VirtualizedCaretPosition | null,
): void {
  if (view.provisional) return
  // The virtualizer's copy of the scroll offsets, never the element's: this runs inside the render
  // pass, where reading scroll back off the DOM is what forces the layout it has just written.
  const snapshot = view.virtualizer.getSnapshot()
  const caret = visibleCaretPosition(view, snapshot, knownPosition)
  // The input hangs off the scroll element rather than the spacer, so it does not come with the
  // offset the spacer is translated by on a document taller than the browser will scroll.
  const spacerOffset = snapshot.nativeScrollTop - snapshot.scrollTop

  const top = caret ? caret.top + spacerOffset : snapshot.nativeScrollTop
  const left = caret ? caret.left : snapshot.scrollLeft
  // Keep caret placement from invalidating layout after the input content was measured.
  setStyleValue(view.inputElement, 'transform', `translate(${left}px, ${top}px)`)
}

/** Null for a caret outside the rows that are mounted, or behind the gutter or the right edge. */
function visibleCaretPosition(
  view: VirtualizedTextViewInternal,
  snapshot: FixedRowVirtualizerSnapshot,
  knownPosition?: VirtualizedCaretPosition | null,
): { readonly left: number; readonly top: number } | null {
  const position = knownPosition === undefined ? primaryCaretPosition(view) : knownPosition
  if (!position) return null
  if (position.left < snapshot.scrollLeft + visibleGutterWidth(view, snapshot.scrollLeft))
    return null
  if (position.left > snapshot.scrollLeft + snapshot.viewportWidth) return null

  return position
}

function primaryCaretPosition(view: VirtualizedTextViewInternal): VirtualizedCaretPosition | null {
  const selection = view.selections[0]
  if (!selection) return null
  return caretPosition(view, selection.head, selection.affinity)?.[0] ?? null
}

export function restoreScrollPosition(
  view: VirtualizedTextViewInternal,
  scrollTop: number,
  scrollLeft: number,
): void {
  if (view.scrollElement.scrollTop === scrollTop && view.scrollElement.scrollLeft === scrollLeft)
    return

  view.scrollElement.scrollTop = scrollTop
  view.scrollElement.scrollLeft = scrollLeft
  syncVirtualizerMetricsFromScrollElement(view)
}

function syncVirtualizerMetricsFromScrollElement(view: VirtualizedTextViewInternal): void {
  const snapshot = view.virtualizer.getSnapshot()
  view.virtualizer.setScrollMetrics({
    scrollTop: view.scrollElement.scrollTop,
    scrollLeft: view.scrollElement.scrollLeft,
    borderBoxHeight: snapshot.borderBoxHeight,
    borderBoxWidth: snapshot.borderBoxWidth,
    viewportHeight: snapshot.viewportHeight,
    viewportWidth: snapshot.viewportWidth,
  })
}

export function scrollOffsetIntoView(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity?: SelectionAffinity,
): void {
  const snapshot = view.virtualizer.getSnapshot()
  const row = rowForOptionalAffinity(view, offset, affinity)
  const top = rowTop(view, row)
  const bottom = top + getRowHeight(view)
  const scrollTop = scrollTopForVisibleRow(view, top, bottom, snapshot)
  const scrollLeft = scrollLeftForVisibleOffset(view, row, offset, snapshot, affinity)
  if (scrollTop === snapshot.scrollTop && scrollLeft === snapshot.scrollLeft) return

  view.scrollElement.scrollTop = scrollTop
  view.scrollElement.scrollLeft = scrollLeft
  syncVirtualizerMetricsFromScrollElement(view)
}

/** The block a reveal acts on, once a conditional one has looked at the viewport. */
export function settledRevealBlock(
  view: VirtualizedTextViewInternal,
  offset: number,
  block: RevealBlock,
  affinity?: SelectionAffinity,
): 'nearest' | 'center' | 'end' {
  if (block !== 'center-if-outside') return block
  // On screen already: 'nearest' still scrolls sideways to a column out of view.
  return offsetRowIsInsideViewport(view, offset, affinity) ? 'nearest' : 'center'
}

/** Whether the row holding the offset is wholly on screen, top to bottom. */
function offsetRowIsInsideViewport(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity?: SelectionAffinity,
): boolean {
  const snapshot = view.virtualizer.getSnapshot()
  const top = rowTop(view, rowForOptionalAffinity(view, offset, affinity))
  return (
    top >= snapshot.scrollTop &&
    top + getRowHeight(view) <= snapshot.scrollTop + snapshot.viewportHeight
  )
}

export function scrollOffsetToViewportBlock(
  view: VirtualizedTextViewInternal,
  offset: number,
  block: 'center' | 'end',
  affinity?: SelectionAffinity,
): void {
  const row = rowForOptionalAffinity(view, offset, affinity)
  let snapshot = view.virtualizer.getSnapshot()
  const space = snapshot.viewportHeight - getRowHeight(view)
  const alignmentOffset = block === 'center' ? space / 2 : space
  const maxScrollTop = Math.max(0, snapshot.totalSize - snapshot.viewportHeight)
  const scrollTop = clamp(rowTop(view, row) - alignmentOffset, 0, maxScrollTop)
  if (scrollTop !== snapshot.scrollTop) {
    view.scrollElement.scrollTop = scrollTop
    syncVirtualizerMetricsFromScrollElement(view)
    snapshot = view.virtualizer.getSnapshot()
  }

  const scrollLeft = scrollLeftForVisibleOffset(view, row, offset, snapshot, affinity)
  if (scrollLeft === snapshot.scrollLeft) return
  view.scrollElement.scrollLeft = scrollLeft
  syncVirtualizerMetricsFromScrollElement(view)
}

function scrollTopForVisibleRow(
  view: VirtualizedTextViewInternal,
  rowTopValue: number,
  rowBottom: number,
  snapshot: FixedRowVirtualizerSnapshot,
): number {
  const viewportTop = snapshot.scrollTop
  const viewportBottom = viewportTop + snapshot.viewportHeight
  const maxScrollTop = Math.max(0, scrollableHeight(view, snapshot) - snapshot.viewportHeight)

  if (rowTopValue < viewportTop) return clamp(rowTopValue, 0, maxScrollTop)
  if (rowBottom > viewportBottom) return clamp(rowBottom - snapshot.viewportHeight, 0, maxScrollTop)
  return viewportTop
}

function scrollLeftForVisibleOffset(
  view: VirtualizedTextViewInternal,
  row: number,
  offset: number,
  snapshot: FixedRowVirtualizerSnapshot,
  affinity?: SelectionAffinity,
): number {
  const caretLeft = gutterWidth(view) + rowTextLeftForOffset(view, row, offset, affinity)
  const caretRight = caretLeft + characterWidth(view)
  const viewportLeft = snapshot.scrollLeft + visibleGutterWidth(view, snapshot.scrollLeft)
  const viewportRight = snapshot.scrollLeft + snapshot.viewportWidth
  if (caretLeft < viewportLeft)
    return Math.max(0, caretLeft - visibleGutterWidth(view, snapshot.scrollLeft))
  if (caretRight > viewportRight) return Math.max(0, Math.ceil(caretRight - snapshot.viewportWidth))
  return snapshot.scrollLeft
}

function rowTextLeftForOffset(
  view: VirtualizedTextViewInternal,
  rowIndex: number,
  offset: number,
  affinity?: SelectionAffinity,
): number {
  const mounted = view.rowElements.get(rowIndex)
  if (mounted?.kind === 'text' && affinity) {
    return boundaryPositionXsForAffinity(view, mounted, offset, affinity)[0]!
  }
  if (mounted?.kind === 'text') return offsetToX(view, mounted, offset)

  const content = lineContent(view, rowIndex)
  const { text } = content
  const localOffset = clamp(offset - lineStartOffset(view, rowIndex), 0, text.length)
  const column = isSimpleRowText(content)
    ? bufferColumnToVisualColumn(content, localOffset, view.tabSize)
    : estimatedDisplayCellForColumn(content, localOffset, view.tabSize)
  return column * characterWidth(view)
}

export function resolveMountedOffset(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity?: SelectionAffinity,
): { readonly node: Node; readonly offset: number } | null {
  const clamped = clamp(offset, 0, view.model.textLength)
  const targetRow = rowForOptionalAffinity(view, clamped, affinity)
  for (const row of getMountedRows(view)) {
    if (row.index !== targetRow) continue
    const rowOffset = clamp(clamped, row.startOffset, row.endOffset)
    return domBoundaryForOffset(row, rowOffset)
  }

  return null
}

function rowForOptionalAffinity(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity: SelectionAffinity | undefined,
): number {
  if (!affinity) return rowForOffset(view, offset)
  return rowForCaretPosition(view, offset, affinity)
}

export function viewportPointMetrics(
  view: VirtualizedTextViewInternal,
  clientX: number,
  clientY: number,
): {
  readonly x: number
  readonly y: number
  readonly clientX: number
  readonly clientY: number
  readonly verticalDirection: number
  readonly scale: number
} {
  const { left, top, right, bottom, scale } = pointViewport(view.scrollElement)

  return {
    x: viewportTextX(
      view,
      clientX / scale,
      left / scale,
      right / scale,
      view.scrollElement.scrollLeft,
    ),
    y: (clamp(clientY, top, Math.max(top, bottom - 1)) - top) / scale,
    scale,
    clientX,
    clientY,
    verticalDirection: pointVerticalDirection(clientY, top, bottom),
  }
}

function viewportTextX(
  view: VirtualizedTextViewInternal,
  clientX: number,
  left: number,
  right: number,
  scrollLeft: number,
): number {
  const viewportX = (view.scrollMode === 'content' ? clientX : clamp(clientX, left, right)) - left
  const scrolledX = viewportX + scrollLeft
  return Math.max(0, scrolledX - gutterWidth(view))
}

function pointVerticalDirection(clientY: number, top: number, bottom: number): number {
  if (clientY < top) return -1
  if (clientY >= bottom) return 1
  return 0
}

export function scrollToRow(view: VirtualizedTextViewInternal, row: number): void {
  const target = clamp(Math.floor(row), 0, visibleLineCount(view) - 1)
  view.scrollElement.scrollTop = rowTop(view, target)
  syncVirtualizerMetricsFromScrollElement(view)
}

export function characterWidth(view: VirtualizedTextViewInternal): number {
  return Math.max(1, view.metrics.characterWidth)
}

export function gutterWidth(view: VirtualizedTextViewInternal): number {
  return view.currentGutterWidth
}

export function caretPosition(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity: SelectionAffinity,
): VirtualizedCaretPositions | null {
  const rowIndex = rowForCaretPosition(view, offset, affinity)
  const row = view.rowElements.get(rowIndex)
  if (!row) return null

  const xs = boundaryPositionXsForAffinity(view, row, offset, affinity)
  const primary = caretPositionAtX(view, row, xs[0] ?? offsetToX(view, row, offset))
  const secondaryX = xs[1]
  if (secondaryX === undefined) return [primary]
  return [primary, caretPositionAtX(view, row, secondaryX)]
}

function caretPositionAtX(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  x: number,
): VirtualizedCaretPosition {
  return {
    left: gutterWidth(view) + x,
    top: row.top,
    height: row.height,
  }
}

export function pageRowDelta(view: VirtualizedTextViewInternal): number {
  view.virtualizer.refreshPageViewport()
  const { viewportHeight } = view.virtualizer.getViewportSnapshot()
  return Math.max(1, Math.floor(viewportHeight / rowStride(view)) - 1)
}

function rowStride(view: VirtualizedTextViewInternal): number {
  return getRowHeight(view) + view.rowGap
}
