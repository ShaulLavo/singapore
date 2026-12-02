import * as lspApi from '@singapore-editor/lsp'
import { describe, expect, it } from 'vitest'
import { diagnosticHighlightGroups, summarizeDiagnostics } from '../src'

// @singapore-editor/lsp owns diagnostic counting and highlighting, and its suite tests them.
describe('TypeScript LSP diagnostics', () => {
  it('re-exports the shared language server diagnostic helpers', () => {
    expect(summarizeDiagnostics).toBe(lspApi.summarizeDiagnostics)
    expect(diagnosticHighlightGroups).toBe(lspApi.diagnosticHighlightGroups)
  })
})
