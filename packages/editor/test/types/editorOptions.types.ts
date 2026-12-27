import {
  Editor,
  type EditorOptions,
  type EditorPatch,
  type EditorPlugin,
  type PluginInput,
  type PluginRegistration,
} from '@singapore-editor/dom'

declare const host: HTMLElement
declare const plugin: EditorPlugin
declare const enabled: boolean

const group: readonly PluginInput[] = [plugin, [enabled && plugin, null, undefined]]
const recipe = { fontSize: 14, plugins: group } satisfies EditorOptions
const initial = { ...recipe, defaultText: 'draft', readOnly: true, ariaLabel: 'Notes' }
const editor = new Editor(host, initial)
const patch: EditorPatch = { plugins: [recipe.plugins, plugin], fontSize: undefined }
editor.update(patch)
const tools: PluginRegistration = editor.add(group)
tools.replace(false)
tools.dispose()

// @ts-expect-error A patch cannot reload the text, even when the object comes from a variable.
editor.update(initial)
// @ts-expect-error A settings object goes in the editor options, not in a plugin group.
editor.update({ plugins: [recipe] })
// @ts-expect-error The registration owns plugins, never application options.
editor.add({ wordWrap: true })
// @ts-expect-error Initial session binding is not a live setting.
editor.update({ readOnly: true, session: editor.getBufferSession() })
