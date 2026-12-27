export {
  Editor,
  definePlugin,
  syntaxHighlighting,
  type HighlightRequest,
  type HighlightSource,
  type HighlightingOptions,
  textInput,
  type EditorDiagnostic,
  type PluginOptions,
  type PluginDefinition,
  type PluginScope,
  type PluginFactory,
  type EditorOptions,
  type EditorPatch,
  type PluginInput,
  type PluginRegistration,
  type EditorPlugin,
} from '@singapore-editor/dom'
export { bracketMatching, documentLinks, occurrenceHighlight } from './codePlugins'
export {
  lineNumbers,
  folding,
  type LineGutterPluginOptions,
  type FoldGutterPluginOptions,
  type FoldingOptions,
} from '@singapore-editor/gutters'
export type { EditorTheme } from '@singapore-editor/core'
