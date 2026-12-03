import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'

export default defineConfig({
  optimizeDeps: { include: ['@singapore-editor/core > diff'] },
  test: {
    projects: [
      {
        test: {
          name: 'dom',
          environment: 'happy-dom',
          include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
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
            viewport: { width: 1440, height: 1100 },
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
            commands: {
              noteActionKey: async ({ page }, key: string) => {
                await page.keyboard.press(key)
              },
              movePointer: async ({ page }, x: number, y: number, steps = 1) => {
                const frame = page.locator('iframe[data-vitest="true"]')
                const box = (await frame.count()) > 0 ? await frame.boundingBox() : null
                await page.mouse.move((box?.x ?? 0) + x, (box?.y ?? 0) + y, { steps })
              },
            },
          },
        },
      },
    ],
  },
})
