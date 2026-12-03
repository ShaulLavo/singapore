import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  optimizeDeps: {
    exclude: ['@singapore-editor/core', '@singapore-editor/dom'],
    include: ['solid-js', 'solid-js/web'],
    noDiscovery: true,
  },
  resolve: {
    conditions: ['browser'],
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'happy-dom',
          // Keep solid-js/web on the same browser runtime and owner as solid-js.
          server: { deps: { inline: ['solid-js'] } },
          include: ['test/**/*.test.ts'],
          exclude: ['test/**/*.browser.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'browser',
          ...browserTestTimeouts,
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
          include: ['test/**/*.browser.test.ts'],
        },
      },
    ],
  },
})
