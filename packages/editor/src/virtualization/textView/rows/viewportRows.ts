import { pointViewport } from '../../viewport/pointViewport'
import { type MeasuredText, isSimpleRowText } from '@singapore-editor/core/internals'
import {
  bufferColumnToVisualColumn,
  visualColumnLength,
  type SelectionAffinity,
} from '@singapore-editor/core'

import { isDocumentTextDisplayRow } from '../../../text/displayTransforms'

import { clamp } from '../../../style-utils'
import type { EditorScrollIntent, EditorScrollPosition } from '../../../scroll'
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
import type {
  ReadonlyMountedVirtualizedTextRow,
  ReadonlyVirtualizedView,
  RowsDomainView,
  ViewportDomainView,
  VirtualizedTextViewInternal,
} from '../../virtualizedTextViewInternals'
import {
  localIndexForOffset,
  rowInlineMappingForDisplayRow,
} from '../../virtualizedTextViewInlineMapping'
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
import { hasInlineRowBoxes, inlineRowContentWidth, textPixelsBeforeColumn } from './inlineRowWidth'
import { measureUnobservedWidgetsInRow } from './inlineWidgetHosts'
import { VirtualizedTextViewScrollMode } from '../../virtualizedTextViewTypes'
import { RevealBlock } from '../../revealBlock'

export function shouldChunkLine(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  inline = false,
): boolean {
  const { text } = content
  if (!view.viewport.monospace) {
    if (text.length >= PROPORTIONAL_INTACT_NODE_CEILING) return !memoizedContainsRTL(view, content)
    if (!inline) return false
  }
  if (typeof text !== 'string') return !memoizedContainsRTL(view, content)
  if (view.viewport.wrapEnabled) return false
  if (text.length <= view.viewport.longLineChunkThreshold) return false
  return !memoizedContainsRTL(view, content)
}

export function positionRowElement(
  view: VirtualizedTextViewInternal,
  element: HTMLElement,
  top: number,
): void {
  const paintTop = top + view.viewport.scroll.paintOffsetY
  if (view.viewport.rowPositioning === 'top') {
    element.style.transform = ''
    element.style.top = `${paintTop}px`
    return
  }

  element.style.top = '0px'
  element.style.transform = `translateY(${paintTop}px)`
}

export function updateContentWidth(
  view: ViewportDomainView,
  items: readonly FixedRowVirtualItem[],
): void {
  const first = items[0]
  const last = items.at(-1)
  if (view.viewport.wrapEnabled) view.viewport.maxVisualColumnsSeen = 0
  if (!first || !last) {
    applyContentWidth(view, view.viewport.maxVisualColumnsSeen)
    return
  }

  if (view.viewport.wrapEnabled || !view.viewport.monospace)
    scanVisualColumns(view, first.index, last.index)
  else scanVisualWidthRange(view, first.index, last.index)
  applyContentWidth(view, view.viewport.maxVisualColumnsSeen)
}

function scanVisualWidthRange(
  view: ViewportDomainView,
  startIndex: number,
  endIndex: number,
): void {
  const overlapsLastScan = rangesIntersectInclusive(
    startIndex,
    endIndex,
    view.viewport.lastWidthScanStart,
    view.viewport.lastWidthScanEnd,
  )
  if (!overlapsLastScan) {
    scanVisualColumns(view, startIndex, endIndex)
    view.viewport.lastWidthScanStart = startIndex
    view.viewport.lastWidthScanEnd = endIndex
    return
  }

  if (startIndex < view.viewport.lastWidthScanStart) {
    scanVisualColumns(view, startIndex, view.viewport.lastWidthScanStart - 1)
  }
  if (endIndex > view.viewport.lastWidthScanEnd) {
    scanVisualColumns(view, view.viewport.lastWidthScanEnd + 1, endIndex)
  }

  view.viewport.lastWidthScanStart = startIndex
  view.viewport.lastWidthScanEnd = endIndex
}

function scanVisualColumns(view: ViewportDomainView, startIndex: number, endIndex: number): void {
  for (let row = startIndex; row <= endIndex; row += 1) {
    view.viewport.maxVisualColumnsSeen = Math.max(
      view.viewport.maxVisualColumnsSeen,
      estimatedDisplayRowColumns(view, row),
    )
  }
}

// Only document text contributes to the horizontal extent; injected rows are measured for real
// once they mount. A proportional row counts in average-width columns of its measured advances.
function estimatedDisplayRowColumns(view: ViewportDomainView, rowIndex: number): number {
  const mounted = view.rows.rowElements.get(rowIndex)
  const displayRow = view.rows.model.projection.getRow(rowIndex)
  if (!isDocumentTextDisplayRow(displayRow)) return 0
  const mapping = rowInlineMappingForDisplayRow(displayRow)
  if (
    mounted?.kind === 'text' &&
    (view.viewport.wrapEnabled ||
      !view.viewport.monospace ||
      mapping ||
      mounted.rowDecorationAffectsMetrics) &&
    mounted.inlineMapping?.line === mapping?.line
  ) {
    const width = knownRowScrollWidth(view, mounted)
    if (width !== null) return width / characterWidth(view)
  }
  const glyphs = view.viewport.wrapEnabled
    ? (view.viewport.wrapAdvance ?? view.viewport.glyphs)
    : view.viewport.glyphs
  const { text } = displayRow
  let end = text.length
  if (view.viewport.wrapEnabled) {
    while (end > 0) {
      const code = text.charCodeAt(end - 1)
      if (code !== 32 && code !== 9) break
      end -= 1
    }
  }
  if (mapping) return inlineRowContentWidth(view, displayRow, mapping, end) / characterWidth(view)
  if (!glyphs) {
    if (end === text.length) return visualColumnLength(displayRow, view.viewport.tabSize)
    return bufferColumnToVisualColumn(displayRow, end, view.viewport.tabSize)
  }
  return pixelsBeforeColumn(text, end, glyphs, view.viewport.tabSize) / characterWidth(view)
}

function applyContentWidth(view: ViewportDomainView, visualColumns: number): void {
  const charWidth = characterWidth(view)
  const measured = Math.max(charWidth, visualColumns * charWidth)
  // The wrapped extent still has to include a fractional caret cell and gutter.
  // Rounding the text first can add a pixel of horizontal scrolling.
  const width = view.viewport.wrapEnabled ? measured : Math.ceil(measured)
  if (width !== view.viewport.contentWidth) view.viewport.contentWidth = width

  applySpacerWidth(view)
}

export function applySpacerWidth(
  view: ViewportDomainView,
  viewportWidth = view.viewport.virtualizer.getSnapshot().viewportWidth,
): void {
  view.viewport.scroll.setDocumentWidth(spacerWidth(view, viewportWidth))
}

export function updateSpacerWidth(view: ViewportDomainView, viewportWidth?: number): void {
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
  view: ReadonlyVirtualizedView,
  scrollLeft = view.viewport.virtualizer.getSnapshot().scrollLeft,
): number {
  return view.viewport.scroll.visibleGutterWidth(gutterWidth(view), scrollLeft)
}

export function spacerWidth(view: ReadonlyVirtualizedView, viewportWidth: number): number {
  if (view.viewport.scrollMode === VirtualizedTextViewScrollMode.content) return viewportWidth
  const width = view.viewport.contentWidth + gutterWidth(view) + characterWidth(view)
  return Math.max(viewportWidth, view.viewport.monospace ? width : Math.ceil(width))
}

export function setViewportScrollPosition(
  view: VirtualizedTextViewInternal,
  position: EditorScrollPosition,
  intent?: EditorScrollIntent,
): boolean {
  return view.viewport.virtualizer.setLogicalScrollPosition(position, spacerWidth(view, 0), intent)
}

export function scrollViewportBy(
  view: VirtualizedTextViewInternal,
  delta: EditorScrollPosition,
): boolean {
  const { top, left } = view.viewport.virtualizer.scrollOriginForDelta(delta)
  const position = {
    top: top === undefined ? undefined : top + (delta.top ?? 0),
    left: left === undefined ? undefined : left + (delta.left ?? 0),
  }
  if (setViewportScrollPosition(view, position)) return true

  // Compare through the same native read on both sides. At an edge, the browser can
  // report a rounded offset even when the write leaves it in place.
  const next = view.viewport.virtualizer.scrollOriginForDelta(delta)
  return next.top !== top || next.left !== left
}

export function applyRowHeight(view: VirtualizedTextViewInternal, rowHeight: number): void {
  setStyleValue(view.scrollElement, '--editor-row-height', `${rowHeight}px`)
}

export function applyTotalHeight(
  view: VirtualizedTextViewInternal,
  snapshot: FixedRowVirtualizerSnapshot,
): void {
  const originChanged = view.viewport.scroll.setDocumentHeight(
    snapshot.nativeScrollHeight,
    snapshot.nativeScrollTop - snapshot.scrollTop,
    snapshot.scrollTop,
    snapshot.nativeScrollHeight < snapshot.scrollHeight,
  )
  if (!originChanged) return

  for (const row of view.rows.rowElements.values()) {
    positionRowElement(view, row.element, row.top)
    positionRowElement(view, row.gutterElement, row.top)
  }
  view.rows.lastRenderedRowsKey = ''
}

export function getMountedRows(view: RowsDomainView): readonly MountedVirtualizedTextRow[]
export function getMountedRows(
  view: ReadonlyVirtualizedView,
): readonly ReadonlyMountedVirtualizedTextRow[]
export function getMountedRows(
  view: ReadonlyVirtualizedView,
): readonly ReadonlyMountedVirtualizedTextRow[] {
  const rows = Array.from(view.rows.rowElements.values())
  rows.sort((a, b) => a.index - b.index)
  return rows
}

export function textOffsetFromDomBoundary(
  view: ReadonlyVirtualizedView,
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
  view: ReadonlyVirtualizedView,
  node: Node,
): ReadonlyMountedVirtualizedTextRow | null {
  const element = rowElementFromNode(node, view.scrollElement)
  if (!element) return null

  const rowIndex = Number(element.dataset.editorVirtualRow)
  if (!Number.isInteger(rowIndex)) return null
  return view.rows.rowElements.get(rowIndex) ?? null
}

export function ensureOffsetMounted(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity?: SelectionAffinity,
): void {
  if (resolveMountedOffset(view, offset, affinity)) return

  const row = rowForOptionalAffinity(view, offset, affinity)
  if (!view.rows.rowElements.has(row)) {
    scrollToRow(view, row)
    if (resolveMountedOffset(view, offset, affinity)) return
  }

  scrollHorizontallyToOffset(view, row, offset, affinity)
}

function scrollHorizontallyToOffset(
  view: VirtualizedTextViewInternal,
  row: number,
  offset: number,
  affinity?: SelectionAffinity,
): void {
  const content = lineContent(view, row)
  const mapping = view.rows.model.inlineMap
    ? rowInlineMappingForDisplayRow(view.rows.model.projection.getRow(row))
    : null
  const inline = hasInlineRowBoxes(mapping, content.text.length)
  if (!shouldChunkLine(view, content, inline)) return

  // The offset has no mounted DOM boundary. Use the same advances that place the text window.
  const mounted = view.rows.rowElements.get(row)
  if (inline && mounted) measureUnobservedWidgetsInRow(view, mounted.element)
  const index = localIndexForOffset(mapping, lineStartOffset(view, row), offset, affinity)
  const column = clamp(index, 0, content.text.length)
  const left = inline
    ? inlineRowContentWidth(view, content, mapping, column)
    : textPixelsBeforeColumn(view, content, column)
  if (
    inline &&
    view.viewport.scrollMode !== VirtualizedTextViewScrollMode.content &&
    left + view.viewport.virtualizer.getSnapshot().viewportWidth > spacerWidth(view, 0)
  ) {
    // A widget's measured width can become available before its deferred repaint.
    const width = inlineRowContentWidth(view, content, mapping, content.text.length)
    view.viewport.maxVisualColumnsSeen = Math.max(
      view.viewport.maxVisualColumnsSeen,
      width / characterWidth(view),
    )
    applyContentWidth(view, view.viewport.maxVisualColumnsSeen)
  }
  setViewportScrollPosition(view, { left })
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
  view: ReadonlyVirtualizedView,
  knownPosition?: VirtualizedCaretPosition | null,
): void {
  if (view.provisional) return
  // The virtualizer's copy of the scroll offsets, never the element's: this runs inside the render
  // pass, where reading scroll back off the DOM is what forces the layout it has just written.
  const snapshot = view.viewport.virtualizer.getSnapshot()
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
  view: ReadonlyVirtualizedView,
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

function primaryCaretPosition(view: ReadonlyVirtualizedView): VirtualizedCaretPosition | null {
  const selection = view.selection.selections[0]
  if (!selection) return null
  return caretPosition(view, selection.head, selection.affinity)?.[0] ?? null
}

export function scrollOffsetIntoView(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity?: SelectionAffinity,
): void {
  const snapshot = view.viewport.virtualizer.getSnapshot()
  const row = rowForOptionalAffinity(view, offset, affinity)
  const top = rowTop(view, row)
  const bottom = top + getRowHeight(view)
  const scrollTop = scrollTopForVisibleRow(view, top, bottom, snapshot)
  const scrollLeft = scrollLeftForVisibleOffset(view, row, offset, snapshot, affinity)
  const topChanged = scrollTop !== snapshot.scrollTop
  const leftChanged = scrollLeft !== snapshot.scrollLeft
  if (!topChanged && !leftChanged) return

  setViewportScrollPosition(view, {
    top: topChanged ? scrollTop : undefined,
    left: leftChanged ? scrollLeft : undefined,
  })
}

/** The block a reveal acts on, once a conditional one has looked at the viewport. */
export function settledRevealBlock(
  view: VirtualizedTextViewInternal,
  offset: number,
  block: RevealBlock,
  affinity?: SelectionAffinity,
): 'nearest' | 'center' | 'end' {
  if (block !== RevealBlock.centerIfOutside) return block
  // On screen already: 'nearest' still scrolls sideways to a column out of view.
  return offsetRowIsInsideViewport(view, offset, affinity) ? 'nearest' : 'center'
}

/** Whether the row holding the offset is wholly on screen, top to bottom. */
function offsetRowIsInsideViewport(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity?: SelectionAffinity,
): boolean {
  const snapshot = view.viewport.virtualizer.getSnapshot()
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
  let snapshot = view.viewport.virtualizer.getSnapshot()
  const space = snapshot.viewportHeight - getRowHeight(view)
  const alignmentOffset = block === RevealBlock.center ? space / 2 : space
  const maxScrollTop = Math.max(0, snapshot.totalSize - snapshot.viewportHeight)
  const scrollTop = clamp(rowTop(view, row) - alignmentOffset, 0, maxScrollTop)
  if (scrollTop !== snapshot.scrollTop) {
    setViewportScrollPosition(view, { top: scrollTop })
    snapshot = view.viewport.virtualizer.getSnapshot()
  }

  const scrollLeft = scrollLeftForVisibleOffset(view, row, offset, snapshot, affinity)
  if (scrollLeft !== snapshot.scrollLeft) setViewportScrollPosition(view, { left: scrollLeft })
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
  const mounted = view.rows.rowElements.get(rowIndex)
  if (mounted?.kind === 'text' && affinity) {
    return boundaryPositionXsForAffinity(view, mounted, offset, affinity)[0]!
  }
  if (mounted?.kind === 'text') return offsetToX(view, mounted, offset)

  const content = lineContent(view, rowIndex)
  const { text } = content
  const localOffset = clamp(offset - lineStartOffset(view, rowIndex), 0, text.length)
  const column = isSimpleRowText(content)
    ? bufferColumnToVisualColumn(content, localOffset, view.viewport.tabSize)
    : estimatedDisplayCellForColumn(content, localOffset, view.viewport.tabSize)
  return column * characterWidth(view)
}

export function resolveMountedOffset(
  view: ReadonlyVirtualizedView,
  offset: number,
  affinity?: SelectionAffinity,
): { readonly node: Node; readonly offset: number } | null {
  const clamped = clamp(offset, 0, view.rows.model.textLength)
  const targetRow = rowForOptionalAffinity(view, clamped, affinity)
  for (const row of getMountedRows(view)) {
    if (row.index !== targetRow) continue
    const rowOffset = clamp(clamped, row.startOffset, row.endOffset)
    return domBoundaryForOffset(row, rowOffset)
  }

  return null
}

function rowForOptionalAffinity(
  view: ReadonlyVirtualizedView,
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
  const viewportX =
    (view.viewport.scrollMode === VirtualizedTextViewScrollMode.content
      ? clientX
      : clamp(clientX, left, right)) - left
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
  setViewportScrollPosition(view, { top: rowTop(view, target) })
}

export function characterWidth(view: ReadonlyVirtualizedView): number {
  return Math.max(1, view.viewport.metrics.characterWidth)
}

export function gutterWidth(view: ReadonlyVirtualizedView): number {
  return view.viewport.currentGutterWidth
}

export function caretPosition(
  view: ReadonlyVirtualizedView,
  offset: number,
  affinity: SelectionAffinity,
): VirtualizedCaretPositions | null {
  const rowIndex = rowForCaretPosition(view, offset, affinity)
  const row = view.rows.rowElements.get(rowIndex)
  if (!row) return null

  const xs = boundaryPositionXsForAffinity(view, row, offset, affinity)
  const primary = caretPositionAtX(view, row, xs[0] ?? offsetToX(view, row, offset))
  const secondaryX = xs[1]
  if (secondaryX === undefined) return [primary]
  return [primary, caretPositionAtX(view, row, secondaryX)]
}

function caretPositionAtX(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  x: number,
): VirtualizedCaretPosition {
  return {
    left: gutterWidth(view) + x,
    top: row.top,
    height: row.height,
  }
}

export function pageRowDelta(view: VirtualizedTextViewInternal): number {
  view.viewport.virtualizer.refreshPageViewport()
  const { viewportHeight } = view.viewport.virtualizer.getViewportSnapshot()
  return Math.max(1, Math.floor(viewportHeight / rowStride(view)) - 1)
}

function rowStride(view: VirtualizedTextViewInternal): number {
  return getRowHeight(view) + view.viewport.rowGap
}
