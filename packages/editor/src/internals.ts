// Shared by first-party packages; not part of the public `@singapore-editor/dom` API.
export type { EditorBindingComponentDocumentProps } from './editor/documentOptionSync'
export {
  createEditorBindingCommands,
  type EditorBindingCommands,
} from './editor/configuration/bindingCommands'
export { alignSequences, type AlignedRegion } from './text/sequenceAlignment'
export { createPluginFactory } from './editor/configuration/pluginRequests'
