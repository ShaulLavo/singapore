import { createEditorTextBuffer, type EditorSyntaxProvider } from '@singapore-editor/core'
import { createEditorDocumentAnalysis } from '@singapore-editor/core/internals'

export function retainHighlighter(provider: EditorSyntaxProvider, text: string) {
  const buffer = createEditorTextBuffer(text)
  const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'doc.ts' })
  const session = analysis.borrowStructural({
    provider,
    languageId: 'typescript',
    includeHighlights: true,
    syntaxMode: 'full',
  })
  if (!session) {
    analysis.dispose()
    throw new TypeError('The syntax operation must admit the document')
  }
  return {
    buffer,
    session,
    dispose: () => {
      session.dispose()
      analysis.dispose()
    },
  }
}
