import {
  createTreeSitterLanguagePlugin,
  type TreeSitterLanguageContribution,
  type TreeSitterLanguagePluginOptions,
} from '@singapore-editor/tree-sitter'
import type { EditorPlugin } from '@singapore-editor/dom'

// Share inert definitions across renders. Each activation gets its provider from the view.
const defaults = new WeakMap<TreeSitterLanguageContribution, EditorPlugin>()

export function createLanguagePlugin(
  root: TreeSitterLanguageContribution,
  dependencies: readonly TreeSitterLanguageContribution[],
  name: string,
  options?: TreeSitterLanguagePluginOptions,
): EditorPlugin {
  const shared = options === undefined && defaults.get(root)
  if (shared) return shared
  const plugin = {
    ...createTreeSitterLanguagePlugin([root].concat(dependencies), {
      ...options,
      name: options?.name ?? name,
    }),
    primaryLanguage: root,
  }
  if (!options) defaults.set(root, plugin)
  return plugin
}
