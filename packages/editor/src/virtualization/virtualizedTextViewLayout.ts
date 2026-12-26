import type { EditorSizing } from './viewport/editorHeight'
import {
  type TextContent,
  type TextSnapshot,
  type SelectionAffinity,
  type TextEdit,
  bufferColumnToVisualColumn,
  visualColumnToBufferColumn,
} from '@singapore-editor/core'
import { type MeasuredText, getPieceTreeSnapshot } from '@singapore-editor/core/internals'
import type { TextEditBatch } from '../syntax/textEditBatch'
import type { FoldMap } from '../foldMap'
import { isDocumentTextDisplayRow, type InjectedTextRow } from '../text/displayTransforms'

import {
  inlineCandidateRows,
  inlineReplacementsForBufferRow,
  inlineMapFromRanges,
} from '../text/inlineMap'

import type { DisplayProjectionTransition, WrapAdvance } from './projection/displayProjectionTypes'
import {
  glyphAdvancesFor,
  PROPORTIONAL_WRAP_MARGIN_PX,
  type GlyphAdvances,
} from './projection/glyphAdvances'
import type { InlineBoxMetrics, InlineBoxMetricsResolver } from './projection/inlineLayout'
import { observeBrowserTextMetricsInvalidation } from './browserMetrics'
import { clamp } from '../style-utils'
import {
  foldMapMatchesText,
  foldMarkersEqual,
  indexFoldMarkersByKey,
  indexFoldMarkersByStartRow,
  normalizeFoldMarkers,
  normalizeRowHeight,
} from './virtualizedTextViewHelpers'
import type { FixedRowVirtualizerSnapshot } from './viewport/fixedRowVirtualizer'
import type {
  MultiLineEditPatch,
  SameLineEditPatch,
  VirtualizedFoldMarker,
} from './virtualizedTextViewTypes'
import type {
  ReadonlyVirtualizedView,
  StyledRowFace,
  ViewportDomainView,
  VirtualizedTextViewInternal,
} from './virtualizedTextViewInternals'
import {
  localIndexForOffset,
  offsetForLocalIndex,
  rowInlineMappingForDisplayRow,
} from './virtualizedTextViewInlineMapping'
import { EditorHeight } from './viewport/editorHeight'
import { VirtualizedTextViewScrollMode } from './virtualizedTextViewTypes'

export type FoldStateUpdate = {
  readonly foldMapChanged: boolean
  readonly foldMarkersChanged: boolean
  readonly changed: boolean
}

export function setTextLayoutState(
  view: VirtualizedTextViewInternal,
  textSnapshot: TextSnapshot,
  preparedLineStarts?: readonly number[],
): { readonly lineCountChanged: boolean } {
  if (preparedLineStarts) assertPreparedLineStarts(textSnapshot.length, preparedLineStarts)
  return setTextSnapshotLayoutState(view, textSnapshot)
}

function assertPreparedLineStarts(snapshotLength: number, lineStarts: readonly number[]): void {
  const environment = (import.meta as ImportMeta & { readonly env?: { readonly DEV?: boolean } })
    .env
  if (!environment?.DEV) return

  if (preparedLineStartsAreValid(snapshotLength, lineStarts)) return

  throw new RangeError('Prepared line starts do not match the attached document')
}

function preparedLineStartsAreValid(
  snapshotLength: number,
  lineStarts: readonly number[],
): boolean {
  if (lineStarts[0] !== 0) return false

  let previous = -1
  for (const lineStart of lineStarts) {
    if (!Number.isSafeInteger(lineStart)) return false
    if (lineStart <= previous) return false
    previous = lineStart
  }
  return previous <= snapshotLength
}

function setTextSnapshotLayoutState(
  view: VirtualizedTextViewInternal,
  textSnapshot: TextSnapshot,
): { readonly lineCountChanged: boolean } {
  const previousLineCount = view.rows.model.lineCount
  const inlineSnapshot = getPieceTreeSnapshot(textSnapshot)
  view.rows.model.textSnapshot = textSnapshot
  view.rows.model.textLength = textSnapshot.length
  view.rows.textRevision += 1
  view.rows.model.lineCount = textSnapshot.lineCount
  view.rows.model.foldMap = foldMapMatchesText(view.rows.model.foldMap, textSnapshot.length)
    ? view.rows.model.foldMap
    : null
  if (view.selection.inlineMapBase?.snapshot !== inlineSnapshot) view.selection.inlineMapBase = null
  if (view.rows.model.inlineMap?.snapshot !== inlineSnapshot) view.rows.model.inlineMap = null
  return { lineCountChanged: previousLineCount !== textSnapshot.lineCount }
}

export function applyTextLayoutTransition(
  view: VirtualizedTextViewInternal,
  transition: DisplayProjectionTransition | TextEditBatch,
): void {
  const { after: textSnapshot } = transition
  const base = view.selection.inlineMapBase
  const renderedInlineMap = view.rows.model.inlineMap
  view.rows.model.projection.update(transition)
  view.rows.model.textSnapshot = textSnapshot
  view.rows.model.textLength = textSnapshot.length
  view.rows.model.lineCount = textSnapshot.lineCount
  view.rows.model.visibleLineCount = view.rows.model.projection.rowCount
  view.rows.model.foldMap = view.rows.model.projection.config.foldMap
  view.rows.model.inlineMap = view.rows.model.projection.config.inlineMap
  const snapshot = getPieceTreeSnapshot(textSnapshot)
  if (base === renderedInlineMap) view.selection.inlineMapBase = view.rows.model.inlineMap
  if (base !== renderedInlineMap && base) {
    view.selection.inlineMapBase = snapshot
      ? inlineMapFromRanges(snapshot, base.candidates, base.snapshot)
      : null
  }
  view.rows.model.injectedTextRows = view.rows.model.projection.config.injectedTextRows
  view.rows.textRevision += 1
  view.rows.displayProjectionRevision += 1
}

export function setFoldStateLayout(
  view: VirtualizedTextViewInternal,
  markers: readonly VirtualizedFoldMarker[],
  foldMap: FoldMap | null,
): FoldStateUpdate {
  const nextFoldMap = foldMapMatchesText(foldMap, view.rows.model.textLength) ? foldMap : null
  const foldMapChanged = view.rows.model.foldMap !== nextFoldMap
  if (
    !foldMapChanged &&
    view.rows.foldMarkerSource === null &&
    markers.length === 0 &&
    view.rows.foldMarkerByStartRow.size === 0
  ) {
    return { foldMapChanged: false, foldMarkersChanged: false, changed: false }
  }

  const nextFoldMarkers = normalizeFoldMarkers(markers, view.rows.model.textLength)
  const foldMarkersChanged =
    view.rows.foldMarkerSource !== null || !foldMarkersEqual(view.rows.foldMarkers, nextFoldMarkers)
  if (!foldMapChanged && !foldMarkersChanged) {
    return { foldMapChanged: false, foldMarkersChanged: false, changed: false }
  }

  if (foldMarkersChanged) {
    view.rows.foldMarkerSource = null
    view.rows.foldMarkers = nextFoldMarkers
    view.rows.foldMarkerByStartRow = indexFoldMarkersByStartRow(nextFoldMarkers)
    view.rows.foldMarkerByKey = indexFoldMarkersByKey(nextFoldMarkers)
  }

  view.rows.model.foldMap = nextFoldMap
  return { foldMapChanged, foldMarkersChanged, changed: true }
}

export function resetContentWidthScan(view: VirtualizedTextViewInternal): void {
  view.viewport.contentWidth = 0
  view.viewport.maxVisualColumnsSeen = 0
  view.viewport.lastWidthScanStart = 0
  view.viewport.lastWidthScanEnd = -1
}

export function refreshDisplayProjection(
  view: VirtualizedTextViewInternal,
  viewportColumns: number | null,
  viewportWidth = view.viewport.virtualizer.getSnapshot().viewportWidth,
  inlineRows?: ReadonlySet<number>,
): void {
  const wrapAdvance = proportionalWrapAdvance(view, viewportWidth)
  if (
    inlineRows &&
    wrapAdvance === view.viewport.wrapAdvance &&
    (!view.viewport.wrapEnabled || viewportColumns === view.rows.model.wrapColumn)
  ) {
    const rowWrapAdvances = view.rows.model.projection.config.rowWrapAdvances as
      | Map<number, WrapAdvance>
      | undefined
    if (rowWrapAdvances)
      updateStyledRowWrapAdvances(view, viewportWidth, inlineRows, rowWrapAdvances)
    view.rows.model.projection.reconfigureInlineRows(
      { inlineMap: view.rows.model.inlineMap, rowWrapAdvances },
      inlineRows,
    )
    view.rows.model.visibleLineCount = view.rows.model.projection.rowCount
    view.rows.displayProjectionRevision += 1
    return
  }
  view.viewport.wrapAdvance = wrapAdvance
  view.rows.model.projection.reconfigure({
    textSnapshot: view.rows.model.textSnapshot,
    foldMap: view.rows.model.foldMap,
    inlineMap: view.rows.model.inlineMap,
    injectedTextRows: view.rows.model.injectedTextRows,
    wrapColumn: view.viewport.wrapEnabled ? viewportColumns : null,
    wrapBreak: view.viewport.wrapBreak,
    wrapAdvance: view.viewport.wrapAdvance,
    rowWrapAdvances: styledRowWrapAdvances(view, viewportWidth),
    tabSize: view.viewport.tabSize,
  })
  view.rows.model.wrapColumn = view.viewport.wrapEnabled ? viewportColumns : null
  view.rows.model.tabSize = view.viewport.tabSize
  view.rows.model.visibleLineCount = view.rows.model.projection.rowCount
  view.rows.displayProjectionRevision += 1
}

export function refreshDisplayProjectionForWrapWidth(
  view: VirtualizedTextViewInternal,
  viewportColumns: number,
  viewportWidth: number,
): boolean {
  if (!view.viewport.wrapEnabled) return false
  const advance = proportionalWrapAdvance(view, viewportWidth)
  if (viewportColumns === view.rows.model.wrapColumn && advance === view.viewport.wrapAdvance)
    return false

  refreshDisplayProjection(view, viewportColumns, viewportWidth)
  return true
}

/**
 * Wrap by measured advances once the face is not monospace, where columns place breaks a glyph or
 * more from the edge. The same object comes back while width and face hold, so the projection can
 * tell a real change by identity.
 */
function proportionalWrapAdvance(
  view: VirtualizedTextViewInternal,
  viewportWidth: number,
): WrapAdvance | null {
  if (!view.viewport.wrapEnabled || viewportWidth <= 0) return null
  const glyphs = view.viewport.glyphs ?? glyphAdvancesFor(view.scrollElement)
  if (!glyphs) return null
  const width = Math.max(
    1,
    viewportWidth -
      view.viewport.currentGutterWidth -
      view.viewport.metrics.characterWidth -
      PROPORTIONAL_WRAP_MARGIN_PX,
  )
  const current = view.viewport.wrapAdvance
  if (current && current.width === width && current.glyphs === glyphs) return current

  return {
    width,
    glyphs,
    advance: (codePoint) => glyphs.advance(codePoint),
    measure: view.viewport.monospace ? undefined : glyphs.measure,
    minimumTabAdvance: view.viewport.monospace ? undefined : glyphs.minimumTabAdvance,
  }
}

/** Keep one observed face per presentation class, including rows outside the mounted viewport. */
function styledRowWrapAdvances(
  view: VirtualizedTextViewInternal,
  viewportWidth: number,
): ReadonlyMap<number, WrapAdvance> | undefined {
  const base = view.viewport.wrapAdvance
  if (!base) {
    if (!view.rows.model.inlineMap) releaseStyledRowFaces(view, new Set())
    return undefined
  }
  const { inlineMap } = view.rows.model
  const rows = new Set(
    Array.from(inlineMap ? inlineCandidateRows(inlineMap) : []).concat(
      Array.from(view.rows.rowDecorations.keys()),
    ),
  )
  if (!rows.size) {
    releaseStyledRowFaces(view, new Set())
    return undefined
  }
  const advances = new Map<number, WrapAdvance>()
  const retained = updateStyledRowWrapAdvances(view, viewportWidth, rows, advances)
  releaseStyledRowFaces(view, retained)
  return advances
}

function updateStyledRowWrapAdvances(
  view: VirtualizedTextViewInternal,
  viewportWidth: number,
  rows: ReadonlySet<number>,
  advances: Map<number, WrapAdvance>,
): ReadonlySet<string> {
  const byClass = new Map<string, WrapAdvance | null>()
  const { inlineMap } = view.rows.model
  for (const row of rows) {
    const replacements = inlineMap ? inlineReplacementsForBufferRow(inlineMap, row) : []
    const classes = inlineRowMetricClasses(view, row)
    const boxes = replacements.some((run) => Boolean(run.className) || Boolean(run.render))
    const key = `${classes}:${boxes}`
    if (!byClass.has(key))
      byClass.set(key, styledRowWrapAdvance(view, classes, viewportWidth, boxes))
    const advance = byClass.get(key)
    if (advance) advances.set(row, advance)
    else advances.delete(row)
  }
  return new Set(Array.from(byClass.keys(), (key) => key.slice(0, key.lastIndexOf(':'))))
}

export function inlineRowMetricClasses(view: ReadonlyVirtualizedView, row: number): string {
  const map = view.rows.model.inlineMap
  const replacements = map ? inlineReplacementsForBufferRow(map, row) : []
  const kinds = new Set(
    replacements
      .map((run) => run.kind)
      .filter((kind): kind is string => Boolean(kind && /^[a-z0-9-]+$/.test(kind))),
  )
  return Array.from(kinds, (kind) => `editor-inline-${kind}`)
    .concat(view.rows.rowDecorations.get(row)?.className ?? '')
    .join(' ')
    .trim()
}

function styledRowWrapAdvance(
  view: VirtualizedTextViewInternal,
  classes: string,
  viewportWidth: number,
  boxes: boolean,
): WrapAdvance | null {
  const base = view.viewport.wrapAdvance
  if (!base || (!classes && !boxes)) return null
  const face = styledRowFace(view, classes)
  const glyphs = classes ? (glyphAdvancesFor(face.element) ?? base.glyphs) : base.glyphs
  if (!glyphs || (glyphs === base.glyphs && !boxes)) return null
  const inlineBoxMetrics = boxes ? inlineBoxMetricsResolver(view, classes, glyphs) : undefined
  if (glyphs === base.glyphs) return { ...base, inlineBoxMetrics }
  return {
    width: Math.max(
      1,
      viewportWidth -
        view.viewport.currentGutterWidth -
        glyphs.advance(48) -
        PROPORTIONAL_WRAP_MARGIN_PX,
    ),
    glyphs,
    advance: (codePoint) => glyphs.advance(codePoint),
    measure: glyphs.measure,
    minimumTabAdvance: glyphs.minimumTabAdvance,
    inlineBoxMetrics,
  }
}

export function inlineBoxMetricsResolver(
  view: ViewportDomainView,
  rowClasses: string,
  base: GlyphAdvances,
): InlineBoxMetricsResolver {
  const face = styledRowFace(view, rowClasses)
  const cached = face.inlineResolver
  if (cached?.base === base) return cached.resolve
  const resolve: InlineBoxMetricsResolver = (className, widget) =>
    inlineBoxMetrics(view, face, className, widget, base)
  face.inlineResolver = { base, resolve }
  return resolve
}

function inlineBoxMetrics(
  view: ViewportDomainView,
  face: StyledRowFace,
  className: string,
  widget: boolean,
  base: GlyphAdvances,
): InlineBoxMetrics {
  const classes = widget ? `editor-inline-widget ${className}` : className
  let box = face.inlineBoxes.get(classes)
  if (box?.metrics) return box.metrics
  if (!box) {
    const element = face.element.ownerDocument.createElement('span')
    element.className = classes
    face.element.append(element)
    const observer = observeBrowserTextMetricsInvalidation(element, () => {
      const current = face.inlineBoxes.get(classes)
      if (current) current.metrics = undefined
      face.inlineResolver = undefined
      view.viewport.onStyledFaceChange()
    })
    box = { element, observer, metrics: undefined }
    face.inlineBoxes.set(classes, box)
  }
  const { element } = box
  const style = element.ownerDocument.defaultView?.getComputedStyle(element)
  return (box.metrics = {
    glyphs: glyphAdvancesFor(element) ?? base,
    leftExtraPx: cssPixels(style?.paddingLeft) + cssPixels(style?.borderLeftWidth),
    rightExtraPx: cssPixels(style?.paddingRight) + cssPixels(style?.borderRightWidth),
  })
}

const cssPixels = (value: string | undefined): number => Number.parseFloat(value ?? '') || 0

export function styledRowFace(view: ViewportDomainView, classes: string): StyledRowFace {
  const existing = view.viewport.styledRowFaces.get(classes)
  if (existing) return existing
  const element = view.scrollElement.ownerDocument.createElement('div')
  element.style.cssText =
    'position:absolute;visibility:hidden;pointer-events:none;left:-10000px;right:auto;width:0'
  element.ariaHidden = 'true'
  element.className = `editor-virtualized-row ${classes}`
  view.spacer.append(element)
  const observer = observeBrowserTextMetricsInvalidation(element, () => {
    const current = view.viewport.styledRowFaces.get(classes)
    if (current) clearInlineFaceMetrics(current)
    view.viewport.onStyledFaceChange()
  })
  const face = { element, observer, inlineBoxes: new Map() }
  view.viewport.styledRowFaces.set(classes, face)
  return face
}

export function invalidateInlineBoxMetrics(view: VirtualizedTextViewInternal): void {
  for (const face of view.viewport.styledRowFaces.values()) clearInlineFaceMetrics(face)
}

function clearInlineFaceMetrics(face: StyledRowFace): void {
  face.inlineResolver = undefined
  for (const box of face.inlineBoxes.values()) box.metrics = undefined
}

export function releaseStyledRowFaces(
  view: VirtualizedTextViewInternal,
  retained: ReadonlySet<string>,
): void {
  for (const [classes, face] of view.viewport.styledRowFaces) {
    if (retained.has(classes)) continue
    face.observer.dispose()
    for (const box of face.inlineBoxes.values()) box.observer.dispose()
    face.element.remove()
    view.viewport.styledRowFaces.delete(classes)
  }
}

export function setWrapEnabledLayout(
  view: VirtualizedTextViewInternal,
  enabled: boolean,
  viewportColumns: number | null,
): boolean {
  if (view.viewport.wrapEnabled === enabled) return false

  view.viewport.wrapEnabled = enabled
  view.rows.model.wrapColumn = null
  refreshDisplayProjection(view, viewportColumns)
  return true
}

export function setInjectedTextRowsLayout(
  view: VirtualizedTextViewInternal,
  injectedTextRows: readonly InjectedTextRow[],
  viewportColumns: number | null,
): void {
  view.rows.model.injectedTextRows = injectedTextRows
  refreshDisplayProjection(view, viewportColumns)
}

function displayHeight(view: VirtualizedTextViewInternal, count: number): number {
  return count * getRowHeight(view) + Math.max(0, count - 1) * view.viewport.rowGap
}

export function sizedScrollMode(
  sizing: EditorSizing | null,
  height: number,
  unsized: VirtualizedTextViewScrollMode,
): VirtualizedTextViewScrollMode {
  if (!sizing) return unsized
  return sizing.height === EditorHeight.content && height <= (sizing.maxHeight ?? Infinity)
    ? 'content'
    : 'virtualized'
}

export function updateVirtualizerRows(view: VirtualizedTextViewInternal): void {
  const count = visibleLineCount(view)
  const height = displayHeight(view, count)
  const mode = sizedScrollMode(view.viewport.sizing, height, view.viewport.scrollMode)
  if (mode !== view.viewport.scrollMode) {
    view.viewport.scrollMode = mode
    view.scrollElement.dataset.editorScrollMode = mode
    view.rows.lastRenderedRowsKey = ''
  }
  const changed = view.viewport.virtualizer.updateOptions({
    count,
    rowGap: view.viewport.rowGap,
    rowHeight: getRowHeight(view),
    scrollMode: mode,
  })
  if (!changed && view.rows.lastRenderedRowsKey === '') view.viewport.virtualizer.refresh()
}

export function applySizingStyle(element: HTMLElement, sizing: EditorSizing | null): void {
  if (sizing) element.dataset.editorHeight = sizing.height
  if (sizing?.maxHeight === undefined) element.style.removeProperty('--editor-height')
  else element.style.setProperty('--editor-height', `${sizing.maxHeight}px`)
}

export function rowTop(view: VirtualizedTextViewInternal, row: number): number {
  return row * rowStride(view)
}

export function scrollableHeight(
  _view: VirtualizedTextViewInternal,
  snapshot: FixedRowVirtualizerSnapshot,
): number {
  return snapshot.scrollHeight
}

export function visualColumnForOffset(
  view: VirtualizedTextViewInternal,
  offset: number,
  affinity?: SelectionAffinity,
): number {
  const row = affinity ? rowForCaretPosition(view, offset, affinity) : rowForOffset(view, offset)
  return visualColumnForDisplayRowOffset(view, row, offset)
}

function visualColumnForDisplayRowOffset(
  view: VirtualizedTextViewInternal,
  row: number,
  offset: number,
): number {
  const displayRow = view.rows.model.projection.getRow(row)
  if (!isDocumentTextDisplayRow(displayRow)) return 0

  const localOffset = clamp(
    localIndexForOffset(
      rowInlineMappingForDisplayRow(displayRow),
      lineStartOffset(view, row),
      offset,
    ),
    0,
    displayRow.text.length,
  )
  return bufferColumnToVisualColumn(displayRow, localOffset, view.viewport.tabSize)
}

export function offsetForViewportColumn(
  view: VirtualizedTextViewInternal,
  row: number,
  visualColumn: number,
): number {
  const displayRow = view.rows.model.projection.getRow(row)
  if (!displayRow) return view.rows.model.textLength
  const startOffset = lineStartOffset(view, row)
  if (!isDocumentTextDisplayRow(displayRow)) return startOffset

  const bufferColumn = visualColumnToBufferColumn(
    displayRow,
    visualColumn,
    'nearest',
    view.viewport.tabSize,
  )
  return offsetForLocalIndex(
    rowInlineMappingForDisplayRow(displayRow),
    startOffset,
    clamp(bufferColumn, 0, displayRow.text.length),
  )
}

export function lineStartOffset(view: VirtualizedTextViewInternal, row: number): number {
  return view.rows.model.projection.getRowMetrics(row)?.startOffset ?? view.rows.model.textLength
}

export function lineEndOffset(view: VirtualizedTextViewInternal, row: number): number {
  return view.rows.model.projection.getRowMetrics(row)?.endOffset ?? view.rows.model.textLength
}

export function bufferLineStartOffset(view: VirtualizedTextViewInternal, row: number): number {
  if (row < 0) return view.rows.model.textLength
  return view.rows.model.textSnapshot.lineStart(row)
}

export function lineText(view: VirtualizedTextViewInternal, row: number): TextContent {
  return view.rows.model.projection.getRow(row)?.text ?? ''
}

const EMPTY_TEXT_CONTENT = { text: '' }
export function lineContent(view: VirtualizedTextViewInternal, row: number): MeasuredText {
  return view.rows.model.projection.getRow(row) ?? EMPTY_TEXT_CONTENT
}

function lineBreakCount(text: string): number {
  let count = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') count += 1
  }
  return count
}

export function sameLineEditPatch(
  view: VirtualizedTextViewInternal,
  edit: TextEdit,
): SameLineEditPatch | null {
  if (!view.rows.model.projection.supportsIncrementalRowPatch) return null
  if (edit.from < 0 || edit.to < edit.from || edit.to > view.rows.model.textLength) return null
  if (edit.text.includes('\n')) return null

  const rowIndex = bufferRowForOffset(view, edit.from)
  if (rowIndex !== bufferRowForOffset(view, edit.to)) return null
  return {
    rowIndex,
    localFrom: edit.from - lineStartOffset(view, rowIndex),
    deleteLength: edit.to - edit.from,
    text: edit.text,
  }
}

export function multiLineEditPatch(
  view: VirtualizedTextViewInternal,
  edit: TextEdit,
): MultiLineEditPatch | null {
  if (!view.rows.model.projection.supportsIncrementalRowPatch) return null
  const patch = sourceEditPatch(view, edit)
  if (!patch) return null
  if (patch.insertedLineBreaks === 0 && patch.startRow === patch.endRow) return null
  return patch
}

export function sourceEditPatch(
  view: VirtualizedTextViewInternal,
  edit: TextEdit,
): MultiLineEditPatch | null {
  if (edit.from < 0 || edit.to < edit.from || edit.to > view.rows.model.textLength) return null

  const startRow = bufferRowForOffset(view, edit.from)
  const endRow = bufferRowForOffset(view, edit.to)
  return {
    startRow,
    endRow,
    insertedLineBreaks: lineBreakCount(edit.text),
    delta: edit.text.length - (edit.to - edit.from),
  }
}

export function rowForOffset(view: ReadonlyVirtualizedView, offset: number): number {
  return view.rows.model.projection.rowForOffset(offset, 'before')
}

export function rowForCaretPosition(
  view: ReadonlyVirtualizedView,
  offset: number,
  affinity: SelectionAffinity,
): number {
  return view.rows.model.projection.rowForOffset(offset, affinity)
}

export function bufferRowForOffset(view: ReadonlyVirtualizedView, offset: number): number {
  return view.rows.model.textSnapshot.lineAt(offset)
}

export function rowForViewportY(view: VirtualizedTextViewInternal, y: number): number {
  return fixedRowForOffset(view, scrollOffsetForPoint(view) + y)
}

export function scrollOffsetForPoint(view: VirtualizedTextViewInternal): number {
  if (view.viewport.scrollMode !== VirtualizedTextViewScrollMode.content)
    return view.viewport.virtualizer.logicalScrollTop
  const snapshot = view.viewport.virtualizer.getViewportSnapshot()
  return snapshot.scrollTop - snapshot.nativeScrollTop
}

export function visibleLineCount(view: VirtualizedTextViewInternal): number {
  return Math.max(1, view.rows.model.visibleLineCount)
}

export function bufferRowForVirtualRow(
  view: VirtualizedTextViewInternal,
  row: number,
): number | null {
  return view.rows.model.projection.bufferRowForRow(row)
}

export function virtualRowForBufferRow(view: VirtualizedTextViewInternal, row: number): number {
  return view.rows.model.projection.rowForBufferRow(row)
}

export function getRowHeight(view: VirtualizedTextViewInternal): number {
  return normalizeRowHeight(view.viewport.metrics.rowHeight)
}

function rowStride(view: VirtualizedTextViewInternal): number {
  return getRowHeight(view) + view.viewport.rowGap
}

function fixedRowForOffset(view: VirtualizedTextViewInternal, offset: number): number {
  const rowHeight = getRowHeight(view)
  const stride = rowHeight + view.viewport.rowGap
  const row = clamp(Math.floor(offset / stride), 0, visibleLineCount(view) - 1)
  const rowBottom = row * stride + rowHeight
  if (offset < rowBottom) return row

  return Math.min(row + 1, visibleLineCount(view) - 1)
}
