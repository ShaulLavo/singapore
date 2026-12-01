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
  pointToOffset,
} from '@singapore-editor/core'
export type { EditorTextBuffer } from '@singapore-editor/core'
export {
  createEditorDocumentAnalysis,
  createEditorStructuralOperation,
} from '@singapore-editor/core/internals'
export { createError } from '@singapore-editor/core'
export type { EditorDocumentAnalysis } from '@singapore-editor/core/internals'
export { createLanguageServerDocument, importVscodeTheme } from './benchmarkLanguageTools.ts'

export function registerBenchmarkSyntax(
  context: EditorPluginContext,
  operation: EditorStructuralOperation,
) {
  return context.registerSyntaxProvider({ operation }, createEditorSyntaxController)
}
