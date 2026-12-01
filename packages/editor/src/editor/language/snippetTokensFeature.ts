import { createEditorCapabilityToken, type EditorPluginHost } from '../../plugins'
import {
  type EditorDisposable,
  type EditorHighlighterProvider,
  createSnippetDocument,
  type EditorSyntaxLanguageId,
  type EditorSyntaxProvider,
  type EditorToken,
} from '@singapore-editor/core'

import { createEditorDocumentAnalysis } from '@singapore-editor/core/internals'

export const EDITOR_SNIPPET_TOKENS_FEATURE_ID = 'editor.snippetTokens'

/**
 * Tokens for text that is not the document — a hover's fenced code, a preview — from the same
 * providers, in the same precedence, the document itself is painted by.
 */
export type EditorSnippetTokensFeature = {
  tokenize(text: string, languageId: EditorSyntaxLanguageId): Promise<readonly EditorToken[]>
  /** Fires when the providers available for snippets change. */
  onDidChangeProviders(listener: () => void): EditorDisposable
  /**
   * Lends providers the editor itself was never given. A diff paints from a backend of its own,
   * because handing the editor a language would parse the interleaved buffer; its hovers still
   * want that backend's colours.
   */
  addSource(source: EditorSnippetTokenSource): EditorDisposable
}

export type EditorSnippetTokenSource = {
  readonly highlighter?: EditorHighlighterProvider | null
  readonly syntax?: EditorSyntaxProvider | null
}

export const EDITOR_SNIPPET_TOKENS_FEATURE =
  createEditorCapabilityToken<EditorSnippetTokensFeature>(EDITOR_SNIPPET_TOKENS_FEATURE_ID)

let nextSnippetId = 1

export function createSnippetTokensFeature(
  pluginHost: EditorPluginHost,
): EditorSnippetTokensFeature {
  const sources: EditorSnippetTokenSource[] = []
  const listeners = new Set<() => void>()
  let hostRegistration: EditorDisposable | null = null
  const themeRegistrations = new Map<EditorSyntaxProvider, EditorDisposable>()
  const notify = (): void => {
    for (const listener of listeners) listener()
  }
  const syncThemeSubscriptions = (): void => {
    if (listeners.size === 0) {
      for (const registration of themeRegistrations.values()) registration.dispose()
      themeRegistrations.clear()
      hostRegistration?.dispose()
      hostRegistration = null
      return
    }
    hostRegistration ??= pluginHost.onDidChangeHighlightProviders(() => {
      syncThemeSubscriptions()
      notify()
    })
    const active = new Set<EditorSyntaxProvider>(pluginHost.getSyntaxProviders())
    for (const source of sources) {
      if (source.syntax) active.add(source.syntax)
    }
    for (const [provider, registration] of themeRegistrations) {
      if (active.has(provider)) continue
      registration.dispose()
      themeRegistrations.delete(provider)
    }
    for (const provider of active) {
      if (themeRegistrations.has(provider) || !provider.onDidChangeTheme) continue
      themeRegistrations.set(provider, provider.onDidChangeTheme(notify))
    }
  }
  return {
    tokenize: (text, languageId) => tokenizeSnippet(pluginHost, sources, text, languageId),
    onDidChangeProviders: (listener) => {
      listeners.add(listener)
      syncThemeSubscriptions()
      return {
        dispose: () => {
          listeners.delete(listener)
          syncThemeSubscriptions()
        },
      }
    },
    addSource: (source) => {
      const registered = { ...source }
      sources.push(registered)
      syncThemeSubscriptions()
      notify()
      return {
        dispose: () => {
          const index = sources.indexOf(registered)
          if (index < 0) return
          sources.splice(index, 1)
          syncThemeSubscriptions()
          notify()
        },
      }
    },
  }
}

async function tokenizeSnippet(
  pluginHost: EditorPluginHost,
  sources: readonly EditorSnippetTokenSource[],
  text: string,
  languageId: EditorSyntaxLanguageId,
): Promise<readonly EditorToken[]> {
  if (text.length === 0) return []

  const documentId = `editor-snippet-${nextSnippetId++}`
  const highlighters = sources
    .flatMap((source) => (source.highlighter ? [source.highlighter] : []))
    .concat(pluginHost.getHighlighterProviders())
  const structural = sources
    .flatMap((source) => (source.syntax ? [source.syntax] : []))
    .concat(pluginHost.getSyntaxProviders())
  if (highlighters.length > 0) {
    const tokens = await tokenizeWithHighlighters(highlighters, text, languageId, documentId)
    if (tokens !== null) return tokens
  }
  const folded = createSnippetDocument(text, 'as-document')
  const analysis = createEditorDocumentAnalysis({ buffer: folded.buffer, documentId })
  try {
    return await tokenizeWithStructuralProviders(analysis, folded, structural, languageId)
  } finally {
    analysis.dispose()
  }
}

async function tokenizeWithStructuralProviders(
  analysis: ReturnType<typeof createEditorDocumentAnalysis>,
  folded: ReturnType<typeof createSnippetDocument>,
  structural: readonly EditorSyntaxProvider[],
  languageId: EditorSyntaxLanguageId,
): Promise<readonly EditorToken[]> {
  for (const provider of structural) {
    const session = analysis.borrowStructural({
      provider,
      languageId,
      includeHighlights: true,
      syntaxMode: 'full',
    })
    if (!session) continue
    try {
      const result = await session.recolor()
      return folded.submittedTokens(result.tokens)
    } finally {
      session.dispose()
    }
  }
  return []
}

async function tokenizeWithHighlighters(
  highlighters: readonly EditorHighlighterProvider[],
  text: string,
  languageId: EditorSyntaxLanguageId,
  documentId: string,
): Promise<readonly EditorToken[] | null> {
  const submitted = createSnippetDocument(text, 'as-submitted')
  const analysis = createEditorDocumentAnalysis({ buffer: submitted.buffer, documentId })
  try {
    for (const provider of highlighters) {
      const audience = analysis.contributions.createAudience()
      const task = analysis.contributions.request(
        provider.operation,
        { languageId },
        { kind: 'latest', audience },
      )
      const outcome = await task.settled
      audience.dispose()
      if (outcome.kind === 'failed') throw outcome.failure
      if (outcome.kind === 'completed') return submitted.submittedTokens(outcome.result.tokens)
    }
  } finally {
    analysis.dispose()
  }
  return null
}
