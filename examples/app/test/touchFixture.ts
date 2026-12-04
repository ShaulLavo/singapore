import { test as base, type JSHandle } from '@playwright/test'
import type { Editor } from './fixtures/touch-fixture'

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
