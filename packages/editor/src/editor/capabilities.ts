import type { EditorDisposable } from '@singapore-editor/core'
import { disposableOnce } from '../runtime/disposables'
import type { EditorContributionLifetime } from './contributionLifetime'
import {
  createSnippetTokensFeature,
  EDITOR_SNIPPET_TOKENS_FEATURE,
} from './language/snippetTokensFeature'
import { registerBuiltInPasteHandlers } from './input/pasteHandlers'
import { EditorLanguageFeatureRegistry } from './language/featureRegistry'
import type {
  EditorPluginHost,
  EditorCapabilityToken,
  EditorLanguageFeatureSelector,
  EditorLanguageFeatureToken,
} from '../plugins'

export class EditorCapabilities {
  constructor(
    pluginHost: EditorPluginHost,
    private readonly contributionLifetime: EditorContributionLifetime,
  ) {
    this.editorFeatures.set(EDITOR_SNIPPET_TOKENS_FEATURE, createSnippetTokensFeature(pluginHost))
    this.editorFeatureTokensById.set(
      EDITOR_SNIPPET_TOKENS_FEATURE.id,
      EDITOR_SNIPPET_TOKENS_FEATURE,
    )
    // Into the same channel a plugin registers into, so what ships and what a host adds are asked
    // in one order rather than one of them being a fallback the other cannot get in front of.
    registerBuiltInPasteHandlers(this.languageFeatures)
  }

  private readonly editorFeatures = new Map<EditorCapabilityToken<unknown>, unknown>()

  private readonly editorFeatureTokensById = new Map<string, EditorCapabilityToken<unknown>>()

  readonly languageFeatures = new EditorLanguageFeatureRegistry()

  registerFeature<T>(token: EditorCapabilityToken<T>, feature: T): EditorDisposable {
    if (this.editorFeatureTokensById.has(token.id)) {
      throw new Error(`Editor feature already registered: ${token.id}`)
    }

    this.editorFeatures.set(token, feature)
    this.editorFeatureTokensById.set(token.id, token)

    return this.contributionLifetime.claim(
      disposableOnce(() => this.unregisterFeature(token, feature)),
    )
  }

  registerLanguageFeatureProvider<T>(
    token: EditorLanguageFeatureToken<T>,
    selector: EditorLanguageFeatureSelector,
    provider: T,
  ): EditorDisposable {
    return this.contributionLifetime.claim(
      this.languageFeatures.register(token, selector, provider),
    )
  }

  private unregisterFeature<T>(token: EditorCapabilityToken<T>, feature: T): void {
    if (this.editorFeatures.get(token) !== feature) return

    this.editorFeatures.delete(token)
    this.editorFeatureTokensById.delete(token.id)
  }

  /** A capability a plugin registered on this editor, such as spellcheck; null while none has. */
  getFeature<T>(token: EditorCapabilityToken<T>): T | null {
    if (this.editorFeatures.has(token)) {
      return (this.editorFeatures.get(token) as T | undefined) ?? null
    }

    const registeredToken = this.editorFeatureTokensById.get(token.id)
    if (!registeredToken) return null

    return (this.editorFeatures.get(registeredToken) as T | undefined) ?? null
  }
}
