import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { preview } from 'vite'

const scenarios = {
  basicSetup,
  code,
  grammar,
  typescript,
  markdown,
  composer,
  snapshot,
  patch,
  live,
}
const root = process.argv[2]
assert(root, 'Pass a built umbrella fixture root')

const server = await preview({ root, configFile: false, preview: { host: '127.0.0.1', port: 0 } })
let browser
try {
  const address = server.httpServer.address()
  assert(address && typeof address === 'object', 'Preview must bind a loopback port')
  browser = await chromium.launch({ headless: true })
  for (const [scenario, verify] of Object.entries(scenarios)) {
    const page = await browser.newPage()
    const errors = []
    const requests = []
    page.on('request', (request) => requests.push(request.url()))
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`)
    })
    try {
      await page.goto(`http://127.0.0.1:${address.port}/?scenario=${scenario}`)
      await verify(page)
      const fetchedGrammar =
        (scenario === 'basicSetup' || scenario === 'code') &&
        requests.some((url) => new URL(url).pathname.endsWith('.wasm'))
      assert(!fetchedGrammar, 'Plain editors must not fetch a grammar')
      await page.evaluate(() => window.umbrellaFixture.dispose())
      await page.locator('.editor-virtualized').first().waitFor({ state: 'detached' })
      assert.deepEqual(errors, [], `${scenario} must load and run without errors`)
      console.log(`Verified ${scenario}`)
    } catch (error) {
      const content = (await page.locator('main').textContent())?.slice(0, 300)
      throw new Error(
        `Umbrella fixture ${scenario} failed. Page errors: ${errors.join(', ')}. Text: ${content}`,
        { cause: error },
      )
    } finally {
      await page.close()
    }
  }
} finally {
  try {
    await browser?.close()
  } finally {
    await new Promise((resolve, reject) =>
      server.httpServer.close((error) => (error ? reject(error) : resolve())),
    )
  }
}

async function basicSetup(page) {
  const input = page.locator('.editor-virtualized-input')
  await input.waitFor({ state: 'attached' })
  await visibleText(page, 'nested')
  const label = page.locator('.editor-virtualized-line-number').first()
  assert.equal(await label.evaluate((node) => getComputedStyle(node).counterSet), 'editor-line 1')
  assert.match(
    await label.evaluate((node) => getComputedStyle(node, '::before').content),
    /counter\(editor-line/,
  )
  await page.getByRole('button', { name: 'Collapse foldable region', exact: true }).first().click()
  await page
    .locator('.editor-virtualized-row')
    .filter({ hasText: 'nested' })
    .waitFor({ state: 'detached' })
  await input.focus()
  await page.keyboard.type('!')
  await visibleText(page, 'head!')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await page
    .locator('.editor-virtualized-row')
    .filter({ hasText: 'head!' })
    .waitFor({ state: 'detached' })
  await visibleText(page, 'head')
}

async function code(page) {
  await visibleText(page, 'const answer')
  const padding = await page
    .locator('.editor-virtualized-gutter-label')
    .first()
    .evaluate((label) => getComputedStyle(label).paddingRight)
  assert.equal(padding, '8px', 'Line gutter must load its own CSS')
}

async function grammar(page) {
  await code(page)
  await page.waitForFunction(() =>
    Array.from(CSS.highlights.values()).some((highlight) => highlight.size > 0),
  )
}

async function typescript(page) {
  await grammar(page)
  const view = page.locator('.editor-virtualized')
  assert.equal(await view.getAttribute('data-editor-theme-type'), 'dark')
  const canvas = page.locator('.editor-minimap .editor-minimap-canvas').first()
  await canvas.waitFor()
  await page.waitForFunction(() => {
    const state = window.umbrellaFixture.typescript
    if (state.errors.length) throw new Error(state.errors.join('\n'))
    return state.syntax === 'ready' && state.freshness === 'current' && state.codes.includes(2322)
  })
  const initial = await page.evaluate(() => window.umbrellaFixture.typescript)
  assert.equal(initial.language, 'typescript')
  assert(initial.connections > 0)
  assert.deepEqual(initial.errors, [])
  await page.locator('.editor-virtualized-input').press('ControlOrMeta+f')
  const find = page.locator('.editor-find-input').first()
  await find.waitFor()
  await find.press('Escape')
  await page.evaluate(() => window.umbrellaFixture.correct())
  await canvas.waitFor({ state: 'detached' })
  await visibleText(page, 'const answer: number = 42')
  await page.waitForFunction(() => {
    const state = window.umbrellaFixture.typescript
    if (state.errors.length) throw new Error(state.errors.join('\n'))
    return state.freshness === 'current' && state.codes.length === 0
  })
  const corrected = await page.evaluate(() => window.umbrellaFixture.typescript)
  assert.equal(
    corrected.connections,
    initial.connections,
    'A minimap toggle must retain the language service',
  )
  assert.deepEqual(corrected.errors, [])
}

async function markdown(page) {
  await page.locator('article h1').waitFor()
  const heading = page.locator('.editor-virtualized-row').first()
  const link = page.getByRole('link', { name: 'Visit' })
  assert.equal(
    await link.evaluate((element) => getComputedStyle(element).textDecorationLine),
    'underline',
  )
  await page.waitForFunction(
    () => document.querySelector('article h1')?.textContent === 'Hello Singapore',
  )
  await page.evaluate(() => window.umbrellaFixture.setMode('source'))
  await page.waitForFunction(
    () => document.querySelector('.editor-virtualized-row')?.textContent === '# Hello Singapore',
  )
  assert.equal(await heading.textContent(), '# Hello Singapore')
}

async function composer(page) {
  const label = page.getByText('Write a reply')
  await label.waitFor()
  assert.equal(await label.evaluate((element) => getComputedStyle(element).pointerEvents), 'none')
  const input = page.locator('.editor-virtualized-input')
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.umbrellaFixture.submissions), [
    { text: '', intent: 'submit' },
  ])
  await page.keyboard.type('hello')
  await visibleText(page, 'hello')
  await label.waitFor({ state: 'hidden' })
}

async function snapshot(page) {
  await visibleText(page, 'before')
  await visibleText(page, 'after')
  const color = await page
    .locator('.editor-diff-row-addition')
    .first()
    .evaluate((row) => getComputedStyle(row).backgroundColor)
  assert.notEqual(color, 'rgba(0, 0, 0, 0)', 'Diff rows must load their own CSS')
}

async function patch(page) {
  await snapshot(page)
  await page.locator('.editor-diff-row-hunk').getByText('3 unmodified lines').waitFor()
}

async function live(page) {
  await snapshot(page)
  const input = page.locator('.editor-virtualized-input')
  await input.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home')
  await input.press('End')
  await page.keyboard.type(' edited')
  await visibleText(page, 'after edited')

  await page.evaluate(() => window.umbrellaFixture.setMode('split'))
  await page.locator('[data-diff-pane="original"]').getByText('before', { exact: true }).waitFor()
  await page
    .locator('[data-diff-pane="modified"]')
    .getByText('after edited', { exact: true })
    .waitFor()

  await page.evaluate(() => window.umbrellaFixture.setMode(null))
  await page.locator('[data-diff-pane="original"]').waitFor({ state: 'detached' })
  await visibleText(page, 'after edited')
}

async function visibleText(page, text) {
  await page.locator('.editor-virtualized-row').filter({ hasText: text }).first().waitFor()
}
