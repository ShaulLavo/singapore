export {
  Editor,
  definePlugin,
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
  foldGutter,
  type LineGutterPluginOptions,
  type FoldGutterPluginOptions,
} from '@singapore-editor/gutters'
export type { EditorTheme } from '@singapore-editor/core'
