import { isElementNode } from '../../../dom'
import { scheduleFrame } from '../../../runtime/scheduleFrame'
import { clamp } from '../../../style-utils'
import { rowForCaretPosition } from '../../virtualizedTextViewLayout'
import { setElementHidden, setStyleValue } from '../../virtualizedTextViewHelpers'
import {
  caretPosition,
  cursorLineBufferRow,
  positionInputAtCaret,
  refreshCursorLineRows,
  resolveMountedOffset,
  textOffsetFromDomBoundary,
} from '../../virtualizedTextViewRows'
import { renderHiddenCharacters } from '../../virtualizedTextViewHiddenCharacters'
import { clearSelectionLayer, renderSelectionLayer } from '../../virtualizedTextViewSelectionLayer'
import {
  domBoundaryForRowLocalOffset,
  localOffsetFromDomBoundary,
} from '../../virtualizedTextViewGeometry'
import type {
  MountedVirtualizedTextRow,
  VirtualizedCaretPosition,
} from '../../virtualizedTextViewTypes'
import type {
  VirtualizedStoredSelection,
  VirtualizedTextSelection,
  VirtualizedTextViewInternal,
} from '../../virtualizedTextViewInternals'

export function setSelections(
  view: VirtualizedTextViewInternal,
  selections: readonly VirtualizedTextSelection[],
  reconcileReveal: () => boolean,
): void {
  const previousCursorLine = setStoredSelections(view, selections)
  if (reconcileReveal()) return
  paintSelectionState(view, previousCursorLine)
}

export function clearSelection(
  view: VirtualizedTextViewInternal,
  reconcileReveal: () => boolean,
): void {
  const previousCursorLine = clearStoredSelection(view)
  if (reconcileReveal()) return
  paintClearedSelectionState(view, previousCursorLine)
}

function setStoredSelections(
  view: VirtualizedTextViewInternal,
  selections: readonly VirtualizedTextSelection[],
): number | null {
  const previousCursorLine = cursorLineBufferRow(view)
  const stored = selections.map((selection) => clampSelection(view, selection))
  view.selections = stored
  setPrimarySelection(view, stored[0] ?? null)
  return previousCursorLine
}

function clearStoredSelection(view: VirtualizedTextViewInternal): number | null {
  const previousCursorLine = cursorLineBufferRow(view)
  view.selectionStart = null
  view.selectionEnd = null
  view.selectionHead = null
  view.selections = []
  return previousCursorLine
}

function paintSelectionState(
  view: VirtualizedTextViewInternal,
  previousCursorLine: number | null,
): void {
  renderSelectionHighlight(view)
  renderHiddenCharacters(view)
  refreshCursorLineRows(view, previousCursorLine)
}

function paintClearedSelectionState(
  view: VirtualizedTextViewInternal,
  previousCursorLine: number | null,
): void {
  clearSelectionHighlight(view)
  renderHiddenCharacters(view)
  renderCaret(view)
  refreshCursorLineRows(view, previousCursorLine)
}

export function renderSelectionHighlight(view: VirtualizedTextViewInternal): void {
  if (view.provisional) return
  view.selectionRenderPass += 1
  renderCaret(view)
  if (!hasSelectionRanges(view.selections)) {
    clearSelectionHighlight(view)
    return
  }
  renderSelectionLayer(view)
}

export function clearSelectionHighlight(view: VirtualizedTextViewInternal): void {
  clearSelectionLayer(view)
  view.lastSelectionHighlightSignature = ''
  if (!view.selectionHighlightRegistered || !view.highlightRegistry) return

  view.highlightRegistry.delete(view.selectionHighlightName)
  view.selectionHighlightRegistered = false
}

function renderCaret(view: VirtualizedTextViewInternal): void {
  if (!viewHoldsFocus(view) && caretReadsLayout(view)) {
    deferCaret(view)
    return
  }
  cancelDeferredCaret(view)
  renderCaretNow(view)
}

// Caret geometry reads row layout. An editor without focus positions its caret in the next frame,
// after every write of the open or render that asked for it, so opening one forces no layout.
// A caret whose row is not mounted is only hidden, which reads nothing: scrolling it out of view
// must not cost the extra frame.
function caretReadsLayout(view: VirtualizedTextViewInternal): boolean {
  for (const selection of view.selections) {
    if (view.rowElements.has(rowForCaretPosition(view, selection.head, selection.affinity)))
      return true
  }
  return false
}

function deferCaret(view: VirtualizedTextViewInternal): void {
  if (view.deferredCaret) return
  view.deferredCaret = scheduleFrame(() => {
    view.deferredCaret = null
    if (view.provisional) return
    renderCaretNow(view)
  })
}

export function cancelDeferredCaret(view: VirtualizedTextViewInternal): void {
  view.deferredCaret?.cancel()
  view.deferredCaret = null
}

export function flushDeferredCaret(view: VirtualizedTextViewInternal): void {
  if (!view.deferredCaret) return
  cancelDeferredCaret(view)
  renderCaretNow(view)
}

function viewHoldsFocus(view: VirtualizedTextViewInternal): boolean {
  return view.inputElement.matches(':focus')
}

function renderCaretNow(view: VirtualizedTextViewInternal): void {
  const selections = view.selections
  if (selections.length === 0) {
    hideCaretElement(view.caretElement)
    hideSecondaryCaretElements(view, 0)
    view.caretBlink.update(null)
    return
  }

  const primary = selections[0]!
  const primaryPositions = caretPosition(view, primary.head, primary.affinity)
  const primaryPosition = primaryPositions?.[0] ?? null
  renderCaretElement(view, view.caretElement, primaryPosition, false)
  const drawn: string[] = []
  if (primaryPosition) drawn.push(caretKey(primaryPosition))

  let secondaryIndex = 0
  const primaryOther = primaryPositions?.[1]
  if (primaryOther) {
    secondaryIndex = renderPooledCaret(view, secondaryIndex, primaryOther, true)
    drawn.push(caretKey(primaryOther))
  }
  for (let selectionIndex = 1; selectionIndex < selections.length; selectionIndex += 1) {
    const selection = selections[selectionIndex]!
    const positions = caretPosition(view, selection.head, selection.affinity) ?? []
    const position = positions[0]
    if (position) {
      secondaryIndex = renderPooledCaret(view, secondaryIndex, position, false)
      drawn.push(caretKey(position))
    }
    const other = positions[1]
    if (other) {
      secondaryIndex = renderPooledCaret(view, secondaryIndex, other, true)
      drawn.push(caretKey(other))
    }
  }
  hideSecondaryCaretElements(view, secondaryIndex)
  // Positions are document coordinates, so a scroll repaint keeps the key and the blink's phase.
  view.caretBlink.update(drawn.length > 0 ? drawn.join(' ') : null)
  // Whatever the OS is about to anchor on the input — a candidate window, an accent picker — belongs
  // over the caret the reader is watching, and this is where that caret stops moving.
  positionInputAtCaret(view, primaryPositions?.[0] ?? null)
}

function renderPooledCaret(
  view: VirtualizedTextViewInternal,
  index: number,
  position: VirtualizedCaretPosition,
  bidiSecondary: boolean,
): number {
  renderCaretElement(view, secondaryCaretElementAt(view, index), position, bidiSecondary)
  return index + 1
}

// Retain logical geometry so an origin shift can repaint every caret before deferred layout reads.
const caretPaintPositions = new WeakMap<HTMLElement, VirtualizedCaretPosition>()

function caretKey(position: VirtualizedCaretPosition): string {
  return `${position.left},${position.top}`
}

export function rebaseCaretPaint(view: VirtualizedTextViewInternal): void {
  positionCaretPaint(view, view.caretElement)
  for (const element of view.secondaryCaretElements) positionCaretPaint(view, element)
}

function positionCaretPaint(view: VirtualizedTextViewInternal, element: HTMLElement): void {
  const position = caretPaintPositions.get(element)
  if (!position || element.hidden) return
  setStyleValue(
    element,
    'transform',
    `translate(${position.left}px, ${position.top + view.viewport.paintOffsetY}px)`,
  )
}

function renderCaretElement(
  view: VirtualizedTextViewInternal,
  element: HTMLElement,
  position: VirtualizedCaretPosition | null,
  bidiSecondary: boolean,
): void {
  if (!position) {
    hideCaretElement(element)
    return
  }

  setElementHidden(element, false)
  element.classList.toggle('editor-virtualized-caret-bidi-secondary', bidiSecondary)
  const height = bidiSecondary ? position.height * 0.85 : position.height
  setStyleValue(element, 'height', `${height}px`)
  caretPaintPositions.set(element, position)
  positionCaretPaint(view, element)
}

export function clampStoredSelection(view: VirtualizedTextViewInternal): void {
  if (view.selections.length === 0) return

  view.selections = view.selections.map((selection) => clampStoredSelectionRange(view, selection))
  setPrimarySelection(view, view.selections[0] ?? null)
}

type CapturedSelectionEndpoint =
  | { readonly kind: 'dom'; readonly node: Node | null; readonly offset: number }
  | {
      readonly kind: 'row-local'
      readonly row: MountedVirtualizedTextRow
      readonly localOffset: number
    }
  | { readonly kind: 'editor'; readonly offset: number }

function isPreservedInlineSubtreeNode(node: Node, boundary: HTMLElement): boolean {
  const element = isElementNode(node) ? node : node.parentElement
  if (!element || !boundary.contains(element)) return false
  const preserved = element.closest<HTMLElement>(
    '[data-editor-inline-widget], .editor-virtualized-control-character',
  )
  return preserved !== null && boundary.contains(preserved)
}

function mountedRowContainingNode(
  view: VirtualizedTextViewInternal,
  node: Node,
): MountedVirtualizedTextRow | null {
  for (const row of view.rowElements.values()) {
    if (row.element === node || row.element.contains(node)) return row
  }
  return null
}

function captureSelectionEndpoint(
  view: VirtualizedTextViewInternal,
  node: Node | null,
  offset: number,
): CapturedSelectionEndpoint {
  if (!node || !view.scrollElement.contains(node)) return { kind: 'dom', node, offset }
  if (isPreservedInlineSubtreeNode(node, view.scrollElement)) {
    return { kind: 'dom', node, offset }
  }
  const row = mountedRowContainingNode(view, node)
  if (row) {
    const localOffset = localOffsetFromDomBoundary(row, node, offset)
    if (localOffset !== null) return { kind: 'row-local', row, localOffset }
  }
  const textOffset = textOffsetFromDomBoundary(view, node, offset)
  if (textOffset === null) return { kind: 'dom', node, offset }
  return { kind: 'editor', offset: textOffset }
}

function resolveSelectionEndpoint(
  view: VirtualizedTextViewInternal,
  endpoint: CapturedSelectionEndpoint,
): { readonly node: Node; readonly offset: number } | null {
  if (endpoint.kind === 'dom') {
    if (!endpoint.node || !endpoint.node.isConnected) return null
    return { node: endpoint.node, offset: endpoint.offset }
  }
  if (endpoint.kind === 'row-local') {
    if (!endpoint.row.element.isConnected) return null
    return domBoundaryForRowLocalOffset(endpoint.row, endpoint.localOffset)
  }
  return resolveMountedOffset(view, endpoint.offset)
}

export function preserveNativeSelectionAroundDomMutation<T>(
  view: VirtualizedTextViewInternal,
  mutate: () => T,
): T {
  const selection = view.scrollElement.ownerDocument.defaultView?.getSelection()
  if (!selection || selection.rangeCount === 0) return mutate()
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection
  if (
    (!anchorNode || !view.scrollElement.contains(anchorNode)) &&
    (!focusNode || !view.scrollElement.contains(focusNode))
  ) {
    return mutate()
  }

  const anchor = captureSelectionEndpoint(view, anchorNode, anchorOffset)
  const focus = captureSelectionEndpoint(view, focusNode, focusOffset)
  const result = mutate()
  const restoredAnchor = resolveSelectionEndpoint(view, anchor)
  const restoredFocus = resolveSelectionEndpoint(view, focus)
  if (restoredAnchor && restoredFocus) {
    selection.setBaseAndExtent(
      restoredAnchor.node,
      restoredAnchor.offset,
      restoredFocus.node,
      restoredFocus.offset,
    )
  }
  return result
}

function clampSelection(
  view: VirtualizedTextViewInternal,
  selection: VirtualizedTextSelection,
): VirtualizedStoredSelection {
  const anchor = clamp(selection.anchorOffset, 0, view.model.textLength)
  const head = clamp(selection.headOffset, 0, view.model.textLength)
  return {
    start: Math.min(anchor, head),
    end: Math.max(anchor, head),
    head,
    affinity: selection.affinity ?? 'after',
  }
}

function clampStoredSelectionRange(
  view: VirtualizedTextViewInternal,
  selection: VirtualizedStoredSelection,
): VirtualizedStoredSelection {
  const start = clamp(selection.start, 0, view.model.textLength)
  return {
    start,
    end: clamp(selection.end, start, view.model.textLength),
    head: clamp(selection.head, 0, view.model.textLength),
    affinity: selection.affinity,
  }
}

function setPrimarySelection(
  view: VirtualizedTextViewInternal,
  selection: VirtualizedStoredSelection | null,
): void {
  view.selectionStart = selection?.start ?? null
  view.selectionEnd = selection?.end ?? null
  view.selectionHead = selection?.head ?? null
}

function hasSelectionRanges(selections: readonly VirtualizedStoredSelection[]): boolean {
  return selections.some((selection) => selection.start !== selection.end)
}

function secondaryCaretElementAt(view: VirtualizedTextViewInternal, index: number): HTMLDivElement {
  const existing = view.secondaryCaretElements[index]
  if (existing) return existing

  const created = createSecondaryCaretElement(view)
  view.secondaryCaretElements.push(created)
  return created
}

function createSecondaryCaretElement(view: VirtualizedTextViewInternal): HTMLDivElement {
  const element = view.scrollElement.ownerDocument.createElement('div')
  element.className = 'editor-virtualized-caret editor-virtualized-caret-secondary'
  element.hidden = true
  view.caretLayerElement.appendChild(element)
  return element
}

function hideCaretElement(element: HTMLElement): void {
  setElementHidden(element, true)
}

function hideSecondaryCaretElements(view: VirtualizedTextViewInternal, startIndex: number): void {
  for (let index = startIndex; index < view.secondaryCaretElements.length; index += 1) {
    hideCaretElement(view.secondaryCaretElements[index]!)
  }
}
