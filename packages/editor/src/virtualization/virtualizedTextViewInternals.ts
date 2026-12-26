import type { EditorDisposable, SelectionAffinity, EditorTokenStore } from '@singapore-editor/core'
import type {
  DocumentPaintCapture,
  DocumentPaintRow,
  PaintSnapshot,
  SavedDocumentPaint,
} from '../paint/documentPaint'
import type { encodePaintSnapshot, SavedPaint, SavedPaintRow } from '../paint/paintSnapshot'
import type { MountedPaintSnapshot } from './paint/documentPaintRows'
import type { EditorSizing } from './viewport/editorHeight'
import type { ScheduledFrame } from '../runtime/scheduleFrame'
import type { CaretBlink } from './caretBlink'
import type { WrapAdvance, WrapBreak } from './projection/displayProjectionTypes'
import type { GlyphAdvances } from './projection/glyphAdvances'
import type { HighlightOverlayRange } from './highlightOverlay'
import type { ScrollViewport } from './viewport/scrollViewport'
import type { FoldMarkerSource } from './foldMarkerSource'
import type { InlineMap } from '../text/inlineMap'
import type { EditorGutterContribution, EditorGutterWidthContext } from '../plugins'

import type { BrowserTextMetrics } from './browserMetrics'
import type { FixedRowVirtualizer } from './viewport/fixedRowVirtualizer'
import type { SuspiciousCharacterSettings } from './virtualizedTextViewHiddenCharacters'
import type { DisplayProjection } from './projection/displayProjection'
import type { VirtualizedTextViewModelState } from './virtualizedTextViewModel'
import type { RowTokenPainter } from './rowTokenPainter'
import type {
  EditorCursorLineHighlightOptions,
  EditorTokenPainting,
  HiddenCharactersMode,
  HighlightRegistry,
  MountedVirtualizedTextRow,
  ReadonlyMountedVirtualizedTextRow,
  TokenGroup,
  VirtualizedFoldMarker,
  VirtualizedTextViewRowPositioning,
  VirtualizedTextViewScrollMode,
  VirtualizedTextViewOptions,
  VirtualizedTextRowDecoration,
  VirtualizedTextHighlightStyle,
} from './virtualizedTextViewTypes'

export type CreateRangeOptions = {
  readonly scrollIntoView?: boolean
}

export type VirtualizedStoredSelection = {
  readonly start: number
  readonly end: number
  readonly head: number
  readonly affinity: SelectionAffinity
}

export type VirtualizedTextSelection = {
  readonly anchorOffset: number
  readonly headOffset: number
  readonly affinity?: SelectionAffinity
}

export type VirtualizedTextHighlightRange = {
  readonly start: number
  readonly end: number
}

export type { VirtualizedTextHighlightStyle } from './virtualizedTextViewTypes'

/**
 * Saving and restoring painted views: the codecs and the DOM capture and mount code behind
 * `captureSnapshot()` and `setSnapshot()`. The view keeps only the provisional-paint lifecycle;
 * `createPaintSnapshotPlugin()` supplies this, so an app that never caches paint never loads it.
 */
export type EditorPaintSnapshotSupport = {
  decode(serialized: string): PaintSnapshot | null
  readonly encodeViewport: typeof encodePaintSnapshot
  captureDocument(
    view: VirtualizedTextViewInternal,
    appearance: string,
    headings: ReadonlyMap<number, NonNullable<DocumentPaintRow['heading']>>,
  ): DocumentPaintCapture
  mountDocument(
    host: HTMLElement,
    paint: SavedDocumentPaint,
    options: { readonly width?: number },
  ): MountedPaintSnapshot | null
  paintViewportRows(view: VirtualizedTextViewInternal, paint: SavedPaint): (() => void) | null
  captureGutters(view: VirtualizedTextViewInternal): readonly SavedPaintRow['gutterCells'][] | null
}

export type VirtualizedTextHighlightGroup = {
  readonly name: string
  readonly highlight: Highlight | null
  ranges: readonly VirtualizedTextHighlightRange[]
  style: VirtualizedTextHighlightStyle
  registered: boolean
  signature: string
  paintRanges?: readonly VirtualizedTextHighlightRange[]
  twins?: Map<string, VirtualizedTextHighlightGroup>
}

export type SameLineTokenEdit = {
  readonly rowIndex: number
  readonly editedRowPatchedInPlace: boolean
  readonly kind?: 'same-line' | 'multi-line'
}

/**
 * Viewport, sizing, virtualizer, wrap, font-metrics, gutter-width, and horizontal width-scan state.
 * Allocated once at view construction; mutated by layout/viewport/measurement modules.
 */
export interface VirtualizedViewViewportState {
  readonly scroll: ScrollViewport
  readonly virtualizer: FixedRowVirtualizer
  sizing: EditorSizing | null
  scrollMode: VirtualizedTextViewScrollMode
  readonly rowPositioning: VirtualizedTextViewRowPositioning
  readonly longLineChunkSize: number
  readonly longLineChunkThreshold: number
  readonly horizontalOverscanColumns: number
  readonly onViewportChange: VirtualizedTextViewOptions['onViewportChange'] | null
  wrapEnabled: boolean
  wrapBreak: WrapBreak
  /** The measured-width wrap in the projection's config, when the face is proportional. */
  wrapAdvance: WrapAdvance | null
  readonly styledRowFaces: Map<string, StyledRowFace>
  readonly onStyledFaceChange: () => void
  /** The face's glyph advances while it is proportional; null keeps every estimate on columns. */
  glyphs: GlyphAdvances | null
  tabSize: number
  gutterContributions: readonly EditorGutterContribution[]
  readonly gutterWidthProvider: ((context: EditorGutterWidthContext) => number) | null
  /** Configured; the gutter applies it only while it is shown. */
  gutterLeadingInset: number
  gutterContributionWidths: ReadonlyMap<string, number>
  gutterWidthDirty: boolean
  currentGutterWidth: number
  /** The inset `currentGutterWidth` includes. */
  currentGutterLeadingInset: number
  contentWidth: number
  maxVisualColumnsSeen: number
  lastWidthScanStart: number
  lastWidthScanEnd: number
  lineHeightOverride: number | null
  rowGap: number
  metrics: BrowserTextMetrics
  /** False when the font's glyph advances differ, which retires calculated row geometry. */
  monospace: boolean
  textMetrics: BrowserTextMetrics | null
}

/**
 * Mounted row DOM, pool, display projection model, revisions, fold markers, row decorations,
 * and hidden/suspicious character display settings.
 */
export interface VirtualizedViewRowsState {
  readonly rowElements: Map<number, MountedVirtualizedTextRow>
  readonly rowPool: MountedVirtualizedTextRow[]
  model: VirtualizedTextViewModelState
  textRevision: number
  displayProjectionRevision: number
  lastRenderedRowsKey: string
  readonly cursorLineHighlight: Required<EditorCursorLineHighlightOptions>
  readonly onFoldToggle: ((marker: VirtualizedFoldMarker) => void) | null
  foldMarkers: readonly VirtualizedFoldMarker[]
  foldMarkerSource: FoldMarkerSource | null
  rowDecorations: ReadonlyMap<number, VirtualizedTextRowDecoration>
  foldMarkerByStartRow: ReadonlyMap<number, VirtualizedFoldMarker>
  foldMarkerByKey: ReadonlyMap<string, VirtualizedFoldMarker>
  hiddenCharacters: HiddenCharactersMode
  suspiciousCharacters: SuspiciousCharacterSettings
}

/**
 * Caret blink/deferred render, selection highlight registration, stored selection offsets,
 * and base inline map prior to selection-driven construct reveal.
 */
export interface VirtualizedViewSelectionState {
  readonly caretBlink: CaretBlink
  /** A caret render waiting for the next frame because the editor does not hold focus. */
  deferredCaret: ScheduledFrame | null
  readonly secondaryCaretElements: HTMLDivElement[]
  readonly selectionHighlightName: string
  selectionStart: number | null
  selectionEnd: number | null
  selectionHead: number | null
  selections: readonly VirtualizedStoredSelection[]
  /** The inline map as supplied; rows.model.inlineMap is this with the selection's constructs revealed. */
  inlineMapBase: InlineMap | null
  lastSelectionHighlightSignature: string
  selectionRenderPass: number
}

/**
 * CSS Highlight registry, token painter/store, range highlight groups, overlay mask,
 * and style-rule version tracking.
 */
export interface VirtualizedViewOverlaysState {
  readonly highlightRegistry: HighlightRegistry | null
  readonly rangeHighlightGroups: Map<string, VirtualizedTextHighlightGroup>
  highlightOverlaySnapshot: VirtualizedTextViewModelState['textSnapshot'] | null
  highlightOverlayMask: readonly HighlightOverlayRange[]
  readonly overlayBaseGroups: Map<string, VirtualizedTextHighlightGroup>
  // A range rule depends only on a group's name and style, so a repaint that moves ranges around
  // cannot change the rule set. Counting the changes that *can* — a group added, removed, or
  // restyled — is what keeps `rebuildStyleRules` off the O(groups^2) path a per-keystroke repaint
  // of many groups would otherwise put it on. Worth about 1% of a keystroke at the live group
  // count, which is smaller than it sounds and was once recorded as far larger. The benchmark and
  // correction live with the regression in test/semanticTokenRepaintCost.test.ts.
  rangeHighlightRuleVersion: number
  renderedRangeHighlightRuleVersion: number
  tokens: EditorTokenStore
  /** The palette changed since the token highlight groups were last matched to it. */
  tokenPaletteDirty: boolean
  tokenPainting: EditorTokenPainting
  tokenPainter: RowTokenPainter
  rowTokenSignatures: Map<number, string>
  tokenProjectionDirtyStartRow: number | null
  nextTokenHighlightSlotId: number
  sameLineTokenEdit: SameLineTokenEdit | null
}

/**
 * Shell DOM roots and lifecycle flags shared across all 4 virtualization state domains.
 */
export interface VirtualizedViewShell {
  disposed: boolean
  provisional: boolean
  readonly scrollElement: HTMLDivElement
  readonly contentElement: HTMLDivElement
  readonly inputElement: HTMLElement
  readonly spacer: HTMLDivElement
  readonly gutterElement: HTMLDivElement
  readonly caretLayerElement: HTMLDivElement
  readonly caretElement: HTMLDivElement
  readonly styleEl: HTMLStyleElement
  readonly highlightScope: string
}

export type ReadonlyHighlight = Readonly<{
  readonly size: number
  readonly priority: number
  readonly type: HighlightType
  readonly has: (value: AbstractRange) => boolean
  readonly entries: () => IterableIterator<[AbstractRange, AbstractRange], undefined>
  readonly keys: () => IterableIterator<AbstractRange, undefined>
  readonly values: () => IterableIterator<AbstractRange, undefined>
  readonly [Symbol.iterator]: () => IterableIterator<AbstractRange, undefined>
}>

export type ReadonlyHighlightRegistry = Readonly<{
  readonly entries?: () => IterableIterator<[string, ReadonlyHighlight], undefined>
}>

export type ReadonlyTokenGroup = Readonly<Omit<TokenGroup, 'highlight'>> & {
  readonly highlight: ReadonlyHighlight
}

export type ReadonlyScrollViewport = Readonly<
  Pick<
    ScrollViewport,
    | 'textContent'
    | 'textSpacer'
    | 'gutterSpacer'
    | 'overlay'
    | 'reservedOverlayWidth'
    | 'visibleGutterWidth'
    | 'gutterScroll'
    | 'maxScrollHeight'
    | 'paintOffsetY'
  >
>

export type ReadonlyRowVirtualizer = Readonly<
  Pick<
    FixedRowVirtualizer,
    'getSnapshot' | 'getViewportSnapshot' | 'logicalScrollTop' | 'scrollOriginForDelta'
  >
>

export type ReadonlyRowTokenPainter = Readonly<
  Pick<RowTokenPainter, 'kind' | 'paintsOverlayBase' | 'rowTokenRanges' | 'hasPaintedState'>
> & {
  readonly tokenGroups?: ReadonlyMap<string, ReadonlyTokenGroup>
}

export type ReadonlyTextSnapshot = Readonly<VirtualizedTextViewModelState['textSnapshot']>

export type ReadonlyDisplayProjection = Readonly<
  Pick<
    DisplayProjection,
    | 'supportsIncrementalRowPatch'
    | 'rowCount'
    | 'revision'
    | 'config'
    | 'diagnostics'
    | 'getRowMetrics'
    | 'getRow'
    | 'getRowTextWindow'
    | 'getRowMeasurements'
    | 'getLineText'
    | 'materializeWindow'
    | 'rowForBufferRow'
    | 'bufferRowForRow'
    | 'rowForOffset'
    | 'nextDocumentRow'
  >
> & {
  readonly textSnapshot: ReadonlyTextSnapshot | null
}

export type ReadonlyVirtualizedTextViewModelState = Readonly<
  Omit<VirtualizedTextViewModelState, 'projection' | 'textSnapshot' | 'foldMap' | 'inlineMap'>
> & {
  readonly projection: ReadonlyDisplayProjection
  readonly textSnapshot: ReadonlyTextSnapshot
  readonly foldMap: Readonly<NonNullable<VirtualizedTextViewModelState['foldMap']>> | null
  readonly inlineMap: Readonly<InlineMap> | null
}

export type { ReadonlyMountedVirtualizedTextRow } from './virtualizedTextViewTypes'

export type ReadonlyStyledRowFace = {
  readonly element: HTMLDivElement
  readonly inlineBoxes: ReadonlyMap<
    string,
    {
      readonly element: HTMLSpanElement
      readonly metrics: import('./projection/inlineLayout').InlineBoxMetrics | undefined
    }
  >
  readonly inlineResolver?: StyledRowFace['inlineResolver']
}

export type ReadonlyVirtualizedTextHighlightGroup = Readonly<
  Omit<VirtualizedTextHighlightGroup, 'highlight' | 'twins'>
> & {
  readonly highlight: ReadonlyHighlight | null
  readonly twins?: ReadonlyMap<string, ReadonlyVirtualizedTextHighlightGroup>
}

export type ReadonlyVirtualizedViewViewportState = Readonly<
  Omit<
    VirtualizedViewViewportState,
    | 'scroll'
    | 'virtualizer'
    | 'styledRowFaces'
    | 'onStyledFaceChange'
    | 'glyphs'
    | 'wrapAdvance'
    | 'gutterContributions'
  >
> & {
  readonly scroll: ReadonlyScrollViewport
  readonly virtualizer: ReadonlyRowVirtualizer
  readonly styledRowFaces: ReadonlyMap<string, ReadonlyStyledRowFace>
  readonly glyphs: Readonly<GlyphAdvances> | null
  readonly wrapAdvance: Readonly<WrapAdvance> | null
  readonly gutterContributions: readonly Readonly<EditorGutterContribution>[]
}

export type ReadonlyVirtualizedViewRowsState = Readonly<
  Omit<VirtualizedViewRowsState, 'rowElements' | 'rowPool' | 'model' | 'foldMarkerSource'>
> & {
  readonly rowElements: ReadonlyMap<number, ReadonlyMountedVirtualizedTextRow>
  readonly rowPool: readonly ReadonlyMountedVirtualizedTextRow[]
  readonly model: ReadonlyVirtualizedTextViewModelState
  readonly foldMarkerSource: Readonly<FoldMarkerSource> | null
}

export type ReadonlyVirtualizedViewSelectionState = Readonly<
  Omit<
    VirtualizedViewSelectionState,
    'caretBlink' | 'deferredCaret' | 'secondaryCaretElements' | 'inlineMapBase'
  >
> & {
  readonly secondaryCaretElements: readonly HTMLDivElement[]
  readonly inlineMapBase: Readonly<InlineMap> | null
}

export type ReadonlyVirtualizedViewOverlaysState = Readonly<
  Omit<
    VirtualizedViewOverlaysState,
    | 'highlightRegistry'
    | 'rangeHighlightGroups'
    | 'overlayBaseGroups'
    | 'highlightOverlaySnapshot'
    | 'tokens'
    | 'rowTokenSignatures'
    | 'tokenPainter'
  >
> & {
  readonly highlightRegistry: ReadonlyHighlightRegistry | null
  readonly rangeHighlightGroups: ReadonlyMap<string, ReadonlyVirtualizedTextHighlightGroup>
  readonly overlayBaseGroups: ReadonlyMap<string, ReadonlyVirtualizedTextHighlightGroup>
  readonly highlightOverlaySnapshot: ReadonlyTextSnapshot | null
  readonly tokens: Readonly<EditorTokenStore>
  readonly rowTokenSignatures: ReadonlyMap<number, string>
  readonly tokenPainter: ReadonlyRowTokenPainter
}

export interface VirtualizedTextViewInternal extends VirtualizedViewShell {
  readonly viewport: VirtualizedViewViewportState
  readonly rows: VirtualizedViewRowsState
  readonly selection: VirtualizedViewSelectionState
  readonly overlays: VirtualizedViewOverlaysState
}

/** Read-only access across all four virtualization domains (e.g. pure geometry queries). */
export interface ReadonlyVirtualizedView extends Readonly<VirtualizedViewShell> {
  readonly viewport: ReadonlyVirtualizedViewViewportState
  readonly rows: ReadonlyVirtualizedViewRowsState
  readonly selection: ReadonlyVirtualizedViewSelectionState
  readonly overlays: ReadonlyVirtualizedViewOverlaysState
}

/** Narrow view granting mutation rights only to `viewport` state. */
export interface ViewportDomainView extends Readonly<VirtualizedViewShell> {
  readonly viewport: VirtualizedViewViewportState
  readonly rows: ReadonlyVirtualizedViewRowsState
  readonly selection: ReadonlyVirtualizedViewSelectionState
  readonly overlays: ReadonlyVirtualizedViewOverlaysState
}

/** Narrow view granting mutation rights only to `rows` state. */
export interface RowsDomainView extends Readonly<VirtualizedViewShell> {
  readonly viewport: ReadonlyVirtualizedViewViewportState
  readonly rows: VirtualizedViewRowsState
  readonly selection: ReadonlyVirtualizedViewSelectionState
  readonly overlays: ReadonlyVirtualizedViewOverlaysState
}

/** Narrow view granting mutation rights only to `selection` state. */
export interface SelectionDomainView extends Readonly<VirtualizedViewShell> {
  readonly viewport: ReadonlyVirtualizedViewViewportState
  readonly rows: ReadonlyVirtualizedViewRowsState
  readonly selection: VirtualizedViewSelectionState
  readonly overlays: ReadonlyVirtualizedViewOverlaysState
}

/** Narrow view granting mutation rights only to `overlays` state. */
export interface OverlaysDomainView extends Readonly<VirtualizedViewShell> {
  readonly viewport: ReadonlyVirtualizedViewViewportState
  readonly rows: ReadonlyVirtualizedViewRowsState
  readonly selection: ReadonlyVirtualizedViewSelectionState
  readonly overlays: VirtualizedViewOverlaysState
}

export type StyledRowFace = {
  readonly element: HTMLDivElement
  readonly observer: EditorDisposable
  readonly inlineBoxes: Map<
    string,
    {
      readonly element: HTMLSpanElement
      readonly observer: EditorDisposable
      metrics: import('./projection/inlineLayout').InlineBoxMetrics | undefined
    }
  >
  inlineResolver?: {
    readonly base: GlyphAdvances
    readonly resolve: import('./projection/inlineLayout').InlineBoxMetricsResolver
  }
}
