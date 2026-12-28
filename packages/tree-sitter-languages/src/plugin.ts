import {
  createTreeSitterLanguagePlugin,
  type TreeSitterLanguageContribution,
  type TreeSitterLanguagePluginOptions,
} from '@singapore-editor/tree-sitter'
import type { EditorPlugin } from '@singapore-editor/dom'
import { createPluginFactory } from '@singapore-editor/dom/internals'

type LanguageFactory = (options?: TreeSitterLanguagePluginOptions) => EditorPlugin

// Share the definition, never the provider or a cache of caller-owned options.
const factories = new WeakMap<TreeSitterLanguageContribution, LanguageFactory>()

export function createLanguagePlugin(
  root: TreeSitterLanguageContribution,
  dependencies: readonly TreeSitterLanguageContribution[],
  name: string,
  options?: TreeSitterLanguagePluginOptions,
): EditorPlugin {
  const shared = factories.get(root)
  if (shared) return shared(options)
  const languages = [root].concat(dependencies)
  const describe = (input: TreeSitterLanguagePluginOptions) => ({
    ...createTreeSitterLanguagePlugin(languages, { ...input, name: input.name ?? name }),
    primaryLanguage: root,
  })
  const factory = createPluginFactory<TreeSitterLanguagePluginOptions>({
    name,
    request: describe,
    create: describe,
  })
  factories.set(root, factory)
  return factory(options)
}
