import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import type { CDPSession } from '@playwright/test'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import type { BrowserCommand } from 'vitest/node'

const proofRowScreenshot: BrowserCommand<[hostId: string]> = async ({ iframe }, hostId) => {
  const row = iframe.locator(`#${hostId} [data-editor-virtual-row="0"]`)
  const image = await row.screenshot({ animations: 'disabled' })
  return image.toString('base64')
}

let profiling: CDPSession | null = null

const proofType: BrowserCommand<[text: string]> = async ({ page }, text) => {
  await page.keyboard.type(text)
}

const proofFailDictionaryFetchOnce: BrowserCommand = async ({ page }) => {
  await page.route('**/english.trie.gz*', (route) => route.fulfill({ status: 503 }), {
    times: 1,
  })
}

const proofProfileStart: BrowserCommand = async ({ page }) => {
  const session = await page.context().newCDPSession(page)
  profiling = session
  await session.send('Profiler.enable')
  await session.send('Profiler.start')
}

const proofProfileStop: BrowserCommand = async () => {
  if (!profiling) return []
  const { profile } = await profiling.send('Profiler.stop')
  await profiling.detach()
  profiling = null
  return profile.nodes
    .toSorted((a, b) => (b.hitCount ?? 0) - (a.hitCount ?? 0))
    .slice(0, 20)
    .map((node) => ({
      function: node.callFrame.functionName,
      url: node.callFrame.url,
      samples: node.hitCount,
    }))
}

const proofPaste: BrowserCommand<[text: string]> = async ({ page, iframe }, text) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await iframe
    .locator('body')
    .evaluate(async (_, value) => navigator.clipboard.writeText(value), text)
  await page.keyboard.press('ControlOrMeta+v')
}

const browser = (instances: { browser: 'chromium' | 'firefox' | 'webkit'; name?: string }[]) => ({
  enabled: true,
  headless: true,
  viewport: { width: 800, height: 600 },
  fileParallelism: false,
  provider: playwright(),
  commands: {
    proofRowScreenshot,
    proofType,
    proofFailDictionaryFetchOnce,
    proofProfileStart,
    proofProfileStop,
    proofPaste,
  },
  instances,
})

export default defineConfig({
  // The worker imports it; discovering it mid-run makes Vite reload the page under a running test.
  optimizeDeps: { include: ['cspell-trie-lib'] },
  test: {
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          include: ['test/**/*.test.ts'],
          exclude: ['test/**/*.browser.test.ts', 'test/plugin.test.ts'],
        },
      },
      {
        test: {
          name: 'dom',
          environment: 'happy-dom',
          include: ['test/plugin.test.ts'],
        },
      },
      {
        // The real worker, real syntax and real keyboard input.
        test: {
          name: 'browser',
          ...browserTestTimeouts,
          include: ['test/**/*.browser.test.ts'],
          exclude: ['test/paint.browser.test.ts', 'test/service.browser.test.ts'],
          browser: browser([{ browser: 'chromium' }]),
        },
      },
      {
        // Not part of `test`: run with `bun run bench:typing`.
        test: {
          name: 'typing-cost',
          ...browserTestTimeouts,
          include: ['bench/typing.browser.test.ts'],
          browser: browser([{ browser: 'chromium' }]),
        },
      },
      {
        // Wavy lines are where engines disagree about highlight paint; workers and DecompressionStream
        // are checked in each engine too.
        test: {
          name: 'engines',
          ...browserTestTimeouts,
          include: ['test/paint.browser.test.ts', 'test/service.browser.test.ts'],
          browser: browser([
            { browser: 'chromium', name: 'engines-chromium' },
            { browser: 'firefox', name: 'engines-firefox' },
            { browser: 'webkit', name: 'engines-webkit' },
          ]),
        },
      },
    ],
  },
})
