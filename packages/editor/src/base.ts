export { Editor } from './base/editor'
export type { FoldingOptions } from './base/foldSource'
export { folding } from './base/folding'
export { shortcuts, defaultShortcuts, type Shortcut } from './base/shortcuts'
export { lineNumbers } from './base/lineNumbers'
export { multiCursor } from './base/multiCursor'
export {
  syntaxHighlighting,
  type HighlightingOptions,
  type HighlightRequest,
  type HighlightSource,
} from './base/highlighting'
export { basicSetup } from './base/basicSetup'
export type {
  EditorOptions,
  EditorPlugin,
  EditorPluginContext,
  EditorPluginView,
  EditorState,
  SelectionOptions,
  EditorRow,
  EditorRowMap,
  EditorSelection,
  EditorUpdate,
} from './base/types'
