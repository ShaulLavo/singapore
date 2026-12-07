import { expect, type Locator, type Page } from '@playwright/test'
import type { Editor } from './fixtures/touch-fixture'
import { test } from './touchFixture'

declare global {
  interface Window {
    secondEditor?: Editor
    framedEditor?: Editor
    hapticClicks?: boolean[]
    clipboardWritten?: string
    finishClipboardRead?: (text: string) => void
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/test/fixtures/mobile-custom-selection.html')
  await expect(page.locator('#state')).toContainText('session')
})

// WebKit has no portable finger-drag API in Playwright. The simulator proof uses OS gestures.
async function finger(page: Page, type: string, x: number, y: number) {
  await page.locator('.editor-virtualized').evaluate(
    (element, args) => {
      const touch = { identifier: 1, target: element, clientX: args.x, clientY: args.y }
      const event = new Event(args.type, { bubbles: true, cancelable: true })
      const ended = args.type === 'touchend' || args.type === 'touchcancel'
      Object.defineProperties(event, {
        touches: { value: ended ? [] : [touch] },
        targetTouches: { value: ended ? [] : [touch] },
        changedTouches: { value: [touch] },
      })
      element.dispatchEvent(event)
    },
    { type, x, y },
  )
}

async function textPoint(page: Page, row: number, offset: number) {
  return page
    .locator('.editor-virtualized-row')
    .nth(row)
    .evaluate((element, at) => {
      const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      const rect = range.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }, offset)
}

async function beginHold(page: Page) {
  const point = await textPoint(page, 0, 8)
  await finger(page, 'touchstart', point.x, point.y)
  await expect(page.locator('#selection')).toHaveText('Selected: bravo')
  return point
}

async function doubleTapWord(row: Locator) {
  const position = await row.evaluate((element) => {
    const document = element.ownerDocument
    const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
    if (!node) throw new Error('The editor row has no text')
    const range = document.createRange()
    range.setStart(node, 8)
    range.setEnd(node, 9)
    const character = range.getBoundingClientRect()
    const row = element.getBoundingClientRect()
    return {
      x: character.left - row.left + character.width / 2,
      y: character.top - row.top + character.height / 2,
    }
  })
  await row.tap({ position })
  await row.tap({ position })
}

async function expectHoverBackground(locator: Locator, expected: string) {
  // Chromium clears document :hover ~150 ms after the un-prevented first tap of a double-tap.
  // Re-hover on each poll so a post-tap reset between hover() and the style read recovers.
  await expect
    .poll(async () => {
      await locator.hover()
      return locator.evaluate((element) => getComputedStyle(element).backgroundColor)
    })
    .toBe(expected)
}

test('touch claims native row selection immediately and restores selectable text on release', async ({
  page,
}) => {
  const point = await textPoint(page, 0, 8)
  await finger(page, 'touchstart', point.x, point.y)
  const row = page.locator('.editor-virtualized-row').first()
  await expect
    .poll(() => row.evaluate((element) => getComputedStyle(element).userSelect))
    .toBe('none')
  await expect(page.locator('#selection')).toHaveText('Selected: bravo')
  await expect(page.locator('.editor-virtualized-selection-range').first()).toBeVisible()
  await expect(page.locator('#native-state')).toHaveText('Native row selections: 0')
  await finger(page, 'touchend', point.x, point.y)
  await expect
    .poll(() => row.evaluate((element) => getComputedStyle(element).userSelect))
    .toBe('text')
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
  await expect(page.locator('#native-state')).toHaveText('Native row selections: 0')
})

test('holding and dragging advances across rows, then typing replaces selection', async ({
  page,
}) => {
  await beginHold(page)
  const last = await textPoint(page, 2, 7)
  await finger(page, 'touchmove', last.x, last.y + 12)
  await finger(page, 'touchend', last.x, last.y + 12)
  await expect(page.locator('#selection')).toHaveText(
    'Selected: bravo charlie\nsecond line\nthird row',
  )
  await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('custom-row-selection.png') })
  await page.locator('textarea').press('x')
  await expect(page.locator('#host')).toContainText('alpha x')
  await expect(page.getByRole('toolbar')).toHaveCount(0)
})

test('double tap selects a word and menu actions extend through the public option', async ({
  page,
}) => {
  await page.goto('/test/fixtures/mobile-custom-selection.html?custom-menu')
  const point = await textPoint(page, 0, 8)
  await page.touchscreen.tap(point.x, point.y)
  await page.touchscreen.tap(point.x, point.y)
  await expect(page.locator('#selection')).toHaveText('Selected: bravo')
  await page.getByRole('button', { name: 'Demo: count characters', exact: true }).click()
  await expect(page.locator('#status')).toContainText('5 characters')
  await page.locator('#reset').click()
  await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await page.getByRole('button', { name: 'Select all', exact: true }).click()
  await expect(page.locator('#selection')).toHaveText(
    'Selected: alpha bravo charlie\nsecond line\nthird row',
  )
})

test('triple tap selects the same whole line as desktop triple click', async ({ page }) => {
  const point = await textPoint(page, 0, 8)
  for (let tap = 0; tap < 3; tap++) {
    await finger(page, 'touchstart', point.x, point.y)
    await finger(page, 'touchend', point.x, point.y)
  }
  await expect(page.locator('#selection')).toHaveText('Selected: alpha bravo charlie')
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
})

test('quad tap selects the full document like desktop quad click', async ({ page }) => {
  const point = await textPoint(page, 0, 8)
  for (let tap = 0; tap < 4; tap++) {
    await finger(page, 'touchstart', point.x, point.y)
    await finger(page, 'touchend', point.x, point.y)
  }
  await expect(page.locator('#selection')).toHaveText(
    'Selected: alpha bravo charlie\nsecond line\nthird row',
  )
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
})

test('third tap drag extends by whole lines in both directions', async ({ page }) => {
  const point = await textPoint(page, 1, 4)
  for (let tap = 0; tap < 2; tap++) {
    await finger(page, 'touchstart', point.x, point.y)
    await finger(page, 'touchend', point.x, point.y)
  }
  await finger(page, 'touchstart', point.x, point.y)
  await expect(page.locator('#selection')).toHaveText('Selected: second line')
  const first = await textPoint(page, 0, 8)
  await finger(page, 'touchmove', first.x, first.y + 12)
  await expect(page.locator('#selection')).toHaveText('Selected: alpha bravo charlie\nsecond line')
  const last = await textPoint(page, 2, 2)
  await finger(page, 'touchmove', last.x, last.y + 12)
  await finger(page, 'touchend', last.x, last.y + 12)
  await expect(page.locator('#selection')).toHaveText('Selected: second line\nthird row')
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
})

test('touch Undo and Redo appear only when available and use editor history', async ({ page }) => {
  let point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toHaveCount(0)
  await page.locator('textarea').press('ArrowLeft')
  await page.locator('textarea').press('Home')
  await page.locator('textarea').press('x')
  point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.locator('#host')).toContainText('alpha bravo charlie')
  point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await expect(page.locator('#host')).toContainText('xalpha bravo charlie')
  point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toHaveCount(0)
})

test('touch selection still supports typing with the menu turned off', async ({ page }) => {
  await page.goto('/test/fixtures/mobile-custom-selection.html?no-menu')
  const point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await expect(page.locator('#selection')).toHaveText('Selected: bravo')
  await expect(page.getByRole('toolbar')).toHaveCount(0)
  await expect(page.locator('style[data-editor-touch-menu]')).toHaveCount(0)
  await page.locator('textarea').press('x')
  await expect(page.locator('#host')).toContainText('alpha x charlie')
  await expect(page.locator('style[data-editor-touch-menu]')).toHaveCount(0)
})

test('two editors share lazy styles and an iframe owns its menu and styles', async ({
  page,
  touchEditor,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.evaluate(async () => {
    const mountEditor = window.mountTouchFixtureEditor
    if (!mountEditor) throw new Error('The touch fixture did not install its editor factory')
    document.body.style.setProperty('--popover-solid', 'rgb(1, 2, 3)')
    document.body.style.setProperty('--foreground', 'rgb(4, 5, 6)')
    document.body.style.setProperty('--row-hover', 'rgb(7, 8, 9)')
    const first = document.querySelector('#host')
    const stylesheet = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')
    if (!first || !stylesheet) throw new Error('The first editor fixture is incomplete')

    const second = document.createElement('div')
    second.id = 'second'
    second.style.cssText = `
      display: flex;
      height: 100px;
      --editor-touch-menu-background: rgb(12, 34, 56);
      --editor-touch-menu-foreground: rgb(240, 242, 244);
      --editor-touch-menu-action-background: rgb(30, 60, 90);
    `
    first.after(second)
    window.secondEditor = mountEditor(second)

    const frame = document.createElement('iframe')
    frame.title = 'Framed editor'
    frame.srcdoc = `<link rel="stylesheet" href="${stylesheet.href}"><div style="display:flex;height:100px"></div>`
    const loaded = new Promise<void>((resolve) =>
      frame.addEventListener('load', () => resolve(), { once: true }),
    )
    second.after(frame)
    await loaded
    const host = frame.contentDocument?.querySelector('div')
    if (!host) throw new Error('The framed editor host did not load')
    window.framedEditor = mountEditor(host, { theme: { type: 'dark' } })
  })

  const styles = page.locator('style[data-editor-touch-menu]')
  const toolbar = page.getByRole('toolbar', { name: 'Selection actions' })
  const frame = page.frameLocator('iframe[title="Framed editor"]')
  const frameStyles = frame.locator('style[data-editor-touch-menu]')
  const frameToolbar = frame.getByRole('toolbar', { name: 'Selection actions' })
  await expect(styles).toHaveCount(0)
  await expect(frameStyles).toHaveCount(0)

  await doubleTapWord(page.locator('#host .editor-virtualized-row').first())
  await expect(toolbar).toHaveCSS('background-color', 'rgb(248, 248, 250)')
  await expect(toolbar).toHaveCSS('color', 'rgb(25, 25, 28)')
  const selectAll = toolbar.getByRole('button', { name: 'Select all' })
  await expectHoverBackground(selectAll, 'rgba(128, 128, 128, 0.15)')
  await expect(styles).toHaveCount(1)
  await expect(frameStyles).toHaveCount(0)
  const firstSheet = await styles.elementHandle()

  await doubleTapWord(page.locator('#second .editor-virtualized-row').first())
  await expect(toolbar).toHaveCSS('background-color', 'rgb(12, 34, 56)')
  await expect(toolbar).toHaveCSS('color', 'rgb(240, 242, 244)')
  await expectHoverBackground(selectAll, 'rgb(30, 60, 90)')
  await expect(styles).toHaveCount(1)
  expect(await firstSheet?.evaluate((style) => style.isConnected)).toBe(true)
  await firstSheet?.dispose()

  await doubleTapWord(frame.locator('.editor-virtualized-row').first())
  await expect(frameToolbar).toHaveCSS('background-color', 'rgb(48, 48, 51)')
  await expect(frameToolbar).toHaveCSS('color', 'rgb(245, 245, 247)')
  await expect(frame.locator('body > .editor-touch-menu')).toHaveCount(1)
  await expect(frameStyles).toHaveCount(1)
  await expect(styles).toHaveCount(1)

  await touchEditor.evaluate((editor) => editor.dispose())
  await expect(styles).toHaveCount(1)
  await page.evaluate(() => window.secondEditor?.dispose())
  await expect(toolbar).toHaveCount(0)
  await expect(styles).toHaveCount(0)
  await expect(frameStyles).toHaveCount(1)
  await page.evaluate(() => window.framedEditor?.dispose())
  await expect(frameToolbar).toHaveCount(0)
  await expect(frameStyles).toHaveCount(0)
})

test('desktop selection and typing leave the touch menu stylesheet unloaded', async ({
  browser,
  page,
}) => {
  const desktop = await browser.newPage()
  try {
    await desktop.goto(page.url())
    const point = await textPoint(desktop, 0, 8)
    await desktop.mouse.dblclick(point.x, point.y)
    await expect(desktop.locator('#selection')).toHaveText('Selected: bravo')
    await desktop.keyboard.insertText('x')
    await expect(desktop.locator('#host')).toContainText('alpha x charlie')
    await expect(desktop.getByRole('toolbar')).toHaveCount(0)
    await expect(desktop.locator('style[data-editor-touch-menu]')).toHaveCount(0)
  } finally {
    await desktop.close()
  }
})

test('trusted menu switch activation keeps actions, typing focus and button accessibility', async ({
  page,
}) => {
  await page.goto('/test/fixtures/mobile-custom-selection.html?custom-menu')
  const switchSupported = await page.evaluate(
    () => 'switch' in document.createElement('input') && !navigator.vibrate,
  )
  test.skip(!switchSupported, 'This browser has no native switch haptic path.')
  await page.evaluate(() => {
    const hapticClicks: boolean[] = []
    window.hapticClicks = hapticClicks
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          window.clipboardWritten = text
        },
      },
    })
    document.addEventListener('click', (event) => {
      const target = event.target
      if (target instanceof HTMLInputElement && target.matches('.editor-touch-menu input[switch]'))
        hapticClicks.push(event.isTrusted)
    })
  })
  const point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  const copy = page.getByRole('button', { name: 'Copy', exact: true })
  await expect(copy).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  const bounds = (await copy.boundingBox())!
  await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await expect.poll(() => page.evaluate(() => window.clipboardWritten)).toBe('bravo')
  expect(await page.evaluate(() => window.hapticClicks)).toEqual([true])
  expect(
    await page.evaluate(() => document.activeElement === document.querySelector('textarea')),
  ).toBe(true)
})

test('release restores the selected input window after focus collapses its native range', async ({
  page,
}) => {
  await page.locator('textarea').evaluate((input: HTMLTextAreaElement) => {
    input.blur()
    input.addEventListener(
      'focus',
      () => {
        input.setSelectionRange(0, 0)
        input.dispatchEvent(new Event('select', { bubbles: true }))
      },
      { once: true },
    )
  })
  const point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await expect(page.locator('#selection')).toHaveText('Selected: bravo')
  await expect
    .poll(() =>
      page
        .locator('textarea')
        .evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd]),
    )
    .toEqual([6, 11])
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
})

test('delayed native focus restores the session range before selection events', async ({
  page,
}) => {
  const point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
  await page.locator('textarea').evaluate((input: HTMLTextAreaElement) => {
    input.setSelectionRange(0, 0)
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    input.dispatchEvent(new Event('select', { bubbles: true }))
  })
  await expect(page.locator('#selection')).toHaveText('Selected: bravo')
  await expect
    .poll(() =>
      page
        .locator('textarea')
        .evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd]),
    )
    .toEqual([6, 11])
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
})

test('Select all keeps actions and refreshes their selection context', async ({ page }) => {
  await page.goto('/test/fixtures/mobile-custom-selection.html?custom-menu')
  const point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await page.getByRole('button', { name: 'Select all', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Demo: count characters', exact: true }).click()
  await expect(page.locator('#status')).toContainText('41 characters')
})

test('keyboard and host selection changes dismiss the touch menu', async ({
  page,
  touchEditor,
}) => {
  const point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await page.locator('textarea').press('ArrowLeft')
  await expect(page.getByRole('toolbar')).toHaveCount(0)
  await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await touchEditor.evaluate((editor) => editor.setSelection(0))
  await expect(page.getByRole('toolbar')).toHaveCount(0)
})

test('release after edge scrolling preserves the menu until a later scroll', async ({ page }) => {
  await page.locator('#long').click()
  await beginHold(page)
  const bounds = (await page.locator('#host').boundingBox())!
  const x = bounds.x + 160
  const y = bounds.y + bounds.height - 2
  await finger(page, 'touchmove', x, y)
  const scroller = page.locator('.editor-virtualized')
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  await finger(page, 'touchend', x, y)
  await page.waitForTimeout(150)
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
  await scroller.evaluate((el) => {
    el.scrollTop += 24
  })
  await expect(page.getByRole('toolbar')).toHaveCount(0)
})

test('the second tap can drag backward from a word across a row', async ({ page }) => {
  const point = await textPoint(page, 1, 4)
  await finger(page, 'touchstart', point.x, point.y)
  await finger(page, 'touchend', point.x, point.y)
  await finger(page, 'touchstart', point.x, point.y)
  await expect(page.locator('#selection')).toHaveText('Selected: second')
  const first = await textPoint(page, 0, 1)
  await finger(page, 'touchmove', first.x, first.y + 12)
  await finger(page, 'touchend', first.x, first.y + 12)
  await expect(page.locator('#selection')).toHaveText('Selected: alpha bravo charlie\nsecond')
})

test('dragging at the edge scrolls wrapped virtual rows and cancellation stops it', async ({
  page,
}) => {
  await page.locator('#long').click()
  await page.locator('#wrap').check()
  await beginHold(page)
  const bounds = (await page.locator('#host').boundingBox())!
  const y = bounds.y + bounds.height - 2
  await finger(page, 'touchmove', bounds.x + 160, y)
  const scroller = page.locator('.editor-virtualized')
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  await finger(page, 'touchcancel', bounds.x + 160, y)
  const stopped = await scroller.evaluate((el) => el.scrollTop)
  await page.waitForTimeout(150)
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(stopped)
  await expect(page.getByRole('toolbar')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('custom-edge-scroll.png') })
})

test('a swipe cancels selection recognition before its hold deadline', async ({ page }) => {
  const point = await textPoint(page, 0, 8)
  await finger(page, 'touchstart', point.x, point.y)
  await finger(page, 'touchmove', point.x, point.y + 40)
  await page.waitForTimeout(700)
  await finger(page, 'touchend', point.x, point.y + 40)
  await expect(page.locator('#selection')).toHaveText('Selected: ')
  await expect(page.getByRole('toolbar')).toHaveCount(0)
})

test('Copy, Cut and Paste use the selected document text', async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          window.clipboardWritten = text
        },
        readText: async () => 'replacement',
      },
    })
  })
  for (const action of ['Copy', 'Cut', 'Paste']) {
    await page.locator('#reset').click()
    const point = await beginHold(page)
    await finger(page, 'touchend', point.x, point.y)
    await page.getByRole('button', { name: action, exact: true }).click()
    if (action === 'Paste')
      await expect(page.locator('#host')).toContainText('alpha replacement charlie')
    else expect(await page.evaluate(() => window.clipboardWritten)).toBe('bravo')
    if (action === 'Cut') await expect(page.locator('#host')).toContainText('alpha  charlie')
  }
})

test('an asynchronous paste keeps a later selection unchanged', async ({ page, touchEditor }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: () =>
          new Promise<string>((resolve) => {
            window.finishClipboardRead = resolve
          }),
      },
    })
  })
  const point = await beginHold(page)
  await finger(page, 'touchend', point.x, point.y)
  await page.getByRole('button', { name: 'Paste', exact: true }).click()
  await expect(page.getByRole('toolbar')).toHaveAttribute('aria-busy', 'true')
  await touchEditor.evaluate((editor) => {
    if (!window.finishClipboardRead) throw new Error('The clipboard read was not started')
    editor.setSelection(0)
    window.finishClipboardRead('stale paste')
  })
  await expect(page.getByRole('toolbar')).toHaveCount(0)
  expect(await touchEditor.evaluate((editor) => editor.materializeFullText())).toBe(
    'alpha bravo charlie\nsecond line\nthird row',
  )
  await expect(page.locator('#selection')).toHaveText('Selected: ')
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the ${colorScheme} touch menu fits a narrow viewport below a top-row selection`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await page.emulateMedia({ colorScheme })
    const point = await beginHold(page)
    await finger(page, 'touchend', point.x, point.y)
    const menu = page.getByRole('toolbar', { name: 'Selection actions' })
    await expect(menu).toHaveAttribute('data-side', 'bottom')
    const bounds = (await menu.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(8)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(312)
    expect(bounds.y).toBeGreaterThan(point.y + 12)
    await expect(menu).toHaveCSS(
      'background-color',
      colorScheme === 'dark' ? 'rgb(48, 48, 51)' : 'rgb(248, 248, 250)',
    )
    await page.screenshot({ path: test.info().outputPath(`custom-menu-${colorScheme}.png`) })
  })
}
