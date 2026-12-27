import { createPluginFactory } from '@singapore-editor/dom/internals'
import type { TypeScriptLspPlugin, TypeScriptLspPluginOptions } from './types'
import { createTypeScriptLspPlugin as createBaseTypeScriptLspPlugin } from './plugin'
import { createTypeScriptLspWorkerOwner } from './workerOwner'

/** Type checking and completions. Supply a URI for plain text and a workspace to share files. */
export const typescriptLsp = createPluginFactory<TypeScriptLspPluginOptions>({
  name: 'editor.typescript-lsp',
  create: createTypeScriptLspPlugin,
})

export function createTypeScriptLspPlugin(
  options: TypeScriptLspPluginOptions = {},
): TypeScriptLspPlugin {
  return createBaseTypeScriptLspPlugin({
    ...options,
    // The owner's own onError stays unset: the connection reports the crash, with its reason.
    workerFactory: () => createTypeScriptLspWorkerOwner({ workerFactory: options.workerFactory }),
  })
}
