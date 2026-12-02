import type {
  EditorLanguageFeatureSelector,
  EditorLanguageFeatureToken,
  EditorViewContributionContext,
} from '@singapore-editor/dom'

/** The core registry, reduced to what a single-document harness needs: order of registration. */
export function providerRegistry(): Pick<
  Required<EditorViewContributionContext>,
  'registerProvider' | 'getProviders'
> {
  const providers = new Map<string, unknown[]>()
  return {
    registerProvider: <T>(
      token: EditorLanguageFeatureToken<T>,
      _selector: EditorLanguageFeatureSelector,
      provider: T,
    ) => {
      const list = providers.get(token.id) ?? []
      list.push(provider)
      providers.set(token.id, list)
      return {
        dispose: () => {
          const index = list.indexOf(provider)
          if (index !== -1) list.splice(index, 1)
        },
      }
    },
    getProviders: <T>(token: EditorLanguageFeatureToken<T>) =>
      (providers.get(token.id) ?? []) as readonly T[],
  }
}
