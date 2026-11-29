import type { DisplayTextRowSource } from '../../text/displayTransforms'
import type { TextReadSnapshot } from '../../document/model/documentTextSnapshot'
import type { SelectionAffinity } from '../../text/selections'
import type { BracketInfo, EditorSyntaxLanguageId } from '../../syntax/session'
import type { EditorTokenStore } from '../../syntax/tokenStore'
import type { TextContent } from '../../text/textContent'
import type { EditorSyntaxThemeColor, EditorTheme, EditorThemeType } from '../../theme'
import type { BrowserTextMetrics } from '../../virtualization/browserMetrics'
import type { FixedRowVisibleRange } from '../../virtualization/viewport/fixedRowVirtualizer'
import type { VirtualizedFoldMarker } from '../../virtualization/virtualizedTextViewTypes'
import type {
  DocumentChangesSinceSyncPoint,
  DocumentLogicalRevisionScope,
  DocumentSyncPoint,
} from '../../document/model/editChain'
import type { EditorSyntaxStatus } from '../types'

export type EditorResolvedSelection = {
  readonly anchorOffset: number
  readonly headOffset: number
  readonly startOffset: number
  readonly endOffset: number
  readonly affinity: SelectionAffinity
}

/** `idle` before any document and `loading` while its highlight runs; the rest are settled. */
export type EditorInitialHighlightStatus =
  | 'idle'
  | 'loading'
  | 'painted'
  | 'plain'
  | 'degraded'
  | 'error'

export type EditorInitialPaintEvent =
  | {
      readonly phase: 'text'
      readonly documentId: string | null
      readonly documentGeneration: number
      readonly textVersion: number
    }
  | {
      readonly phase: 'highlight-settled'
      readonly documentId: string | null
      readonly documentGeneration: number
      readonly textVersion: number
      readonly status: Exclude<EditorInitialHighlightStatus, 'idle' | 'loading'>
    }

export type EditorTokenStyleJSON = {
  readonly color?: string
  readonly backgroundColor?: string
  readonly fontStyle?: 'normal' | 'italic'
  readonly fontWeight?: string | number
  readonly textDecoration?: string
}

export type EditorThemeJSON = {
  readonly type?: EditorThemeType
  readonly backgroundColor?: string
  readonly foregroundColor?: string
  readonly gutterBackgroundColor?: string
  readonly gutterForegroundColor?: string
  readonly caretColor?: string
  readonly minimapBackgroundColor?: string
  readonly syntax?: Readonly<Partial<Record<EditorSyntaxThemeColor, string>>>
  readonly colors?: Readonly<Record<string, string>>
}

export type EditorMountedChunkPaintPartJSON =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'control'; readonly text: string; readonly widthCells: number }
  | { readonly kind: 'refusal'; readonly text: string }

export type EditorMountedChunkPaintJSON =
  | { readonly kind: 'replayable'; readonly parts: readonly EditorMountedChunkPaintPartJSON[] }
  | { readonly kind: 'unreplayable-widget' }

export type EditorVisibleChunkSnapshot = {
  readonly sourceStartOffset: number
  readonly sourceEndOffset: number
  readonly rowLocalStart: number
  readonly rowLocalEnd: number
  readonly text: TextContent
  readonly mountedPaint: EditorMountedChunkPaintJSON
}

export type EditorVisibleChunkSnapshotJSON = Omit<EditorVisibleChunkSnapshot, 'text'> & {
  readonly text: string
}

export type EditorVisibleGutterLayoutJSON = {
  /** Empty space before the first lane; row decorations paint it, lanes start after it. */
  readonly leadingInset: number
  readonly fixedWidth: number
  readonly lanes: readonly { readonly id: string; readonly width: number }[]
}

export type EditorViewportSnapshot = {
  /** Visible top in logical editor pixels. */
  readonly scrollTop: number
  /** Continuous display-row coordinate at scrollTop, including the gap following each row. */
  readonly scrollRow: number
  readonly scrollLeft: number
  /** Logical vertical extent, including any space reserved for scrolling past the last row. */
  readonly scrollHeight: number
  readonly scrollWidth: number
  readonly clientHeight: number
  readonly clientWidth: number
  readonly borderBoxHeight?: number
  readonly borderBoxWidth?: number
  readonly visibleRange: FixedRowVisibleRange
}

export type EditorViewportSnapshotJSON = {
  readonly scrollTop: number
  readonly scrollRow: number
  readonly scrollLeft: number
  readonly scrollHeight: number
  readonly scrollWidth: number
  readonly clientHeight: number
  readonly clientWidth: number
  readonly borderBoxHeight: number | null
  readonly borderBoxWidth: number | null
  readonly visibleRange: { readonly start: number; readonly end: number }
}

export type EditorVisibleRowSnapshot = {
  readonly index: number
  readonly bufferRow: number
  readonly source: DisplayTextRowSource
  readonly injectedTextRowId?: string
  readonly metadata?: unknown
  readonly startOffset: number
  readonly endOffset: number
  readonly text: TextContent
  readonly kind: 'text'
  /** Document-backed text, including soft-wrap continuations. */
  readonly primaryText: boolean
  /** The first display segment of a document row. */
  readonly firstWrapSegment: boolean
  readonly top: number
  readonly height: number
  readonly leftSpacerWidth: number
  readonly contentCursorLine: boolean
  readonly gutterNumberCursorLine: boolean
  readonly gutterCursorLineBackgroundLaneIds: readonly string[]
  readonly mountedPaintSupport: 'replayable' | 'unreplayable-plugin-css'
  readonly chunks: readonly EditorVisibleChunkSnapshot[]
  readonly foldMarker: VirtualizedFoldMarker | null
}

export type EditorVisibleRowSnapshotJSON = {
  readonly index: number
  readonly bufferRow: number
  readonly source: DisplayTextRowSource
  readonly injectedTextRowId: string | null
  readonly startOffset: number
  readonly endOffset: number
  readonly text: string
  readonly kind: 'text'
  /** Document-backed text, including soft-wrap continuations. */
  readonly primaryText: boolean
  /** The first display segment of a document row. */
  readonly firstWrapSegment: boolean
  readonly top: number
  readonly height: number
  readonly leftSpacerWidth: number
  readonly contentCursorLine: boolean
  readonly gutterNumberCursorLine: boolean
  readonly gutterCursorLineBackgroundLaneIds: readonly string[]
  readonly mountedPaintSupport: 'replayable' | 'unreplayable-plugin-css'
  readonly chunks: readonly EditorVisibleChunkSnapshotJSON[]
  readonly foldMarker: VirtualizedFoldMarker | null
}

export type EditorVisiblePaintRunJSON = {
  /** Half-open UTF-16 offsets into the concatenated text paint parts. */
  readonly start: number
  readonly end: number
  readonly style: {
    readonly color?: string
    readonly backgroundColor?: string
    readonly textDecoration?: string
  }
}

export type EditorVisiblePaintChunkJSON = {
  readonly sourceStartOffset: number
  readonly sourceEndOffset: number
  readonly rowLocalStart: number
  readonly rowLocalEnd: number
  readonly parts: readonly EditorMountedChunkPaintPartJSON[]
  readonly replayFidelity: 'exact' | 'plain-transformed' | 'plain-core-rendered'
  readonly runs: readonly EditorVisiblePaintRunJSON[]
}

export type EditorVisiblePaintRowJSON = {
  readonly index: number
  readonly bufferRow: number
  readonly source: DisplayTextRowSource
  readonly injectedTextRowId: string | null
  /** The first display segment of a document row. */
  readonly firstWrapSegment: boolean
  readonly top: number
  readonly height: number
  readonly leftSpacerWidth: number
  readonly contentCursorLine: boolean
  readonly gutterNumberCursorLine: boolean
  readonly gutterCursorLineBackgroundLaneIds: readonly string[]
  readonly foldMarker: VirtualizedFoldMarker | null
  readonly chunks: readonly EditorVisiblePaintChunkJSON[]
}

export type EditorVisiblePaintRectangle = {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly backgroundColor: string
}

export type EditorVisiblePaintLayer = {
  readonly id: string
  readonly rectangles: readonly EditorVisiblePaintRectangle[]
}

export type EditorVisiblePaintCapture =
  | { readonly id: string; readonly status: 'pending' }
  | ({ readonly status: 'ready' } & EditorVisiblePaintLayer)

export type EditorVisibleSnapshotJSON = {
  readonly kind: 'editor-visible'
  readonly schemaVersion: 1
  readonly documentId: string | null
  readonly languageId: EditorSyntaxLanguageId | null
  readonly theme: EditorThemeJSON | null
  readonly textVersion: number
  readonly initialHighlightStatus: EditorInitialHighlightStatus
  readonly metrics: { readonly rowHeight: number; readonly characterWidth: number }
  readonly lineCount: number
  readonly contentWidth: number
  readonly totalHeight: number
  readonly gutterWidth: number
  readonly gutterLayout: EditorVisibleGutterLayoutJSON
  readonly tabSize: number
  readonly viewport: EditorViewportSnapshotJSON
  readonly rows: readonly EditorVisiblePaintRowJSON[]
  readonly paintLayers: readonly EditorVisiblePaintLayer[]
}

export type EditorVisibleSnapshot = EditorVisibleSnapshotJSON & {
  toJSON(): EditorVisibleSnapshotJSON
}

export type EditorViewSnapshotJSON = {
  readonly kind: 'editor-view'
  readonly schemaVersion: 1
  readonly documentId: string | null
  readonly languageId: EditorSyntaxLanguageId | null
  readonly theme: EditorThemeJSON | null
  readonly fullText: string
  readonly textVersion: number
  readonly initialHighlightStatus: EditorInitialHighlightStatus
  readonly lineStarts: readonly number[]
  /** Packed: token `i` spans `[starts[i], ends[i])` and is styled by `styles[styleIds[i]]`. */
  readonly tokens: {
    readonly starts: readonly number[]
    readonly ends: readonly number[]
    readonly styleIds: readonly number[]
    readonly styles: readonly EditorTokenStyleJSON[]
  }
  readonly brackets: readonly BracketInfo[]
  readonly selections: readonly EditorResolvedSelection[]
  readonly metrics: { readonly rowHeight: number; readonly characterWidth: number }
  readonly lineCount: number
  readonly contentWidth: number
  readonly totalHeight: number
  readonly gutterWidth: number
  readonly gutterLayout: EditorVisibleGutterLayoutJSON
  readonly tabSize: number
  readonly foldMarkers: readonly VirtualizedFoldMarker[]
  readonly visibleRows: readonly EditorVisibleRowSnapshotJSON[]
  readonly viewport: EditorViewportSnapshotJSON
}

// Read-only line-start access without materializing the full array; see
// LineStartsView in virtualization/lineStartIndex.ts.
export type EditorLineStartsView = {
  readonly length: number
  at(index: number): number | undefined
  indexForOffset(offset: number): number
  firstIndexAtOrAfter(offset: number): number
  toArray(): readonly number[]
}

export type EditorViewSnapshot = {
  readonly documentId: string | null
  readonly languageId: EditorSyntaxLanguageId | null
  readonly theme?: EditorTheme | null
  readonly textSnapshot: TextReadSnapshot
  readonly textVersion: number
  readonly initialHighlightStatus: EditorInitialHighlightStatus
  readonly geometryCommitted?: boolean
  readonly syntaxStatus: EditorSyntaxStatus
  /** Null until every paint contribution has committed this exact snapshot. */
  readonly paintLayers: readonly EditorVisiblePaintLayer[] | null
  readonly documentSyncPoint: DocumentSyncPoint
  readonly changesSinceDocumentSyncPoint: (
    point: DocumentSyncPoint,
    scope: DocumentLogicalRevisionScope | null,
  ) => DocumentChangesSinceSyncPoint | null
  // Materializes the full array on first read; prefer lineStartsView on
  // per-keystroke paths.
  readonly lineStarts: readonly number[]
  readonly lineStartsView: EditorLineStartsView
  readonly tokens: EditorTokenStore
  /** Bracket positions from the last structural parse, sorted by offset; empty when unavailable. */
  readonly brackets: readonly BracketInfo[]
  readonly selections: readonly EditorResolvedSelection[]
  readonly metrics: BrowserTextMetrics
  readonly lineCount: number
  readonly contentWidth: number
  readonly totalHeight: number
  readonly gutterWidth: number
  readonly gutterLayout: EditorVisibleGutterLayoutJSON
  readonly tabSize: number
  readonly foldMarkers: readonly VirtualizedFoldMarker[]
  readonly visibleRows: readonly EditorVisibleRowSnapshot[]
  readonly viewport: EditorViewportSnapshot
  /**
   * Copies mounted vertical rows and horizontal chunks. Indexed built-in tokens stay viewport-bounded;
   * an unindexed external array may be scanned once. Unsupported mounted plugin paint returns null.
   */
  toVisibleSnapshot(): EditorVisibleSnapshot | null
}
