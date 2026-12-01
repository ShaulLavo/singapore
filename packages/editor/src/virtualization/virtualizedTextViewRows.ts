import { completeRowPresentation, invalidateRowPresentations } from '../rowPresentation'
import { createError } from '@singapore-editor/core'
import type { MeasuredText } from '@singapore-editor/core/internals'

import {
  isDocumentTextDisplayRow,
  isInjectedTextDisplayRow,
  type DisplayInjectedTextRow,
  type DisplayRow,
  type InlineRow,
} from '../text/displayTransforms'
import type { EditorGutterContribution, EditorGutterRowContext } from '../plugins'
import type {
  FixedRowVirtualItem,
  FixedRowVirtualizerSnapshot,
} from './viewport/fixedRowVirtualizer'
import {
  hideFoldPlaceholder,
  restoreRowElements,
  showFoldPlaceholder,
  snapshotRowsKey,
  updateMutableRow,
} from './virtualizedTextViewHelpers'
import {
  bufferRowForOffset,
  bufferRowForVirtualRow,
  lineEndOffset,
  lineStartOffset,
  lineText,
  lineContent,
} from './virtualizedTextViewLayout'
import type {
  MountedVirtualizedTextRow,
  SameLineEditPatch,
  VirtualizedFoldMarker,
  VirtualizedTextRowDecoration,
} from './virtualizedTextViewTypes'
import type {
  ReadonlyVirtualizedView,
  RowsDomainView,
  VirtualizedTextViewInternal,
} from './virtualizedTextViewInternals'
import {
  type RowInlineMapping,
  rowInlineMappingForDisplayRow,
} from './virtualizedTextViewInlineMapping'
import { renderHiddenCharacters } from './virtualizedTextViewHiddenCharacters'
import {
  horizontalWindowKey,
  rowChunkKey,
  syncRowChunkOffsets,
  updateRowTextChunks,
  updateRowTextForSameLineEdit,
} from './textView/rows/rowText'
import {
  applyTotalHeight,
  getMountedRows,
  positionRowElement,
  updateContentWidth,
} from './textView/rows/viewportRows'
import { retireInlineWidgets } from './textView/rows/inlineWidgetHosts'
import {
  disposeResourceSnapshot,
  releaseRowsOutside,
  removeReusableRows,
} from './textView/rows/rowPool'
import {
  createGutterCells,
  disposeGutterCellMap,
  updateGutterContributionCells,
  updateGutterRowElement,
  updateMountedGutterFacts,
} from './textView/rows/gutterRows'
export {
  takeGutterCells,
  updateGutterContributions,
  setCursorLineGutterBand,
  forgetCursorLineGutterBand,
  updateGutterWidthIfNeeded,
  setGutterLeadingInsetProperty,
} from './textView/rows/gutterRows'
export { BIDI_LINE_MEASUREMENT_CEILING, horizontalViewportColumns } from './textView/rows/rowText'
export { takeInlineWidgets } from './textView/rows/inlineWidgetHosts'
export { resetContentWidthScan } from './virtualizedTextViewLayout'
export {
  updateContentWidth,
  updateSpacerWidth,
  updateSpacerHeight,
  visibleGutterWidth,
  spacerWidth,
  applyRowHeight,
  getMountedRows,
  textOffsetFromDomBoundary,
  ensureOffsetMounted,
  positionInputAtCaret,
  scrollOffsetIntoView,
  settledRevealBlock,
  scrollOffsetToViewportBlock,
  resolveMountedOffset,
  viewportPointMetrics,
  scrollToRow,
  scrollViewportBy,
  setViewportScrollPosition,
  gutterWidth,
  caretPosition,
  pageRowDelta,
} from './textView/rows/viewportRows'

const CURSOR_LINE_ROW_CLASS = 'editor-virtualized-cursor-line-row'

type RowUpdatePass = {
  readonly cursorBufferRow: number | null
  readonly cursorLineHighlight: VirtualizedTextViewInternal['rows']['cursorLineHighlight']
  readonly foldMarkers: ReadonlyMap<number, VirtualizedFoldMarker>
  readonly lineCount: number
  readonly toggleFold: EditorGutterRowContext['toggleFold']
}

type RowUpdateState = EditorGutterRowContext &
  MeasuredText & {
    readonly inlineMapping: RowInlineMapping | null
  }

export function rowsKey(
  view: VirtualizedTextViewInternal,
  snapshot: FixedRowVirtualizerSnapshot,
): string {
  return snapshotRowsKey(snapshot, horizontalWindowKey(view, snapshot.virtualItems, snapshot))
}

export function renderRows(
  view: VirtualizedTextViewInternal,
  snapshot: FixedRowVirtualizerSnapshot,
  onRemoveSlot: (row: MountedVirtualizedTextRow) => void,
): void {
  if (view.disposed) return
  const updatePass = createRowUpdatePass(view, snapshot.virtualItems)
  if (view.disposed) return
  applyTotalHeight(view, snapshot)
  updateContentWidth(view, snapshot.virtualItems)
  retireInlineWidgets(view)
  if (view.disposed) return
  reconcileRows(view, snapshot.virtualItems, snapshot, updatePass, onRemoveSlot)
  if (view.disposed) return
  renderHiddenCharacters(view)
  if (!view.viewport.monospace) updateContentWidth(view, snapshot.virtualItems)
}

function reconcileRows(
  view: VirtualizedTextViewInternal,
  items: readonly FixedRowVirtualItem[],
  snapshot: FixedRowVirtualizerSnapshot,
  updatePass: RowUpdatePass,
  onRemoveSlot: (row: MountedVirtualizedTextRow) => void,
  shouldContinue?: () => boolean,
): void {
  const contributions = view.viewport.gutterContributions
  const reusableRows = releaseRowsOutside(view, items)
  try {
    for (const item of items) {
      if (shouldContinue && !shouldContinue()) break
      mountOrUpdateRow(view, item, reusableRows, snapshot, updatePass, shouldContinue)
      if (view.disposed || (shouldContinue && !shouldContinue())) break
    }
  } finally {
    if (view.disposed)
      disposeResourceSnapshot(reusableRows, (row) => disposeUnownedRow(row, contributions))
    else removeReusableRows(view, reusableRows, onRemoveSlot)
  }
  if (!view.disposed && (!shouldContinue || shouldContinue())) updateReadingOrder(view, items)
}

// Separate package instances share the page, so each module owns a distinct id namespace.
const readingRowPrefix = `singapore-row-${Math.random().toString(36).slice(2)}`

let nextReadingRowId = 0

function updateReadingOrder(
  view: VirtualizedTextViewInternal,
  items: readonly FixedRowVirtualItem[],
): void {
  const ids: string[] = []
  for (const item of items) {
    const row = view.rows.rowElements.get(item.index)
    if (!row) continue
    if (!row.element.id) row.element.id = `${readingRowPrefix}-${nextReadingRowId++}`
    ids.push(row.element.id)
  }
  if (view.spacer.getAttribute('role') !== 'group') view.spacer.setAttribute('role', 'group')
  const order = ids.join(' ')
  // Accessibility ownership changes reading order while retained row DOM and paint stay in place.
  if (view.spacer.getAttribute('aria-owns') !== order) view.spacer.setAttribute('aria-owns', order)
}

function mountOrUpdateRow(
  view: VirtualizedTextViewInternal,
  item: FixedRowVirtualItem,
  reusableRows: MountedVirtualizedTextRow[],
  snapshot: FixedRowVirtualizerSnapshot,
  updatePass: RowUpdatePass,
  shouldContinue?: () => boolean,
): void {
  const existing = view.rows.rowElements.get(item.index)
  if (existing) {
    updateRow(view, existing, item, snapshot, updatePass)
    return
  }

  const row = reusableRows.pop() ?? view.rows.rowPool.pop() ?? createRow(view)
  if (!row) return
  const contributions = view.viewport.gutterContributions
  const gutterParent = view.viewport.gutterContributions.length > 0 ? view.gutterElement : null
  let mounted = false
  try {
    if (shouldContinue && !shouldContinue()) return
    restoreRowElements(row, view.spacer, gutterParent)
    updateRow(view, row, item, snapshot, updatePass)
    if (view.disposed) return
    view.rows.rowElements.set(item.index, row)
    mounted = true
  } finally {
    if (!mounted) disposeUnownedRow(row, contributions)
  }
}

function disposeUnownedRow(
  row: MountedVirtualizedTextRow,
  contributions: readonly EditorGutterContribution[],
): void {
  disposeGutterCellMap(row.gutterCells, contributions)
  invalidateRowPresentations(row.element)
  row.element.remove()
  row.gutterElement.remove()
}

export function createRow(view: VirtualizedTextViewInternal): MountedVirtualizedTextRow | null {
  const document = view.scrollElement.ownerDocument
  const element = document.createElement('div')
  const gutterElement = document.createElement('div')
  const leftSpacerElement = document.createElement('span')
  const selectionLayerElement = document.createElement('div')
  const foldPlaceholderElement = document.createElement('span')
  const hiddenCharactersLayerElement = document.createElement('div')
  const textNode = document.createTextNode('')
  const gutterCells = createGutterCells(view, document)
  if (view.disposed) return null

  element.className = 'editor-virtualized-row'
  gutterElement.className = 'editor-virtualized-gutter-row'
  leftSpacerElement.className = 'editor-virtualized-row-spacer'
  selectionLayerElement.className = 'editor-virtualized-selection-layer'
  selectionLayerElement.setAttribute('aria-hidden', 'true')
  foldPlaceholderElement.className = 'editor-virtualized-fold-placeholder'
  hiddenCharactersLayerElement.className = 'editor-virtualized-hidden-character-layer'
  hiddenCharactersLayerElement.setAttribute('aria-hidden', 'true')
  foldPlaceholderElement.textContent = '...'
  foldPlaceholderElement.hidden = true
  for (const cell of gutterCells.values()) gutterElement.appendChild(cell)
  element.appendChild(textNode)
  if (view.viewport.gutterContributions.length > 0) view.gutterElement.appendChild(gutterElement)
  view.spacer.appendChild(element)

  return {
    index: -1,
    bufferRow: -1,
    source: 'document',
    startOffset: 0,
    endOffset: 0,
    text: '',
    kind: 'text',
    chunks: [],
    top: Number.NaN,
    height: Number.NaN,
    leftSpacerWidth: 0,
    primaryText: false,
    foldMarker: null,
    gutterNumberCursorLine: false,
    gutterCursorLineBackgroundLaneIds: [],
    mountedPaintSupport: 'replayable',
    coreBidiRefusal: false,
    hasTokenSpans: false,
    baseDomRevision: 0,
    tokenDomRevision: 0,
    textRevision: -1,
    tokenHighlightSlotId: view.overlays.nextTokenHighlightSlotId++,
    chunkKey: '',
    foldMarkerKey: '',
    foldCollapsed: false,
    element,
    gutterElement,
    gutterCells,
    gutterCellList: Array.from(gutterCells.values()),
    leftSpacerElement,
    selectionLayerElement,
    foldPlaceholderElement,
    hiddenCharactersLayerElement,
    textNode,
    selectionLayerKey: '',
    hiddenCharactersKey: '',
    rowDecorationClassName: '',
    rowDecorationGutterClassName: '',
    rowDecorationKey: '',
    rowDecorationAffectsMetrics: false,
    rowDecorationSnapshotStyle: null,
    inlineKindsClassName: '',
    cursorLineContentActive: false,
    textRenderMode: 'simple',
    geometryCache: null,
  }
}

const noopToggleFold: EditorGutterRowContext['toggleFold'] = () => {}

function createRowUpdatePass(
  view: RowsDomainView,
  rows: Iterable<{ readonly index: number }>,
): RowUpdatePass {
  return {
    cursorBufferRow: cursorLineBufferRow(view),
    cursorLineHighlight: view.rows.cursorLineHighlight,
    foldMarkers: foldMarkersForPass(view, rows),
    lineCount: view.rows.model.lineCount,
    toggleFold: view.rows.onFoldToggle ?? noopToggleFold,
  }
}

function foldMarkersForPass(
  view: RowsDomainView,
  rows: Iterable<{ readonly index: number }>,
): ReadonlyMap<number, VirtualizedFoldMarker> {
  const source = view.rows.foldMarkerSource
  if (!source || source.size === 0) return view.rows.foldMarkerByStartRow
  if (view.viewport.gutterContributions.length === 0 && !view.rows.model.foldMap?.ranges.length)
    return view.rows.foldMarkerByStartRow

  const bufferRows: number[] = []
  for (const { index } of rows) {
    const row = view.rows.model.projection.getRow(index)
    if (!isDocumentTextDisplayRow(row) || row.sourceStartColumn !== 0) continue
    bufferRows.push(row.bufferRow)
  }
  if (bufferRows.length === 0) return view.rows.foldMarkerByStartRow
  return source.readRows(bufferRows)
}

/** A mounted row the projection cannot place would paint as line 1, so it fails instead. */
function mountedBufferRow(view: VirtualizedTextViewInternal, index: number): number {
  const bufferRow = bufferRowForVirtualRow(view, index)
  if (bufferRow !== null) return bufferRow
  throw createError({
    code: 'EDITOR_ROW_UNMAPPED',
    message: 'The editor mounted a display row its projection does not have',
    why: 'Rows are mounted from the virtualizer, which must agree with the display projection.',
    fix: 'Report this editor bug with the document that triggered it.',
    internal: { index, rowCount: view.rows.model.projection.rowCount },
  })
}

function rowUpdateState(
  view: VirtualizedTextViewInternal,
  index: number,
  updatePass: RowUpdatePass,
): RowUpdateState {
  const displayRow = view.rows.model.projection.getRow(index)
  const bufferRow = mountedBufferRow(view, index)
  const primaryText = isDocumentTextDisplayRow(displayRow) && displayRow.sourceStartColumn === 0

  return {
    index,
    bufferRow,
    source: displayRowSource(displayRow),
    injectedTextRowId: injectedTextRowId(displayRow),
    metadata: displayRowMetadata(displayRow),
    startOffset: lineStartOffset(view, index),
    endOffset: lineEndOffset(view, index),
    text: displayRow?.text ?? '',
    measurements: displayRow?.measurements,
    inlineMapping: rowInlineMappingForDisplayRow(displayRow),
    kind: displayRow?.kind ?? 'text',
    primaryText,
    cursorLine: isDocumentTextDisplayRow(displayRow) && bufferRow === updatePass.cursorBufferRow,
    cursorLineHighlight: updatePass.cursorLineHighlight,
    foldMarker: primaryText ? (updatePass.foldMarkers.get(bufferRow) ?? null) : null,
    lineCount: updatePass.lineCount,
    toggleFold: updatePass.toggleFold,
  }
}

function mountedRowUpdateState(
  view: RowsDomainView,
  row: MountedVirtualizedTextRow,
  updatePass: RowUpdatePass,
): RowUpdateState {
  const primaryText = isPrimaryTextRow(view, row.index)
  return {
    index: row.index,
    bufferRow: row.bufferRow,
    source: row.source,
    injectedTextRowId: row.injectedTextRowId,
    metadata: row.metadata,
    startOffset: row.startOffset,
    endOffset: row.endOffset,
    text: row.text,
    measurements: row.measurements,
    inlineMapping: row.inlineMapping ?? null,
    kind: row.kind,
    primaryText,
    cursorLine: row.source === 'document' && row.bufferRow === updatePass.cursorBufferRow,
    cursorLineHighlight: updatePass.cursorLineHighlight,
    foldMarker: primaryText ? (updatePass.foldMarkers.get(row.bufferRow) ?? null) : null,
    lineCount: updatePass.lineCount,
    toggleFold: updatePass.toggleFold,
  }
}

function inlineRowForDisplayRow(row: DisplayRow | undefined): InlineRow | undefined {
  return isDocumentTextDisplayRow(row) ? row.inlineRow : undefined
}

function sameInlineRow(left: InlineRow | undefined, right: InlineRow | undefined): boolean {
  if (left === right) return true
  if (!left || !right) return false
  if (left.sourceLength !== right.sourceLength || left.displayLength !== right.displayLength)
    return false
  if (left.segments.length !== right.segments.length) return false

  for (let index = 0; index < left.segments.length; index += 1) {
    const a = left.segments[index]!
    const b = right.segments[index]!
    if (
      a.kind !== b.kind ||
      a.sourceStartColumn !== b.sourceStartColumn ||
      a.sourceEndColumn !== b.sourceEndColumn ||
      a.displayStartColumn !== b.displayStartColumn ||
      a.displayEndColumn !== b.displayEndColumn ||
      a.id !== b.id ||
      a.replacementKind !== b.replacementKind ||
      a.passthrough !== b.passthrough ||
      a.className !== b.className ||
      a.cursorStops !== b.cursorStops ||
      a.wrap !== b.wrap ||
      a.wrapStyleRuns !== b.wrapStyleRuns ||
      a.render !== b.render ||
      a.key !== b.key ||
      a.metadata !== b.metadata
    ) {
      return false
    }
  }
  return true
}

function displayRowSource(row: DisplayRow | undefined): EditorGutterRowContext['source'] {
  if (!row) return 'document'
  return row.source
}

function injectedTextRowId(row: DisplayRow | undefined): string | undefined {
  if (!isInjectedTextDisplayRow(row)) return undefined
  return row.id
}

function displayRowMetadata(row: DisplayRow | undefined): unknown {
  if (!isInjectedTextDisplayRow(row)) return undefined
  return row.metadata
}

function updateRowFrame(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
): void {
  if (row.index !== item.index) row.element.dataset.editorVirtualRow = String(item.index)
  if (row.top !== item.start) positionRowElement(view, row.element, item.start)

  const height = `${item.size}px`
  if (row.element.style.height !== height) row.element.style.height = height
  if (row.gutterElement.style.height !== height) row.gutterElement.style.height = height
}

function updateRow(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
  snapshot: FixedRowVirtualizerSnapshot,
  updatePass: RowUpdatePass,
): void {
  const freshness = rowFreshness(view, row, item, snapshot, updatePass)
  if (freshness !== 'stale') {
    updateUnchangedRow(view, row, item, updatePass, freshness)
    return
  }

  rowRebuildCount += 1
  const state = rowUpdateState(view, item.index, updatePass)

  const replacing = rowContentChanged(row, state)
  if (replacing) invalidateRowPresentations(row.element)
  try {
    updateRowElement(view, row, item, state, snapshot)
    if (view.disposed) return
    updateMountedRowPaintFacts(row, state)
    updateMutableRow(row, {
      bufferRow: state.bufferRow,
      endOffset: state.endOffset,
      injectedTextRowId: state.injectedTextRowId,
      kind: state.kind,
      metadata: state.metadata,
      foldCollapsed: state.foldMarker?.collapsed ?? false,
      foldMarkerKey: state.foldMarker?.key ?? '',
      height: item.size,
      index: item.index,
      source: state.source,
      startOffset: state.startOffset,
      text: state.text,
      measurements: state.measurements,
      inlineMapping: state.inlineMapping,
      textRevision: view.rows.textRevision,
      top: item.start,
      chunkKey: rowChunkKey(view, state, snapshot, state.inlineMapping),
    })
  } finally {
    if (replacing && !view.disposed) completeRowPresentation(row.element)
  }
}

/** A row whose text, chunks and decorations stand: only per-pass facts like the caret line move. */
function updateUnchangedRow(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
  updatePass: RowUpdatePass,
  freshness: Exclude<RowFreshness, 'stale'>,
): void {
  if (freshness === 'shifted') {
    rowShiftCount += 1
    shiftRowOffsets(row, view.rows.model.projection.getRow(item.index))
  }
  const state = mountedRowUpdateState(view, row, updatePass)
  updateCursorLineContentClass(view, row, state.cursorLine)
  updateGutterRowElement(view, row, item, state)
  if (view.disposed) return
  updateMountedRowPaintFacts(row, state)
}

function rowContentChanged(row: MountedVirtualizedTextRow, state: RowUpdateState): boolean {
  return (
    row.index !== state.index ||
    row.bufferRow !== state.bufferRow ||
    row.source !== state.source ||
    row.injectedTextRowId !== state.injectedTextRowId ||
    row.kind !== state.kind ||
    row.text !== state.text ||
    !sameInlineRow(row.inlineMapping?.line, state.inlineMapping?.line) ||
    row.inlineMapping?.displayStartColumn !== state.inlineMapping?.displayStartColumn
  )
}

function updateRowElement(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
  state: RowUpdateState,
  snapshot: FixedRowVirtualizerSnapshot,
): void {
  updateRowFrame(view, row, item)
  applyRowDecoration(view, row, item.index)
  updateCursorLineContentClass(view, row, state.cursorLine)
  updateRowInlineKindClasses(row, state.kind === 'text' ? state.inlineMapping : null)
  updateGutterRowElement(view, row, item, state)
  if (view.disposed) return
  updateRowTextChunks(view, row, state, state.startOffset, state.inlineMapping, snapshot)
  if (view.disposed) return
  updateRowFoldPresentation(row, state.foldMarker)
}

export function updateMountedRowsAfterSameLineEdit(
  view: VirtualizedTextViewInternal,
  items: readonly FixedRowVirtualItem[],
  patch: SameLineEditPatch,
  snapshot: FixedRowVirtualizerSnapshot,
): boolean {
  const updatePass = createRowUpdatePass(view, items)
  let editedRowPatchedInPlace = false
  for (const item of items) {
    const row = view.rows.rowElements.get(item.index)
    if (!row) continue
    const freshness =
      item.index === patch.rowIndex ? 'stale' : rowFreshness(view, row, item, snapshot, updatePass)
    if (freshness !== 'stale') {
      updateUnchangedRow(view, row, item, updatePass, freshness)
      if (view.disposed) return editedRowPatchedInPlace
      continue
    }
    if (updateRowAfterSameLineEdit(view, row, item, patch, snapshot, updatePass)) {
      editedRowPatchedInPlace = true
    }
  }

  return editedRowPatchedInPlace
}

export function updateMountedFoldMarkers(view: VirtualizedTextViewInternal): void {
  const pass = createRowUpdatePass(view, view.rows.rowElements.values())
  for (const row of view.rows.rowElements.values()) {
    const state = mountedRowUpdateState(view, row, pass)
    const marker = state.foldMarker
    // A marker keeps its key while its extent moves, and gutter contributions read the extent.
    if (sameFoldMarker(row.foldMarker, marker)) continue
    updateRowFoldPresentation(row, marker)
    updateGutterContributionCells(view, row, state)
    updateMountedRowPaintFacts(row, state)
    Object.assign(row, {
      foldMarkerKey: marker?.key ?? '',
      foldCollapsed: marker?.collapsed ?? false,
    })
  }
}

function sameFoldMarker(
  left: VirtualizedFoldMarker | null,
  right: VirtualizedFoldMarker | null,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return (
    left.key === right.key &&
    left.collapsed === right.collapsed &&
    left.startRow === right.startRow &&
    left.endRow === right.endRow &&
    left.startOffset === right.startOffset &&
    left.endOffset === right.endOffset
  )
}

function updateRowAfterSameLineEdit(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
  patch: SameLineEditPatch,
  snapshot: FixedRowVirtualizerSnapshot,
  updatePass: RowUpdatePass,
): boolean {
  rowRebuildCount += 1
  const state = rowUpdateState(view, item.index, updatePass)

  const replacing = rowContentChanged(row, state)
  if (replacing) invalidateRowPresentations(row.element)
  try {
    const editedRowPatchedInPlace = updateRowElementForSameLineEdit(
      view,
      row,
      item,
      state,
      patch,
      snapshot,
    )
    if (view.disposed) return false
    updateMountedRowPaintFacts(row, state)
    updateMutableRow(row, {
      bufferRow: state.bufferRow,
      endOffset: state.endOffset,
      injectedTextRowId: state.injectedTextRowId,
      kind: state.kind,
      metadata: state.metadata,
      foldCollapsed: state.foldMarker?.collapsed ?? false,
      foldMarkerKey: state.foldMarker?.key ?? '',
      height: item.size,
      index: item.index,
      source: state.source,
      startOffset: state.startOffset,
      text: state.text,
      measurements: state.measurements,
      inlineMapping: state.inlineMapping,
      textRevision: view.rows.textRevision,
      top: item.start,
      chunkKey: rowChunkKey(view, state, snapshot, state.inlineMapping),
    })
    return editedRowPatchedInPlace
  } finally {
    if (replacing && !view.disposed) completeRowPresentation(row.element)
  }
}

function updateRowElementForSameLineEdit(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
  state: RowUpdateState,
  patch: SameLineEditPatch,
  snapshot: FixedRowVirtualizerSnapshot,
): boolean {
  updateRowFrame(view, row, item)
  applyRowDecoration(view, row, item.index)
  updateGutterRowElement(view, row, item, state)
  if (view.disposed) return false
  const editedRowPatchedInPlace = updateRowTextForSameLineEdit(
    view,
    row,
    item,
    state,
    patch,
    state.startOffset,
    state.inlineMapping,
    snapshot,
  )
  if (view.disposed) return false
  updateRowFoldPresentation(row, state.foldMarker)
  return editedRowPatchedInPlace
}

function updateRowFoldPresentation(
  row: MountedVirtualizedTextRow,
  marker: VirtualizedFoldMarker | null,
): void {
  updateFoldPlaceholder(row, marker)
}

function updateFoldPlaceholder(
  row: MountedVirtualizedTextRow,
  marker: VirtualizedFoldMarker | null,
): void {
  const show = marker?.collapsed === true
  if (!show) {
    hideFoldPlaceholder(row.foldPlaceholderElement)
    return
  }

  showFoldPlaceholder(row.foldPlaceholderElement, marker.key)
  if (row.foldPlaceholderElement.isConnected) return
  row.element.appendChild(row.foldPlaceholderElement)
}

export function cursorLineBufferRow(view: ReadonlyVirtualizedView): number | null {
  if (!hasCollapsedSelection(view)) return null

  return bufferRowForOffset(view, view.selection.selectionHead!)
}

function hasCollapsedSelection(view: ReadonlyVirtualizedView): boolean {
  if (view.selection.selectionHead === null) return false
  if (view.selection.selectionStart === null || view.selection.selectionEnd === null) return false

  return view.selection.selectionStart === view.selection.selectionEnd
}

export function refreshCursorLineRows(
  view: RowsDomainView,
  previousBufferRow: number | null,
): void {
  const nextBufferRow = cursorLineBufferRow(view)
  if (previousBufferRow === nextBufferRow) return

  const rows = Array.from(view.rows.rowElements.values()).filter(
    (row) => row.bufferRow === previousBufferRow || row.bufferRow === nextBufferRow,
  )
  const updatePass = createRowUpdatePass(view, rows)
  for (const row of rows) {
    const state = mountedRowUpdateState(view, row, updatePass)
    updateCursorLineContentClass(view, row, state.cursorLine)
    updateMountedGutterFacts(view, row, state)
    if (view.viewport.gutterContributions.length === 0) continue
    updateGutterContributionCells(view, row, state)
  }
}

function updateCursorLineContentClass(
  view: RowsDomainView,
  row: MountedVirtualizedTextRow,
  active: boolean,
): void {
  const enabled = view.rows.cursorLineHighlight.rowBackground && active
  if (row.cursorLineContentActive === enabled) return

  setCursorLineContentActive(row, enabled)
  row.element.classList.toggle(CURSOR_LINE_ROW_CLASS, enabled)
}

function isPrimaryTextRow(view: ReadonlyVirtualizedView, row: number): boolean {
  const displayRow = view.rows.model.projection.getRow(row)
  if (!isDocumentTextDisplayRow(displayRow)) return false
  return displayRow.sourceStartColumn === 0
}

/**
 * How much of a mounted row an update has to redo. `current`: nothing it renders changed.
 * `shifted`: the same text and paint, but an edit earlier in the document moved its source offsets,
 * so only the offsets its chunks map to move. `stale`: rebuild it from the projection.
 *
 * Every input the row renders is compared here, so the view's text revision is not: an edit leaves
 * the rows it did not reach mounted as they are, instead of putting every row back through the
 * rebuild path on each key.
 */
type RowFreshness = 'current' | 'shifted' | 'stale'

function rowFreshness(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
  snapshot: FixedRowVirtualizerSnapshot,
  updatePass: RowUpdatePass,
): RowFreshness {
  // A pooled or provisional slot has never been built from the projection.
  if (row.textRevision < 0) return 'stale'
  if (row.index !== item.index) return 'stale'
  if (row.top !== item.start) return 'stale'
  if (row.height !== item.size) return 'stale'

  const bufferRow = bufferRowForVirtualRow(view, item.index)
  if (row.bufferRow !== bufferRow) return 'stale'

  const displayRow = view.rows.model.projection.getRow(item.index)
  if (row.source !== displayRowSource(displayRow)) return 'stale'
  if (row.injectedTextRowId !== injectedTextRowId(displayRow)) return 'stale'
  if (row.metadata !== displayRowMetadata(displayRow)) return 'stale'
  const offsets = rowOffsetFreshness(row, displayRow)
  if (offsets === 'stale') return 'stale'
  // A wrap segment draws facts read from its whole logical line — trailing whitespace, mixed-script
  // warnings — which an edit to another segment changes without touching this one's text. The edit
  // may sit in a segment that is not even mounted, so any edit since the row was written rebuilds it.
  if (row.textRevision !== view.rows.textRevision && isWrapSegment(view, item.index, displayRow))
    return 'stale'

  const text = lineText(view, item.index)
  if (row.text !== text) return 'stale'
  // Display text alone does not say what is behind it: a run that changed only how it paints — the
  // box it asks for, the node it renders — leaves every column of the row exactly where it was.
  const nextInlineRow = inlineRowForDisplayRow(displayRow)
  const nextDisplayStartColumn =
    isDocumentTextDisplayRow(displayRow) && displayRow.inlineRow
      ? displayRow.displayStartColumn
      : undefined
  if (
    !sameInlineRow(row.inlineMapping?.line, nextInlineRow) ||
    row.inlineMapping?.displayStartColumn !== nextDisplayStartColumn
  )
    return 'stale'
  if (
    row.chunkKey !==
    rowChunkKey(view, lineContent(view, item.index), snapshot, row.inlineMapping ?? null)
  )
    return 'stale'
  if (row.rowDecorationKey !== rowDecorationKey(view, item.index)) return 'stale'

  const primaryText = isDocumentTextDisplayRow(displayRow) && displayRow.sourceStartColumn === 0
  const foldMarker = primaryText ? updatePass.foldMarkers.get(bufferRow) : undefined
  if (row.foldMarkerKey !== (foldMarker?.key ?? '')) return 'stale'
  if (row.foldCollapsed !== (foldMarker?.collapsed ?? false)) return 'stale'
  return offsets
}

/** Whether this display row is one of several a wrapped logical line spans. */
function isWrapSegment(
  view: VirtualizedTextViewInternal,
  index: number,
  displayRow: DisplayRow | undefined,
): boolean {
  if (!isDocumentTextDisplayRow(displayRow)) return false
  if (displayRow.wrapSegment > 0) return true
  const next = view.rows.model.projection.getRowMetrics(index + 1)
  return next?.source === 'document' && next.bufferRow === displayRow.bufferRow
}

function rowOffsetFreshness(
  row: MountedVirtualizedTextRow,
  displayRow: DisplayRow | undefined,
): RowFreshness {
  if (!displayRow) return 'stale'
  if (row.startOffset === displayRow.startOffset && row.endOffset === displayRow.endOffset)
    return 'current'
  // Rewrapping can move identical text to different source columns, which changes the span.
  if (row.endOffset - row.startOffset !== displayRow.endOffset - displayRow.startOffset)
    return 'stale'
  // Inline runs and widgets are placed from the inline map, which an edit rebuilds; only plain text
  // chunks are pure local spans that a uniform shift moves intact.
  if (row.inlineMapping || row.textRenderMode === 'widget') return 'stale'
  return 'shifted'
}

/** Moves a `shifted` row's chunks to its new source offsets; its DOM text is already right. */
function shiftRowOffsets(row: MountedVirtualizedTextRow, displayRow: DisplayRow | undefined): void {
  if (!displayRow) return
  syncRowChunkOffsets(row, displayRow.startOffset, null)
  const mutable = row as { startOffset: number; endOffset: number }
  mutable.startOffset = displayRow.startOffset
  mutable.endOffset = displayRow.endOffset
}

let rowRebuildCount = 0

let rowShiftCount = 0

/** Rows rebuilt from the projection and rows only shifted, since the last reset. Test probe. */
export function getRowUpdateCounts(): { readonly rebuilt: number; readonly shifted: number } {
  return { rebuilt: rowRebuildCount, shifted: rowShiftCount }
}

export function resetRowUpdateCounts(): void {
  rowRebuildCount = 0
  rowShiftCount = 0
}

function applyRowDecoration(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  virtualRow: number,
): void {
  const decoration = rowDecorationForVirtualRow(view, virtualRow)
  ;(
    row as { rowDecorationSnapshotStyle: 'colors' | 'typography' | null }
  ).rowDecorationSnapshotStyle = resolvedRowDecorationSnapshotStyle(decoration)
  ;(row as { rowDecorationAffectsMetrics: boolean }).rowDecorationAffectsMetrics =
    decoration?.affectsMetrics === true
  if (!decoration) {
    clearRowDecoration(row)
    return
  }

  setRowDecorationClass(row, decoration.className ?? '')
  setRowDecorationGutterClass(row, decoration.gutterClassName ?? '')
  setRowDecorationKey(row, rowDecorationKeyForDecoration(decoration))
}

function resolvedRowDecorationSnapshotStyle(
  decoration: VirtualizedTextRowDecoration | undefined,
): 'colors' | 'typography' | null {
  if (decoration?.snapshotStyle === 'colors') return decoration.affectsMetrics ? null : 'colors'
  if (decoration?.snapshotStyle === 'typography') return 'typography'
  return null
}

function rowDecorationKey(view: VirtualizedTextViewInternal, virtualRow: number): string {
  return rowDecorationKeyForDecoration(rowDecorationForVirtualRow(view, virtualRow))
}

function rowDecorationForVirtualRow(
  view: VirtualizedTextViewInternal,
  virtualRow: number,
): VirtualizedTextRowDecoration | undefined {
  const displayRow = view.rows.model.projection.getRow(virtualRow)
  if (isInjectedTextDisplayRow(displayRow)) return injectedRowDecoration(displayRow)

  const bufferRow = bufferRowForVirtualRow(view, virtualRow)
  if (bufferRow === null) return undefined
  return view.rows.rowDecorations.get(bufferRow)
}

function injectedRowDecoration(
  row: DisplayInjectedTextRow,
): VirtualizedTextRowDecoration | undefined {
  if (!row.className && !row.gutterClassName) return undefined

  return {
    className: row.className,
    gutterClassName: row.gutterClassName,
  }
}

function rowDecorationKeyForDecoration(
  decoration: VirtualizedTextRowDecoration | undefined,
): string {
  if (!decoration) return ''

  return `${decoration.className ?? ''}|${decoration.gutterClassName ?? ''}|${decoration.snapshotStyle ?? ''}|${decoration.affectsMetrics ? 'metrics' : ''}`
}

function clearRowDecoration(row: MountedVirtualizedTextRow): void {
  if (row.rowDecorationKey === '') return

  setRowDecorationClass(row, '')
  setRowDecorationGutterClass(row, '')
  setRowDecorationKey(row, '')
}

function setRowDecorationClass(row: MountedVirtualizedTextRow, className: string): void {
  if (row.rowDecorationClassName === className) return

  removeClassNames(row.element, row.rowDecorationClassName)
  addClassNames(row.element, className)
  setRowDecorationClassName(row, className)
}

function setRowDecorationGutterClass(row: MountedVirtualizedTextRow, className: string): void {
  if (row.rowDecorationGutterClassName === className) return

  removeClassNames(row.gutterElement, row.rowDecorationGutterClassName)
  addClassNames(row.gutterElement, className)
  setRowDecorationGutterClassName(row, className)
}

function updateMountedRowPaintFacts(row: MountedVirtualizedTextRow, state: RowUpdateState): void {
  const unsupportedClass =
    row.inlineKindsClassName.length > 0 ||
    (row.rowDecorationSnapshotStyle !== 'colors' &&
      (row.rowDecorationClassName.length > 0 || row.rowDecorationGutterClassName.length > 0))
  const unsupportedWidget = row.textRenderMode === 'widget' && !row.coreBidiRefusal
  const mutable = row as {
    primaryText: boolean
    foldMarker: VirtualizedFoldMarker | null
    mountedPaintSupport: MountedVirtualizedTextRow['mountedPaintSupport']
  }
  mutable.primaryText = state.primaryText
  mutable.foldMarker = state.foldMarker
  mutable.mountedPaintSupport =
    unsupportedClass || unsupportedWidget ? 'unreplayable-plugin-css' : 'replayable'
}

function setCursorLineContentActive(
  row: MountedVirtualizedTextRow,
  cursorLineContentActive: boolean,
): void {
  const mutable = row as { cursorLineContentActive: boolean }
  mutable.cursorLineContentActive = cursorLineContentActive
}

function setRowDecorationClassName(
  row: MountedVirtualizedTextRow,
  rowDecorationClassName: string,
): void {
  const mutable = row as { rowDecorationClassName: string }
  mutable.rowDecorationClassName = rowDecorationClassName
}

function setRowDecorationGutterClassName(
  row: MountedVirtualizedTextRow,
  rowDecorationGutterClassName: string,
): void {
  const mutable = row as { rowDecorationGutterClassName: string }
  mutable.rowDecorationGutterClassName = rowDecorationGutterClassName
}

function setRowDecorationKey(row: MountedVirtualizedTextRow, rowDecorationKey: string): void {
  const mutable = row as { rowDecorationKey: string }
  mutable.rowDecorationKey = rowDecorationKey
}

/** Class names may only be built from kinds that are safe as CSS class fragments. */
const CLASS_SAFE_REPLACEMENT_KIND = /^[a-z0-9-]+$/

/**
 * Mirrors the row's inline replacement kinds onto its element as `editor-inline-<kind>` classes, so
 * a replacement provider's stylesheet can restyle whole rows — a markdown heading row turning bold
 * and larger — without the editor knowing any provider's vocabulary. Reveal drops the row's
 * replacements, which drops the classes with them, so a revealed heading renders as plain source.
 */
function updateRowInlineKindClasses(
  row: MountedVirtualizedTextRow,
  mapping: RowInlineMapping | null,
): void {
  const nextClassName = inlineKindClassNames(mapping)
  if (nextClassName === row.inlineKindsClassName) return

  removeClassNames(row.element, row.inlineKindsClassName)
  addClassNames(row.element, nextClassName)
  const mutable = row as { inlineKindsClassName: string }
  mutable.inlineKindsClassName = nextClassName
}

function inlineKindClassNames(mapping: RowInlineMapping | null): string {
  if (!mapping) return ''

  const names = new Set<string>()
  for (const segment of mapping.line.segments) {
    if (segment.kind !== 'replacement') continue
    const replacementKind = segment.replacementKind
    if (!replacementKind || !CLASS_SAFE_REPLACEMENT_KIND.test(replacementKind)) continue
    names.add(`editor-inline-${replacementKind}`)
  }

  return [...names].join(' ')
}

function addClassNames(element: HTMLElement, className: string): void {
  const names = splitClassNames(className)
  if (names.length === 0) return

  element.classList.add(...names)
}

function removeClassNames(element: HTMLElement, className: string): void {
  const names = splitClassNames(className)
  if (names.length === 0) return

  element.classList.remove(...names)
}

function splitClassNames(className: string): string[] {
  return className.split(/\s+/).filter(Boolean)
}

export function renderCaptureBatch(
  view: VirtualizedTextViewInternal,
  snapshot: FixedRowVirtualizerSnapshot,
  shouldContinue?: () => boolean,
): readonly MountedVirtualizedTextRow[] {
  const items = snapshot.virtualItems
  reconcileRows(
    view,
    items,
    snapshot,
    createRowUpdatePass(view, items),
    (row) => {
      view.overlays.rowTokenSignatures.delete(row.tokenHighlightSlotId)
    },
    shouldContinue,
  )
  if (view.disposed || (shouldContinue && !shouldContinue())) return []
  renderHiddenCharacters(view)
  return getMountedRows(view)
}
