import { browserPollTimeout, browserTestTimeout } from '../../scripts/browser-test-timeouts.ts'
import { defineConfig, devices } from '@playwright/test'
import { join } from 'node:path'
import { runTempDir } from '../../scripts/run-temp-dir.ts'
import { playwrightAppServer } from './playwrightServer.ts'

if (process.env.TEST_WORKER_INDEX === undefined) {
  process.once('SIGTERM', () => {
    // Playwright's SIGINT handler shuts down the web server before the cache's exit hook.
    if (process.listenerCount('SIGINT') === 0) process.exit(143)
    process.kill(process.pid, 'SIGINT')
  })
}

const app = await playwrightAppServer('SINGAPORE_APP_E2E_PORT')
const cacheDir = runTempDir('app-e2e-vite')

export default defineConfig({
  workers: process.env.CI ? 4 : undefined,
  timeout: browserTestTimeout,
  expect: { timeout: browserPollTimeout },
  outputDir: process.env.FREGAT_EVIDENCE_ROOT
    ? join(process.env.FREGAT_EVIDENCE_ROOT, 'playwright')
    : 'test-results',
  testDir: 'test',
  testMatch: '**/*.spec.ts',
  testIgnore: '**/*.prod.spec.ts',
  webServer: {
    command: `bun run dev -- --host ${app.host} --port ${app.port} --strictPort`,
    env: { SINGAPORE_APP_E2E_VITE_CACHE_DIR: cacheDir },
    reuseExistingServer: false,
    wait: { stdout: app.readyOutput },
  },
  use: {
    baseURL: app.origin,
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: '**/mobile-*.spec.ts',
      use: devices['Desktop Chrome'],
    },
    {
      name: 'mobile-webkit',
      testMatch: '**/mobile-*.spec.ts',
      use: { ...devices['iPhone 13'], browserName: 'webkit' },
    },
    {
      name: 'mobile-chromium',
      testMatch: '**/mobile-*.spec.ts',
      use: { ...devices['iPhone 13'], browserName: 'chromium' },
    },
  ],
})
