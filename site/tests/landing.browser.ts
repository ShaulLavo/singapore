import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { hasChromium, startPreview, type Preview } from './preview'

describe.skipIf(!hasChromium())('landing page interactive showcase', () => {
  let preview: Preview

  beforeAll(async () => {
    preview = await startPreview()
  })

  afterAll(async () => {
    await preview?.stop()
  })

  test('renders React TSX code with a line gutter and syntax colours on frame 0 before scripts run', async () => {
    const context = await preview.browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light',
      javaScriptEnabled: false,
    })
    const page = await context.newPage()
    try {
      await page.goto(`${preview.base}/`, { waitUntil: 'load' })
      expect(await page.locator('.hero-kicker, .section-lead').count()).toBe(0)
      const paint = page.locator(
        '[data-wb-pane="code"] [data-wb-width="740"] [data-wb-theme="light"] [data-editor-document-paint]',
      )
      await paint.waitFor({ state: 'visible' })
      const gutter = paint.locator('> [aria-hidden]').first()
      expect(await gutter.isVisible()).toBe(true)
      expect(await gutter.innerText()).toContain('1')
      expect(await paint.innerText()).toContain('@singapore-editor/singapore/react')
      expect(await paint.innerText()).toContain('<Editor')
      const colouredSpans = await paint
        .locator('[data-editor-document-paint-row] span')
        .evaluateAll(
          (nodes) => new Set(nodes.map((node) => (node as HTMLElement).style.color)).size,
        )
      expect(colouredSpans).toBeGreaterThanOrEqual(4)
    } finally {
      await context.close()
    }
  })

  test('preserves live code editor, highlights, and edits across tab and VS Code theme switches', async () => {
    const context = await preview.browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light',
    })
    const page = await context.newPage()
    const problems: string[] = []
    page.on('pageerror', (error) => problems.push(error.message))
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`)
    })

    try {
      await page.goto(`${preview.base}/`, { waitUntil: 'networkidle' })
      await expect
        .poll(() => page.locator('[data-wb-pane="code"]').getAttribute('data-wb-live'))
        .not.toBeNull()

      const codeEditor = page.locator('[data-wb-pane="code"] .editor')
      await codeEditor.locator('.editor-virtualized-row').first().waitFor()
      expect(await codeEditor.innerText()).toContain('@singapore-editor/singapore/react')
      expect(await codeEditor.innerText()).toContain('<Editor')

      // Stamp the live Code DOM node to prove tab and theme switches never remount it.
      await codeEditor.evaluate((node) => {
        node.setAttribute('data-same-instance', 'yes')
      })

      const activeHighlightRanges = () =>
        page.evaluate(() => {
          let total = 0
          for (const highlight of CSS.highlights.values()) total += highlight.size
          return total
        })
      await expect.poll(activeHighlightRanges).toBeGreaterThan(0)

      // In-place VS Code theme switching without remounting the editor.
      await page.selectOption('[data-theme-select]', 'gruvbox-dark')
      await expect
        .poll(() => codeEditor.evaluate((node) => getComputedStyle(node).backgroundColor))
        .toBe('rgb(40, 40, 40)')
      expect(await codeEditor.getAttribute('data-same-instance')).toBe('yes')
      await expect.poll(activeHighlightRanges).toBeGreaterThan(0)

      // Keyboard navigation across workbench tabs (WAI-ARIA tablist).
      await page.locator('#wb-tab-code').focus()
      await page.keyboard.press('ArrowRight')
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('wb-tab-markdown')
      expect(await page.locator('#wb-tab-markdown').getAttribute('aria-selected')).toBe('true')
      expect(await page.locator('#wb-panel').getAttribute('aria-labelledby')).toBe(
        'wb-tab-markdown',
      )

      const markdownPane = page.locator('[data-wb-pane="markdown"]')
      await markdownPane.locator('.editor-virtualized-row').first().waitFor()
      expect(
        await markdownPane.evaluate((node) => getComputedStyle(node).backgroundColor),
      ).not.toBe('rgb(40, 40, 40)')
      await page.click('[data-md-mode="source"]')
      expect(await page.locator('[data-md-mode="source"]').getAttribute('aria-pressed')).toBe(
        'true',
      )

      await page.locator('#wb-tab-markdown').focus()
      await page.keyboard.press('ArrowRight')
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('wb-tab-composer')
      await page.locator('[data-wb-pane="composer"] .sg-landing-chip').first().waitFor()
      expect(
        await page.locator('[data-wb-pane="composer"] .sg-landing-chip').count(),
      ).toBeGreaterThanOrEqual(2)
      await page.click('[data-insert-chip="@markdown/plugin.ts"]')
      await page.keyboard.press('Enter')
      await expect.poll(() => page.locator('.wb-log-item').count()).toBe(1)

      await page.click('[data-wb-mode="diff"]')
      await page
        .locator(
          '[data-wb-pane="diff"] .editor-diff-row-addition, [data-wb-pane="diff"] .editor-diff-row-deletion',
        )
        .first()
        .waitFor()
      const diffInput = page.locator(
        '[data-wb-pane="diff"] textarea[aria-label="Interactive Singapore live diff editor"]',
      )
      expect(await diffInput.evaluate((el) => (el as HTMLTextAreaElement).readOnly)).toBe(false)
      await diffInput.focus()
      await page.keyboard.type('// live-edit ')
      await expect
        .poll(() => page.locator('[data-wb-pane="diff"]').innerText())
        .toContain('// live-edit ')
      await page.click('[data-diff-mode="unified"]')
      expect(await page.locator('[data-diff-mode="unified"]').getAttribute('aria-pressed')).toBe(
        'true',
      )

      // Return to Code via keyboard and verify same DOM instance + immediate highlights.
      await page.locator('#wb-tab-diff').focus()
      await page.keyboard.press('Home')
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('wb-tab-code')
      expect(await codeEditor.getAttribute('data-same-instance')).toBe('yes')
      expect(await codeEditor.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(
        'rgb(40, 40, 40)',
      )
      expect(await activeHighlightRanges()).toBeGreaterThan(0)

      await page.click('[data-bench-size="10"]')
      expect(
        await page
          .locator('[data-bench-group="first-frame"] [data-bench-val="singapore"]')
          .innerText(),
      ).toBe('29.6 ms')
      expect(
        await page
          .locator('[data-bench-group="highlighted-open"] [data-bench-val="singapore"]')
          .innerText(),
      ).toBe('147.9 ms')

      await page.locator('#kit-tab-react').focus()
      await page.keyboard.press('ArrowRight')
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('kit-tab-code')
      expect(await page.locator('[data-kit-pre="code"]').isVisible()).toBe(true)
      expect(
        await page
          .locator('[data-kit-pre="code"] span')
          .evaluateAll((nodes) => new Set(nodes.map((node) => getComputedStyle(node).color)).size),
      ).toBeGreaterThanOrEqual(3)
      await page.click('[data-kit-tab="react"]')
      expect(await page.locator('[data-kit-pre="react"]').innerText()).toContain(
        '@singapore-editor/singapore/react',
      )
      expect(
        await page
          .locator('[data-kit-pre="react"] span')
          .evaluateAll((nodes) => new Set(nodes.map((node) => getComputedStyle(node).color)).size),
      ).toBeGreaterThanOrEqual(4)
      expect(
        await page
          .locator('.install-cmd span')
          .evaluateAll((nodes) => new Set(nodes.map((node) => getComputedStyle(node).color)).size),
      ).toBeGreaterThanOrEqual(2)
      await page.locator('[data-kit-copy]').focus()
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement?.classList.contains('kit-pre'))).toBe(
        true,
      )

      expect(problems).toEqual([])
    } finally {
      await context.close()
    }
  }, 60000)

  test('touch composer inserts a newline on Enter and submits via Send at 390 px', async () => {
    const context = await preview.browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    })
    const page = await context.newPage()
    try {
      await page.goto(`${preview.base}/`, { waitUntil: 'networkidle' })
      await page.locator('#wb-tab-composer').tap()
      await page.locator('[data-wb-pane="composer"]').scrollIntoViewIfNeeded()
      await page.locator('[data-wb-pane="composer"] .sg-landing-chip').first().waitFor()
      await page.locator('[data-wb-pane="composer"] textarea').focus()
      await page.keyboard.press('Enter')
      expect(await page.locator('.wb-log-item').count()).toBe(0)
      await page.locator('[data-composer-send]').tap()
      await expect.poll(() => page.locator('.wb-log-item').count()).toBe(1)
    } finally {
      await context.close()
    }
  }, 45000)

  test.each([320, 390])(
    'matches static capture and live code wrapping width without reflow at %i px',
    async (width) => {
      const noJsContext = await preview.browser.newContext({
        viewport: { width, height: 844 },
        hasTouch: true,
        isMobile: true,
        javaScriptEnabled: false,
        colorScheme: 'light',
      })
      const liveContext = await preview.browser.newContext({
        viewport: { width, height: 844 },
        hasTouch: true,
        isMobile: true,
        colorScheme: 'light',
      })
      try {
        const noJsPage = await noJsContext.newPage()
        await noJsPage.goto(`${preview.base}/`, { waitUntil: 'load' })
        await noJsPage.evaluate(() => document.fonts.ready)
        const staticFirstLineRows = await noJsPage.evaluate(() => {
          const pane = document.querySelector('[data-wb-pane="code"]')!
          const visibleWidth = Array.from(
            pane.querySelectorAll<HTMLElement>('[data-wb-width]'),
          ).find((el) => getComputedStyle(el).display !== 'none')!
          const visibleTheme = Array.from(
            visibleWidth.querySelectorAll<HTMLElement>('[data-wb-theme]'),
          ).find((el) => getComputedStyle(el).display !== 'none')!
          return visibleTheme.querySelectorAll('[data-editor-document-paint-source-row="0"]').length
        })

        const livePage = await liveContext.newPage()
        await livePage.goto(`${preview.base}/`, { waitUntil: 'networkidle' })
        await livePage.evaluate(() => document.fonts.ready)
        await livePage.locator('[data-wb-pane="code"][data-wb-live]').waitFor()
        const liveFirstLineRows = await livePage.evaluate(() => {
          const rows = Array.from(
            document.querySelectorAll<HTMLElement>('[data-wb-pane="code"] .editor-virtualized-row'),
          )
          // Count visual rows from line 1 until the second import begins.
          const secondImport = rows.findIndex(
            (row, idx) => idx > 0 && (row.textContent ?? '').includes('import { Editor }'),
          )
          return secondImport > 0 ? secondImport : 0
        })

        expect(liveFirstLineRows).toBe(staticFirstLineRows)
      } finally {
        await noJsContext.close()
        await liveContext.close()
      }
    },
    45000,
  )

  test.each([320, 390, 1440])('keeps zero horizontal overflow at %i px', async (width) => {
    const context = await preview.browser.newContext({
      viewport: { width, height: 844 },
      hasTouch: width < 768,
      isMobile: width < 768,
    })
    const page = await context.newPage()
    try {
      await page.goto(`${preview.base}/`, { waitUntil: 'networkidle' })
      await page.evaluate(() => document.fonts.ready)
      const geometry = await page.evaluate(() => ({
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }))
      expect(geometry).toEqual({ width, scrollWidth: width })
    } finally {
      await context.close()
    }
  })
})
