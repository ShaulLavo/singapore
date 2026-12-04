import type { Editor } from '@singapore-editor/dom'
import { expect, type JSHandle, type Page } from '@playwright/test'
import { test } from './touchFixture'

declare global {
  interface Window {
    touchPressCounts?: number[]
    touchSelectionChanges?: ReturnType<Editor['getSelections']>[number][]
  }
}

async function installEditor(page: Page): Promise<void> {
  await page.goto('/test/fixtures/mobile-selection.html')
  await expect(page.locator('.editor-virtualized-row').first()).toContainText('alpha bravo charlie')
}

async function textPoint(page: Page, offset: number): Promise<{ x: number; y: number }> {
  return page
    .locator('.editor-virtualized-row')
    .first()
    .evaluate((row, at) => {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      const text = walker.nextNode()!
      const range = document.createRange()
      range.setStart(text, at)
      range.setEnd(text, at + 1)
      const rect = range.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }, offset)
}

async function selectedText(touchEditor: JSHandle<Editor>): Promise<string> {
  return touchEditor.evaluate((editor) => {
    const selection = editor.getSelections()[0]
    return editor
      .materializeFullText()
      .slice(
        Math.min(selection.anchorOffset, selection.headOffset),
        Math.max(selection.anchorOffset, selection.headOffset),
      )
  })
}

async function touch(page: Page, type: string, point: { x: number; y: number }): Promise<void> {
  await page.evaluate(
    ({ type, point }) => {
      const target = document.elementFromPoint(point.x, point.y)!
      // WebKit exposes Touch but refuses its constructor; injected holds test the controller,
      // while touchscreen taps and the native Safari proof exercise real platform gestures.
      const finger = { identifier: 0, target, clientX: point.x, clientY: point.y }
      const event = new Event(type, { bubbles: true, cancelable: true })
      const ended = type === 'touchend' || type === 'touchcancel'
      Object.defineProperties(event, {
        touches: { value: ended ? [] : [finger] },
        targetTouches: { value: ended ? [] : [finger] },
        changedTouches: { value: [finger] },
      })
      target.dispatchEvent(event)
    },
    { type, point },
  )
}

test.beforeEach(async ({ page }) => installEditor(page))

test('double-tap selects a word and a later tap collapses it', async ({ page, touchEditor }) => {
  const point = await textPoint(page, 8)
  await page.touchscreen.tap(point.x, point.y)
  const caret = await touchEditor.evaluate((editor) => editor.getSelections()[0])
  expect(caret.anchorOffset).toBe(caret.headOffset)
  expect(caret.headOffset).toBeGreaterThan(0)
  await page.waitForTimeout(80)
  await page.touchscreen.tap(point.x, point.y)
  await expect.poll(() => selectedText(touchEditor)).toBe('bravo')
  const elsewhere = await textPoint(page, 2)
  await page.waitForTimeout(500)
  await page.touchscreen.tap(elsewhere.x, elsewhere.y)
  await expect.poll(() => selectedText(touchEditor)).toBe('')
  await page.waitForTimeout(250)
  await expect(page.locator('.editor-virtualized-input')).toBeFocused()
})

test('compatibility mouse counts preserve the caret after a touch tap', async ({
  page,
  touchEditor,
}) => {
  const point = await textPoint(page, 8)
  await page.touchscreen.tap(point.x, point.y)
  await page
    .locator('.editor-virtualized-row')
    .first()
    .evaluate((row, point) => {
      row.dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
          detail: 2,
          clientX: point.x,
          clientY: point.y,
        }),
      )
    }, point)
  await expect.poll(() => selectedText(touchEditor)).toBe('')
})

test('compatibility double-click preserves the caret after a touch tap', async ({
  page,
  touchEditor,
}) => {
  const point = await textPoint(page, 8)
  await page.touchscreen.tap(point.x, point.y)
  await page
    .locator('.editor-virtualized-row')
    .first()
    .evaluate((row, point) => {
      row.dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          detail: 2,
          clientX: point.x,
          clientY: point.y,
        }),
      )
    }, point)
  await expect.poll(() => selectedText(touchEditor)).toBe('')
})

test('a cancelled native touch press keeps its caret on double-click', async ({
  page,
  touchEditor,
}) => {
  const point = await textPoint(page, 8)
  await page.touchscreen.tap(point.x, point.y)
  await page
    .locator('.editor-virtualized-row')
    .first()
    .evaluate((row, point) => {
      document.addEventListener('mousedown', (event) => event.preventDefault(), {
        capture: true,
        once: true,
      })
      for (const type of ['mousedown', 'dblclick']) {
        row.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            detail: 2,
            clientX: point.x,
            clientY: point.y,
          }),
        )
      }
    }, point)
  await expect.poll(() => selectedText(touchEditor)).toBe('')
})

test('a claimed native touch press runs its participant once', async ({ page, touchEditor }) => {
  const point = await textPoint(page, 8)
  await page.touchscreen.tap(point.x, point.y)
  await touchEditor.evaluate((editor) => {
    const counts: number[] = []
    window.touchPressCounts = counts
    editor.addPlugin({
      activate: (context) =>
        context.registerViewContribution({
          createContribution: (view) => {
            const registration = view.registerPressParticipant((event) => {
              counts.push(event.detail)
              return true
            })
            return { update() {}, dispose: () => registration.dispose() }
          },
        }),
    })
  })
  await page
    .locator('.editor-virtualized-row')
    .first()
    .evaluate((row, point) => {
      for (const type of ['mousedown', 'click', 'dblclick']) {
        row.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            detail: 2,
            clientX: point.x,
            clientY: point.y,
          }),
        )
      }
    }, point)
  expect(await page.evaluate(() => window.touchPressCounts)).toEqual([2])
  await expect.poll(() => selectedText(touchEditor)).toBe('')
})

test('long-press selects a word and dragging extends the selection', async ({
  page,
  touchEditor,
}, testInfo) => {
  const point = await textPoint(page, 8)
  await touch(page, 'touchstart', point)
  await page.waitForTimeout(700)
  await expect.poll(() => selectedText(touchEditor)).toBe('bravo')
  await touch(page, 'touchmove', await textPoint(page, 2))
  await expect.poll(() => selectedText(touchEditor)).toBe('alpha bravo')
  await touch(page, 'touchmove', await textPoint(page, 17))
  await touch(page, 'touchend', await textPoint(page, 17))
  await expect.poll(() => selectedText(touchEditor)).toBe('bravo charlie')
  await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toBeVisible()
  expect(
    await page.evaluate(
      () =>
        document.getSelection()?.anchorNode?.parentElement?.closest('.editor-virtualized-row') !==
        null,
    ),
  ).toBe(false)
  await page.screenshot({ path: testInfo.outputPath('touch-word-drag.png') })
})

test('a swipe and a cancelled gesture never start word selection', async ({
  page,
  touchEditor,
}) => {
  const point = await textPoint(page, 8)
  await touch(page, 'touchstart', point)
  await touch(page, 'touchmove', { x: point.x, y: point.y + 40 })
  await page.waitForTimeout(700)
  await touch(page, 'touchend', { x: point.x, y: point.y + 40 })
  await expect.poll(() => selectedText(touchEditor)).toBe('')
  await touch(page, 'touchstart', point)
  await touch(page, 'touchcancel', point)
  await page.waitForTimeout(700)
  await expect.poll(() => selectedText(touchEditor)).toBe('')
})

test('a mouse still selects words after using touch', async ({ page, touchEditor }) => {
  const point = await textPoint(page, 8)
  await page.touchscreen.tap(point.x, point.y)
  const other = await textPoint(page, 2)
  await page.mouse.dblclick(other.x, other.y)
  await expect.poll(() => selectedText(touchEditor)).toBe('alpha')
})

for (const gesture of ['tap', 'hold']) {
  test(`a claimed touch ${gesture} preserves selection and focus`, async ({
    page,
    touchEditor,
  }) => {
    await touchEditor.evaluate((editor) => {
      editor.setSelection(0)
      const counts: number[] = []
      window.touchPressCounts = counts
      editor.addPlugin({
        activate: (context) =>
          context.registerViewContribution({
            createContribution: (view) => {
              const registration = view.registerPressParticipant((event) => {
                counts.push(event.detail)
                return true
              })
              return { update() {}, dispose: () => registration.dispose() }
            },
          }),
      })
    })
    const point = await textPoint(page, 8)
    if (gesture === 'tap') await page.touchscreen.tap(point.x, point.y)
    if (gesture === 'hold') {
      await touch(page, 'touchstart', point)
      await page.waitForTimeout(750)
      await touch(page, 'touchend', point)
    }
    const current = await touchEditor.evaluate((editor) => editor.getSelections()[0])
    expect(current.anchorOffset).toBe(0)
    expect(current.headOffset).toBe(0)
    await expect(page.locator('.editor-virtualized-input')).not.toBeFocused()
    expect(await page.evaluate(() => window.touchPressCounts)).toHaveLength(1)
  })
}

test('a tap below the last row focuses a caret at its end', async ({ page, touchEditor }) => {
  await touchEditor.evaluate((editor) => {
    editor.setText('abc')
    editor.setSelection(0)
  })
  await expect(page.locator('.editor-virtualized-row').first()).toHaveText('abc')
  const box = (await page.locator('.editor-virtualized').boundingBox())!
  await page.touchscreen.tap(box.x + 60, box.y + 200)
  const current = await touchEditor.evaluate((editor) => editor.getSelections()[0])
  expect(current.anchorOffset).toBe(3)
  expect(current.headOffset).toBe(3)
  await expect(page.locator('.editor-virtualized-input')).toBeFocused()
})

test('double-tapping emits the selected word once', async ({ page, touchEditor }) => {
  await page.evaluate(() => {
    window.touchSelectionChanges = []
  })
  const point = await textPoint(page, 8)
  await page.touchscreen.tap(point.x, point.y)
  await page.waitForTimeout(80)
  await page.touchscreen.tap(point.x, point.y)
  await expect.poll(() => selectedText(touchEditor)).toBe('bravo')
  await page.waitForTimeout(150)
  const words = await page.evaluate(() =>
    window.touchSelectionChanges?.filter(
      (selection) => selection.anchorOffset === 6 && selection.headOffset === 11,
    ),
  )
  expect(words).toHaveLength(1)
})

for (const claimed of [false, true]) {
  test(`a ${claimed ? 'claimed' : 'unclaimed'} touch swipe scrolls with a stable selection`, async ({
    page,
    browserName,
    touchEditor,
  }) => {
    test.skip(browserName !== 'chromium', 'Native touch swipes use Chromium CDP')
    await touchEditor.evaluate((editor, claimed) => {
      editor.setSelection(0)
      editor.addPlugin({
        activate: (context) =>
          context.registerViewContribution({
            createContribution: (view) => {
              const registration = view.registerPressParticipant(() => claimed)
              return { update() {}, dispose: () => registration.dispose() }
            },
          }),
      })
    }, claimed)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 150, y: 240 }],
    })
    for (let y = 220; y >= 70; y -= 20) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 150, y }],
      })
      await page.waitForTimeout(20)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
    await expect
      .poll(() => page.locator('.editor-virtualized').evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0)
    await page.waitForTimeout(700)
    const selection = await touchEditor.evaluate((editor) => editor.getSelections()[0])
    expect(selection.anchorOffset).toBe(0)
    expect(selection.headOffset).toBe(0)
  })
}

for (const boundary of ['host', 'editor-root', 'outer-wrapper']) {
  test(`a role-button ${boundary} leaves text taps to the editor`, async ({
    page,
    touchEditor,
  }) => {
    await touchEditor.evaluate((editor, boundary) => {
      const host = document.querySelector<HTMLElement>('#host')!
      const root = host.querySelector<HTMLElement>('.editor-virtualized')!
      let target = host
      if (boundary === 'editor-root') target = root
      if (boundary === 'outer-wrapper') {
        target = document.createElement('section')
        host.before(target)
        target.append(host)
      }
      target.setAttribute('role', 'button')
      editor.setSelection(0)
    }, boundary)
    const point = await textPoint(page, 8)
    await page.touchscreen.tap(point.x, point.y)
    const current = await touchEditor.evaluate((editor) => editor.getSelections()[0])
    expect(current.anchorOffset).toBe(current.headOffset)
    expect(current.headOffset).toBeGreaterThan(0)
    await expect(page.locator('.editor-virtualized-input')).toBeFocused()
  })
}
