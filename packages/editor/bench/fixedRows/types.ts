import type {
  DocumentSession,
  DocumentSessionChange,
  DocumentSessionSelectionRange,
  DocumentSessionApplyEditsOptions,
  Point,
  TextEdit,
  DocumentTextSnapshot,
  resolveSelection,
} from '@singapore-editor/core'
import type { EditorScrollPosition } from '../../src/scroll'

export type EditorSelection = ReturnType<typeof resolveSelection>

export type EditorOptions = {
  readonly defaultText?: string
  readonly session?: DocumentSession
  readonly readOnly?: boolean
  readonly ariaLabel?: string
  readonly fontFamily?: string
  readonly fontSize?: number
  readonly lineHeight?: number
  readonly tabSize?: number
  readonly plugins?: readonly EditorPlugin[]
  readonly onChange?: (snapshot: DocumentTextSnapshot, change: DocumentSessionChange | null) => void
  readonly onPluginError?: (error: unknown, plugin: EditorPlugin) => void
}

export type EditorState = {
  readonly length: number
  readonly cursor: Point
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly isDirty: boolean
}

export type SelectionOptions = { readonly reveal?: boolean }

/** Per-view operations available to a plugin. Plugin lifetime belongs to the host. */
export interface EditorPluginContext {
  readonly scrollElement: HTMLDivElement
  readonly content: HTMLDivElement
  readonly lineHeight: number
  readonly tabSize: number
  readonly readOnly: boolean
  readonly visibleRows: readonly EditorRow[]
  getState(): EditorState
  getTextSnapshot(): DocumentTextSnapshot
  getSelections(): readonly EditorSelection[]
  setSelection(anchor: number, head?: number, options?: SelectionOptions): void
  setSelections(
    selections: readonly DocumentSessionSelectionRange[],
    options?: SelectionOptions,
  ): void
  edit(edits: TextEdit | readonly TextEdit[], options?: DocumentSessionApplyEditsOptions): boolean
  insertText(text: string): boolean
  deleteBackward(): boolean
  deleteForward(): boolean
  undo(): boolean
  redo(): boolean
  focus(): void
  range(from: number, to?: number): Range | null
  textOffsetFromPoint(x: number, y: number): number | null
  offsetByRows(offset: number, distance: number): number
  getScrollPosition(): Required<EditorScrollPosition>
  setScrollPosition(position: EditorScrollPosition): void
  dispatchCommand(command: string): boolean
  requestLayout(): void
}

/** A definition can be reused. Each activation owns the state of one editor. */
export type EditorPlugin = {
  readonly name?: string
  activate(editor: EditorPluginContext): EditorPluginView
}

export type EditorUpdate = {
  readonly kind: 'document' | 'edit' | 'selection' | 'viewport' | 'plugins'
  readonly change: DocumentSessionChange | null
}

export type EditorPluginView = {
  readonly commands?: Readonly<Record<string, () => boolean>>
  readonly multipleSelections?: boolean
  readonly rowMap?: EditorRowMap
  keydown?(event: KeyboardEvent): boolean
  pointerdown?(event: PointerEvent): boolean
  update?(update: EditorUpdate): void
  dispose?(): void
}

/** The single producer of a view's visible row order, for example a fold map. */
export type EditorRowMap = {
  readonly count: number
  bufferRow(displayRow: number): number
  displayRow(bufferRow: number): number
  reveal?(bufferRow: number): void
}

/** Offsets and row numbers are zero-based. The end excludes the line break. */
export type EditorRow = {
  readonly row: number
  readonly start: number
  readonly end: number
  readonly element: HTMLDivElement
}
