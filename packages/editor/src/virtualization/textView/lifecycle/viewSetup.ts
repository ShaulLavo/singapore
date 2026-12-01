import { isTextareaElement } from '../../../dom'
import { CaretBlink } from '../../caretBlink'
import { ScrollViewport } from '../../viewport/scrollViewport'
import { glyphAdvancesFor } from '../../projection/glyphAdvances'
import { normalizeTabSize } from '@singapore-editor/core/internals'
import { createStringTextSnapshot, EditorTokenStore } from '@singapore-editor/core'
import type { EditorGutterWidthContext } from '../../../plugins'

import { applyEditorTheme } from '../../../theme'
import { measureBrowserTextFace, type BrowserTextMetrics } from '../../browserMetrics'
import { FixedRowVirtualizer } from '../../viewport/fixedRowVirtualizer'
import {
  DEFAULT_OVERSCAN,
  DEFAULT_SELECTION_HIGHLIGHT,
  createInputElement,
  createScrollElement,
  createVirtualizerOptions,
  getDefaultHighlightRegistry,
  normalizeChunkSize,
  normalizeChunkThreshold,
  normalizeHorizontalOverscan,
  normalizeGutterLeadingInset,
  normalizeRowGap,
  normalizeRowHeight,
  fontFamilyValue,
  fontSizeValue,
  setFontVariable,
  setStyleValue,
  normalizeScrollMode,
} from '../../virtualizedTextViewHelpers'
import {
  createRowTokenPainter,
  normalizeTokenPainting,
  resolveTokenPainterKind,
} from '../../rowTokenPainter'
import {
  DEFAULT_SUSPICIOUS_SETTINGS,
  normalizeHiddenCharactersMode,
} from '../../virtualizedTextViewHiddenCharacters'
import { createEditContext, type EditorEditContext } from '../../editContext'
import { createVirtualizedTextViewModel } from '../../virtualizedTextViewModel'
import { applySizingStyle, sizedScrollMode } from '../../virtualizedTextViewLayout'
import { applyRowHeight } from '../../virtualizedTextViewRows'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import type {
  EditorCursorLineHighlightOptions,
  VirtualizedTextViewOptions,
  VirtualizedTextViewScrollMode,
} from '../../virtualizedTextViewTypes'

let nextHighlightScope = 0

const DEFAULT_CURSOR_LINE_HIGHLIGHT: Required<EditorCursorLineHighlightOptions> = {
  gutterNumber: false,
  gutterBackground: true,
  rowBackground: true,
}

function normalizeGutterWidthProvider(
  gutterWidth: VirtualizedTextViewOptions['gutterWidth'],
): ((context: EditorGutterWidthContext) => number) | null {
  if (typeof gutterWidth === 'function') return gutterWidth
  if (gutterWidth === undefined) return null

  return () => gutterWidth
}

export function setScrollModeAttribute(
  element: HTMLElement,
  scrollMode: VirtualizedTextViewScrollMode,
): void {
  element.dataset.editorScrollMode = scrollMode
}

export function updateGutterScrollMode(
  view: Pick<VirtualizedTextViewInternal, 'viewport' | 'rows'>,
  mode: NonNullable<VirtualizedTextViewOptions['gutterScroll']>,
): boolean {
  if (!view.viewport.scroll.setGutterScroll(mode)) return false
  view.rows.lastRenderedRowsKey = ''
  return true
}

/** Host-given metrics are taken as they are, monospace included; otherwise the font is measured. */
export function measuredTextFace(
  element: HTMLElement,
  textMetrics: BrowserTextMetrics | null,
): { readonly metrics: BrowserTextMetrics; readonly monospace: boolean } {
  if (textMetrics) return { metrics: textMetrics, monospace: true }
  const face = measureBrowserTextFace(element)
  return { metrics: face, monospace: face.monospace }
}

function normalizeCursorLineHighlight(
  options: EditorCursorLineHighlightOptions | undefined,
): Required<EditorCursorLineHighlightOptions> {
  return {
    gutterNumber: options?.gutterNumber ?? DEFAULT_CURSOR_LINE_HIGHLIGHT.gutterNumber,
    gutterBackground: options?.gutterBackground ?? DEFAULT_CURSOR_LINE_HIGHLIGHT.gutterBackground,
    rowBackground: options?.rowBackground ?? DEFAULT_CURSOR_LINE_HIGHLIGHT.rowBackground,
  }
}

export function createViewState(
  container: HTMLElement,
  options: VirtualizedTextViewOptions,
  onStyledFaceChange: VirtualizedTextViewInternal['viewport']['onStyledFaceChange'],
): { readonly view: VirtualizedTextViewInternal; readonly editContext: EditorEditContext | null } {
  const overscan = options.overscan ?? DEFAULT_OVERSCAN
  const gutterContributions = options.gutterContributions ?? []
  const gutterWidthProvider = normalizeGutterWidthProvider(options.gutterWidth)

  const styleEl = container.ownerDocument.createElement('style')
  const scrollElement = createScrollElement(container, options.className)
  const highlightScope = `editor-highlight-${nextHighlightScope++}`
  scrollElement.setAttribute('data-editor-highlight-scope', highlightScope)
  // Before the first measurement, so the metrics are read from the face the host asked for.
  setFontVariable(scrollElement, '--editor-font-size', fontSizeValue(options.fontSize))
  setFontVariable(scrollElement, '--editor-font-family', fontFamilyValue(options.fontFamily))
  if (options.theme !== undefined) applyEditorTheme(scrollElement, options.theme)
  const lineHeightOverride = options.lineHeight ?? options.rowHeight ?? null
  if (lineHeightOverride !== null) {
    setStyleValue(
      scrollElement,
      '--editor-row-height',
      `${normalizeRowHeight(lineHeightOverride)}px`,
    )
  }
  const textMetrics = options.textMetrics ?? null
  const measuredFace = measuredTextFace(scrollElement, textMetrics)
  const measuredMetrics = measuredFace.metrics
  const rowHeight = normalizeRowHeight(lineHeightOverride ?? measuredMetrics.rowHeight)
  const rowGap = normalizeRowGap(options.rowGap)
  const sizing = options.sizing ?? null
  const scrollMode = sizedScrollMode(sizing, rowHeight, normalizeScrollMode(options.scrollMode))
  const rowPositioning = options.rowPositioning ?? 'transform'
  const inputElement = createInputElement(
    container,
    options.inputRoute ?? 'textarea',
    options.inputLabel,
    options.inputKind,
  )
  const viewport = new ScrollViewport(scrollElement, { gutterScroll: options.gutterScroll })
  const contentElement = viewport.textContent
  const spacer = viewport.textSpacer
  const gutterElement = container.ownerDocument.createElement('div')
  const caretLayerElement = container.ownerDocument.createElement('div')
  const caretElement = container.ownerDocument.createElement('div')
  const longLineChunkSize = normalizeChunkSize(options.longLineChunkSize)
  const longLineChunkThreshold = normalizeChunkThreshold(
    options.longLineChunkThreshold,
    longLineChunkSize,
  )
  const tabSize = normalizeTabSize(options.tabSize)
  const virtualizer = new FixedRowVirtualizer({
    ...createVirtualizerOptions(rowHeight, overscan, rowGap, scrollMode, options.scrollPastEnd),
    scheduler: options.workScheduler,
  })
  const initialTextSnapshot = createStringTextSnapshot('')
  const initialInjectedTextRows = options.injectedTextRows ?? []
  const initialModel = createVirtualizedTextViewModel({
    textSnapshot: initialTextSnapshot,
    foldMap: null,
    inlineMap: null,
    injectedTextRows: initialInjectedTextRows,
    wrapColumn: null,
    tabSize,
  })

  const editContext = isTextareaElement(inputElement) ? null : createEditContext(inputElement)
  const highlightRegistry = options.highlightRegistry ?? getDefaultHighlightRegistry()
  const tokenPainting = normalizeTokenPainting(options.tokenPainting)
  const initialTokenPainterKind = resolveTokenPainterKind(
    tokenPainting,
    highlightRegistry,
    scrollMode,
    null,
    0,
    0,
  )
  const view: VirtualizedTextViewInternal = {
    disposed: false,
    provisional: false,
    scrollElement,
    contentElement,
    inputElement,
    spacer,
    gutterElement,
    caretLayerElement,
    caretElement,
    secondaryCaretElements: [],
    styleEl,
    highlightScope,
    viewport: {
      scroll: viewport,
      virtualizer,
      sizing,
      scrollMode,
      rowPositioning,
      longLineChunkSize,
      longLineChunkThreshold,
      horizontalOverscanColumns: normalizeHorizontalOverscan(options.horizontalOverscanColumns),
      onViewportChange: options.onViewportChange ?? null,
      wrapEnabled: options.wrap ?? false,
      wrapBreak: options.wrapBreak ?? 'character',
      wrapAdvance: null,
      styledRowFaces: new Map(),
      onStyledFaceChange,
      glyphs: measuredFace.monospace ? null : glyphAdvancesFor(scrollElement),
      tabSize,
      gutterContributions,
      gutterWidthProvider,
      gutterLeadingInset: normalizeGutterLeadingInset(options.gutterLeadingInset),
      gutterContributionWidths: new Map(),
      gutterWidthDirty: true,
      currentGutterWidth: 0,
      currentGutterLeadingInset: 0,
      contentWidth: 0,
      maxVisualColumnsSeen: 0,
      lastWidthScanStart: 0,
      lastWidthScanEnd: -1,
      lineHeightOverride,
      rowGap,
      metrics: { ...measuredMetrics, rowHeight },
      monospace: measuredFace.monospace,
      textMetrics,
    },
    rows: {
      rowElements: new Map(),
      rowPool: [],
      model: initialModel,
      textRevision: 0,
      displayProjectionRevision: 0,
      lastRenderedRowsKey: '',
      cursorLineHighlight: normalizeCursorLineHighlight(options.cursorLineHighlight),
      onFoldToggle: options.onFoldToggle ?? null,
      foldMarkers: [],
      foldMarkerSource: null,
      rowDecorations: new Map(),
      foldMarkerByStartRow: new Map(),
      foldMarkerByKey: new Map(),
      hiddenCharacters: normalizeHiddenCharactersMode(options.hiddenCharacters),
      suspiciousCharacters: DEFAULT_SUSPICIOUS_SETTINGS,
    },
    selection: {
      caretBlink: new CaretBlink(caretLayerElement),
      deferredCaret: null,
      selectionHighlightName: options.selectionHighlightName ?? DEFAULT_SELECTION_HIGHLIGHT,
      selectionHighlight: null,
      selectionHighlightRegistered: false,
      selectionStart: null,
      selectionEnd: null,
      selectionHead: null,
      selections: [],
      inlineMapBase: null,
      lastSelectionHighlightSignature: '',
      selectionRenderPass: 0,
    },
    overlays: {
      highlightRegistry,
      rangeHighlightGroups: new Map(),
      highlightOverlaySnapshot: null,
      highlightOverlayMask: [],
      overlayBaseGroups: new Map(),
      rangeHighlightRuleVersion: 0,
      // Behind the live version, so the first rebuild always writes.
      renderedRangeHighlightRuleVersion: -1,
      tokens: EditorTokenStore.empty(),
      tokenPaletteDirty: true,
      tokenPainting,
      tokenPainter: null as unknown as VirtualizedTextViewInternal['overlays']['tokenPainter'],
      rowTokenSignatures: new Map(),
      tokenProjectionDirtyStartRow: null,
      nextTokenHighlightSlotId: 0,
      sameLineTokenEdit: null,
    },
  }

  view.overlays.tokenPainter = createRowTokenPainter(view, initialTokenPainterKind)
  scrollElement.style.setProperty('--editor-gutter-width', '0px')
  scrollElement.style.setProperty('--editor-tab-size', String(tabSize))
  setScrollModeAttribute(scrollElement, scrollMode)
  applySizingStyle(scrollElement, sizing)
  scrollElement.dataset.editorRowPositioning = rowPositioning
  scrollElement.dataset.editorTokenPainting = initialTokenPainterKind
  applyRowHeight(view, rowHeight)
  gutterElement.className = 'editor-virtualized-gutter'
  caretLayerElement.className = 'editor-virtualized-caret-layer'
  caretElement.className = 'editor-virtualized-caret'
  caretElement.hidden = true
  caretLayerElement.appendChild(caretElement)
  if (gutterContributions.length > 0 || gutterWidthProvider) {
    viewport.gutterSpacer.appendChild(gutterElement)
  }
  spacer.appendChild(caretLayerElement)
  scrollElement.appendChild(inputElement)

  return { view, editContext }
}
