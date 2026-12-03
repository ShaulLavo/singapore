import { browserPollTimeout } from '../../../scripts/browser-test-timeouts.ts'
import { afterEach, expect, test } from 'vitest'
import { commands } from 'vitest/browser'
import { Editor } from '../src/editor/Editor'
import { createPaintSnapshotPlugin } from '../src/paintSnapshotPlugin'
import '../src/style.css'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofKeyPress: (key: string) => Promise<void>
    proofType: (text: string) => Promise<void>
  }
}

let editor: Editor | undefined
let host: HTMLElement | undefined

afterEach(() => {
  editor?.dispose()
  host?.remove()
})

test('keeps a pending native scroll when the revealed selection is already visible', async () => {
  const { editor, scroller, line } = mountWideDocument()
  await frames()

  scroller.scrollTo({ top: 240, left: 240, behavior: 'instant' })
  const offset = 13 * line.length + 50
  editor.setSelection(offset, offset, { revealBlock: 'center-if-outside' })
  expect([scroller.scrollTop, scroller.scrollLeft]).toEqual([240, 240])
  await frames()
  expect(editor.getScrollPosition()).toEqual({ top: 240, left: 240 })
})

test('reveals an offscreen column without superseding native vertical scrolling', async () => {
  const { editor, scroller, line } = mountWideDocument(4097)
  editor.setScrollPosition({ left: 16000 })
  await frames()

  const positions: number[] = []
  const subscription = editor.onDidScroll(({ left }) => positions.push(left))
  try {
    scroller.scrollTo({ top: 160, behavior: 'instant' })
    const offset = 11 * line.length - 1
    editor.setSelection(offset, offset, { revealBlock: 'center-if-outside' })
    const maximum = scroller.scrollWidth - scroller.clientWidth
    expect(positions.length).toBeGreaterThan(0)
    expect(Math.max(...positions)).toBeLessThanOrEqual(maximum)
    await frames()
    expect(editor.getScrollPosition()).toEqual({ top: 160, left: scroller.scrollLeft })
    expect(maximum - scroller.scrollLeft).toBeLessThanOrEqual(1)
  } finally {
    subscription.dispose()
  }
})

test.each([
  { request: { top: NaN, left: Infinity }, expected: { top: 400, left: 400 } },
  { request: { top: 200, left: -Infinity }, expected: { top: 200, left: 400 } },
  { request: { top: NaN, left: 200 }, expected: { top: 400, left: 200 } },
])('leaves pending native scroll on non-finite axes $request', async ({ request, expected }) => {
  const { editor, scroller } = mountWideDocument()
  await frames()

  scroller.scrollTo({ top: 400, left: 400, behavior: 'instant' })
  editor.setScrollPosition(request)
  expect([scroller.scrollTop, scroller.scrollLeft]).toEqual([expected.top, expected.left])
  await frames()
  expect(editor.getScrollPosition()).toEqual(expected)
})

test('bounds a scroll request before a hidden editor becomes visible', async () => {
  host = document.createElement('div')
  host.style.cssText = 'display:none;width:600px;height:240px'
  document.body.append(host)
  editor = new Editor(host, { lineHeight: 20, scrollPastEnd: false })
  const editorInstance = editor
  editorInstance.setText('line\n'.repeat(200))

  editorInstance.setScrollPosition({ top: Number.MAX_VALUE })
  expect(editorInstance.getScrollPosition().top).toBe(4020)

  host.style.display = 'flex'
  await expect.poll(() => editorInstance.getScrollPosition().top).toBe(3780)
})

test.each([300, 1_000])(
  'completes native smooth scrolling %spx from the bottom',
  async (distance) => {
    const { editor, scroller } = mountWideDocument(200, false)
    editor.setScrollPosition({ top: Number.MAX_VALUE })
    await frames()
    const bottom = scroller.scrollHeight - scroller.clientHeight
    expect(scroller.scrollTop).toBe(bottom)

    const target = bottom - distance
    scroller.scrollTo({ top: target, behavior: 'smooth' })
    await expect.poll(() => scroller.scrollTop, { timeout: browserPollTimeout }).toBe(target)
    await expect.poll(() => editor.getScrollPosition().top).toBe(target)
  },
)

test('completes native smooth scrolling away from a capped endpoint', async () => {
  const { editor, scroller } = mountCappedDocument(19_999_900)
  editor.setScrollPosition({ top: Number.MAX_VALUE })
  await frames()
  const bottom = scroller.scrollHeight - scroller.clientHeight
  const logicalBottom = editor.getScrollPosition().top
  expect(scroller.scrollTop).toBe(bottom)
  expect(logicalBottom).toBeGreaterThan(bottom)

  const target = bottom - 1_000
  scroller.scrollTo({ top: target, behavior: 'smooth' })
  await expect.poll(() => scroller.scrollTop, { timeout: browserPollTimeout }).toBe(target)
  await expect
    .poll(() => editor.getScrollPosition().top)
    .toBeCloseTo((target / bottom) * logicalBottom, 1)
})

test('reaches the last line under inherited 250% zoom', async () => {
  const { editor, host, scroller } = mountWideDocument(200, false, 2.5)
  editor.setText(`${'line\n'.repeat(999_999)}final`)
  editor.setScrollPosition({ top: Number.MAX_VALUE })
  await frames()

  expect(scroller.scrollTop).toBeGreaterThan(0)
  expect(editor.getScrollPosition().top).toBe(20_000_000 - scroller.clientHeight)
  expect(host.querySelector('[data-editor-virtual-row="999999"]')?.textContent).toBe('final')
})

test.each([1, 2.5])('reaches the last line after changing inherited zoom to %s', async (zoom) => {
  const { editor, host, scroller } = mountWideDocument(200, false, 0.8)
  host.style.width = '240px'
  host.style.height = '151.5px'
  editor.setText(`${'line\n'.repeat(999_999)}final`)
  await frames()

  host.style.zoom = String(zoom)
  await frames()
  editor.setScrollPosition({ top: Number.MAX_VALUE })
  await frames()

  expect(scroller.scrollTop).toBeGreaterThan(0)
  expect(editor.getScrollPosition().top).toBeGreaterThanOrEqual(19_999_846)
  expect(host.querySelector('[data-editor-virtual-row="999999"]')?.textContent).toBe('final')
})

test('keeps the native endpoint within the recalibrated scroll extent', async () => {
  const { editor, host, scroller } = mountWideDocument(200, false)
  host.style.width = '240px'
  host.style.height = '160px'
  const text = `${'line\n'.repeat(999_999)}final`
  editor.setText(text)
  await frames()

  host.style.zoom = '2.5'
  await frames()
  scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' })
  await frames()
  editor.setSelection(text.length, text.length, { revealBlock: 'end' })
  await frames()
  editor.setScrollPosition({ top: Number.MAX_VALUE })
  await frames()
  const nativeEnd = scroller.scrollTop
  expect(nativeEnd).toBeGreaterThan(0)
  expect(editor.getScrollPosition().top).toBe(19_999_840)

  scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' })
  await frames()
  expect(scroller.scrollTop).toBe(nativeEnd)
  const viewport = scroller.getBoundingClientRect()
  const lastRow = scroller.querySelector('[data-editor-virtual-row="999999"]')
  expect(lastRow?.getBoundingClientRect().bottom).toBeCloseTo(viewport.bottom, 0)

  scroller.scrollBy({ top: -100, behavior: 'instant' })
  await frames()
  expect(editor.getScrollPosition().top).toBeLessThan(19_999_840)
  expect(editor.rowAtPoint(viewport.left + 10, viewport.top + 25)).not.toBeNull()
})

test.each([200, 1_000_000])(
  'preserves the browser endpoint of a zoomed %s-line editor',
  async (lines) => {
    const { editor, host, scroller } = mountWideDocument(200, false, 1.25)
    host.style.height = '151.5px'
    editor.setText(`${'line\n'.repeat(lines - 1)}final`)
    await frames()

    scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' })
    const endpoint = scroller.scrollTop
    expect(endpoint).toBeGreaterThan(0)
    await frames()
    expect(scroller.scrollTop).toBe(endpoint)

    editor.setScrollPosition({ top: 0 })
    await frames()
    scroller.scrollTo({ top: endpoint, behavior: 'smooth' })
    await expect.poll(() => scroller.scrollTop, { timeout: browserPollTimeout }).toBe(endpoint)
    await frames()
    expect(scroller.scrollTop).toBe(endpoint)
  },
)

test.each([
  { axis: 'left', initialLeft: 200, position: { left: Number.MAX_VALUE } },
  { axis: 'top', initialLeft: Number.MAX_VALUE, position: { top: 300 } },
])(
  'publishes a bounded offset when setting $axis during resize',
  async ({ initialLeft, position }) => {
    const { editor, scroller, host } = mountWideDocument()
    editor.setScrollPosition({ left: initialLeft })
    await frames()

    const resize = Promise.withResolvers<{ left: number; maximum: number; reported: number[] }>()
    const observer = new ResizeObserver(() => {
      if (scroller.clientWidth < 800) return
      observer.disconnect()
      const reported: number[] = []
      const subscription = editor.onDidScroll(({ left }) => reported.push(left))
      try {
        editor.setScrollPosition(position)
        resize.resolve({
          left: editor.getScrollPosition().left,
          maximum: scroller.scrollWidth - scroller.clientWidth,
          reported,
        })
      } finally {
        subscription.dispose()
      }
    })
    try {
      observer.observe(scroller)
      host.style.width = '850px'
      const { left, maximum, reported } = await resize.promise
      await frames()
      expect(maximum).toBeGreaterThan(0)
      expect(Math.abs(left - maximum)).toBeLessThanOrEqual(1)
      expect(reported.length).toBeGreaterThan(0)
      expect(Math.max(...reported)).toBeLessThanOrEqual(maximum + 1)
    } finally {
      observer.disconnect()
    }
  },
)

test.each([200, 400])('keeps native vertical input during resize with left %s', async (left) => {
  const { editor, scroller, host } = mountWideDocument(200, false)
  editor.setScrollPosition({ top: Number.MAX_VALUE })
  await frames()
  expect(editor.getScrollPosition().top).toBe(3780)

  const resize = Promise.withResolvers<{ nativeTop: number; top: number }>()
  const observer = new ResizeObserver(() => {
    if (scroller.clientHeight < 400) return
    observer.disconnect()
    scroller.scrollTo({ top: 300, behavior: 'instant' })
    editor.setScrollPosition({ left })
    resize.resolve({ nativeTop: scroller.scrollTop, top: editor.getScrollPosition().top })
  })
  try {
    observer.observe(scroller)
    host.style.height = '420px'
    const immediate = await resize.promise
    await frames()
    expect(immediate).toEqual({ nativeTop: 300, top: 300 })
    expect(editor.getScrollPosition()).toEqual({ top: 300, left })
  } finally {
    observer.disconnect()
  }
})

test.each([
  { top: 10_000_000, nativeClamp: false },
  { top: 19_999_900, nativeClamp: true },
])(
  'keeps the logical anchor at $top when resizing a capped scroll window',
  async ({ top, nativeClamp }) => {
    const { editor, scroller, host } = mountCappedDocument(top)
    await frames()
    const beforeResize = scroller.scrollTop
    expect(beforeResize).toBeLessThan(top)
    expect(editor.getScrollPosition().top).toBe(top)

    const resize = Promise.withResolvers<{ nativeTop: number; nativeMax: number; top: number }>()
    const observer = new ResizeObserver(() => {
      if (scroller.clientHeight < 400) return
      observer.disconnect()
      const nativeTop = scroller.scrollTop
      const nativeMax = scroller.scrollHeight - scroller.clientHeight
      editor.setScrollPosition({ left: 100 })
      resize.resolve({ nativeTop, nativeMax, top: editor.getScrollPosition().top })
    })
    const published: number[] = []
    const subscription = editor.onDidScroll(({ top }) => published.push(top))
    try {
      observer.observe(scroller)
      host.style.height = '420px'
      const immediate = await resize.promise
      await frames()
      expect(immediate.nativeTop).toBe(nativeClamp ? immediate.nativeMax : beforeResize)
      if (nativeClamp) expect(immediate.nativeTop).toBeLessThan(beforeResize)
      expect(immediate.top).toBe(top)
      expect(editor.getScrollPosition()).toEqual({ top, left: 100 })
      expect(published.length).toBeGreaterThan(0)
      expect(published.every((offset) => offset === top)).toBe(true)
    } finally {
      observer.disconnect()
      subscription.dispose()
    }
  },
)

const cappedResizes = [
  { height: 420, zoom: 1 },
  { height: 420.5, zoom: 1 },
  { height: 420.5, zoom: 1.25 },
]

test('keeps the logical anchor if the host grows before the first resize notification', async () => {
  const top = 19_999_900
  const { editor, scroller, host } = mountCappedDocument(top)
  const beforeResize = scroller.scrollTop
  expect(editor.getScrollPosition().top).toBe(top)

  host.style.height = '420px'
  const maximum = scroller.scrollHeight - scroller.clientHeight
  expect(maximum).toBeLessThan(beforeResize)
  expect(scroller.scrollTop).toBe(maximum)
  await frames()
  expect(editor.getScrollPosition().top).toBe(top)
})

test.each(cappedResizes)(
  'keeps the anchor when layout clamps a $height px scroller at zoom $zoom before resize delivery',
  async ({ height, zoom }) => {
    const top = 19_999_900
    const { editor, scroller, host } = mountCappedDocument(top, zoom)
    await frames()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    const beforeResize = scroller.scrollTop
    expect(editor.getScrollPosition().top).toBe(top)

    const published: number[] = []
    const subscription = editor.onDidScroll(({ top }) => published.push(top))
    try {
      host.style.height = `${height}px`
      const roundedMaximum = scroller.scrollHeight - scroller.clientHeight
      const clamped = scroller.scrollTop
      expect(Math.abs(clamped - roundedMaximum)).toBeLessThanOrEqual(2)
      expect(clamped).toBeLessThan(beforeResize)
      await frames()
      expect(editor.getScrollPosition().top).toBe(top)
      expect(published.every((offset) => offset === top)).toBe(true)
    } finally {
      subscription.dispose()
    }
  },
)

test.each(cappedResizes)(
  'keeps native movement immediately inside a $height px scroller at zoom $zoom',
  async ({ height, zoom }) => {
    const { editor, scroller, host } = mountCappedDocument(19_999_900, zoom)
    await frames()
    const beforeResize = scroller.scrollTop
    const resize = Promise.withResolvers<{ maximum: number; input: number; after: number }>()
    const observer = new ResizeObserver(() => {
      if (scroller.clientHeight < 400) return
      observer.disconnect()
      const maximum = scroller.scrollTop
      scroller.scrollTo({ top: maximum - 1, behavior: 'instant' })
      if (scroller.scrollTop === maximum)
        scroller.scrollTo({ top: maximum - 2, behavior: 'instant' })
      const input = scroller.scrollTop
      editor.setScrollPosition({ left: 100 })
      resize.resolve({ maximum, input, after: scroller.scrollTop })
    })
    try {
      observer.observe(scroller)
      host.style.height = `${height}px`
      const { maximum, input, after } = await resize.promise
      await frames()
      expect(maximum).toBeLessThan(beforeResize)
      expect(input).toBeLessThan(maximum)
      expect(maximum - input).toBeLessThanOrEqual(3)
      expect(after).toBe(input)
      expect(scroller.scrollTop).toBe(input)
    } finally {
      observer.disconnect()
    }
  },
)

test.each([
  {
    requests: [{ top: NaN, left: Infinity }],
    scrollPosition: undefined,
    expected: { top: 600, left: 300 },
  },
  {
    requests: [{ top: 800 }, { left: 500 }],
    scrollPosition: undefined,
    expected: { top: 800, left: 500 },
  },
  { requests: [{ left: 500 }], scrollPosition: { top: 800 }, expected: { top: 800, left: 500 } },
])(
  'merges valid scroll axes while saved paint is on screen',
  async ({ requests, scrollPosition, expected }) => {
    host = document.createElement('div')
    host.style.cssText = 'display:flex;width:600px;height:240px'
    document.body.append(host)
    const documentId = 'scroll.txt'
    const text = `${'x'.repeat(200)}\n`.repeat(200)
    const options = {
      lineHeight: 20,
      documentKey: documentId,
      plugins: [createPaintSnapshotPlugin()],
    }
    editor = new Editor(host, options)
    editor.openDocument({ documentId, text, scrollPosition: { top: 600, left: 300 } })
    await frames()
    const capture = editor.captureSnapshot()
    expect(capture).not.toBeNull()
    editor.dispose()

    editor = new Editor(host, { ...options, snapshot: capture!.paint })
    expect(editor.getPresentationState()).toBe('provisional')
    expect(editor.getScrollPosition()).toEqual({ top: 600, left: 300 })
    for (const position of requests) editor.setScrollPosition(position)
    editor.openDocument({ documentId, text, scrollPosition })
    await frames()
    expect(editor.getScrollPosition()).toEqual(expected)
  },
)

function mountWideDocument(lineLength = 200, scrollPastEnd = true, zoom = 1) {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:600px;height:240px'
  host.style.zoom = String(zoom)
  document.body.append(host)
  editor = new Editor(host, { lineHeight: 20, scrollPastEnd })
  const line = `${'x'.repeat(lineLength)}\n`
  editor.setText(line.repeat(200))
  editor.setScrollPosition({ top: 200, left: 200 })
  const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
  return { editor, scroller, line, host }
}

function mountCappedDocument(top: number, zoom = 1) {
  const fixture = mountWideDocument(200, true, zoom)
  const firstWideRow = Math.floor(top / 20) - 5
  const wideRows = Math.min(100, 1_000_000 - firstWideRow)
  fixture.editor.setText(
    'line\n'.repeat(firstWideRow) +
      `${'x'.repeat(200)}\n`.repeat(wideRows) +
      'line\n'.repeat(1_000_000 - firstWideRow - wideRows),
  )
  fixture.editor.setScrollPosition({ top, left: 0 })
  return fixture
}

test.each([1_000, 1_000_000])(
  'restores and navigates a %s-line document through logical scroll positions',
  async (lines) => {
    host = document.createElement('div')
    host.style.cssText = 'display:flex;width:600px;height:200px'
    document.body.append(host)
    editor = new Editor(host, { lineHeight: 20, inputRoute: 'textarea', scrollPastEnd: false })
    const middle = lines / 2
    const top = middle * 20
    editor.openDocument({
      documentId: 'scroll.txt',
      text: 'line\n'.repeat(lines - 1) + 'final',
      scrollPosition: { top },
    })
    await frames()
    expect(editor.getScrollPosition().top).toBe(top)
    const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
    if (lines === 1_000_000) expect(scroller.scrollTop).toBeLessThan(top)
    else expect(scroller.scrollTop).toBe(top)
    assertPaintedRow(middle + 1)

    editor.focus()
    await commands.proofKeyPress('Control+End')
    await commands.proofType(' edited')
    await frames()
    expect(editor.getTextSnapshot().lineCount).toBe(lines)
    expect(editor.getState().cursor.row).toBe(lines - 1)
    expect(host.querySelector(`[data-editor-virtual-row="${lines - 1}"]`)?.textContent).toBe(
      'final edited',
    )
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight)
    expect(editor.getScrollPosition().top).toBe(lines * 20 - scroller.clientHeight)
    assertPaintedRow(lines - 2)
    assertPaintedRow(lines - 1)
  },
)

function assertPaintedRow(index: number) {
  const row = host!.querySelector<HTMLElement>(`[data-editor-virtual-row="${index}"]`)!
  expect(row).not.toBeNull()
  const box = row.getBoundingClientRect()
  expect(box.height).toBe(20)
  const hit = document.elementFromPoint(box.left + 8, box.top + box.height / 2)
  expect(hit === row || row.contains(hit)).toBe(true)
}

async function frames() {
  for (let index = 0; index < 3; index++) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
}
