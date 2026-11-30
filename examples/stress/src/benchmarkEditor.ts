export {
  Editor,
  createBracketMatchPlugin,
  createDocumentLinkPlugin,
  createMergeConflictPlugin,
  createOccurrenceHighlightPlugin,
} from '@singapore-editor/dom'
export type {
  EditorInitialPaintEvent,
  EditorPlugin,
  EditorViewContributionInput,
} from '@singapore-editor/dom'
export {
  createEditorBufferSession,
  createEditorTextBuffer,
  editorThemeFromVscodeTheme,
  pointToOffset,
} from '@singapore-editor/core'
export type { EditorTextBuffer } from '@singapore-editor/core'
export { createEditorDocumentAnalysis, createError } from '@singapore-editor/core/internals'
export type { EditorDocumentAnalysis } from '@singapore-editor/core/internals'
