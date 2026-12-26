import type { EditorPlugin } from '@singapore-editor/dom'
import { PresenceView, type PresencePluginOptions } from './presence-view'

/** Plain options work with a standalone Editor and with shared document views. */
export function createPresencePlugin(options: PresencePluginOptions): EditorPlugin {
  return {
    name: 'editor.collaboration.presence',
    requiresRows: true,
    activate(plugin) {
      return plugin.registerViewContribution({
        createContribution: (view) => new PresenceView(view, options),
      })
    },
  }
}
