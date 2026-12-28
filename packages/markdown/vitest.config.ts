import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'

export default defineConfig({
  test: {
    projects: [
      {
        // The derivation is pure and parses real grammars, so it wants node, not a DOM.
        test: {
          name: 'node',
          environment: 'node',
          include: ['test/replacements.test.ts', 'test/authoring.test.ts'],
        },
      },
      {
        test: {
          name: 'dom',
          environment: 'happy-dom',
          include: [
            'test/preview.test.ts',
            'test/headings.test.ts',
            'test/staleProjection.test.ts',
          ],
        },
      },
      {
        test: {
          name: 'browser',
          ...browserTestTimeouts,
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }, { browser: 'webkit' }],
          },
          include: ['test/**/*.browser.test.ts'],
        },
      },
    ],
  },
})
