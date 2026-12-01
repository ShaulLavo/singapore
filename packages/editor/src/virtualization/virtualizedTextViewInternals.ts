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
import type { VirtualizedTextViewModelState } from './virtualizedTextViewModel'
import type { RowTokenPainter } from './rowTokenPainter'
import type {
  EditorCursorLineHighlightOptions,
  EditorTokenPainting,
  HiddenCharactersMode,
  HighlightRegistry,
  MountedVirtualizedTextRow,
  VirtualizedFoldMarker,
  VirtualizedTextViewRowPositioning,
  VirtualizedTextViewScrollMode,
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

export interface VirtualizedTextViewInternal {
  disposed: boolean
  provisional: boolean
  readonly scrollElement: HTMLDivElement
  readonly viewport: ScrollViewport
  readonly contentElement: HTMLDivElement
  readonly inputElement: HTMLElement
  readonly spacer: HTMLDivElement
  readonly gutterElement: HTMLDivElement
  gutterContributions: readonly EditorGutterContribution[]
  readonly gutterWidthProvider: ((context: EditorGutterWidthContext) => number) | null
  /** Configured; the gutter applies it only while it is shown. */
  gutterLeadingInset: number
  readonly caretLayerElement: HTMLDivElement
  readonly caretBlink: CaretBlink
  readonly caretElement: HTMLDivElement
  readonly secondaryCaretElements: HTMLDivElement[]
  /** A caret render waiting for the next frame because the editor does not hold focus. */
  deferredCaret: ScheduledFrame | null
  readonly styleEl: HTMLStyleElement
  readonly highlightScope: string
  readonly virtualizer: FixedRowVirtualizer
  sizing: EditorSizing | null
  scrollMode: VirtualizedTextViewScrollMode
  readonly rowPositioning: VirtualizedTextViewRowPositioning
  readonly longLineChunkSize: number
  readonly longLineChunkThreshold: number
  readonly horizontalOverscanColumns: number
  readonly onFoldToggle: ((marker: VirtualizedFoldMarker) => void) | null
  readonly onViewportChange: (() => void) | null
  readonly cursorLineHighlight: Required<EditorCursorLineHighlightOptions>
  readonly rowElements: Map<number, MountedVirtualizedTextRow>
  readonly rowPool: MountedVirtualizedTextRow[]
  readonly highlightRegistry: HighlightRegistry | null
  readonly selectionHighlightName: string
  readonly selectionHighlight: Highlight | null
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
  selectionHighlightRegistered: boolean
  model: VirtualizedTextViewModelState
  textRevision: number
  displayProjectionRevision: number
  tokens: EditorTokenStore
  /** The palette changed since the token highlight groups were last matched to it. */
  tokenPaletteDirty: boolean
  foldMarkers: readonly VirtualizedFoldMarker[]
  foldMarkerSource: FoldMarkerSource | null
  rowDecorations: ReadonlyMap<number, VirtualizedTextRowDecoration>
  foldMarkerByStartRow: ReadonlyMap<number, VirtualizedFoldMarker>
  foldMarkerByKey: ReadonlyMap<string, VirtualizedFoldMarker>
  wrapEnabled: boolean
  wrapBreak: WrapBreak
  /** The measured-width wrap in the projection's config, when the face is proportional. */
  wrapAdvance: WrapAdvance | null
  readonly styledRowFaces: Map<string, StyledRowFace>
  readonly onStyledFaceChange: () => void
  /** The face's glyph advances while it is proportional; null keeps every estimate on columns. */
  glyphs: GlyphAdvances | null
  tabSize: number
  tokenPainting: EditorTokenPainting
  tokenPainter: RowTokenPainter
  rowTokenSignatures: Map<number, string>
  tokenProjectionDirtyStartRow: number | null
  nextTokenHighlightSlotId: number
  selectionStart: number | null
  selectionEnd: number | null
  selectionHead: number | null
  selections: readonly VirtualizedStoredSelection[]
  /** The inline map as supplied; model.inlineMap is this with the selection's constructs revealed. */
  inlineMapBase: InlineMap | null
  lastSelectionHighlightSignature: string
  lastRenderedRowsKey: string
  selectionRenderPass: number
  gutterContributionWidths: ReadonlyMap<string, number>
  gutterWidthDirty: boolean
  currentGutterWidth: number
  /** The inset `currentGutterWidth` includes. */
  currentGutterLeadingInset: number
  contentWidth: number
  maxVisualColumnsSeen: number
  lastWidthScanStart: number
  lastWidthScanEnd: number
  sameLineTokenEdit: SameLineTokenEdit | null
  lineHeightOverride: number | null
  rowGap: number
  metrics: BrowserTextMetrics
  /** False when the font's glyph advances differ, which retires calculated row geometry. */
  monospace: boolean
  textMetrics: BrowserTextMetrics | null
  hiddenCharacters: HiddenCharactersMode
  suspiciousCharacters: SuspiciousCharacterSettings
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
