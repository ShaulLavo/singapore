import type { EditorDisposable } from '@singapore-editor/core'
import {
  createEditorSyntaxController,
  type EditorPluginContext,
  type EditorSyntaxProviderRegistration,
} from '@singapore-editor/dom'
import {
  createViewTreeSitterProvider,
  isTreeSitterSyntaxProvider,
  retainTreeSitterFallbackLanguage,
  sharesTreeSitterRegistry,
  type TreeSitterSyntaxProvider,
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
  let fallbackRegistration: EditorSyntaxProviderRegistration | null = null
  let fallbackView:
    | (EditorDisposable & { readonly value: ReturnType<typeof createViewTreeSitterProvider> })
    | null = null
  let grammar: {
    readonly provider: TreeSitterSyntaxProvider
    readonly lease: EditorDisposable
  } | null = null
  let disposed = false
  let syncing = false
  let resyncPending = false

  const retainGrammar = (provider: TreeSitterSyntaxProvider | null) => {
    if (grammar && provider && sharesTreeSitterRegistry(grammar.provider, provider)) return
    const previous = grammar
    grammar = provider
      ? { provider, lease: retainTreeSitterFallbackLanguage(provider, MARKDOWN_LANGUAGE) }
      : null
    previous?.lease.dispose()
  }

  const syncOwnership = () => {
    const effective = context.getEffectiveSyntaxRegistration()
    if (!effective || effective.registrationId === fallbackRegistration?.registrationId) {
      fallbackView ??= context.acquireViewResource(createViewTreeSitterProvider)
      const { provider } = fallbackView.value
      retainGrammar(provider)
      fallbackRegistration ??= context.registerSyntaxProvider(
        provider,
        createEditorSyntaxController,
        { role: 'fallback' },
      )
      return
    }

    retainGrammar(isTreeSitterSyntaxProvider(effective.provider) ? effective.provider : null)
    fallbackRegistration?.dispose()
    fallbackRegistration = null
    fallbackView?.dispose()
    fallbackView = null
  }

  const sync = () => {
    if (disposed) return
    if (syncing) {
      resyncPending = true
      return
    }
    syncing = true
    try {
      do {
        resyncPending = false
        syncOwnership()
      } while (resyncPending && !disposed)
    } finally {
      syncing = false
    }
  }
  const subscription = context.onDidChangeSyntaxProviders(sync)
  const dispose = () => {
    if (disposed) return
    disposed = true
    subscription.dispose()
    fallbackRegistration?.dispose()
    retainGrammar(null)
    fallbackView?.dispose()
  }
  try {
    sync()
    return { dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
