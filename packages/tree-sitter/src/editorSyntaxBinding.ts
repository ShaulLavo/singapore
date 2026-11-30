import type { EditorPluginContext } from '@singapore-editor/dom'

export const editorSyntaxBinding = {
  async load() {
    const { createEditorSyntaxController } = await import('@singapore-editor/dom')
    return createEditorSyntaxController
  },
} satisfies Parameters<EditorPluginContext['registerSyntaxProvider']>[1]
