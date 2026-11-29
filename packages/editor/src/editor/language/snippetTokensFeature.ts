import { createEditorCapabilityToken, type EditorPluginHost } from '../../plugins'
import type { EditorDisposable } from '../../runtime/disposables'
import type { EditorHighlighterProvider } from '../../syntax/highlighter'
import { createSnippetDocument } from '../../document/model/snippetDocument'
import type { EditorSyntaxLanguageId, EditorSyntaxProvider } from '../../syntax/session'
import { createEditorDocumentAnalysis } from '../../document/analysis/documentAnalysis'
import type { EditorToken } from '../../tokens'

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
  const notify = (): void => {
    for (const listener of listeners) listener()
  }
  return {
    tokenize: (text, languageId) => tokenizeSnippet(pluginHost, sources, text, languageId),
    onDidChangeProviders: (listener) => {
      listeners.add(listener)
      const registration = pluginHost.onDidChangeHighlightProviders(listener)
      return {
        dispose: () => {
          listeners.delete(listener)
          registration.dispose()
        },
      }
    },
    addSource: (source) => {
      const registered = { ...source }
      sources.push(registered)
      notify()
      return {
        dispose: () => {
          const index = sources.indexOf(registered)
          if (index < 0) return
          sources.splice(index, 1)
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
    for (const provider of structural) {
      const audience = analysis.contributions.createAudience()
      const task = analysis.contributions.request(
        provider.operation,
        { languageId, includeHighlights: true, syntaxMode: 'full' },
        { kind: 'latest', audience },
      )
      const outcome = await task.settled
      audience.dispose()
      if (outcome.kind === 'failed') throw outcome.failure
      if (outcome.kind === 'completed') return folded.submittedTokens(outcome.result.tokens)
    }
    return []
  } finally {
    analysis.dispose()
  }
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
