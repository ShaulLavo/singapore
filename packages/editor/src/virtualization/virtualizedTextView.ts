import '../style.css'
import { scheduleFrame, type ScheduledFrame } from '../runtime/scheduleFrame'
import type { EditorSizing } from './viewport/editorHeight'
import {
  DOCUMENT_START_SCROLL_POSITION,
  type EditorScrollIntent,
  type EditorScrollPosition,
} from '../scroll'
import { isTextareaElement } from '../dom'
import {
  acquireRowPresentation,
  invalidateRowPresentations,
  type EditorRowPresentation,
} from '../rowPresentation'
import type { EditorPointHit, EditorMarkerHit } from '../pointQueries'
import type { FoldMarkerSource } from './foldMarkerSource'
import type { DocumentPaintCapture, DocumentPaintRow, PaintSnapshot } from '../paint/documentPaint'
import type {
  EditorPaintSnapshotSupport,
  CreateRangeOptions,
  VirtualizedTextHighlightRange,
  VirtualizedTextHighlightStyle,
  VirtualizedTextSelection,
  VirtualizedTextViewInternal,
} from './virtualizedTextViewInternals'
import type { FoldMap } from '../foldMap'
import type { ResolvedSuspiciousCharactersOptions } from '../unicode/unicodeHighlight'
import {
  type EditorTokenStore,
  normalizeTabSize,
  type TextOffsetRange,
  createStringTextSnapshot,
  type TextSnapshot,
  type EditorTheme,
  type SelectionAffinity,
  type EditorTokenInput,
  type TextEdit,
} from '@singapore-editor/core'
import type { TextEditBatch } from '../syntax/textEditBatch'
import { type AtomicRanges, atomicRangesForInlineMap } from '../text/atomicRanges'
import { glyphAdvancesFor, type GlyphAdvances } from './projection/glyphAdvances'
import {
  type InlineMap,
  inlineMapHasHiddenMarkers,
  inlineReplacementsForBufferRow,
  inlineRowForBufferRow,
  skipHiddenInlineMarkers,
} from '../text/inlineMap'
import { type InjectedTextRow } from '../text/displayTransforms'

import type { EditorGutterContribution, EditorViewportSnapshot } from '../plugins'

import { applyEditorTheme } from '../theme'
import { type BrowserTextMetrics } from './browserMetrics'
import {
  DEFAULT_MAX_SCROLL_HEIGHT,
  readNativeScrollportHeight,
  type FixedRowVirtualizerSnapshot,
} from './viewport/fixedRowVirtualizer'
import {
  countValidCaretChecks,
  countValidHitTestChecks,
  countValidSelectionChecks,
  foldMapMatchesText,
  inlineMapMatchesText,
  normalizeGutterLeadingInset,
  normalizeRowGap,
  normalizeRowHeight,
  fontFamilyValue,
  fontSizeValue,
  setFontVariable,
  setStyleValue,
  normalizeScrollMode,
  invalidateScrollElementPadding,
  scrollElementPadding,
} from './virtualizedTextViewHelpers'
import {
  adoptTokens as adoptViewTokens,
  clampStoredSelection,
  clearRangeHighlight,
  clearRowTokenState,
  clearSelection,
  clearSelectionHighlight,
  cancelDeferredCaret,
  clearTokenHighlights,
  clearTokenHighlightsFromRow,
  deleteTokenRangesForRow,
  flushDeferredCaret,
  installTokens,
  rebuildStyleRules,
  rebaseCaretPaint,
  renderRangeHighlight,
  renderSelectionHighlight,
  renderTokenHighlights,
  restoreHighlightsAfterPresentation,
  setRangeHighlight,
  setSelections,
  setTokenPaintingMode,
  setTokens as setViewTokens,
  subscribeToForegroundHighlightRestore,
  syncTokenPainterAfterProvisionalCommit,
} from './virtualizedTextViewHighlights'
import {
  normalizeHiddenCharactersMode,
  renderHiddenCharacters,
  setSuspiciousCharacters,
} from './virtualizedTextViewHiddenCharacters'
import {
  compositionCharacterRects,
  refreshCompositionPreedit,
  setCompositionPreedit,
} from './virtualizedTextViewComposition'
import { attachEditContext, type EditorEditContext } from './editContext'
import {
  applyTextLayoutTransition,
  invalidateInlineBoxMetrics,
  lineEndOffset,
  lineStartOffset,
  offsetForViewportColumn,
  refreshDisplayProjection,
  releaseStyledRowFaces,
  refreshDisplayProjectionForWrapWidth,
  rowForOffset,
  rowTop,
  sameLineEditPatch,
  setFoldStateLayout,
  setInjectedTextRowsLayout,
  multiLineEditPatch,
  sourceEditPatch,
  setTextLayoutState,
  setWrapEnabledLayout,
  updateVirtualizerRows,
  applySizingStyle,
  visualColumnForOffset,
} from './virtualizedTextViewLayout'
import { LineStartsView } from './lineStartIndex'
import { projectRowDecorationMapThroughEdits } from './rowDecorationProjection'
import {
  clearRowGeometryCaches,
  releaseNativeRowGeometry,
  type VisualCaretTarget,
} from './virtualizedTextViewGeometry'
import {
  applyRowHeight,
  takeGutterCells,
  takeInlineWidgets,
  ensureOffsetMounted,
  getMountedRows,
  visibleGutterWidth,
  horizontalViewportColumns,
  pageRowDelta,
  positionInputAtCaret,
  refreshCursorLineRows,
  renderRows,
  resetContentWidthScan,
  resolveMountedOffset,
  rowsKey,
  scrollToRow,
  scrollViewportBy,
  setViewportScrollPosition,
  spacerWidth,
  textOffsetFromDomBoundary,
  updateContentWidth,
  updateGutterContributions,
  updateGutterWidthIfNeeded,
  updateMountedRowsAfterSameLineEdit,
  updateMountedFoldMarkers,
  updateSpacerHeight,
  updateSpacerWidth,
} from './virtualizedTextViewRows'
import type {
  EditorTokenPainting,
  HiddenCharactersMode,
  MultiLineEditPatch,
  NativeGeometryValidation,
  RowTokenPainterKind,
  SameLineEditPatch,
  VirtualizedFoldMarker,
  VirtualizedTextRowDecoration,
  VirtualizedTextViewOptions,
  PreparedRowPaint,
  VirtualizedTextViewState,
  VirtualizedBidiSelectionAnchor,
  VirtualizedTextHitPosition,
} from './virtualizedTextViewTypes'
import { ContentWidthMeasurement } from './textView/lifecycle/contentWidthMeasurement'
import { ProvisionalPaint } from './textView/lifecycle/provisionalPaint'
import {
  createViewState,
  measuredTextFace,
  setScrollModeAttribute,
  updateGutterScrollMode,
} from './textView/lifecycle/viewSetup'
import {
  projectFoldMarkersThroughBatch,
  projectFoldMarkersThroughMultiLineEdit,
  projectRowDecorationsThroughMultiLineEdit,
} from './textView/lifecycle/projectEditDecorations'
import {
  caretXForOffset,
  createBidiSelectionAnchor,
  documentTextRowByDisplayDelta,
  locatePoint,
  markerAtPoint,
  rowAtPoint,
  resolveBidiSelectionAnchor,
  textPositionAt,
  verticalCaretTarget,
  type VerticalSelectionGoal,
  visualHorizontalTarget,
} from './textView/navigation/caretNavigation'
import { reconcileInlineReveal, refreshInlineReveal } from './textView/lifecycle/inlineReveal'
import { VirtualizedTextViewScrollMode } from './virtualizedTextViewTypes'
import { RevealBlock } from './revealBlock'
import { revealInView, type PendingReveal } from './virtualizedTextViewReveal'
import { RangeEdge } from '../text/rangeEdge'

export type {
  HiddenCharactersMode,
  NativeGeometryValidation,
  VirtualizedFoldMarker,
  VirtualizedTextRowDecoration,
  VirtualizedTextViewOptions,
  VirtualizedTextViewScrollMode,
  VirtualizedTextViewState,
} from './virtualizedTextViewTypes'

export class VirtualizedTextView {
  private lastBaseInlineMap: InlineMap | null = null
  private baseInlineRevision = 0
  public readonly scrollElement: HTMLDivElement
  public readonly contentElement: HTMLDivElement
  public readonly inputElement: HTMLElement
  /** Set when typed text arrives through EditContext rather than the textarea. */
  public readonly editContext: EditorEditContext | null
  private readonly view: VirtualizedTextViewInternal
  private measuredMaxScrollHeight: number | undefined
  private styledFaceFrame: ScheduledFrame | null = null
  private readonly disposeForegroundHighlightRestore: () => void
  private readonly contentWidthMeasurement: ContentWidthMeasurement
  private readonly provisionalPaint: ProvisionalPaint
  private viewportVisible = false
  private atomicRenderDepth = 0
  private atomicRenderPending = false
  private flushingAtomicRender = false
  private reportingViewportChange = false
  private applyingEdit = false
  private contentHeight = -1
  private readonly onContentHeightChange: ((height: number) => void) | null
  private readonly prepareMountedTokens: VirtualizedTextViewOptions['prepareMountedTokens']
  private pendingReveal: PendingReveal | null = null

  public constructor(container: HTMLElement, options: VirtualizedTextViewOptions = {}) {
    this.onContentHeightChange = options.onContentHeightChange ?? null
    this.prepareMountedTokens = options.prepareMountedTokens
    const { view, editContext } = createViewState(container, options, () =>
      this.scheduleStyledFaceRefresh(),
    )
    this.view = view
    this.scrollElement = view.scrollElement
    this.contentElement = view.contentElement
    this.inputElement = view.inputElement
    this.editContext = editContext
    this.contentWidthMeasurement = new ContentWidthMeasurement(view)
    this.provisionalPaint = new ProvisionalPaint(
      view,
      (editable) => this.setInputEditable(editable),
      (height) => this.reportContentHeight(height),
      () => this.commitProvisionalPaint(),
    )
    const { scrollElement, viewport } = view
    viewport.virtualizer.attachScrollElement(
      scrollElement,
      (snapshot) => this.renderSnapshot(snapshot),
      {
        readInitialScrollPosition: false,
        observeNativeClip: options.onViewportChange !== undefined,
        onScroll: () => {
          this.synchronizeScrollPaint(viewport.virtualizer.getViewportSnapshot())
          options.onViewportScroll?.()
        },
      },
    )
    this.disposeForegroundHighlightRestore = subscribeToForegroundHighlightRestore(this.view)
    rebuildStyleRules(this.view)
  }

  public dispose(): void {
    const view = this.view
    if (view.disposed) return
    view.disposed = true
    this.styledFaceFrame?.cancel()
    this.styledFaceFrame = null
    releaseStyledRowFaces(view, new Set())
    this.atomicRenderPending = false
    const rows = new Set(view.rows.rowElements.values())
    for (const row of view.rows.rowPool) rows.add(row)
    view.rows.rowElements.clear()
    view.rows.rowPool.length = 0
    const releaseWidgets = takeInlineWidgets(view)
    const releaseCells = takeGutterCells(view, rows)
    for (const row of rows) {
      invalidateRowPresentations(row.element)
      releaseNativeRowGeometry(row)
    }
    this.provisionalPaint.release()
    this.pendingReveal = null
    this.contentWidthMeasurement.cancel()
    this.disposeForegroundHighlightRestore()
    cancelDeferredCaret(view)
    view.selection.caretBlink.dispose()
    clearSelectionHighlight(view)
    for (const name of view.overlays.rangeHighlightGroups.keys()) clearRangeHighlight(view, name)
    clearTokenHighlights(view)
    view.viewport.virtualizer.dispose()
    this.scrollElement.remove()
    view.styleEl.remove()
    view.rows.model.projection.dispose()
    view.rows.model.textSnapshot = view.rows.model.projection.textSnapshot
    view.rows.model.textLength = 0
    view.rows.model.lineCount = 1
    view.rows.model.visibleLineCount = 0
    view.rows.model.foldMap = null
    view.rows.model.inlineMap = null
    view.rows.model.injectedTextRows = []
    view.selection.inlineMapBase = null
    view.rows.foldMarkers = []
    view.rows.foldMarkerSource = null
    view.rows.foldMarkerByStartRow = new Map()
    view.rows.foldMarkerByKey = new Map()
    let failure: { readonly error: unknown } | null = null
    try {
      releaseWidgets()
    } catch (error) {
      failure = { error }
    }
    try {
      releaseCells()
    } catch (error) {
      failure ??= { error }
    }
    if (failure) throw failure.error
  }

  /** The offset the next text replacement should render at, so a restore costs one pass, not two. */
  public requestScrollTop(value: number): void {
    this.pendingReveal = null
    if (this.isPageScrolled) return
    this.view.viewport.virtualizer.requestScrollTop(value)
  }

  public paintConfiguration(): string {
    const view = this.view
    return JSON.stringify({
      rowGap: view.viewport.rowGap,
      gutterLeadingInset: view.viewport.gutterLeadingInset,
      gutterScroll: view.viewport.scroll.gutterScroll,
      rowPositioning: view.viewport.rowPositioning,
      scrollMode: view.viewport.scrollMode,
      hiddenCharacters: view.rows.hiddenCharacters,
      suspiciousCharacters: view.rows.suspiciousCharacters.options,
      cursorLineHighlight: view.rows.cursorLineHighlight,
      // Overlay reservations depend on live document overflow. Saved paint owns
      // its geometry until takeover; an empty bootstrap has different reservations.
    })
  }

  public captureSelectionPaint() {
    const window = this.scrollElement.ownerDocument.defaultView
    const origin = this.view.spacer.getBoundingClientRect()
    const viewport = this.scrollElement.getBoundingClientRect()
    const rectangles = Array.from(
      this.view.spacer.querySelectorAll<HTMLElement>('.editor-virtualized-selection-range'),
    ).flatMap((element) => {
      const bounds = element.getBoundingClientRect()
      if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return []
      return [
        {
          left: bounds.left - origin.left,
          top: bounds.top - origin.top - this.view.viewport.scroll.paintOffsetY,
          width: bounds.width,
          height: bounds.height,
          backgroundColor: window?.getComputedStyle(element).backgroundColor ?? '',
        },
      ]
    })
    return { id: 'editor.selection', rectangles }
  }

  public captureRowBackgrounds() {
    const window = this.scrollElement.ownerDocument.defaultView
    return getMountedRows(this.view).map((row) => ({
      backgroundColor: window?.getComputedStyle(row.element).backgroundColor ?? '',
      color: window?.getComputedStyle(row.element).color ?? '',
      gutterBackgroundColor: window?.getComputedStyle(row.gutterElement).backgroundColor ?? '',
    }))
  }

  public captureGutterPaint(support: EditorPaintSnapshotSupport) {
    return support.captureGutters(this.view)
  }

  public get hasPendingReveal(): boolean {
    return this.pendingReveal !== null
  }

  public captureDocumentPaint(
    support: EditorPaintSnapshotSupport,
    appearance: string,
    headings: ReadonlyMap<number, NonNullable<DocumentPaintRow['heading']>>,
  ): DocumentPaintCapture {
    return support.captureDocument(this.view, appearance, headings)
  }

  public get savedPaint(): PaintSnapshot | null {
    return this.provisionalPaint.savedPaint
  }

  public measureInitialViewport(): void {
    if (this.view.viewport.virtualizer.hasMeasuredViewport()) return
    this.measureViewport()
  }

  private measureViewport(): void {
    if (this.isPageScrolled) {
      this.view.viewport.virtualizer.refreshPageViewport()
      return
    }
    // Layout first: the padding read after it finds style already clean.
    const clientWidth = this.scrollElement.clientWidth
    const clientHeight = this.scrollElement.clientHeight
    const padding = scrollElementPadding(this.scrollElement)
    this.view.viewport.virtualizer.setScrollMetrics({
      scrollTop: 0,
      scrollLeft: 0,
      viewportWidth: Math.max(0, clientWidth - padding.left - padding.right),
      viewportHeight: Math.max(0, clientHeight - padding.top - padding.bottom),
      borderBoxWidth: this.scrollElement.offsetWidth,
      borderBoxHeight: this.scrollElement.offsetHeight,
      observedScrollportHeight: readNativeScrollportHeight(this.scrollElement, clientHeight),
    })
  }

  public get isProvisional(): boolean {
    return this.view.provisional
  }

  public get provisionalScrollPosition(): { top: number; left: number } | null {
    return this.provisionalPaint.provisionalScrollPosition
  }

  public restorePaint(paint: PaintSnapshot, support: EditorPaintSnapshotSupport): boolean {
    return this.provisionalPaint.restore(paint, support)
  }

  public commitProvisionalPaint(): void {
    if (!this.view.provisional) return
    const overlayWidths = this.provisionalPaint.takeOverlayWidths()
    for (const [side, width] of overlayWidths ?? []) this.reserveOverlayWidth(side, width)
    const view = this.view
    view.rows.lastRenderedRowsKey = ''
    view.viewport.gutterContributionWidths = new Map()
    view.viewport.gutterWidthDirty = true
    clearRowTokenState(view)
    syncTokenPainterAfterProvisionalCommit(view)
    clearRowGeometryCaches(view)
    resetContentWidthScan(view)
    this.renderSnapshot(view.viewport.virtualizer.getSnapshot())
  }

  public preparedVisibleRange(): { startIndex: number; endIndex: number } {
    const view = this.view
    const snapshot = view.viewport.virtualizer.getSnapshot()
    const first = snapshot.virtualItems[0]?.index ?? 0
    const last = snapshot.virtualItems.at(-1)?.index ?? first
    return { startIndex: lineStartOffset(view, first), endIndex: lineEndOffset(view, last) }
  }

  public runAtomicRender<T>(update: () => T): T {
    this.atomicRenderDepth += 1
    try {
      return update()
    } finally {
      this.atomicRenderDepth -= 1
      this.flushAtomicRender()
    }
  }

  get isRenderingAtomically(): boolean {
    return this.atomicRenderDepth > 0 || this.flushingAtomicRender
  }

  /** Initial measurement can still be mounting the outgoing document's rows. */
  canPaintViewportTokens(snapshot: TextSnapshot): boolean {
    return (
      !this.atomicRenderPending &&
      !this.view.provisional &&
      this.view.rows.model.textSnapshot === snapshot
    )
  }

  get isPageScrolled(): boolean {
    return this.view.viewport.scrollMode === VirtualizedTextViewScrollMode.content
  }

  public setText(
    text: string | TextSnapshot,
    preparedLineStarts?: readonly number[],
    preparedTokens?: EditorTokenStore,
  ): void {
    const textSnapshot = typeof text === 'string' ? createStringTextSnapshot(text) : text
    const view = this.view
    view.selection.caretBlink.requestRestart()
    this.pendingReveal = null
    view.overlays.sameLineTokenEdit = null
    view.overlays.tokenProjectionDirtyStartRow = null
    if (preparedTokens) {
      view.overlays.tokens = preparedTokens
      view.overlays.tokenPaletteDirty = true
    }
    const { lineCountChanged } = setTextLayoutState(view, textSnapshot, preparedLineStarts)
    this.finishTextReplacement(lineCountChanged)
  }

  public refreshGutterWidth(): void {
    const view = this.view
    view.viewport.gutterWidthDirty = true
    this.renderSnapshot(view.viewport.virtualizer.getSnapshot())
  }

  public setFoldMap(foldMap: FoldMap | null): void {
    if (this.view.rows.foldMarkerSource) {
      this.setIndexedFoldState(this.view.rows.foldMarkerSource, foldMap)
      return
    }
    this.setFoldState(this.view.rows.foldMarkers, foldMap)
  }

  /** Spans of source the painted map stands something else in for; insertions cover none. */
  public inlineReplacementRanges(): readonly TextOffsetRange[] {
    const ranges = this.view.rows.model.inlineMap?.ranges ?? []
    return ranges
      .filter((range) => range.insertion !== true && range.passthrough !== true)
      .map((range) => ({ start: range.startOffset, end: range.endOffset }))
  }

  public setInlineMap(inlineMap: InlineMap | null): void {
    const { selection, rows } = this.view
    const matched = inlineMapMatchesText(inlineMap, rows.model.textLength)
    selection.inlineMapBase = matched ? inlineMap : null
    refreshInlineReveal(this.view)
  }

  public get baseInlineMapVersion(): number {
    if (this.lastBaseInlineMap !== this.view.selection.inlineMapBase) {
      this.lastBaseInlineMap = this.view.selection.inlineMapBase
      this.baseInlineRevision += 1
    }
    return this.baseInlineRevision
  }

  public getBaseInlineRowText(row: number): string | null {
    const { inlineMapBase } = this.view.selection
    const { textSnapshot } = this.view.rows.model
    if (row < 0 || row >= textSnapshot.lineCount) return null
    if (!inlineMapBase || inlineReplacementsForBufferRow(inlineMapBase, row).length === 0)
      return null
    const { start, end } = textSnapshot.lineRange(row)
    return inlineRowForBufferRow(inlineMapBase, row, textSnapshot.readRange(start, end)).text
  }

  public setFoldMarkers(markers: readonly VirtualizedFoldMarker[]): void {
    this.setFoldState(markers, this.view.rows.model.foldMap)
  }

  public setFoldState(markers: readonly VirtualizedFoldMarker[], foldMap: FoldMap | null): void {
    const view = this.view
    const update = setFoldStateLayout(view, markers, foldMap)
    if (!update.changed) return

    if (update.foldMapChanged) clearRowTokenState(view)
    if (update.foldMapChanged) refreshDisplayProjection(view, horizontalViewportColumns(view))

    if (update.foldMapChanged) {
      view.rows.lastRenderedRowsKey = ''
      updateVirtualizerRows(view)
      return
    }
    // Markers alone move no row: cached syntax folds arrive for every scrolled range, and a full
    // render here repeated the scroll's row, token and caret work on each step. Syntax scheduling
    // still hears about the new markers through the viewport report — unless one is running now:
    // the cached folds of a scroll are applied from inside the scroll's own report, which goes on
    // past this point with the same rows, and reporting again re-ran all of it once per step.
    if (
      !view.disposed &&
      !view.provisional &&
      !this.atomicRenderPending &&
      this.atomicRenderDepth === 0 &&
      !this.applyingEdit
    ) {
      updateMountedFoldMarkers(view)
      if (!this.reportingViewportChange) this.reportViewportChange()
      return
    }

    view.rows.lastRenderedRowsKey = ''
    this.renderSnapshot(view.viewport.virtualizer.getSnapshot())
  }

  public setIndexedFoldState(source: FoldMarkerSource, foldMap: FoldMap | null): void {
    const view = this.view
    const nextMap = foldMapMatchesText(foldMap, view.rows.model.textLength) ? foldMap : null
    const mapChanged = view.rows.model.foldMap !== nextMap
    view.rows.foldMarkerSource = source
    view.rows.foldMarkers = []
    view.rows.foldMarkerByStartRow = new Map()
    view.rows.foldMarkerByKey = new Map()
    view.rows.model.foldMap = nextMap
    if (mapChanged) {
      view.rows.lastRenderedRowsKey = ''
      clearRowTokenState(view)
      refreshDisplayProjection(view, horizontalViewportColumns(view))
      updateVirtualizerRows(view)
      return
    }
    if (this.applyingEdit) return
    if (this.atomicRenderPending) {
      view.rows.lastRenderedRowsKey = ''
      return
    }
    updateMountedFoldMarkers(view)
  }

  private scheduleStyledFaceRefresh(): void {
    if (this.view.disposed || this.styledFaceFrame) return
    this.styledFaceFrame = scheduleFrame(() => {
      this.styledFaceFrame = null
      if (this.view.disposed || this.view.viewport.styledRowFaces.size === 0) return
      this.remeasureMetrics()
    }, this.scrollElement.ownerDocument.defaultView ?? globalThis)
  }

  public refreshMetrics(): BrowserTextMetrics {
    const { viewport } = this.view
    invalidateScrollElementPadding(this.scrollElement)
    const face = measuredTextFace(this.scrollElement, viewport.textMetrics)
    viewport.monospace = face.monospace
    viewport.glyphs = face.monospace ? null : glyphAdvancesFor(this.scrollElement)
    const rowHeight = normalizeRowHeight(viewport.lineHeightOverride ?? face.metrics.rowHeight)
    this.applyMetrics({ rowHeight, characterWidth: face.metrics.characterWidth })
    return viewport.metrics
  }

  /** Re-measures and applies a reading that differs from the one in use; null when none does. */
  public remeasureMetrics(): BrowserTextMetrics | null {
    const { viewport } = this.view
    invalidateScrollElementPadding(this.scrollElement)
    const face = measuredTextFace(this.scrollElement, viewport.textMetrics)
    const rowHeight = normalizeRowHeight(viewport.lineHeightOverride ?? face.metrics.rowHeight)
    const glyphs = face.monospace ? null : glyphAdvancesFor(this.scrollElement)
    const unchanged =
      rowHeight === viewport.metrics.rowHeight &&
      face.metrics.characterWidth === viewport.metrics.characterWidth &&
      face.monospace === viewport.monospace
    if (unchanged) {
      // A late face can keep the average width and still move single glyphs.
      if (glyphs !== viewport.glyphs || viewport.styledRowFaces.size > 0) this.applyGlyphs(glyphs)
      return null
    }

    viewport.monospace = face.monospace
    viewport.glyphs = glyphs
    this.applyMetrics({ rowHeight, characterWidth: face.metrics.characterWidth })
    return viewport.metrics
  }

  /**
   * Measures in the same call, so nothing between the write and the next frame positions a caret
   * or a row with the old face's widths. Null when the metrics in use did not change.
   */
  public setFontSize(fontSize: number | undefined): BrowserTextMetrics | null {
    if (!setFontVariable(this.scrollElement, '--editor-font-size', fontSizeValue(fontSize)))
      return null
    return this.remeasureMetrics()
  }

  public setFontFamily(fontFamily: string | undefined): BrowserTextMetrics | null {
    if (!setFontVariable(this.scrollElement, '--editor-font-family', fontFamilyValue(fontFamily)))
      return null
    return this.remeasureMetrics()
  }

  /** The displayed width can differ from the detected indentation step. */
  public get tabSize(): number {
    return this.view.viewport.tabSize
  }

  public setTabSize(tabSize: number | undefined): boolean {
    const view = this.view
    const next = normalizeTabSize(tabSize)
    if (view.viewport.tabSize === next) return false

    view.viewport.tabSize = next
    setStyleValue(view.scrollElement, '--editor-tab-size', String(next))
    // A tab's width moves every column after it: wrap points, the horizontal extent, hit tests.
    refreshDisplayProjection(view, horizontalViewportColumns(view))
    resetContentWidthScan(view)
    clearRowGeometryCaches(view)
    view.rows.lastRenderedRowsKey = ''
    updateVirtualizerRows(view)
    return true
  }

  /** Adopts metrics measured elsewhere, for a view that mirrors another view's rows. */
  public setTextMetrics(metrics: BrowserTextMetrics): boolean {
    const view = this.view
    view.viewport.textMetrics = metrics
    view.viewport.lineHeightOverride = normalizeRowHeight(metrics.rowHeight)
    return this.remeasureMetrics() !== null
  }

  public setLineHeight(lineHeight: number | undefined): boolean {
    const view = this.view
    if (lineHeight === undefined) {
      if (view.viewport.lineHeightOverride === null) return false
      view.viewport.lineHeightOverride = null
      return this.remeasureMetrics() !== null
    }

    const rowHeightValue = normalizeRowHeight(lineHeight)
    view.viewport.lineHeightOverride = rowHeightValue
    if (view.viewport.metrics.rowHeight === rowHeightValue) return false

    this.applyMetrics({ ...view.viewport.metrics, rowHeight: rowHeightValue })
    return true
  }

  public setRowHeight(rowHeight: number): boolean {
    return this.setLineHeight(rowHeight)
  }

  public setGutterScroll(mode: NonNullable<VirtualizedTextViewOptions['gutterScroll']>): boolean {
    if (!updateGutterScrollMode(this.view, mode)) return false
    this.renderSnapshot(this.view.viewport.virtualizer.getSnapshot())
    return true
  }

  public setGutterLeadingInset(inset: number): boolean {
    const view = this.view
    const next = normalizeGutterLeadingInset(inset)
    if (view.viewport.gutterLeadingInset === next) return false

    view.viewport.gutterLeadingInset = next
    view.rows.lastRenderedRowsKey = ''
    view.viewport.gutterWidthDirty = true
    this.renderSnapshot(view.viewport.virtualizer.getSnapshot())
    return true
  }

  public setRowGap(rowGap: number): boolean {
    const view = this.view
    const nextRowGap = normalizeRowGap(rowGap)
    if (view.viewport.rowGap === nextRowGap) return false

    view.viewport.rowGap = nextRowGap
    clearRowGeometryCaches(view)
    view.rows.lastRenderedRowsKey = ''
    updateVirtualizerRows(view)
    return true
  }

  public setScrollMode(scrollMode: VirtualizedTextViewScrollMode | undefined): boolean {
    const view = this.view
    const nextScrollMode = normalizeScrollMode(scrollMode)
    if (view.viewport.scrollMode === nextScrollMode) return false

    view.viewport.scrollMode = nextScrollMode
    setScrollModeAttribute(view.scrollElement, nextScrollMode)
    view.rows.lastRenderedRowsKey = ''
    view.viewport.virtualizer.updateOptions({
      scrollMode: nextScrollMode,
      maxScrollHeight:
        nextScrollMode === VirtualizedTextViewScrollMode.virtualized
          ? this.measuredMaxScrollHeight
          : undefined,
    })
    return true
  }

  public setHeight(sizing: EditorSizing): boolean {
    const view = this.view
    const previous = view.viewport.sizing
    if (previous?.height === sizing.height && previous.maxHeight === sizing.maxHeight) return false

    view.viewport.sizing = sizing
    applySizingStyle(view.scrollElement, sizing)
    updateVirtualizerRows(view)
    return true
  }

  private applyGlyphs(glyphs: GlyphAdvances | null): void {
    const view = this.view
    view.viewport.glyphs = glyphs
    invalidateInlineBoxMetrics(view)
    clearRowGeometryCaches(view)
    resetContentWidthScan(view)
    view.rows.lastRenderedRowsKey = ''
    if (view.viewport.styledRowFaces.size > 0)
      refreshDisplayProjection(view, horizontalViewportColumns(view))
    if (this.refreshWrapWidth()) return
    updateVirtualizerRows(view)
  }

  private applyMetrics(metrics: BrowserTextMetrics): void {
    const view = this.view
    view.viewport.metrics = metrics
    invalidateInlineBoxMetrics(view)
    resetContentWidthScan(view)
    clearRowGeometryCaches(view)
    const rowHeightValue = metrics.rowHeight
    applyRowHeight(view, rowHeightValue)
    view.viewport.gutterWidthDirty = true
    updateGutterWidthIfNeeded(view)
    if (view.disposed) return
    view.rows.lastRenderedRowsKey = ''
    if (view.viewport.styledRowFaces.size > 0)
      refreshDisplayProjection(view, horizontalViewportColumns(view))
    if (this.refreshWrapWidth()) return
    updateVirtualizerRows(view)
  }

  public applyEdit(
    edit: TextEdit,
    nextText: TextSnapshot | string,
    updateFoldState?: () => void,
  ): void {
    const view = this.view
    const textSnapshot =
      typeof nextText === 'string' ? createStringTextSnapshot(nextText) : nextText
    // An edit that leaves the caret where it stood still shows it solid.
    view.selection.caretBlink.requestRestart()
    this.applyingEdit = true
    try {
      const sameLinePatch = sameLineEditPatch(view, edit)
      if (sameLinePatch) {
        this.applySameLineEdit(sameLinePatch, edit, textSnapshot, updateFoldState)
        return
      }

      const multiLinePatch = multiLineEditPatch(view, edit)
      if (multiLinePatch) {
        this.applyMultiLineEdit(multiLinePatch, edit, textSnapshot, updateFoldState)
        return
      }

      this.applyProjectionEdit(edit, textSnapshot, updateFoldState)
    } finally {
      this.applyingEdit = false
      this.flushAtomicRender()
    }
  }

  public applyEditBatch(batch: TextEditBatch): void {
    const view = this.view
    view.selection.caretBlink.requestRestart()
    const previousLineCount = view.rows.model.lineCount
    applyTextLayoutTransition(view, batch)
    projectFoldMarkersThroughBatch(view, batch)
    view.rows.rowDecorations = projectRowDecorationMapThroughEdits(view.rows.rowDecorations, batch)
    view.overlays.sameLineTokenEdit = null
    view.overlays.tokenProjectionDirtyStartRow = null
    if (previousLineCount !== view.rows.model.lineCount) view.viewport.gutterWidthDirty = true
    clampStoredSelection(view)
    clearRowTokenState(view)
    clearRowGeometryCaches(view)
    view.rows.lastRenderedRowsKey = ''
    resetContentWidthScan(view)
    updateVirtualizerRows(view)
  }

  public setTokenPainting(mode: EditorTokenPainting | undefined): boolean {
    return setTokenPaintingMode(this.view, mode)
  }

  public getActiveTokenPainting(): RowTokenPainterKind {
    return this.view.overlays.tokenPainter.kind
  }

  public setTokens(tokens: EditorTokenInput): void {
    setViewTokens(this.view, tokens)
  }

  public adoptTokens(tokens: EditorTokenStore, rescanned = false): void {
    adoptViewTokens(this.view, tokens, rescanned)
  }

  public restorePresentationHighlights(): void {
    restoreHighlightsAfterPresentation(this.view)
  }

  public setTheme(theme: EditorTheme | null | undefined): void {
    applyEditorTheme(this.scrollElement, theme)
    this.remeasureMetrics()
  }

  public setEditable(editable: boolean): void {
    if (this.view.provisional) editable = false
    this.setInputEditable(editable)
  }

  /** An EditContext only receives text while attached, so a read-only view detaches it. */
  private setInputEditable(editable: boolean): void {
    const input = this.inputElement
    if (isTextareaElement(input)) {
      input.readOnly = !editable
      return
    }

    attachEditContext(input, editable ? this.editContext : null)
    input.setAttribute('aria-readonly', String(!editable))
  }

  /** Where each character of the drawn composition candidate sits. */
  public compositionCharacterRects(): DOMRect[] {
    return compositionCharacterRects(this.view)
  }

  /** The text an IME is still assembling, drawn at the caret; empty text takes it back down. */
  public setCompositionPreedit(text: string): void {
    if (this.view.provisional) return
    setCompositionPreedit(this.view, text)
  }

  public focusInput(): void {
    if (this.view.provisional) return
    const view = this.view
    const scroller = this.scrollElement
    const nativeTop = scroller.scrollTop
    const nativeLeft = scroller.scrollLeft
    flushDeferredCaret(view)
    positionInputAtCaret(view)
    // Focus and nothing more: the value and the caret inside it belong to whoever knows the
    // document, and are rewritten from it on every selection change. Emptying them here would take
    // the screen reader's only view of the text away on each click, and leave an edit deduced from
    // the element nothing to be deduced against.
    this.inputElement.focus({ preventScroll: true })
    if (scroller.scrollTop !== nativeTop) scroller.scrollTop = nativeTop
    if (scroller.scrollLeft !== nativeLeft) scroller.scrollLeft = nativeLeft
  }

  public getScrollPosition(): Required<EditorScrollPosition> {
    if (this.isPageScrolled) return DOCUMENT_START_SCROLL_POSITION
    const provisional = this.provisionalScrollPosition
    if (provisional) return provisional
    const { scrollTop, scrollLeft } = this.view.viewport.virtualizer.getViewportSnapshot()
    return { top: scrollTop, left: scrollLeft }
  }

  public setScrollPosition(position: EditorScrollPosition, intent?: EditorScrollIntent): boolean {
    if (this.isPageScrolled || this.view.provisional) return false
    if (Number.isFinite(position.top)) this.pendingReveal = null
    if (
      intent !== 'restore' &&
      Number.isFinite(position.top) &&
      this.measuredMaxScrollHeight !== undefined
    )
      this.refreshNativeScrollHeightLimit()
    return setViewportScrollPosition(this.view, position, intent)
  }

  public scrollBy(delta: EditorScrollPosition): boolean {
    if (this.isPageScrolled || this.view.provisional) return false
    if (delta.top && Number.isFinite(delta.top)) this.pendingReveal = null
    return scrollViewportBy(this.view, delta)
  }

  public setScrollMetrics(
    scrollTop: number,
    viewportHeight: number,
    viewportWidth?: number,
    scrollLeft?: number,
  ): void {
    this.view.viewport.virtualizer.setScrollMetrics({
      scrollTop,
      viewportHeight,
      viewportWidth,
      scrollLeft,
    })
  }

  public isWrapEnabled(): boolean {
    return this.view.viewport.wrapEnabled
  }

  public setWrapEnabled(
    enabled: boolean,
    wrapBreak?: VirtualizedTextViewOptions['wrapBreak'],
  ): void {
    const view = this.view
    if (
      !setWrapEnabledLayout(
        view,
        enabled,
        horizontalViewportColumns(view, undefined, enabled),
        wrapBreak,
      )
    )
      return

    resetContentWidthScan(view)
    clearRowGeometryCaches(view)
    view.rows.lastRenderedRowsKey = ''
    updateVirtualizerRows(view)
  }

  public setSuspiciousCharacters(options: ResolvedSuspiciousCharactersOptions): boolean {
    return setSuspiciousCharacters(this.view, options)
  }

  public setHiddenCharacters(mode: HiddenCharactersMode): void {
    const view = this.view
    const next = normalizeHiddenCharactersMode(mode)
    if (view.rows.hiddenCharacters === next) return

    view.rows.hiddenCharacters = next
    renderHiddenCharacters(view)
  }

  public setInjectedTextRows(injectedTextRows: readonly InjectedTextRow[]): void {
    const view = this.view
    setInjectedTextRowsLayout(view, injectedTextRows, horizontalViewportColumns(view))
    resetContentWidthScan(view)
    clearRowGeometryCaches(view)
    view.rows.lastRenderedRowsKey = ''
    view.viewport.gutterWidthDirty = true
    updateVirtualizerRows(view)
  }

  public setRowDecorations(decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>): void {
    const view = this.view
    view.rows.rowDecorations = decorations
    refreshDisplayProjection(view, horizontalViewportColumns(view))
    clearRowGeometryCaches(view)
    view.rows.lastRenderedRowsKey = ''
    updateVirtualizerRows(view)
  }

  public setGutterContributions(contributions: readonly EditorGutterContribution[]): boolean {
    if (!updateGutterContributions(this.view, contributions)) return false

    this.renderSnapshot(this.view.viewport.virtualizer.getSnapshot())
    return true
  }

  public reserveOverlayWidth(side: 'left' | 'right', width: number): boolean {
    return this.provisionalPaint.reserveOverlayWidth(side, width)
  }

  /** Overlay padding and the visible gutter inside the native scroll viewport. */
  public textViewportInsets(): { readonly left: number; readonly right: number } {
    const padding = scrollElementPadding(this.scrollElement)
    return { left: padding.left + visibleGutterWidth(this.view), right: padding.right }
  }

  public reservedOverlayWidth(side: 'left' | 'right'): number {
    return this.view.viewport.scroll.reservedOverlayWidth(side)
  }

  public onReservedOverlayWidthChange(listener: ((side: 'left' | 'right') => void) | null): void {
    this.view.viewport.scroll.onReservedOverlayWidthChange = listener
  }

  /** Return the projected row top for a document offset. */
  public topForOffset(offset: number): number {
    return rowTop(this.view, rowForOffset(this.view, offset))
  }

  /** Scroll a zero-based document line to the top through the display projection. */
  public scrollToRow(row: number): void {
    const lines = this.getLineStartsView()
    const offset = lines.at(Math.max(0, Math.min(lines.length - 1, Math.floor(row)))) ?? 0
    if (this.view.provisional) {
      this.pendingReveal = { offset, block: RevealBlock.nearest }
      return
    }
    if (this.view.viewport.scrollMode === VirtualizedTextViewScrollMode.content) {
      this.reveal(offset, RevealBlock.nearest)
      return
    }
    this.pendingReveal = null
    scrollToRow(this.view, rowForOffset(this.view, offset))
  }

  public revealOffset(offset: number, block: RevealBlock = RevealBlock.nearest): void {
    this.reveal(offset, block)
  }

  public revealCaret(
    offset: number,
    affinity: SelectionAffinity,
    block: RevealBlock = RevealBlock.nearest,
  ): void {
    this.reveal(offset, block, affinity)
  }

  private reveal(offset: number, requested: RevealBlock, affinity?: SelectionAffinity): void {
    const view = this.view
    // A jump can precede the first resize after showing a hidden pane. With no
    // viewport height, even nearest alignment scrolls past the target row.
    if (
      view.provisional ||
      (!this.isPageScrolled && view.viewport.virtualizer.getViewportSnapshot().viewportHeight === 0)
    ) {
      this.pendingReveal = { offset, block: requested, affinity }
      return
    }
    this.pendingReveal = null
    revealInView(view, offset, requested, affinity)
  }

  /** The rendered replacements a caret steps over whole and a delete takes whole. */
  public atomicRanges(): AtomicRanges {
    return atomicRangesForInlineMap(this.view.rows.model.inlineMap)
  }

  public hasHiddenInlineMarkers(): boolean {
    return inlineMapHasHiddenMarkers(this.view.rows.model.inlineMap)
  }

  public skipHiddenInlineMarkers(offset: number, direction: 'backward' | 'forward'): number {
    return skipHiddenInlineMarkers(this.view.rows.model.inlineMap, offset, direction)
  }

  public visualHorizontalTarget(
    offset: number,
    affinity: SelectionAffinity,
    direction: 'left' | 'right',
  ): VisualCaretTarget | null {
    return visualHorizontalTarget(this.view, offset, affinity, direction)
  }

  public caretXForOffset(offset: number, affinity: SelectionAffinity): number {
    return caretXForOffset(this.view, offset, affinity)
  }

  public verticalCaretTarget(
    offset: number,
    affinity: SelectionAffinity,
    rowDelta: number,
    goal: VerticalSelectionGoal,
  ): VisualCaretTarget {
    return verticalCaretTarget(this.view, offset, affinity, rowDelta, goal)
  }

  public visualColumnForOffset(offset: number): number {
    return visualColumnForOffset(this.view, offset)
  }

  public offsetByDisplayRows(offset: number, rowDelta: number, visualColumn: number): number {
    const view = this.view
    const row = rowForOffset(view, offset)
    const targetRow = documentTextRowByDisplayDelta(view, row, rowDelta)
    return offsetForViewportColumn(view, targetRow, visualColumn)
  }

  public offsetAtLineBoundary(offset: number, boundary: 'start' | 'end'): number {
    const view = this.view
    const row = rowForOffset(view, offset)
    if (boundary === RangeEdge.start) return lineStartOffset(view, row)
    return lineEndOffset(view, row)
  }

  public pageRowDelta(): number {
    return pageRowDelta(this.view)
  }

  public getProjectionDiagnostics() {
    return this.view.rows.model.projection.diagnostics
  }

  public getLineStarts(): readonly number[] {
    return this.getLineStartsView().toArray()
  }

  public getLineStartsView(): LineStartsView {
    return new LineStartsView(this.view.rows.model.textSnapshot)
  }

  public getLineCount(): number {
    return this.view.rows.model.lineCount
  }

  public createRange(
    startOffset: number,
    endOffset: number,
    options: CreateRangeOptions = {},
  ): Range | null {
    if (this.view.provisional) return null
    const view = this.view
    if (options.scrollIntoView !== false) {
      if (this.isPageScrolled && !resolveMountedOffset(view, startOffset))
        this.reveal(startOffset, RevealBlock.nearest)
      else ensureOffsetMounted(view, startOffset)
    }

    const start = resolveMountedOffset(view, startOffset)
    const end = resolveMountedOffset(view, endOffset)
    if (!start || !end) return null

    const range = this.scrollElement.ownerDocument.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  }

  public getViewport(geometry: 'clipped' | 'unclipped' = 'clipped'): EditorViewportSnapshot {
    const view = this.view
    const snapshot =
      geometry === 'clipped'
        ? view.viewport.virtualizer.getClippedViewportSnapshot()
        : view.viewport.virtualizer.getViewportSnapshot()
    return {
      scrollTop: snapshot.scrollTop,
      scrollRow: snapshot.scrollRow,
      scrollLeft: snapshot.scrollLeft,
      scrollHeight: Math.max(snapshot.viewportHeight, snapshot.scrollHeight),
      scrollWidth: spacerWidth(view, snapshot.viewportWidth),
      clientHeight: snapshot.viewportHeight,
      clientWidth: snapshot.viewportWidth,
      borderBoxHeight: snapshot.borderBoxHeight,
      borderBoxWidth: snapshot.borderBoxWidth,
      visibleRange: snapshot.visibleRange,
    }
  }

  public get viewportOverlayElement(): HTMLDivElement {
    return this.view.viewport.scroll.overlay
  }

  public captureDeferredFoldMarkerSource(): FoldMarkerSource | null {
    const { viewport, rows } = this.view
    const source = rows.foldMarkerSource
    if (!source || source.size === 0) return null
    if (viewport.gutterContributions.length > 0 || rows.model.foldMap?.ranges.length) return null
    return source
  }

  public getState(): VirtualizedTextViewState {
    const view = this.view
    const snapshot = view.viewport.virtualizer.getSnapshot()
    const markerSource = view.rows.foldMarkerSource
    const foldMarkers = view.rows.foldMarkers
    return {
      lineCount: view.rows.model.lineCount,
      contentWidth: view.viewport.contentWidth,
      gutterWidth: view.viewport.currentGutterWidth,
      gutterLayout: {
        leadingInset: view.viewport.currentGutterLeadingInset,
        fixedWidth:
          view.viewport.currentGutterWidth -
          view.viewport.currentGutterLeadingInset -
          Array.from(view.viewport.gutterContributionWidths.values()).reduce(
            (total, width) => total + width,
            0,
          ),
        lanes: view.viewport.gutterContributions.map((contribution) => ({
          id: contribution.id,
          width: view.viewport.gutterContributionWidths.get(contribution.id) ?? 0,
        })),
      },
      foldMapActive: view.rows.model.foldMap !== null,
      metrics: view.viewport.metrics,
      scrollHeight: Math.max(snapshot.viewportHeight, snapshot.scrollHeight),
      scrollLeft: snapshot.scrollLeft,
      scrollTop: snapshot.scrollTop,
      scrollRow: snapshot.scrollRow,
      scrollWidth: spacerWidth(view, snapshot.viewportWidth),
      borderBoxHeight: snapshot.borderBoxHeight,
      borderBoxWidth: snapshot.borderBoxWidth,
      totalHeight: snapshot.totalSize,
      viewportHeight: snapshot.viewportHeight,
      viewportWidth: snapshot.viewportWidth,
      visibleRange: snapshot.visibleRange,
      mountedRows: view.provisional ? [] : getMountedRows(view),
      get foldMarkers() {
        return markerSource?.all() ?? foldMarkers
      },
      wrapActive: view.viewport.wrapEnabled,
      tabSize: view.viewport.tabSize,
    }
  }

  public validateMountedNativeGeometry(): NativeGeometryValidation {
    const rows = getMountedRows(this.view)
    const failures: string[] = []
    const caretChecks = countValidCaretChecks(rows, failures)
    const selectionChecks = countValidSelectionChecks(rows, failures)
    const hitTestChecks = countValidHitTestChecks(this.scrollElement, rows, failures)

    return {
      mountedRows: rows.length,
      caretChecks,
      selectionChecks,
      hitTestChecks,
      failures,
      ok: failures.length === 0,
    }
  }

  public getRowPresentation(displayRow: number): EditorRowPresentation | null {
    const row = this.view.rows.rowElements.get(displayRow)
    return row ? acquireRowPresentation(row.element) : null
  }

  public rowAtPoint(clientX: number, clientY: number): EditorPointHit | null {
    return rowAtPoint(this.view, clientX, clientY)
  }

  public markerAtPoint(clientX: number, clientY: number): EditorMarkerHit | null {
    return markerAtPoint(this.view, clientX, clientY)
  }

  public textOffsetFromPoint(clientX: number, clientY: number): number | null {
    const point = locatePoint(this.view, clientX, clientY, true)
    return point ? (textPositionAt(this.view, point, false)?.offset ?? null) : null
  }

  public textOffsetFromViewportPoint(clientX: number, clientY: number): number | null {
    return this.textOffsetFromPoint(clientX, clientY)
  }

  public textPositionFromPoint(
    clientX: number,
    clientY: number,
  ): VirtualizedTextHitPosition | null {
    if (this.view.provisional) return null
    return this.textPositionFromViewportPoint(clientX, clientY)
  }

  public textPositionFromViewportPoint(
    clientX: number,
    clientY: number,
  ): VirtualizedTextHitPosition | null {
    const point = locatePoint(this.view, clientX, clientY, true)
    return point ? textPositionAt(this.view, point, true) : null
  }

  public createBidiSelectionAnchor(
    position: VirtualizedTextHitPosition,
  ): VirtualizedBidiSelectionAnchor | null {
    return createBidiSelectionAnchor(this.view, position)
  }

  public resolveBidiSelectionAnchor(
    anchor: VirtualizedBidiSelectionAnchor,
    head: VirtualizedTextHitPosition,
  ): number {
    return resolveBidiSelectionAnchor(this.view, anchor, head)
  }

  public textOffsetFromDomBoundary(node: Node, offset: number): number | null {
    return textOffsetFromDomBoundary(this.view, node, offset)
  }

  public setSelection(
    anchorOffset: number,
    headOffset: number,
    affinity: SelectionAffinity = 'after',
  ): void {
    this.setSelections([{ anchorOffset, headOffset, affinity }])
  }

  public setSelections(selections: readonly VirtualizedTextSelection[]): void {
    setSelections(this.view, selections, this.selectionSyncHooks())
  }

  public clearSelection(): void {
    clearSelection(this.view, this.selectionSyncHooks())
  }

  private selectionSyncHooks() {
    return {
      reconcileReveal: () => reconcileInlineReveal(this.view, () => this.atomicRenderPending),
      refreshHiddenCharacters: () => renderHiddenCharacters(this.view),
      refreshCursorLineRows: (previousBufferRow: number | null) =>
        refreshCursorLineRows(this.view, previousBufferRow),
    }
  }

  public setRangeHighlight(
    name: string,
    ranges: readonly VirtualizedTextHighlightRange[],
    style: VirtualizedTextHighlightStyle,
  ): void {
    setRangeHighlight(this.view, name, ranges, style)
  }

  public clearRangeHighlight(name: string): void {
    clearRangeHighlight(this.view, name)
  }

  /** The rows' own height, wrapped rows included, so a host can size itself to its text. */
  public getContentHeight(): number {
    const provisional = this.provisionalPaint.contentHeight()
    return provisional ?? this.view.viewport.virtualizer.getSnapshot().totalSize
  }

  private reportContentHeight(height: number): void {
    if (height === this.contentHeight) return
    this.contentHeight = height
    this.onContentHeightChange?.(height)
  }

  private refreshNativeScrollHeightLimit(): boolean {
    const limit = this.view.viewport.scroll.maxScrollHeight
    if (limit === undefined || limit === this.measuredMaxScrollHeight) return false

    const recalibrating = this.measuredMaxScrollHeight !== undefined
    this.measuredMaxScrollHeight = limit
    const changed = this.view.viewport.virtualizer.updateOptions({ maxScrollHeight: limit })
    // The hidden input uses native coordinates even when the mounted logical rows are unchanged.
    if (recalibrating && changed && !this.view.disposed) positionInputAtCaret(this.view)
    return changed
  }

  private suspended = false

  get rowsSuspended(): boolean {
    return this.suspended
  }

  setRowsSuspended(suspended: boolean): void {
    if (this.rowsSuspended === suspended) return
    this.suspended = suspended
    if (suspended) return
    this.measureViewport()
    this.view.rows.lastRenderedRowsKey = ''
    this.renderSnapshot(this.view.viewport.virtualizer.getSnapshot())
  }

  private renderSnapshot(snapshot: FixedRowVirtualizerSnapshot): void {
    if (this.rowsSuspended) return
    if (this.view.disposed) return
    if (this.view.provisional) {
      this.provisionalPaint.synchronize()
      this.reportViewportChange()
      return
    }
    if (this.atomicRenderDepth > 0 || this.applyingEdit) {
      this.atomicRenderPending = true
      return
    }

    const view = this.view
    const viewportChanged = view.viewport.scroll.setViewportSize(
      snapshot.viewportWidth,
      snapshot.viewportHeight,
    )
    if (
      (this.measuredMaxScrollHeight === undefined || viewportChanged) &&
      view.viewport.scrollMode !== VirtualizedTextViewScrollMode.static &&
      view.rows.model.textLength > 0 &&
      // Discover before native caps are reached, while ordinary opens remain layout-free.
      snapshot.totalSize > DEFAULT_MAX_SCROLL_HEIGHT / 4 &&
      snapshot.scrollHeight > snapshot.viewportHeight &&
      this.refreshNativeScrollHeightLimit()
    )
      return
    view.viewport.scroll.setPaintWindow(this.isPageScrolled ? undefined : snapshot)
    this.synchronizeScrollPaint(snapshot)
    this.reportContentHeight(snapshot.totalSize)
    if (view.disposed) return
    const visible = snapshot.viewportHeight > 0
    if (visible) {
      const first = snapshot.virtualItems[0]?.index ?? 0
      const last = snapshot.virtualItems.at(-1)?.index ?? -1
      view.rows.model.projection.retainWindow(first, last + 1)
    }
    const revealed = visible && !this.viewportVisible
    this.viewportVisible = visible
    if (revealed) {
      this.refreshMetrics()
      return
    }
    updateGutterWidthIfNeeded(view)
    if (view.disposed) return
    const pageWidthKnown = this.isPageScrolled && snapshot.viewportWidth > 0
    if ((visible || pageWidthKnown) && this.refreshWrapWidth(snapshot.viewportWidth)) return
    if (!visible) {
      this.contentWidthMeasurement.cancel()
      view.rows.model.projection.clearCache()
    }

    const previousPaintOffsetY = view.viewport.scroll.paintOffsetY
    updateSpacerHeight(view, snapshot)
    if (view.viewport.scroll.paintOffsetY !== previousPaintOffsetY) rebaseCaretPaint(view)
    // An edit resets the width scan; the row pass below rescans and writes the width. Writing it
    // here from the reset value shrank the document to the viewport and grew it back on every key
    // that deferred its render: two wasted writes to the element every mounted row is sized by.
    const contentWidthKnown = view.viewport.contentWidth > 0
    if (contentWidthKnown) updateSpacerWidth(view, snapshot.viewportWidth)
    const key = rowsKey(view, snapshot)
    if (key === view.rows.lastRenderedRowsKey) {
      if (!contentWidthKnown) updateSpacerWidth(view, snapshot.viewportWidth)
      this.reportViewportChange()
      this.flushPendingReveal()
      return
    }

    view.rows.lastRenderedRowsKey = key
    renderRows(view, snapshot, (row) => deleteTokenRangesForRow(view, row))
    if (view.disposed) return
    this.contentWidthMeasurement.updateAfterMount(snapshot)
    const prepared = this.stageMountedTokens()
    if (view.disposed) return
    renderTokenHighlights(view)
    for (const name of view.overlays.rangeHighlightGroups.keys()) renderRangeHighlight(view, name)
    renderSelectionHighlight(view)
    refreshCompositionPreedit(view)
    this.reportViewportChange(prepared)
    this.flushPendingReveal()
  }

  private stageMountedTokens(): PreparedRowPaint | undefined {
    const { overlays, rows } = this.view
    // Once the edit is consumed, new rows can use a fresh viewport scan.
    // The dirty start still protects later projections that lose provenance.
    if (overlays.sameLineTokenEdit) return
    if (
      overlays.highlightOverlaySnapshot &&
      overlays.highlightOverlaySnapshot !== rows.model.textSnapshot
    )
      return
    const prepared = this.prepareMountedTokens?.()
    if (prepared?.tokens) installTokens(this.view, prepared.tokens)
    return prepared
  }

  private reportViewportChange(prepared?: PreparedRowPaint): void {
    if (this.view.disposed || this.flushingAtomicRender) return
    const wasReporting = this.reportingViewportChange
    this.reportingViewportChange = true
    try {
      this.view.viewport.onViewportChange?.(prepared)
    } finally {
      this.reportingViewportChange = wasReporting
    }
  }

  private synchronizeScrollPaint(
    snapshot: Pick<FixedRowVirtualizerSnapshot, 'scrollLeft' | 'nativeScrollTop'>,
  ): void {
    if (this.view.provisional || this.atomicRenderDepth > 0 || this.applyingEdit) return
    this.view.viewport.scroll.setScrollPosition(
      snapshot.scrollLeft,
      snapshot.nativeScrollTop,
      this.isPageScrolled,
      this.view.viewport.virtualizer.nativeOverlayOffset,
    )
  }

  private flushPendingReveal(): void {
    if (this.view.disposed || !this.viewportVisible || !this.pendingReveal) return

    const pending = this.pendingReveal
    this.reveal(pending.offset, pending.block, pending.affinity)
  }

  private flushAtomicRender(): void {
    if (this.atomicRenderDepth > 0 || this.applyingEdit || !this.atomicRenderPending) return

    this.atomicRenderPending = false
    const wasFlushing = this.flushingAtomicRender
    this.flushingAtomicRender = true
    try {
      this.renderSnapshot(this.view.viewport.virtualizer.getSnapshot())
    } finally {
      this.flushingAtomicRender = wasFlushing
    }
    if (!wasFlushing) this.reportViewportChange()
  }

  /**
   * The horizontal scroll extent is a column-count estimate, and a wide glyph advances further than
   * the one cell it is counted as — so a CJK or emoji line reaches past the extent and its end
   * cannot be scrolled to. Rows that already know their rendered width correct it here for free;
   * the rest are measured off the critical path, because finding out costs a layout read and the
   * render pass has just finished writing to the DOM.
   */
  private applySameLineEdit(
    patch: SameLineEditPatch,
    edit: TextEdit,
    nextText: TextSnapshot,
    updateFoldState?: () => void,
  ): void {
    const view = this.view
    const snapshot = view.viewport.virtualizer.getSnapshot()
    applyTextLayoutTransition(view, {
      before: view.rows.model.textSnapshot,
      after: nextText,
      edits: [edit],
    })
    clampStoredSelection(view)
    resetContentWidthScan(view)
    clearRowGeometryCaches(view)
    updateFoldState?.()
    if (this.atomicRenderPending) {
      view.overlays.sameLineTokenEdit = null
      view.rows.lastRenderedRowsKey = ''
      return
    }
    updateContentWidth(view, snapshot.virtualItems)
    updateMountedRowsAfterSameLineEdit(view, snapshot.virtualItems, patch, snapshot)
    if (view.disposed) return
    view.overlays.sameLineTokenEdit = {
      rowIndex: patch.rowIndex,
      kind: 'same-line',
    }
    renderHiddenCharacters(view)
    if (!view.viewport.monospace) updateContentWidth(view, snapshot.virtualItems)
  }

  private applyMultiLineEdit(
    patch: MultiLineEditPatch,
    edit: TextEdit,
    nextText: TextSnapshot,
    updateFoldState?: () => void,
  ): void {
    const view = this.view
    applyTextLayoutTransition(view, {
      before: view.rows.model.textSnapshot,
      after: nextText,
      edits: [edit],
    })
    clampStoredSelection(view)
    resetContentWidthScan(view)
    clearRowGeometryCaches(view)
    const { viewport, rows, overlays } = view
    if (patch.insertedLineBreaks !== patch.endRow - patch.startRow) viewport.gutterWidthDirty = true
    rows.lastRenderedRowsKey = ''
    overlays.sameLineTokenEdit = {
      rowIndex: patch.startRow,
      kind: 'multi-line',
    }
    overlays.tokenProjectionDirtyStartRow = Math.min(
      overlays.tokenProjectionDirtyStartRow ?? patch.startRow,
      patch.startRow,
    )
    projectFoldMarkersThroughMultiLineEdit(view, patch, edit)
    projectRowDecorationsThroughMultiLineEdit(view, patch)
    updateFoldState?.()
    clearTokenHighlightsFromRow(view, patch.startRow)
    updateVirtualizerRows(view)
    renderHiddenCharacters(view)
  }

  private applyProjectionEdit(
    edit: TextEdit,
    textSnapshot: TextSnapshot,
    updateFoldState?: () => void,
  ): void {
    const view = this.view
    const previousLineCount = view.rows.model.lineCount
    const patch = sourceEditPatch(view, edit)
    applyTextLayoutTransition(view, {
      before: view.rows.model.textSnapshot,
      after: textSnapshot,
      edits: [edit],
    })
    if (patch) {
      projectFoldMarkersThroughMultiLineEdit(view, patch, edit)
      projectRowDecorationsThroughMultiLineEdit(view, patch)
    }
    view.overlays.sameLineTokenEdit = null
    view.overlays.tokenProjectionDirtyStartRow = null
    if (previousLineCount !== view.rows.model.lineCount) view.viewport.gutterWidthDirty = true
    clampStoredSelection(view)
    clearRowTokenState(view)
    clearRowGeometryCaches(view)
    view.rows.lastRenderedRowsKey = ''
    resetContentWidthScan(view)
    updateFoldState?.()
    updateVirtualizerRows(view)
  }

  private finishTextReplacement(lineCountChanged: boolean): void {
    const view = this.view
    if (lineCountChanged) view.viewport.gutterWidthDirty = true
    if (view.provisional) updateGutterWidthIfNeeded(view)
    refreshDisplayProjection(view, horizontalViewportColumns(view))
    clampStoredSelection(view)
    clearRowTokenState(view)
    view.rows.lastRenderedRowsKey = ''
    resetContentWidthScan(view)
    updateVirtualizerRows(view)
  }

  private refreshWrapWidth(
    viewportWidth = this.view.viewport.virtualizer.getSnapshot().viewportWidth,
  ): boolean {
    const view = this.view
    const changed = refreshDisplayProjectionForWrapWidth(
      view,
      horizontalViewportColumns(view, viewportWidth),
      viewportWidth,
    )
    if (!changed) return false

    resetContentWidthScan(view)
    view.rows.lastRenderedRowsKey = ''
    updateVirtualizerRows(view)
    return true
  }
}
