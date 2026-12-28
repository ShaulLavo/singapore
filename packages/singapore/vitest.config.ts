import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import { workspaceRoot } from '../../scripts/workspace-root.ts'

export default defineConfig({
  server: { fs: { allow: [workspaceRoot] } },
  test: {
    ...browserTestTimeouts,
    include: ['test/**/*.browser.test.ts'],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [
        { browser: 'chromium' },
        {
          browser: 'firefox',
          include: ['test/firstInput.browser.test.ts', 'test/markdownInput.browser.test.ts'],
        },
        {
          browser: 'webkit',
          include: ['test/firstInput.browser.test.ts', 'test/markdownInput.browser.test.ts'],
        },
      ],
    },
  },
})
