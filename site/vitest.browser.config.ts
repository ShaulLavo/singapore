import { browserTestTimeouts } from '../scripts/browser-test-timeouts.ts'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { ...browserTestTimeouts, include: ['tests/**/*.browser.ts'], hookTimeout: 30_000 },
})
