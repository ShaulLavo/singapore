import { createEditorSyntaxController, type EditorPluginContext } from '@singapore-editor/dom'
import type { EditorStructuralOperation } from '@singapore-editor/core/internals'

export {
  Editor,
  createEditorPreparedDocument,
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
  createEmptySyntaxResult,
  importVscodeTheme,
  pointToOffset,
} from '@singapore-editor/core'
export type { EditorTextBuffer } from '@singapore-editor/core'
export {
  createEditorDocumentAnalysis,
  createEditorStructuralOperation,
  createError,
} from '@singapore-editor/core/internals'
export type { EditorDocumentAnalysis } from '@singapore-editor/core/internals'
export { createLanguageServerDocument } from '@singapore-editor/lsp/editor'

export function registerBenchmarkSyntax(
  context: EditorPluginContext,
  operation: EditorStructuralOperation,
) {
  return context.registerSyntaxProvider({ operation }, createEditorSyntaxController)
}
