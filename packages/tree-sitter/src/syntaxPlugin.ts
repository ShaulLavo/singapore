import { EditorDisposableStore } from '@singapore-editor/core/internals'
import type { EditorPlugin } from '@singapore-editor/dom'
import {
  attachSyntaxProvider,
  createViewTreeSitterProvider,
  retainPluginLanguage,
  type TreeSitterSyntaxProvider,
} from './syntaxProvider'
import type {
  TreeSitterLanguageContribution,
  TreeSitterLanguageRegistrationOptions,
} from './treeSitter/registry'

export type TreeSitterLanguagePluginOptions = TreeSitterLanguageRegistrationOptions & {
  readonly name?: string
  /** Share this provider with other language plugins or views. */
  readonly provider?: TreeSitterSyntaxProvider
}

export type TreeSitterSyntaxPluginOptions = {
  readonly name?: string
}

export const createTreeSitterLanguagePlugin = (
  contributions: readonly TreeSitterLanguageContribution[],
  options: TreeSitterLanguagePluginOptions = {},
): EditorPlugin => ({
  name: options.name ?? 'tree-sitter-languages',
  activate(context) {
    const registrations = new EditorDisposableStore()
    try {
      const provider =
        options.provider ??
        registrations.add(context.acquireViewResource(createViewTreeSitterProvider)).value.provider
      for (const contribution of contributions) {
        registrations.add(provider[retainPluginLanguage](contribution))
      }
      registrations.add(provider[attachSyntaxProvider](context))
      return registrations
    } catch (error) {
      registrations.dispose()
      throw error
    }
  },
})

/** Attaches a configured provider to a view for the life of the plugin. */
export const createTreeSitterSyntaxPlugin = (
  provider: TreeSitterSyntaxProvider,
  options: TreeSitterSyntaxPluginOptions = {},
): EditorPlugin => ({
  name: options.name ?? 'tree-sitter-syntax',
  activate: (context) => provider[attachSyntaxProvider](context),
})
