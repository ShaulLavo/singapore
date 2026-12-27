import type {
  EditorPlugin,
  EditorPluginContext,
  EditorViewContributionContext,
} from '@singapore-editor/dom'

import { createHoverController, type HoverController } from './hoverController'
import { clearHoverController, setHoverController } from './hoverRegistry'

export type HoverPluginOptions = {
  readonly name?: string
  readonly classNamespace?: string
  readonly markdownCodeBackground?: boolean
}

type LiveHover = {
  readonly context: EditorViewContributionContext
  readonly controller: HoverController
}

/**
 * Creates the hover and its keyboard command for one editor. Register a provider for
 * EDITOR_HOVER_PARTICIPANT to let the editor call this factory on demand.
 */
export function createHoverPlugin(options: HoverPluginOptions = {}): EditorPlugin {
  return {
    name: options.name ?? 'editor.hover',
    requiresRows: true,
    activate: (plugin) => activateHover(plugin, options),
  }
}

function activateHover(plugin: EditorPluginContext, options: HoverPluginOptions) {
  // Per activation, so the command only walks the views of the editor that dispatched it.
  const live = new Set<LiveHover>()
  return [
    plugin.registerViewContribution({
      createContribution: (context) => {
        const controller = createHoverController({ context, ...options })
        const entry: LiveHover = { context, controller }
        live.add(entry)
        setHoverController(context.scrollElement, controller)
        return {
          update: (snapshot, kind) => controller.update(snapshot, kind),
          dispose: () => {
            live.delete(entry)
            clearHoverController(context.scrollElement, controller)
            controller.dispose()
          },
        }
      },
    }),
    plugin.registerCommandContribution({
      createContribution: (commands) =>
        commands.registerCommand('editor.action.showHover', () => {
          for (const { context, controller } of live) {
            const selection = context.getSnapshot().selections[0]
            if (!selection) continue
            if (controller.showAtOffset(selection.headOffset, { focus: true })) return true
          }
          return false
        }),
    }),
  ]
}
