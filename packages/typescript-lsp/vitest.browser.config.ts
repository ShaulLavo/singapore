import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import { workspaceRoot } from '../../scripts/workspace-root.ts'
import { browserTestResponses } from '../../scripts/browser-test-responses.ts'
import { qualificationFile, type QualificationReport } from './test/parity/browserWorker.ts'
import { paritySourceIdentity } from './test/parity/source.ts'

const qualificationDir = process.env.TYPESCRIPT_QUALIFICATION_DIR
const require = createRequire(import.meta.url)
const typeScriptRoot = dirname(require.resolve('typescript-api/package.json'))
const rustRoot = dirname(require.resolve('ts-rust-wasm/package.json'))

export default defineConfig({
  plugins: [browserTestResponses()],
  server: { fs: { allow: [workspaceRoot, typeScriptRoot, rustRoot] } },
  optimizeDeps: { include: ['typescript-api', 'uwasi', 'ts-rust-wasm/core'] },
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
        typescriptQualificationReport: ({ context }, report: QualificationReport) => {
          const engine = context.browser()?.browserType().name()
          if (!qualificationDir || !engine)
            throw new TypeError('Expected a qualification directory and browser engine')
          const path = join(qualificationDir, qualificationFile(engine, report))
          mkdirSync(qualificationDir, { recursive: true })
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
