import {
  defaultEditorPacks,
  markdownPack,
  type EditorKeymapOptions,
  type EditorPlugin,
} from '@singapore-editor/dom'
import { createPluginFactory } from '@singapore-editor/dom/internals'
import {
  MARKDOWN_PLUGIN_NAME,
  MarkdownMode,
  createMarkdownPlugin,
  reconfigureMarkdownPlugin,
  type MarkdownPluginOptions,
} from '@singapore-editor/markdown'

export { MarkdownMode, type MarkdownPluginOptions }

/** Markdown projection and commands without changing the caller's view settings. */
export const markdown = createPluginFactory<MarkdownPluginOptions>({
  name: MARKDOWN_PLUGIN_NAME,
  requiresReadOnly: ({ mode }) => mode === MarkdownMode.preview,
  create: createMarkdownPlugin,
  reconfigure: reconfigureMarkdownPlugin,
})

const editing = { packs: defaultEditorPacks.concat(markdownPack) }
const reading = { packs: defaultEditorPacks }

/** Spread these options into your editor, or take just the plugin list. */
export function markdownEditor(options: MarkdownPluginOptions = {}): {
  languageId: 'markdown'
  inputKind: 'prose'
  wordWrap: boolean
  wordWrapBreak: 'word'
  keymap: EditorKeymapOptions
  plugins: EditorPlugin[]
} {
  const authoring = options.mode !== MarkdownMode.preview && (options.authoring ?? true)
  return {
    languageId: 'markdown',
    inputKind: 'prose',
    wordWrap: true,
    wordWrapBreak: 'word',
    keymap: authoring ? editing : reading,
    plugins: [markdown({ ...options, authoring })],
  }
}
