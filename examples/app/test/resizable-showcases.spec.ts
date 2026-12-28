import { expect, test, type Locator, type Page } from '@playwright/test'

type Point = { readonly x: number; readonly y: number }
type Box = Point & { readonly width: number; readonly height: number }

const DIFF_PATH = 'diff/avl-refactor.diff.ts'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

async function openShowcase(page: Page, path: string): Promise<void> {
  await page.getByTestId(`demo-tab-${path}`).click()
}

async function boxOf(target: Locator): Promise<Box> {
  await expect(target).toBeVisible()
  const box = await target.boundingBox()
  if (!box) throw new Error('The element has no layout box')
  return box
}

async function expectSize(target: Locator, side: 'width' | 'height', size: number): Promise<void> {
  await expect
    .poll(async () => Math.abs((await boxOf(target))[side] - size), {
      message: `${side} settles near ${size}px`,
    })
    .toBeLessThan(3)
}

async function dragStart(divider: Locator): Promise<Point> {
  const box = await boxOf(divider)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function dragWithMouse(page: Page, divider: Locator, dx: number): Promise<void> {
  const { x, y } = await dragStart(divider)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 5 })
  await page.mouse.up()
}

async function dragWithTouch(page: Page, divider: Locator, by: Point): Promise<void> {
  const { x, y } = await dragStart(divider)
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (const step of [0.25, 0.5, 0.75, 1]) {
      const touchPoints = [{ x: x + by.x * step, y: y + by.y * step }]
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints })
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await session.detach()
  }
}

async function insertAtStart(page: Page, editor: Locator, text: string): Promise<void> {
  await editor.locator('.editor-virtualized').click()
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.insertText(text)
}

test.describe('resizable showcases (desktop)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('keeps the diff width through edits and theme changes', async ({ page }) => {
    await openShowcase(page, DIFF_PATH)
    const original = page.locator('[data-diff-pane="original"]')
    const modified = page.locator('[data-diff-pane="modified"]')
    const divider = page.getByRole('separator', { name: 'Resize diff panes' })
    const before = await boxOf(original)
    const right = await boxOf(modified)
    expect(before.height).toBeGreaterThan(400)
    expect(right.height).toBeGreaterThan(400)

    await dragWithMouse(page, divider, -120)
    await expectSize(original, 'width', before.width - 120)
    await expectSize(modified, 'width', right.width + 120)

    await modified.locator('.editor-diff-row-addition').first().click()
    await page.keyboard.insertText('EDITED_AFTER_RESIZE')
    await expect(modified).toContainText('EDITED_AFTER_RESIZE')
    await expect(original).not.toContainText('EDITED_AFTER_RESIZE')

    const background = () =>
      original
        .locator('.editor-virtualized')
        .evaluate((element) => getComputedStyle(element).backgroundColor)
    const dark = await background()
    await page.getByTestId('demo-theme-select').selectOption('github-light')
    await expect.poll(background).not.toBe(dark)
    await expectSize(original, 'width', before.width - 120)

    await page.getByTestId('demo-diff-unified').click()
    await expect(divider).toHaveCount(0)
    await expect(page.getByTestId('demo-diff-editor')).toContainText('EDITED_AFTER_RESIZE')
    await page.getByTestId('demo-diff-split').click()
    await expectSize(original, 'width', before.width - 120)
  })

  test('resizes collaboration peers without breaking sync or per-peer undo', async ({ page }) => {
    await openShowcase(page, 'collab/live-peers.ts')
    const alice = page.getByTestId('demo-collab-peer-a')
    const bob = page.getByTestId('demo-collab-peer-b')
    const divider = page.getByRole('separator', { name: 'Resize collaboration panes' })
    await expect(alice).toContainText('PeerEditSession')
    await expect(bob).toContainText('PeerEditSession')
    await insertAtStart(page, alice, '// Alice before resize\n')
    await expect(bob).toContainText('Alice before resize')

    const before = await boxOf(alice)
    const right = await boxOf(bob)
    await dragWithMouse(page, divider, 120)
    await expectSize(alice, 'width', before.width + 120)
    await expectSize(bob, 'width', right.width - 120)

    await insertAtStart(page, bob, '// Bob after resize\n')
    await expect(alice).toContainText('Bob after resize')
    // Undoing an edit made before the drag proves that both sessions survived it.
    await alice.locator('.editor-virtualized').click()
    await page.keyboard.press('ControlOrMeta+z')
    for (const peer of [alice, bob]) {
      await expect(peer).not.toContainText('Alice before resize')
      await expect(peer).toContainText('Bob after resize')
    }
  })

  test('resizes Markdown panes and keeps the source editor mounted', async ({ page }) => {
    await openShowcase(page, 'docs/release-notes.md')
    const source = page.getByTestId('demo-markdown-editor')
    const preview = page.getByTestId('demo-markdown-preview')
    const divider = page.getByRole('separator', { name: 'Resize Markdown panes' })
    await expect(source).toContainText('Singapore Editor')
    await expect(divider).toHaveCount(0)
    const surface = source.locator('.editor-virtualized')
    await surface.evaluate((element) => element.setAttribute('data-test-mounted', 'original'))

    await page.getByTestId('demo-md-split').click()
    await expect(preview.locator('article h1')).toContainText('Singapore Editor')
    const before = await boxOf(source)
    const right = await boxOf(preview)
    await dragWithMouse(page, divider, -120)
    await expectSize(source, 'width', before.width - 120)
    await expectSize(preview, 'width', right.width + 120)
    await divider.press('ArrowRight')
    await expect.poll(async () => (await boxOf(source)).width).toBeGreaterThan(before.width - 117)

    const sections = Array.from(
      { length: 60 },
      (_, index) => `## Section ${index}\n\nLine ${index}`,
    )
    await insertAtStart(page, source, sections.join('\n\n').concat('\n\n'))
    await expect(preview.locator('article')).toContainText('Section 59')
    const article = preview.locator('.editor-markdown-preview')
    const top = (port: Locator) => port.evaluate((element) => element.scrollTop)
    const scrollTo = (port: Locator, offset: number) =>
      port.evaluate((element, y) => {
        element.scrollTop = y
      }, offset)
    await scrollTo(surface, 0)
    await expect.poll(() => top(article)).toBe(0)
    await scrollTo(surface, 1200)
    await expect.poll(() => top(article)).toBeGreaterThan(300)
    await scrollTo(article, 0)
    await expect.poll(() => top(surface)).toBe(0)

    const resized = await boxOf(source)
    await page.getByTestId('demo-md-source').click()
    await expect(divider).toHaveCount(0)
    await expect(surface).toHaveAttribute('data-test-mounted', 'original')
    await expect(source).toContainText('Section 0')
    await page.getByTestId('demo-md-split').click()
    await expectSize(source, 'width', resized.width)
  })
})

test.describe('resizable showcases (390px phone)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('resizes stacked Markdown and collaboration panes by touch', async ({ page }) => {
    const showcases = [
      {
        path: 'docs/release-notes.md',
        label: 'Resize Markdown panes',
        first: page.getByTestId('demo-markdown-editor'),
        second: page.getByTestId('demo-markdown-preview'),
      },
      {
        path: 'collab/live-peers.ts',
        label: 'Resize collaboration panes',
        first: page.getByTestId('demo-collab-peer-a'),
        second: page.getByTestId('demo-collab-peer-b'),
      },
    ]
    for (const { path, label, first, second } of showcases) {
      await openShowcase(page, path)
      if (path.endsWith('.md')) await page.getByTestId('demo-md-split').click()
      const upper = await boxOf(first)
      const lower = await boxOf(second)
      expect(lower.y).toBeGreaterThanOrEqual(upper.y + upper.height)

      const divider = page.getByRole('separator', { name: label })
      await dragWithTouch(page, divider, { x: 0, y: 60 })
      await expectSize(first, 'height', upper.height + 60)
      await expectSize(second, 'height', lower.height - 60)
      await insertAtStart(page, first, 'Typed on a phone\n\n')
      await expect(second).toContainText('Typed on a phone')
    }
    await expectNoOverflow(page)
  })

  test('resizes side-by-side diff panes by touch', async ({ page }) => {
    await openShowcase(page, DIFF_PATH)
    await page.getByTestId('demo-diff-split').click()
    const original = page.locator('[data-diff-pane="original"]')
    const modified = page.locator('[data-diff-pane="modified"]')
    const left = await boxOf(original)
    const right = await boxOf(modified)
    expect(right.x).toBeGreaterThanOrEqual(left.x + left.width)

    const divider = page.getByRole('separator', { name: 'Resize diff panes' })
    await dragWithTouch(page, divider, { x: -30, y: 0 })
    await expectSize(original, 'width', left.width - 30)
    await expectSize(modified, 'width', right.width + 30)
    await expectNoOverflow(page)
  })
})

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
}
