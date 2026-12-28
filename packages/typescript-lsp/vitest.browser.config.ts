import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import { workspaceRoot } from '../../scripts/workspace-root.ts'
import { browserTestResponses } from '../../scripts/browser-test-responses.ts'
import { TypeScriptVersion } from './src/version.ts'
import { paritySourceIdentity } from './test/parity/source.ts'

const qualificationDir = process.env.TYPESCRIPT_QUALIFICATION_DIR
const require = createRequire(import.meta.url)
const typeScriptRoot = dirname(require.resolve('typescript-api/package.json'))

export default defineConfig({
  plugins: [browserTestResponses()],
  server: { fs: { allow: [workspaceRoot, typeScriptRoot] } },
  optimizeDeps: { include: ['typescript-api', 'uwasi'] },
  test: {
    ...browserTestTimeouts,
    provide: { typescriptQualification: Boolean(qualificationDir) },
    include: ['test/**/*.browser.test.ts'],
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      viewport: { width: 800, height: 600 },
      provider: playwright(),
      instances: [
        { browser: 'chromium' },
        { browser: 'firefox', include: ['test/parity.browser.test.ts'] },
        { browser: 'webkit', include: ['test/parity.browser.test.ts'] },
      ],
      commands: {
        typescriptQualificationReport: ({ context }, major: number, report: unknown) => {
          const engine = context.browser()?.browserType().name()
          if (
            !qualificationDir ||
            !engine ||
            (major !== TypeScriptVersion.Six && major !== TypeScriptVersion.Seven)
          ) {
            throw new TypeError(
              'Expected a qualification directory, browser engine and compiler major',
            )
          }
          mkdirSync(qualificationDir, { recursive: true })
          const path = join(qualificationDir, `${engine}-${major}.json`)
          writeFileSync(path, JSON.stringify(report, null, 2) + '\n')
        },
        typescriptParityBrowserRuntime: ({ context, page }) => {
          const browser = context.browser()
          if (!browser) throw new TypeError('Browser runtime is unavailable')
          return {
            engine: browser.browserType().name(),
            version: browser.version(),
            workers: page.workers().map((worker) => worker.url()),
            source: paritySourceIdentity(),
          }
        },
      },
    },
  },
})
