import { browserPollTimeout, browserTestTimeout } from '../../scripts/browser-test-timeouts.ts'
import { defineConfig, devices } from '@playwright/test'
import { join } from 'node:path'
import { playwrightAppServer } from './playwrightServer.ts'

const app = await playwrightAppServer('SINGAPORE_APP_PROD_E2E_PORT')

export default defineConfig({
  timeout: browserTestTimeout,
  expect: { timeout: browserPollTimeout },
  outputDir: process.env.FREGAT_EVIDENCE_ROOT
    ? join(process.env.FREGAT_EVIDENCE_ROOT, 'playwright-prod')
    : 'test-results/prod',
  testDir: 'test',
  testMatch: '**/*.prod.spec.ts',
  webServer: {
    command: `bun run preview -- --host ${app.host} --port ${app.port} --strictPort`,
    reuseExistingServer: false,
    wait: { stdout: app.readyOutput },
  },
  use: {
    baseURL: app.origin,
  },
  projects: [
    {
      name: 'webkit-desktop-prod',
      use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'webkit-mobile-prod',
      use: {
        ...devices['iPhone 13'],
        browserName: 'webkit',
        viewport: { width: 390, height: 844 },
      },
    },
  ],
})
