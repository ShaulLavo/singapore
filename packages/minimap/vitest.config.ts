import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    browser: {
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
      commands: {
        wheelOverMinimap: async ({ iframe, page }, selector: string, delta: number) => {
          await iframe.locator(selector).hover()
          await page.mouse.wheel(0, delta)
        },
      },
    },
    environment: 'happy-dom',
  },
})
