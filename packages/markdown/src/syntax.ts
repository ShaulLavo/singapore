import type { EditorDisposable } from '@singapore-editor/core'
import { EditorDisposableStore } from '@singapore-editor/core/internals'
import { createEditorSyntaxController, type EditorPluginContext } from '@singapore-editor/dom'
import {
  createTreeSitterSyntaxProvider,
  createTreeSitterWorkerOwner,
  type TreeSitterLanguageContribution,
} from '@singapore-editor/tree-sitter'
import grammar from 'tree-sitter-md/tree-sitter-markdown.wasm?url'
import resolver from 'tree-sitter-md/tree-sitter-md.wasm?url'
import math from 'tree-sitter-md/tree-sitter-markdown-math.wasm?url'

const MARKDOWN_LANGUAGE = {
  id: 'markdown',
  wasmUrl: grammar,
  extraWasmUrls: { resolver, math },
} satisfies TreeSitterLanguageContribution

export function mountMarkdownSyntax(context: EditorPluginContext): EditorDisposable {
  const cleanup = new EditorDisposableStore()
  const workerOwner = createTreeSitterWorkerOwner()
  cleanup.add({ dispose: () => void workerOwner.dispose() })
  try {
    const provider = createTreeSitterSyntaxProvider({ workerOwner })
    cleanup.add(provider.registerLanguage(MARKDOWN_LANGUAGE))
    cleanup.add(context.registerSyntaxProvider(provider, createEditorSyntaxController))
    return cleanup
  } catch (error) {
    cleanup.dispose()
    throw error
  }
}
