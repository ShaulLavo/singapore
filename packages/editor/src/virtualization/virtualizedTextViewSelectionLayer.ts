import { setStyleValue } from './virtualizedTextViewHelpers'
import { rangeSegments } from './virtualizedTextViewGeometry'
import type {
  ReadonlyMountedVirtualizedTextRow,
  ReadonlyVirtualizedView,
  VirtualizedStoredSelection,
} from './virtualizedTextViewInternals'

type SelectionSegment = {
  readonly left: number
  readonly width: number
}

const SELECTION_RECT_MERGE_EPSILON = 0.9

export function renderSelectionLayer(view: ReadonlyVirtualizedView): void {
  for (const row of view.rows.rowElements.values()) {
    renderSelectionLayerForRow(view, row)
  }
}

export function clearSelectionLayer(view: ReadonlyVirtualizedView): void {
  for (const row of view.rows.rowElements.values()) {
    if (!row.selectionLayerElement.parentElement) continue
    clearSelectionLayerForRow(row)
  }
}

function renderSelectionLayerForRow(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): void {
  const segments = selectionSegmentsForRow(view, row)
  if (segments.length === 0) {
    clearSelectionLayerForRow(row)
    return
  }

  const key = selectionSegmentKey(segments)
  if (row.selectionLayerKey === key) {
    attachSelectionLayer(row)
    return
  }

  setSelectionLayerKey(row, key)
  row.selectionLayerElement.replaceChildren(
    ...segments.map((segment) => createSelectionElement(row, segment)),
  )
  attachSelectionLayer(row)
}

function selectionSegmentsForRow(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): readonly SelectionSegment[] {
  if (row.kind !== 'text') return []

  const segments: SelectionSegment[] = []
  for (const selection of view.selection.selections)
    appendSelectionSegmentForRange(segments, view, row, selection)

  return mergeSelectionSegments(segments)
}

function appendSelectionSegmentForRange(
  segments: SelectionSegment[],
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  selection: VirtualizedStoredSelection,
): void {
  const emptyRowSegment = emptyRowSelectionSegment(view, row, selection)
  if (emptyRowSegment) {
    segments.push(emptyRowSegment)
    return
  }

  segments.push(...rangeSegments(view, row, selection.start, selection.end))
}

function emptyRowSelectionSegment(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
  selection: VirtualizedStoredSelection,
): SelectionSegment | null {
  const offset = emptyRowSelectionOffset(view, row)
  if (offset === null) return null
  if (!selectionIncludesOffset(selection, offset)) return null

  return {
    left: 0,
    width: Math.max(1, view.viewport.metrics.characterWidth),
  }
}

function emptyRowSelectionOffset(
  view: ReadonlyVirtualizedView,
  row: ReadonlyMountedVirtualizedTextRow,
): number | null {
  if (row.text.length !== 0) return null
  if (row.startOffset < view.rows.model.textLength) return row.startOffset
  if (row.startOffset === 0) return null
  if (view.rows.model.textSnapshot.readRange(row.startOffset - 1, row.startOffset) !== '\n')
    return null
  return row.startOffset - 1
}

function selectionIncludesOffset(selection: VirtualizedStoredSelection, offset: number): boolean {
  return selection.start <= offset && offset < selection.end
}

function mergeSelectionSegments(segments: SelectionSegment[]): readonly SelectionSegment[] {
  const sorted = segments.sort((left, right) => left.left - right.left || left.width - right.width)
  const merged: SelectionSegment[] = []
  for (const segment of sorted) mergeSelectionSegment(merged, segment)
  return merged
}

function mergeSelectionSegment(segments: SelectionSegment[], segment: SelectionSegment): void {
  const previous = segments.at(-1)
  if (!previous || segment.left > previous.left + previous.width + SELECTION_RECT_MERGE_EPSILON) {
    segments.push(segment)
    return
  }

  const left = Math.min(previous.left, segment.left)
  segments[segments.length - 1] = {
    left,
    width: Math.max(previous.left + previous.width, segment.left + segment.width) - left,
  }
}

function selectionSegmentKey(segments: readonly SelectionSegment[]): string {
  return segments.map(selectionSegmentKeyPart).join('|')
}

function selectionSegmentKeyPart(segment: SelectionSegment): string {
  return `${segment.left}:${segment.width}`
}

function createSelectionElement(
  row: ReadonlyMountedVirtualizedTextRow,
  segment: SelectionSegment,
): HTMLSpanElement {
  const element = row.element.ownerDocument.createElement('span')
  element.className = 'editor-virtualized-selection-range'
  element.dataset.editorSelectionRect = selectionSegmentKeyPart(segment)
  setStyleValue(element, 'left', `${segment.left}px`)
  setStyleValue(element, 'width', `${segment.width}px`)
  return element
}

function clearSelectionLayerForRow(row: ReadonlyMountedVirtualizedTextRow): void {
  setSelectionLayerKey(row, '')
  row.selectionLayerElement.replaceChildren()
  row.selectionLayerElement.remove()
}

function attachSelectionLayer(row: ReadonlyMountedVirtualizedTextRow): void {
  const layer = row.selectionLayerElement
  if (layer.parentElement === row.element) return

  row.element.insertBefore(layer, row.element.firstChild)
}

function setSelectionLayerKey(row: ReadonlyMountedVirtualizedTextRow, key: string): void {
  const mutable = row as { selectionLayerKey: string }
  mutable.selectionLayerKey = key
}
