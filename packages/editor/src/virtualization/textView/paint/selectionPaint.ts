import { isElementNode } from '../../../dom'
import { scheduleFrame } from '../../../runtime/scheduleFrame'
import { clamp } from '../../../style-utils'
import { rowForCaretPosition } from '../../virtualizedTextViewLayout'
import { setElementHidden, setStyleValue } from '../../virtualizedTextViewHelpers'
import {
  caretPosition,
  cursorLineBufferRow,
  positionInputAtCaret,
  resolveMountedOffset,
  textOffsetFromDomBoundary,
} from '../../virtualizedTextViewRows'
import { clearSelectionLayer, renderSelectionLayer } from '../../virtualizedTextViewSelectionLayer'
import {
  domBoundaryForRowLocalOffset,
  localOffsetFromDomBoundary,
} from '../../virtualizedTextViewGeometry'
import type { VirtualizedCaretPosition } from '../../virtualizedTextViewTypes'
import type {
  ReadonlyMountedVirtualizedTextRow,
  ReadonlyVirtualizedView,
  VirtualizedStoredSelection,
  VirtualizedTextSelection,
  SelectionDomainView,
} from '../../virtualizedTextViewInternals'

export type SelectionSyncHooks = {
  readonly reconcileReveal: () => boolean
  readonly refreshHiddenCharacters: () => void
  readonly refreshCursorLineRows: (previousBufferRow: number | null) => void
}

export function setSelections(
  view: SelectionDomainView,
  selections: readonly VirtualizedTextSelection[],
  hooks: SelectionSyncHooks,
): void {
  const previousCursorLine = setStoredSelections(view, selections)
  if (hooks.reconcileReveal()) return
  paintSelectionState(view, previousCursorLine, hooks)
}

export function clearSelection(view: SelectionDomainView, hooks: SelectionSyncHooks): void {
  const previousCursorLine = clearStoredSelection(view)
  if (hooks.reconcileReveal()) return
  paintClearedSelectionState(view, previousCursorLine, hooks)
}

function setStoredSelections(
  view: SelectionDomainView,
  selections: readonly VirtualizedTextSelection[],
): number | null {
  const previousCursorLine = cursorLineBufferRow(view)
  const stored = selections.map((selection) => clampSelection(view, selection))
  view.selection.selections = stored
  setPrimarySelection(view, stored[0] ?? null)
  return previousCursorLine
}

function clearStoredSelection(view: SelectionDomainView): number | null {
  const previousCursorLine = cursorLineBufferRow(view)
  view.selection.selectionStart = null
  view.selection.selectionEnd = null
  view.selection.selectionHead = null
  view.selection.selections = []
  return previousCursorLine
}

function paintSelectionState(
  view: SelectionDomainView,
  previousCursorLine: number | null,
  hooks: SelectionSyncHooks,
): void {
  renderSelectionHighlight(view)
  hooks.refreshHiddenCharacters()
  hooks.refreshCursorLineRows(previousCursorLine)
}

function paintClearedSelectionState(
  view: SelectionDomainView,
  previousCursorLine: number | null,
  hooks: SelectionSyncHooks,
): void {
  clearSelectionHighlight(view)
  hooks.refreshHiddenCharacters()
  renderCaret(view)
  hooks.refreshCursorLineRows(previousCursorLine)
}

export function renderSelectionHighlight(view: SelectionDomainView): void {
  if (view.provisional) return
  view.selection.selectionRenderPass += 1
  renderCaret(view)
  if (!hasSelectionRanges(view.selection.selections)) {
    clearSelectionHighlight(view)
    return
  }
  renderSelectionLayer(view)
}

export function clearSelectionHighlight(view: SelectionDomainView): void {
  clearSelectionLayer(view)
  view.selection.lastSelectionHighlightSignature = ''
}

function renderCaret(view: SelectionDomainView): void {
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
function caretReadsLayout(view: SelectionDomainView): boolean {
  for (const selection of view.selection.selections) {
    if (view.rows.rowElements.has(rowForCaretPosition(view, selection.head, selection.affinity)))
      return true
  }
  return false
}

function deferCaret(view: SelectionDomainView): void {
  if (view.selection.deferredCaret) return
  view.selection.deferredCaret = scheduleFrame(() => {
    view.selection.deferredCaret = null
    if (view.provisional) return
    renderCaretNow(view)
  })
}

export function cancelDeferredCaret(view: SelectionDomainView): void {
  view.selection.deferredCaret?.cancel()
  view.selection.deferredCaret = null
}

export function flushDeferredCaret(view: SelectionDomainView): void {
  if (!view.selection.deferredCaret) return
  cancelDeferredCaret(view)
  renderCaretNow(view)
}

function viewHoldsFocus(view: SelectionDomainView): boolean {
  return view.inputElement.matches(':focus')
}

function renderCaretNow(view: SelectionDomainView): void {
  const selections = view.selection.selections
  if (selections.length === 0) {
    hideCaretElement(view.caretElement)
    hideSecondaryCaretElements(view, 0)
    view.selection.caretBlink.update(null)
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
  view.selection.caretBlink.update(drawn.length > 0 ? drawn.join(' ') : null)
  // Whatever the OS is about to anchor on the input — a candidate window, an accent picker — belongs
  // over the caret the reader is watching, and this is where that caret stops moving.
  positionInputAtCaret(view, primaryPositions?.[0] ?? null)
}

function renderPooledCaret(
  view: SelectionDomainView,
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

export function rebaseCaretPaint(view: SelectionDomainView): void {
  positionCaretPaint(view, view.caretElement)
  for (const element of view.selection.secondaryCaretElements) positionCaretPaint(view, element)
}

function positionCaretPaint(view: SelectionDomainView, element: HTMLElement): void {
  const position = caretPaintPositions.get(element)
  if (!position || element.hidden) return
  setStyleValue(
    element,
    'transform',
    `translate(${position.left}px, ${position.top + view.viewport.scroll.paintOffsetY}px)`,
  )
}

function renderCaretElement(
  view: SelectionDomainView,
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

export function clampStoredSelection(view: SelectionDomainView): void {
  if (view.selection.selections.length === 0) return

  view.selection.selections = view.selection.selections.map((selection) =>
    clampStoredSelectionRange(view, selection),
  )
  setPrimarySelection(view, view.selection.selections[0] ?? null)
}

type CapturedSelectionEndpoint =
  | { readonly kind: 'dom'; readonly node: Node | null; readonly offset: number }
  | {
      readonly kind: 'row-local'
      readonly row: ReadonlyMountedVirtualizedTextRow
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
  view: ReadonlyVirtualizedView,
  node: Node,
): ReadonlyMountedVirtualizedTextRow | null {
  for (const row of view.rows.rowElements.values()) {
    if (row.element === node || row.element.contains(node)) return row
  }
  return null
}

function captureSelectionEndpoint(
  view: ReadonlyVirtualizedView,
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
  view: ReadonlyVirtualizedView,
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
  view: ReadonlyVirtualizedView,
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
  if (!restoredAnchor || !restoredFocus) return result
  // Writing an unchanged document selection can reset a focused textarea's caret.
  if (
    selection.anchorNode === restoredAnchor.node &&
    selection.anchorOffset === restoredAnchor.offset &&
    selection.focusNode === restoredFocus.node &&
    selection.focusOffset === restoredFocus.offset
  )
    return result
  selection.setBaseAndExtent(
    restoredAnchor.node,
    restoredAnchor.offset,
    restoredFocus.node,
    restoredFocus.offset,
  )
  return result
}

function clampSelection(
  view: SelectionDomainView,
  selection: VirtualizedTextSelection,
): VirtualizedStoredSelection {
  const anchor = clamp(selection.anchorOffset, 0, view.rows.model.textLength)
  const head = clamp(selection.headOffset, 0, view.rows.model.textLength)
  return {
    start: Math.min(anchor, head),
    end: Math.max(anchor, head),
    head,
    affinity: selection.affinity ?? 'after',
  }
}

function clampStoredSelectionRange(
  view: SelectionDomainView,
  selection: VirtualizedStoredSelection,
): VirtualizedStoredSelection {
  const start = clamp(selection.start, 0, view.rows.model.textLength)
  return {
    start,
    end: clamp(selection.end, start, view.rows.model.textLength),
    head: clamp(selection.head, 0, view.rows.model.textLength),
    affinity: selection.affinity,
  }
}

function setPrimarySelection(
  view: SelectionDomainView,
  selection: VirtualizedStoredSelection | null,
): void {
  view.selection.selectionStart = selection?.start ?? null
  view.selection.selectionEnd = selection?.end ?? null
  view.selection.selectionHead = selection?.head ?? null
}

function hasSelectionRanges(selections: readonly VirtualizedStoredSelection[]): boolean {
  return selections.some((selection) => selection.start !== selection.end)
}

function secondaryCaretElementAt(view: SelectionDomainView, index: number): HTMLDivElement {
  const existing = view.selection.secondaryCaretElements[index]
  if (existing) return existing

  const created = createSecondaryCaretElement(view)
  view.selection.secondaryCaretElements.push(created)
  return created
}

function createSecondaryCaretElement(view: SelectionDomainView): HTMLDivElement {
  const element = view.scrollElement.ownerDocument.createElement('div')
  element.className = 'editor-virtualized-caret editor-virtualized-caret-secondary'
  element.hidden = true
  view.caretLayerElement.appendChild(element)
  return element
}

function hideCaretElement(element: HTMLElement): void {
  setElementHidden(element, true)
}

function hideSecondaryCaretElements(view: SelectionDomainView, startIndex: number): void {
  for (let index = startIndex; index < view.selection.secondaryCaretElements.length; index += 1) {
    hideCaretElement(view.selection.secondaryCaretElements[index]!)
  }
}
