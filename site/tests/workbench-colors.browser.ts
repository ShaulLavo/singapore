import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Page } from 'playwright'
import { highlightLexical } from '@singapore-editor/lexical'
import { createVscodeLexicalTheme } from '@singapore-editor/lexical/vscode'
import { CODE_SAMPLES } from '../src/landing/codeSamples'
import { WORKBENCH_CODE_SAMPLE } from '../src/landing/samples'
import { WORKBENCH_THEMES, workbenchDefinition } from '../src/landing/themes'
import { hasChromium, pauseGrammar, startPreview, type Preview } from './preview'

// Read the colors Chromium applies to the actual ranges. A token that resolves
// to the editor foreground looks identical to a gap between ranges.
function foregrounds(host: HTMLElement) {
  const rows = Array.from(host.querySelectorAll<HTMLElement>('[data-editor-virtual-row]')).toSorted(
    (a, b) => Number(a.dataset.editorVirtualRow) - Number(b.dataset.editorVirtualRow),
  )
  const painted = rows.map((row) => ({
    text: row.textContent,
    colors: Array<string>(row.textContent.length).fill(getComputedStyle(row).color),
  }))
  const prefix = document.createRange()
  for (const [name, group] of CSS.highlights) {
    if (!name.includes('-token-')) continue
    for (const range of group) {
      const node = range.startContainer.parentElement?.closest<HTMLElement>(
        '[data-editor-virtual-row]',
      )
      if (!node || !host.contains(node)) continue
      prefix.selectNodeContents(node)
      prefix.setEnd(range.startContainer, range.startOffset)
      const start = prefix.toString().length
      prefix.setEnd(range.endContainer, range.endOffset)
      const color = getComputedStyle(node, `::highlight(${name})`).color
      painted[rows.indexOf(node)]!.colors.fill(color, start, prefix.toString().length)
    }
  }
  return painted.map(({ text, colors }) => ({
    text,
    colors: colors.filter((_, i) => !/\s/.test(text[i]!)),
  }))
}

async function read(page: Page, phase: 'lexical' | 'tree-sitter') {
  const times = page.locator('[data-wb-times]')
  await expect.poll(() => times.getAttribute('data-phase')).toBe(phase)
  const paint = await page.locator('[data-wb-host="code"]').evaluate(foregrounds)
  expect(new Set(paint.flatMap((row) => row.colors)).size).toBeGreaterThan(2)
  return paint
}

const schemes: { id: string; colorScheme: 'light' | 'dark' }[] = WORKBENCH_THEMES.map(({ id }) => ({
  id,
  colorScheme: 'light',
}))
schemes.push({ id: 'paper', colorScheme: 'dark' })

function snippetColors(scheme: string) {
  const text = WORKBENCH_CODE_SAMPLE.trimEnd()
  const definition = workbenchDefinition('paper-' + scheme)
  const theme = createVscodeLexicalTheme(definition)
  const colors = Array<string>(text.length).fill(definition.colors!['editor.foreground']!)
  const tokens = highlightLexical(text, { language: 'tsx', theme })
  for (const { start, end, style } of tokens.toTokens()) {
    if (style.color) colors.fill(style.color, start, end)
  }
  return colors.filter((_, index) => !/\s/.test(text[index]!))
}

function capturedColors(root: Element) {
  const spans = root.querySelectorAll('[data-editor-document-paint-row] span')
  return Array.from(spans).flatMap((span) => {
    const length = span.textContent.replace(/\s/g, '').length
    return Array<string>(length).fill(getComputedStyle(span).color)
  })
}

async function compareStaticPreview(page: Page, scheme: string, mounted: string[]) {
  const expected = await page.evaluate((colors) => {
    const style = document.createElement('span').style
    return colors.map((color) => {
      style.color = color
      return style.color
    })
  }, snippetColors(scheme))
  expect(expected.slice(0, mounted.length)).toEqual(mounted)
  const versions = page.locator('[data-wb-width] [data-wb-theme="' + scheme + '"]')
  expect(await versions.count()).toBe(7)
  for (const version of await versions.all()) {
    const width = await version.evaluate((node) => node.parentElement!.dataset.wbWidth)
    expect(await version.evaluate(capturedColors), scheme + ' at ' + width).toEqual(expected)
  }
}

async function compareSample(page: Page, language: string, scheme?: string) {
  await page.click('[data-wb-passes="lexical"]')
  await page.selectOption('[data-wb-language]', language)
  const first = await read(page, 'lexical')
  if (scheme && language === 'tsx')
    await compareStaticPreview(
      page,
      scheme,
      first.flatMap((row) => row.colors),
    )
  await page.click('[data-wb-passes="tree-sitter"]')
  expect(first, language).toEqual(await read(page, 'tree-sitter'))
}

async function compareSamples(page: Page, paper: string | undefined) {
  for (const sample of CODE_SAMPLES) await compareSample(page, sample.language, paper)
}

// Hold only the requested recolor. The original page opened and painted
// through the real worker, so it has an authoritative old palette to keep.
function holdRecolor(theme: string) {
  const send = Worker.prototype.postMessage
  const held: { worker: Worker; request: { id: number } }[] = []
  Worker.prototype.postMessage = function (this: Worker, request, ...rest) {
    if (request?.payload?.theme?.themeName !== theme)
      return Reflect.apply(send, this, [request].concat(rest))
    held.push({ worker: this, request })
    document.documentElement.dataset.recolorHeld = theme
  }
  window.addEventListener(
    'settle-recolor',
    (event) => {
      Worker.prototype.postMessage = send
      for (const { worker, request } of held) {
        if ((event as CustomEvent).detail === 'release') worker.postMessage(request)
        else
          worker.dispatchEvent(
            new MessageEvent('message', {
              data: { id: request.id, ok: false, error: 'recolor unavailable' },
            }),
          )
      }
    },
    { once: true },
  )
}

async function themePaint(page: Page) {
  const host = page.locator('[data-wb-host="code"]')
  return {
    surface: await host
      .locator('.editor')
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    rows: await host.evaluate(foregrounds),
  }
}

async function verifySettledSwitch(preview: Preview, outcome: 'release' | 'reject') {
  const page = await preview.browser.newPage({ colorScheme: 'light' })
  try {
    await page.goto(preview.base + '/#highlighting')
    await read(page, 'tree-sitter')
    const before = await themePaint(page)
    await page.evaluate(holdRecolor, 'gruvbox-dark')
    await page.selectOption('[data-theme-select]', 'gruvbox-dark')
    await page.locator('[data-recolor-held]').waitFor({ state: 'attached' })
    expect(await themePaint(page)).toEqual(before)
    await page.evaluate(
      (result) => window.dispatchEvent(new CustomEvent('settle-recolor', { detail: result })),
      outcome,
    )
    if (outcome === 'reject') {
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      )
      expect(await themePaint(page)).toEqual(before)
      await page.selectOption('[data-theme-select]', 'github-dark')
    }
    const expected = outcome === 'release' ? 'rgb(40, 40, 40)' : 'rgb(36, 41, 46)'
    await expect.poll(async () => (await themePaint(page)).surface).toBe(expected)
    expect((await themePaint(page)).rows[0]!.colors[0]).not.toEqual(before.rows[0]!.colors[0])
  } finally {
    await page.close()
  }
}

describe.skipIf(!hasChromium())('workbench foregrounds', () => {
  let preview: Preview
  beforeAll(async () => {
    preview = await startPreview()
  })
  afterAll(async () => {
    await preview?.stop()
  })

  test.each(['release', 'reject'] as const)(
    'keeps settled colors and surface together on recolor %s',
    (outcome) => verifySettledSwitch(preview, outcome),
  )

  test.each(schemes)(
    'compares every mounted sample in $id ($colorScheme)',
    async ({ id, colorScheme }) => {
      const page = await preview.browser.newPage({
        viewport: { width: 1366, height: 940 },
        colorScheme,
      })
      try {
        await page.goto(preview.base + '/#highlighting')
        await page.locator('[data-wb-live]').waitFor()
        await page.selectOption('[data-theme-select]', id)
        await page.evaluate(() => document.fonts.ready)
        const paper = id === 'paper' ? colorScheme : undefined
        await compareSamples(page, paper)
      } finally {
        await page.close()
      }
    },
  )

  test('a theme switch recolors the same text in standalone mode', async () => {
    const page = await preview.browser.newPage({ colorScheme: 'light' })
    try {
      await page.goto(preview.base + '/#highlighting')
      await page.locator('[data-wb-live]').waitFor()
      await page.click('[data-wb-passes="lexical"]')
      const paper = await read(page, 'lexical')
      await page.selectOption('[data-theme-select]', 'gruvbox-dark')
      const dark = await read(page, 'lexical')
      expect(dark[0]!.colors[0]).not.toEqual(paper[0]!.colors[0])
      await page.click('[data-wb-passes="tree-sitter"]')
      expect(dark).toEqual(await read(page, 'tree-sitter'))
    } finally {
      await page.close()
    }
  })

  test('the combined pass keeps the colors of a fresh edit across the worker handoff', async () => {
    const page = await preview.browser.newPage({ colorScheme: 'light' })
    const grammar = await pauseGrammar(page, 'tsx')
    try {
      await page.goto(preview.base + '/#highlighting', { waitUntil: 'domcontentloaded' })
      await expect.poll(grammar.intercepted).toBe(true)
      const paper = await read(page, 'lexical')
      await page.selectOption('[data-theme-select]', 'gruvbox-dark')
      const dark = await read(page, 'lexical')
      expect(dark[0]!.colors[0]).not.toEqual(paper[0]!.colors[0])
      await page.locator('[data-wb-host="code"] textarea').focus()
      await page.keyboard.insertText('const entry = <button title="Retry">{retry()}</button>\n')
      await page
        .locator('[data-wb-host="code"] [data-editor-virtual-row]')
        .filter({ hasText: 'const entry' })
        .waitFor()
      const first = await read(page, 'lexical')
      grammar.release()
      expect(first).toEqual(await read(page, 'tree-sitter'))
    } finally {
      grammar.release()
      await page.close()
    }
  })
})
