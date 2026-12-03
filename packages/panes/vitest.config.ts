import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import type { BrowserCommand } from 'vitest/node'

const startPaneDrag: BrowserCommand<[]> = async ({ iframe, page }) => {
  const box = await iframe.locator('[data-editor-pane-handle]').boundingBox()
  if (!box) throw new Error('Missing pane handle')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y)
}

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'dom',
          environment: 'happy-dom',
          exclude: ['test/**/*.browser.test.ts'],
        },
      },
      {
        test: {
          name: 'browser',
          ...browserTestTimeouts,
          include: ['test/**/*.browser.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
            commands: {
              startPaneDrag,
              nudgePanePointer: async ({ iframe, page }) => {
                const box = await iframe.locator('[data-editor-pane-handle]').boundingBox()
                if (box) await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2)
              },
              stopPaneDrag: async ({ page }) => page.mouse.up(),
            },
          },
        },
      },
    ],
  },
})
