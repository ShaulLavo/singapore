import { expect } from '@playwright/test'
import { test } from './touchFixture'

declare global {
  interface Window {
    gutterActivations?: string[]
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/test/fixtures/mobile-gutter.html')
})

for (const input of ['mouse', 'touch']) {
  test(`fold gutter ${input} preserves caret and typing focus`, async ({ page, touchEditor }) => {
    const button = page.getByRole('button', { name: 'Collapse foldable region' }).first()
    await expect(button).toBeEnabled()
    const before = await touchEditor.evaluate((editor) => editor.getSelections())
    if (input === 'touch') await button.tap()
    if (input === 'mouse') await button.click()
    await expect(page.getByRole('button', { name: 'Expand folded region' }).first()).toBeVisible()
    await page.waitForTimeout(700)
    expect(await touchEditor.evaluate((editor) => editor.getSelections())).toEqual(before)
    await expect(page.locator('.editor-virtualized-input')).not.toBeFocused()
    await page.screenshot({ path: test.info().outputPath(`fold-${input}.png`) })
  })
}

for (const control of ['line-comment', 'breakpoint']) {
  test(`${control} gutter touch activates its control without moving the caret`, async ({
    page,
    touchEditor,
  }) => {
    const button = page.getByRole('button', { name: control, exact: true }).first()
    await expect(button).toBeVisible()
    const before = await touchEditor.evaluate((editor) => editor.getSelections())
    await button.tap()
    await page.waitForTimeout(700)
    expect(await page.evaluate(() => window.gutterActivations)).toEqual([control])
    expect(await touchEditor.evaluate((editor) => editor.getSelections())).toEqual(before)
    await expect(page.locator('.editor-virtualized-input')).not.toBeFocused()
  })
}

test('unclaimed fold gutter space still places the caret', async ({ page, touchEditor }) => {
  await expect(page.getByRole('button', { name: 'Collapse foldable region' }).first()).toBeEnabled()
  const cell = page.locator(
    '[data-editor-virtual-gutter-row="3"] [data-editor-gutter-contribution="fold-gutter"]',
  )
  await cell.tap()
  expect(await touchEditor.evaluate((editor) => editor.getSelections()[0])).toMatchObject({
    anchorOffset: 31,
    headOffset: 31,
  })
  await expect(page.locator('.editor-virtualized-input')).toBeFocused()
})
