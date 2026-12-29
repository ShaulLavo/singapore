import { createPluginFactory } from '@singapore-editor/dom/internals'
import type { EditorPlugin } from '@singapore-editor/dom'
import type { TypeScriptLspPlugin, TypeScriptLspPluginOptions } from './types'
import { createTypeScriptLspPlugin as createBaseTypeScriptLspPlugin } from './plugin'
import { createTypeScriptLspWorkerOwner } from './workerOwner'
import { sameOptions, TypeScriptPluginOptions } from './pluginOptions'
import { TypeScriptVersion } from './version'

const installations = new WeakMap<EditorPlugin, TypeScriptPluginOptions>()

/** Type checking and completions. Supply a URI for plain text and a workspace to share files. */
export const typescriptLsp = createPluginFactory<TypeScriptLspPluginOptions>({
  name: 'editor.typescript-lsp',
  equals: sameOptions,
  create(options) {
    const live = new TypeScriptPluginOptions(options)
    const plugin = createTypeScriptLspPlugin(live.bind())
    installations.set(plugin, live)
    return plugin
  },
  reconfigure: (plugin, next) => installations.get(plugin)?.update(next) ?? false,
})

export function createTypeScriptLspPlugin(
  options: TypeScriptLspPluginOptions = {},
): TypeScriptLspPlugin {
  const { engine, workerFactory } = options
  return createBaseTypeScriptLspPlugin({
    ...options,
    // The owner's own onError stays unset: the connection reports the crash, with its reason.
    workerFactory: (version) =>
      createTypeScriptLspWorkerOwner(
        version === TypeScriptVersion.Six
          ? { version, workerFactory }
          : { version, engine, workerFactory },
      ),
  })
}
