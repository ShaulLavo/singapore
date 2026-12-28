import type { EditorToken } from '@singapore-editor/core'
import type { Editor, EditorOptions, EditorPlugin } from '@singapore-editor/dom'
import type { DiffPreparedSyntax } from './diffSyntax'
import type { DiffRegionStore } from './regions'
import type { DiffFile, DiffRenderRow, DiffSyntaxBackend, DiffTextFile } from './types'

type SourceMetadata = Pick<DiffTextFile, 'languageId'> & { readonly path?: string }

export type DiffSnapshotSource = SourceMetadata & {
  readonly kind: 'snapshot'
  readonly original: string
  readonly modified: string
  readonly contextLines?: number
}

export type DiffPatchSource = {
  readonly kind: 'patch'
  readonly file: DiffFile
  readonly originalText?: string
  readonly modifiedText?: string
}

export type DiffLiveSource = SourceMetadata & {
  readonly kind: 'live'
  readonly original: string
}

export type DiffSource = DiffSnapshotSource | DiffPatchSource | DiffLiveSource
export type DiffPaneSide = 'original' | 'modified'
export type DiffViewMode = 'unified' | 'split'

export type DiffPaneOptions = Pick<
  EditorOptions,
  | 'theme'
  | 'fontSize'
  | 'fontFamily'
  | 'gutterLeadingInset'
  | 'plugins'
  | 'ariaLabel'
  | 'inputLabel'
  | 'hotkeys'
  | 'hotkeysParent'
  | 'keymap'
  | 'keymapContext'
>

export type DiffPaneElements = Readonly<Record<DiffPaneSide, HTMLElement>>

export type DiffPaneState = {
  readonly original: Editor
  readonly modified: Editor
  readonly elements: DiffPaneElements
}

export type DiffSplitLayout = {
  /** Return a wrapper containing both panes, or attach both panes directly and return void. */
  readonly renderPanes?: (panes: DiffPaneElements) => HTMLElement | void
  readonly onPaneStateChange?: (state: DiffPaneState | null) => void
  readonly paneOptions?: {
    /** The split creates this editor. Its font and theme follow the host unless overridden. */
    readonly original?: DiffPaneOptions
    /** Set appearance on the host editor, which remains the modified pane. */
    readonly modified?: never
  }
}

export type DiffOptions = {
  readonly source: DiffSource
  readonly mode?: DiffViewMode
  readonly regions?: DiffRegionStore
  readonly syntaxBackend?: DiffSyntaxBackend
  readonly syntaxHighlight?: boolean
  readonly borrowPreparedSyntax?: DiffPreparedSyntax
  readonly splitLayout?: DiffSplitLayout
  readonly onProjectionChange?: (projection: DiffProjection) => void
}

export type DiffSnapshotOptions = Omit<DiffOptions, 'source'> & {
  readonly source: DiffSnapshotSource | DiffPatchSource
}

export type DiffSourceLocation = {
  readonly side: DiffPaneSide
  readonly path: string
  /** One-based Git line and zero-based UTF-16 column within that line. */
  readonly line: number
  readonly column: number
  /** UTF-16 offset in the normalized full source. A partial patch may not know it. */
  readonly offset: number | null
}

type DiffSourceSpan = Omit<DiffSourceLocation, 'column'> & {
  readonly length: number
  /** Add to the displayed column to get the source column. */
  readonly columnDelta: number
}

export type DiffRowMapping = {
  readonly index: number
  readonly row: DiffRenderRow
  /** The first buffer row and its UTF-16 span. Presentation-only rows have no buffer span. */
  readonly buffer: { readonly row: number; readonly start: number; readonly end: number } | null
  readonly original: DiffSourceSpan | null
  readonly modified: DiffSourceSpan | null
}

export type DiffPaneProjection = {
  readonly text: string
  readonly rows: readonly DiffRenderRow[]
  readonly mappings: readonly DiffRowMapping[]
  /** Browser row wrapping and other plugins' rows do not change these buffer offsets. */
  sourceAtOffset(offset: number, side?: DiffPaneSide): DiffSourceLocation | null
  offsetAtSource(location: Pick<DiffSourceLocation, 'side' | 'line' | 'column'>): number | null
  readonly tokens: readonly EditorToken[]
  readonly syntaxReady: boolean
}

export type DiffProjection = {
  readonly file: DiffFile
  readonly mode: DiffViewMode
  /** Unified mode publishes both sources through this pane. */
  readonly modified: DiffPaneProjection
  readonly original: DiffPaneProjection | null
}

export type DiffPlugin = EditorPlugin & {
  configure(options: DiffOptions): boolean
  readonly originalEditor: Editor | null
  getPaneProjection(side: DiffPaneSide): DiffPaneProjection | null
  getProjection(): DiffProjection | null
  toggleRegion(key: string): void
  /** Resolves once any pending asynchronous live diff work has settled. */
  whenSettled(): Promise<void>
}
