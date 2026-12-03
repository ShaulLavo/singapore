import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    ...browserTestTimeouts,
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
