import type { EditorPreparedDocumentPayload } from './preparedDocument'
import type {
  EditorPreparedDocumentBorrowOptions,
  EditorSyntaxDocumentStartOptions,
} from './language/syntaxController'
import type { EditorSyntaxPipeline } from './language/syntaxPipeline'
import type { EditorSessionOptions } from './types'
import { editorBufferSession } from './documentController'
import type { DocumentSession } from '@singapore-editor/core'
import {
  recordEditorPerformanceDiagnostic,
  type EditorDocumentAnalysis,
} from '@singapore-editor/core/internals'

export function borrowEditorDocumentSyntax(
  syntax: EditorSyntaxPipeline,
  source: EditorSyntaxDocumentStartOptions,
  {
    preparedDocument,
    documentConfigurationTag = [],
    highlighterConfigurationTag = [],
    structuralConfigurationTag = [],
  }: EditorSessionOptions,
  tabSize: Pick<EditorPreparedDocumentBorrowOptions, 'configuredTabSize' | 'tabSizePolicy'>,
): EditorPreparedDocumentPayload | null {
  if (!preparedDocument) return null

  return preparedDocument.borrow(
    syntax.preparedDocumentMatch(source, {
      ...tabSize,
      documentConfigurationTag,
      highlighterConfigurationTag,
      structuralConfigurationTag,
    }),
  )
}

export function recordEditorDocumentAttachment(prepared: EditorPreparedDocumentPayload | null) {
  recordEditorPerformanceDiagnostic('editor.document.attach', {
    prepared: prepared !== null,
    structural: preparedTransferStage(prepared?.structural),
    highlighter: preparedTransferStage(prepared?.highlighter),
  })
}

function preparedTransferStage(
  transfer: { readonly readyResult: unknown } | null | undefined,
): 'absent' | 'pending' | 'ready' {
  if (!transfer) return 'absent'
  return transfer.readyResult ? 'ready' : 'pending'
}

export function requireAnalysisBuffer(
  session: DocumentSession,
  analysis?: EditorDocumentAnalysis | null,
): void {
  if (analysis && analysis.buffer !== editorBufferSession(session)?.buffer)
    throw new TypeError('Document analysis must reference the attached buffer')
}
