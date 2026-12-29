import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright'
import { MAIN_TS } from '../src/examples/playground/sample'
import { hasChromium, startPreview, type Preview } from './preview'

const minimapStep = '6-minimap'
const steps = ['5-typescript', minimapStep]
const sevenWorker = /\/typescriptRust\.worker/i
const rustModule = /\/ts_rust[^/]*\.wasm/i
const otherCompiler = /\/(?:typescript(?:Lsp|7)\.worker|tsrs-lsp[^/]*\.wasm)/i

function errorText(host: Locator) {
  return host.evaluate((element) =>
    Array.from(CSS.highlights)
      .filter(([name]) => name.includes('typescript-lsp-error'))
      .flatMap(([, ranges]) => Array.from(ranges))
      .filter((range) => element.contains(range.startContainer))
      .map(String),
  )
}

async function checkImport(page: Page, step: string) {
  const host = page.locator(`[data-playground-step="${step}"] .playground-host`)
  await host.scrollIntoViewIfNeeded()
  await expect.poll(() => errorText(host)).toEqual(["'two'"])
  expect(await host.locator('.editor-minimap').count()).toBe(step === minimapStep ? 1 : 0)
  await host.locator('.editor-virtualized-input').focus()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(MAIN_TS.replace("'two'", '2'))
  await expect.poll(() => host.textContent()).toContain('twice(2)')
  await expect.poll(() => errorText(host)).toEqual([])
}

describe.skipIf(!hasChromium())('TypeScript playground', () => {
  let preview: Preview
  beforeAll(async () => {
    preview = await startPreview()
  })
  afterAll(async () => {
    await preview?.stop()
  })

  test('the default worker checks edits against the imported function without JSPI', async ({
    onTestFinished,
  }) => {
    const page = await preview.browser.newPage()
    onTestFinished(() => page.close())
    const unexpected: string[] = []
    page.context().on('request', (request) => {
      if (otherCompiler.test(request.url())) unexpected.push(request.url())
    })
    await page.route(sevenWorker, async (route) => {
      const response = await route.fetch()
      const body =
        'Object.defineProperties(WebAssembly, {promising: {value: undefined}, Suspending: {value: undefined}});\n' +
        (await response.text())
      await route.fulfill({ response, body })
    })
    await page.goto(`${preview.base}/docs/start-here/playground/`)
    for (const step of steps) await checkImport(page, step)
    const workers = page.workers().filter((worker) => sevenWorker.test(worker.url()))
    expect(workers).toHaveLength(steps.length)
    for (const worker of workers)
      expect(await worker.evaluate(() => typeof Reflect.get(WebAssembly, 'promising'))).toBe(
        'undefined',
      )
    expect(unexpected).toEqual([])
  })

  test('each step shows a failed compiler download under its editor', async ({
    onTestFinished,
  }) => {
    const page = await preview.browser.newPage()
    onTestFinished(() => page.close())
    await page.context().route(rustModule, (route) => route.fulfill({ status: 503 }))
    await page.goto(`${preview.base}/docs/start-here/playground/`)
    for (const step of steps) {
      const status = page.locator(`[data-playground-step="${step}"] figcaption[role="status"]`)
      await status.scrollIntoViewIfNeeded()
      await expect.poll(() => status.innerText()).toMatch(/TypeScript 7.*503/i)
    }
  })
})
