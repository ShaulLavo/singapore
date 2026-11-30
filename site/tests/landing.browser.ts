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

  test('switches all four workbench modes, VS Code themes, benchmarks, and kits without errors', async () => {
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
      await page.locator('[data-workbench] .editor-virtualized-row').first().waitFor()

      await page.selectOption('[data-theme-select]', 'gruvbox-dark')
      await expect
        .poll(() =>
          page
            .locator('[data-workbench] .editor')
            .evaluate((node) => getComputedStyle(node).backgroundColor),
        )
        .toBe('rgb(40, 40, 40)')

      await page.click('[data-wb-mode="markdown"]')
      await page.locator('[data-workbench] .editor-virtualized-row').first().waitFor()
      expect(
        await page
          .locator('[data-workbench-stage]')
          .evaluate((node) => getComputedStyle(node).backgroundColor),
      ).not.toBe('rgb(40, 40, 40)')
      await page.click('[data-md-mode="source"]')
      expect(await page.locator('[data-md-mode="source"]').getAttribute('aria-pressed')).toBe(
        'true',
      )

      await page.click('[data-wb-mode="composer"]')
      await page.locator('[data-workbench] .sg-landing-chip').first().waitFor()
      expect(
        await page.locator('[data-workbench] .sg-landing-chip').count(),
      ).toBeGreaterThanOrEqual(2)
      await page.click('[data-insert-chip="@markdown/plugin.ts"]')
      await page.keyboard.press('Enter')
      await expect.poll(() => page.locator('.wb-log-item').count()).toBe(1)

      await page.click('[data-wb-mode="diff"]')
      await page
        .locator('[data-workbench] .editor-diff-row-addition, .editor-diff-row-deletion')
        .first()
        .waitFor()
      await page.click('[data-diff-mode="unified"]')
      expect(await page.locator('[data-diff-mode="unified"]').getAttribute('aria-pressed')).toBe(
        'true',
      )

      await page.click('[data-wb-mode="code"]')
      await page.locator('[data-workbench] .editor-virtualized-row').first().waitFor()
      expect(await page.locator('[data-workbench]').innerText()).toContain(
        'createPieceTableSnapshot',
      )

      await page.click('[data-bench-size="10"]')
      expect(
        await page
          .locator('[data-bench-group="first-frame"] [data-bench-val="singapore"]')
          .innerText(),
      ).toBe('29.6 ms')

      await page.click('[data-kit-tab="react"]')
      expect(await page.locator('[data-kit-code]').innerText()).toContain(
        '@singapore-editor/singapore/react',
      )

      expect(problems).toEqual([])
    } finally {
      await context.close()
    }
  }, 60000)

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
