import {
  defaultEditorPacks,
  defineEditorFeature,
  markdownPack,
  type EditorFeature,
  type EditorKit,
} from '@singapore-editor/dom'
import {
  MARKDOWN_PLUGIN_NAME,
  createMarkdownPlugin,
  reconfigureMarkdownPlugin,
  type MarkdownPluginOptions,
} from '@singapore-editor/markdown'

export type { MarkdownMode, MarkdownPluginOptions } from '@singapore-editor/markdown'

export function markdownFeature(options: MarkdownPluginOptions = {}): EditorFeature {
  return defineEditorFeature({
    name: MARKDOWN_PLUGIN_NAME,
    options,
    create: createMarkdownPlugin,
    reconfigure: reconfigureMarkdownPlugin,
  })
}

export function markdownEditor(options: MarkdownPluginOptions = {}): EditorKit {
  const authoring = options.mode !== 'preview' && (options.authoring ?? true)
  return {
    name: 'markdown',
    defaults: {
      languageId: 'markdown',
      inputKind: 'prose',
      wordWrap: true,
      wordWrapBreak: 'word',
      keymap: { packs: authoring ? defaultEditorPacks.concat(markdownPack) : defaultEditorPacks },
    },
    features: [markdownFeature({ ...options, authoring })],
  }
}
