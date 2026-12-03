import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inputPage } from '../input-runtime.mjs'

let browser: Browser
let directory: string
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'stress-input-page-'))
  await writeFile(
    join(directory, 'index.html'),
    '<!doctype html><script type="module" src="/app.js"></script>',
  )
  await writeFile(join(directory, 'app.js'), 'globalThis.__stress = { served: true }\n')
  browser = await chromium.launch({ headless: true })
}, 20_000)
afterAll(async () => {
  await browser?.close()
  if (directory) await rm(directory, { recursive: true, force: true })
})

test('serves the input benchmark page and its assets from the runtime directory', async () => {
  const { page, context } = await inputPage(browser, { directory }, 'native')
  try {
    expect(await page.evaluate(() => (globalThis as { __stress?: unknown }).__stress)).toEqual({
      served: true,
    })
    expect(await page.evaluate(async () => (await fetch('/missing.js')).status)).toBe(404)
  } finally {
    await context.close()
  }
})
