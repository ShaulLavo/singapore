import { defineConfig, devices } from '@playwright/test'
import { join } from 'node:path'

const APP_HOST = '127.0.0.1'
const APP_PORT = 4178
const APP_ORIGIN = new URL(`http://${APP_HOST}:${APP_PORT}`).origin

export default defineConfig({
  outputDir: process.env.FREGAT_EVIDENCE_ROOT
    ? join(process.env.FREGAT_EVIDENCE_ROOT, 'playwright-prod')
    : 'test-results/prod',
  testDir: 'test',
  testMatch: '**/*.prod.spec.ts',
  webServer: {
    command: `bun run preview -- --host ${APP_HOST} --port ${APP_PORT} --strictPort`,
    reuseExistingServer: false,
    url: APP_ORIGIN,
  },
  use: {
    baseURL: APP_ORIGIN,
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
