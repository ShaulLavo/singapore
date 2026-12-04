import type { Editor } from '@singapore-editor/dom'
import { test as base, type JSHandle } from '@playwright/test'

declare global {
  interface Window {
    touchEditor?: Editor
  }
}

export const test = base.extend<{ touchEditor: JSHandle<Editor> }>({
  touchEditor: async ({ page }, use) => {
    const editor = await page.evaluateHandle(() => {
      const editor = window.touchEditor
      if (!editor) throw new Error('The touch fixture did not install an editor')
      return editor
    })
    try {
      await use(editor)
    } finally {
      await editor.dispose()
    }
  },
})
