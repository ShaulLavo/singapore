import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright'
import { MAIN_TS } from '../src/examples/playground/sample'
import { hasChromium, startPreview, type Preview } from './preview'

const minimapStep = '6-minimap'
const steps = ['5-typescript', minimapStep]
const sevenWorker = /\/typescript7\.worker/i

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

  test('the default worker checks the argument against the imported function', async ({
    onTestFinished,
  }) => {
    const page = await preview.browser.newPage()
    onTestFinished(() => page.close())
    await page.goto(`${preview.base}/docs/start-here/playground/`)
    for (const step of steps) await checkImport(page, step)
    const workers = page.workers().map((worker) => worker.url())
    expect(workers.filter((url) => sevenWorker.test(url))).toHaveLength(steps.length)
    expect(workers).not.toContainEqual(expect.stringMatching(/\/typescriptLsp\.worker/i))
  })

  test('each step shows the JSPI remedy under its editor', async ({ onTestFinished }) => {
    const page = await preview.browser.newPage()
    onTestFinished(() => page.close())
    await page.route(sevenWorker, async (route) => {
      const response = await route.fetch()
      const body =
        'Object.defineProperty(WebAssembly, "promising", { value: undefined });\n' +
        (await response.text())
      await route.fulfill({ response, body })
    })
    await page.goto(`${preview.base}/docs/start-here/playground/`)
    for (const step of steps) {
      const status = page.locator(`[data-playground-step="${step}"] figcaption[role="status"]`)
      await status.scrollIntoViewIfNeeded()
      await expect.poll(() => status.innerText()).toMatch(/TypeScript 7.*JSPI.*TypeScript 6/i)
    }
  })
})
