import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Page } from 'playwright'
import { CODE_SAMPLES } from '../src/landing/codeSamples'
import { WORKBENCH_THEMES } from '../src/landing/themes'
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

async function compareStaticPreview(page: Page, scheme: string, colors: string[]) {
  const spans = page.locator(
    '[data-wb-width="740"] [data-wb-theme="' + scheme + '"] [data-editor-document-paint-row] span',
  )
  const captured = await spans.evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const length = node.textContent.replace(/\s/g, '').length
      return Array<string>(length).fill(getComputedStyle(node).color)
    }),
  )
  expect(captured.slice(0, colors.length)).toEqual(colors)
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

describe.skipIf(!hasChromium())('workbench foregrounds', () => {
  let preview: Preview
  beforeAll(async () => {
    preview = await startPreview()
  })
  afterAll(async () => {
    await preview?.stop()
  })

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
        for (const sample of CODE_SAMPLES) await compareSample(page, sample.language, paper)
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
