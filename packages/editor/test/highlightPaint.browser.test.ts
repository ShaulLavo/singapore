import { inlineReplacements } from '../src/inlineReplacements'
import { afterEach, assert, expect, it, vi } from 'vitest'
import { commands } from 'vitest/browser'
import { createInlineMap } from '../src/text/inlineMap'
import { createPieceTableSnapshot } from '@singapore-editor/core'
import {
  createDomRangeForChunkRange,
  createStaticRangeForChunkRange,
} from '../src/virtualization/virtualizedTextViewGeometry'
import { Editor } from '../src/editor/Editor'
import { init, MarkdownDocument } from 'tree-sitter-md'
import { markdownInlineReplacements } from '../../markdown/src/replacements'
import { decodePaintSnapshot, mountPaintSnapshot } from '../src/paint'
import { VirtualizedTextView } from '../src/virtualization'
import { createPaintSnapshotPlugin } from '../src/paintSnapshotPlugin'
import { countInk, decodePngScreenshot } from './factories/screenshotPixels'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofHighlightPaintScreenshot: (hostId: string, label?: string) => Promise<string>
  }
}

const mounted: { host: HTMLElement; view: VirtualizedTextView }[] = []
afterEach(() => {
  for (const { host, view } of mounted.splice(0)) {
    view.dispose()
    host.remove()
  }
})

it('keeps syntax red beneath a colorless wash in every engine', async () => {
  const { host, view } = mount()
  const control = await pixels(host.id)
  expect(redInk(control)).toBeGreaterThan(20)
  view.setRangeHighlight('paint-wash', [{ start: 0, end: 12 }], { backgroundColor: '#333333' })
  const painted = await pixels(host.id)
  expect(redInk(painted)).toBeGreaterThan(20)
})

it('fades each token in its own hue', async () => {
  const { host, view } = mount()
  view.setRangeHighlight('fade', [{ start: 0, end: 12 }], { overlay: { dim: 0.5 } })
  const painted = await pixels(host.id)
  expect(redInk(painted)).toBe(0)
  expect(
    countInk(painted, (red, green, blue) => red > 70 && red < 150 && green < 20 && blue < 20),
  ).toBeGreaterThan(20)
})

it('keeps a plain-text overlay range after an atomic text update', async () => {
  const { host, view } = mount()
  view.setTokens([])
  view.setRangeHighlight('spelling', [{ start: 4, end: 9 }], {
    overlay: { textDecoration: 'underline wavy blue' },
  })
  await pixels(host.id)
  view.runAtomicRender(() => {
    view.setText('NMMMMMMMMMMM')
    view.setRangeHighlight('spelling', [{ start: 4, end: 9 }], {
      overlay: { textDecoration: 'underline wavy blue' },
    })
  })
  await pixels(host.id)
  const ranges = [...CSS.highlights]
    .filter(([name]) => name.includes('-overlay-base-'))
    .flatMap(([, highlight]) =>
      Array.from(highlight, (range) => [range.startOffset, range.endOffset]),
    )
  expect(ranges).toEqual([[4, 9]])
})

it('strikes syntax with a line in the same explicit hue', async () => {
  const { host, view } = mount()
  const control = await pixels(host.id)
  view.setRangeHighlight('strike', [{ start: 0, end: 12 }], {
    overlay: { textDecoration: 'line-through' },
  })
  const painted = await pixels(host.id)
  expect(redInk(painted)).toBeGreaterThan(redInk(control) + 20)
  expect(countInk(painted, (red, green, blue) => red > 180 && green > 180 && blue > 180)).toBe(0)
})

it('fades untokenized foreground and preserves higher-priority colors', async () => {
  const { host, view } = mount()
  view.setTokens([])
  view.setRangeHighlight('fade', [{ start: 0, end: 12 }], { overlay: { dim: 0.5 } })
  const base = await pixels(host.id)
  expect(
    countInk(
      base,
      (red, green, blue) =>
        red > 70 && red < 150 && Math.abs(red - green) < 3 && Math.abs(red - blue) < 3,
    ),
  ).toBeGreaterThan(20)
  view.setTokens([{ start: 0, end: 12, style: { color: '#ff0000' } }])
  view.setRangeHighlight('semantic', [{ start: 0, end: 12 }], { color: '#00ff00', zIndex: 2 })
  const semantic = await pixels(host.id)
  expect(redInk(semantic)).toBe(0)
  expect(
    countInk(semantic, (red, green, blue) => red < 20 && green > 70 && green < 150 && blue < 20),
  ).toBeGreaterThan(20)
  view.setRangeHighlight('find', [{ start: 0, end: 12 }], {
    color: '#0000ff',
    zIndex: 6,
    dimmable: false,
  })
  expect(
    countInk(await pixels(host.id), (red, green, blue) => red < 20 && green < 20 && blue > 180),
  ).toBeGreaterThan(20)
})

// Registering a high priority before a lower one used to abort WebKit's paint, closing the page.
it('paints a semantic color that arrives after the error over the same word', async () => {
  const { host, view } = mount()
  view.setRangeHighlight('unused', [{ start: 0, end: 12 }], { overlay: { dim: 0.6 } })
  view.setRangeHighlight('error', [{ start: 0, end: 12 }], {
    color: '#0000ff',
    textDecoration: 'underline',
    zIndex: 3,
    dimmable: false,
  })
  view.setRangeHighlight('semantic', [{ start: 0, end: 12 }], { color: '#00ff00', zIndex: 2 })
  const painted = await pixels(host.id)
  expect(countInk(painted, isBlue)).toBeGreaterThan(20)
  expect(redInk(painted)).toBe(0)
  expect(countInk(painted, (red, green) => red < 20 && green > 70)).toBe(0)
})

it('stacks backgrounds by priority when the strongest is registered first', async () => {
  const { host, view } = mount()
  const matches = [0, 2, 4, 6, 8].map((start) => ({ start, end: start + 2 }))
  view.setRangeHighlight('current', [{ start: 0, end: 12 }], {
    backgroundColor: '#0000ff',
    zIndex: 3,
  })
  view.setRangeHighlight('scope', matches, { backgroundColor: '#ffff00', zIndex: 1 })
  view.setRangeHighlight('match', [{ start: 0, end: 12 }], {
    backgroundColor: '#00ff00',
    zIndex: 2,
  })
  const painted = await pixels(host.id)
  expect(countInk(painted, isBlue)).toBeGreaterThan(200)
  expect(countInk(painted, (_red, green, blue) => green > 180 && blue < 20)).toBe(0)
})

it('paints a token style first used after a range color', async () => {
  const { host, view } = mount()
  view.setRangeHighlight('error', [{ start: 0, end: 4 }], { color: '#0000ff', zIndex: 3 })
  view.setRangeHighlight('selection', [{ start: 0, end: 12 }], { backgroundColor: '#303030' })
  view.setTokens([
    { start: 0, end: 4, style: { color: '#ff0000' } },
    { start: 4, end: 8, style: { color: '#fe0000' } },
    { start: 8, end: 12, style: { color: '#fd0000' } },
  ])
  const painted = await pixels(host.id)
  expect(countInk(painted, isBlue)).toBeGreaterThan(20)
  expect(redInk(painted)).toBeGreaterThan(20)
})

it('restores priority order when a hidden editor is shown again', async () => {
  const { host, view } = mount()
  view.setRangeHighlight('unused', [{ start: 0, end: 12 }], { overlay: { dim: 0.6 } })
  view.setRangeHighlight('error', [{ start: 0, end: 12 }], {
    color: '#0000ff',
    zIndex: 3,
    dimmable: false,
  })
  view.setRangeHighlight('semantic', [{ start: 0, end: 12 }], { color: '#00ff00', zIndex: 2 })
  await pixels(host.id)
  CSS.highlights.clear()
  view.restorePresentationHighlights()
  readdHighlightRanges()
  expect(countInk(await pixels(host.id), isBlue)).toBeGreaterThan(20)
})

it('returns to declared order when a priority drops to a tie', async () => {
  const { host, view } = mount()
  const range = [{ start: 0, end: 12 }]
  view.setRangeHighlight('first', range, { color: '#00ff00', zIndex: 3 })
  view.setRangeHighlight('second', range, { color: '#0000ff', zIndex: 2 })
  await pixels(host.id)
  view.setRangeHighlight('first', range, { color: '#00ff00', zIndex: 2 })
  const painted = await pixels(host.id)
  expect(countInk(painted, isBlue)).toBeGreaterThan(20)
  expect(countInk(painted, (red, green) => red < 20 && green > 180)).toBe(0)
})

it('paints a range color above syntax when its priority rises to a tie', async () => {
  const { host, view } = mount()
  const range = [{ start: 0, end: 12 }]
  view.setRangeHighlight('semantic', range, { color: '#0000ff', zIndex: -1 })
  expect(redInk(await pixels(host.id))).toBeGreaterThan(20)
  view.setRangeHighlight('semantic', range, { color: '#0000ff', zIndex: 0 })
  const painted = await pixels(host.id)
  expect(countInk(painted, isBlue)).toBeGreaterThan(20)
  expect(redInk(painted)).toBe(0)
})

it('returns to declared order on a tie after an overlay was removed', async () => {
  const { host, view } = mount()
  const range = [{ start: 0, end: 12 }]
  view.setRangeHighlight('first', range, { color: '#00ff00', zIndex: 3 })
  view.setRangeHighlight('second', range, { color: '#0000ff', zIndex: 2 })
  view.setRangeHighlight('unused', range, { overlay: { dim: 0.6 } })
  view.clearRangeHighlight('unused')
  await pixels(host.id)
  view.setRangeHighlight('first', range, { color: '#00ff00', zIndex: 2 })
  const painted = await pixels(host.id)
  expect(countInk(painted, isBlue)).toBeGreaterThan(20)
  expect(countInk(painted, (red, green) => red < 20 && green > 180)).toBe(0)
})

it('keeps the order of another editor that uses the same highlight name', async () => {
  const first = mount()
  const second = mount()
  const range = [{ start: 0, end: 12 }]
  first.view.setRangeHighlight('shared', range, { color: '#00ff00', zIndex: 1 })
  first.view.setRangeHighlight('own', range, { color: '#00ff00', zIndex: 1 })
  second.view.setRangeHighlight('unused', range, { overlay: { dim: 0.6 } })
  second.view.setRangeHighlight('shared', range, {
    color: '#0000ff',
    zIndex: 3,
    dimmable: false,
  })
  second.view.setRangeHighlight('other', range, { color: '#00ff00', zIndex: 2 })
  await pixels(second.host.id)
  first.view.setRangeHighlight('own', range, { color: '#00ff00', zIndex: 2 })
  readdHighlightRanges()
  expect(countInk(await pixels(second.host.id), isBlue)).toBeGreaterThan(20)
})

it('leaves the colors of another editor alone when a priority changes', async () => {
  const first = mount()
  const second = mount()
  const range = [{ start: 0, end: 12 }]
  first.view.setRangeHighlight('first', range, { color: '#00ff00', zIndex: 1 })
  second.view.setRangeHighlight('second', range, { color: '#0000ff', zIndex: 0 })
  second.view.setTokens([{ start: 0, end: 12, style: { color: '#fe0000' } }])
  const before = redInk(await pixels(second.host.id))
  expect(before).toBeGreaterThan(20)
  first.view.setRangeHighlight('first', range, { color: '#00ff00', zIndex: 2 })
  expect(redInk(await pixels(second.host.id))).toBe(before)
})

it.each(['host-overlay-base-0', 'editor-shared-token-custom'])(
  'keeps the range color %s above syntax despite its name',
  async (name) => {
    const { host, view } = mount()
    const range = [{ start: 0, end: 12 }]
    view.setRangeHighlight('unused', range, { overlay: { dim: 0.6 } })
    view.setRangeHighlight(name, range, { color: '#0000ff', zIndex: -1, dimmable: false })
    await pixels(host.id)
    view.setRangeHighlight(name, range, { color: '#0000ff', zIndex: 0, dimmable: false })
    const painted = await pixels(host.id)
    expect(countInk(painted, isBlue)).toBeGreaterThan(20)
    expect(redInk(painted)).toBe(0)
  },
)

it.each([
  ['shown again', (view: VirtualizedTextView) => view.restorePresentationHighlights()],
  ['focused again', () => window.dispatchEvent(new Event('focus'))],
])('restores faded syntax colors when the editor is %s', async (_, restore) => {
  const { host, view } = mount()
  view.setRangeHighlight('unused', [{ start: 0, end: 12 }], { overlay: { dim: 0.5 } })
  const isFadedRed = (red: number, green: number, blue: number) =>
    red > 70 && green < 20 && blue < 20
  const before = countInk(await pixels(host.id), isFadedRed)
  expect(before).toBeGreaterThan(20)
  CSS.highlights.clear()
  restore(view)
  readdHighlightRanges()
  expect(countInk(await pixels(host.id), isFadedRed)).toBe(before)
})

// WebKit can keep stale paint after a restore; adding the ranges again makes it draw them.
function readdHighlightRanges(): void {
  for (const highlight of CSS.highlights.values()) {
    const ranges = Array.from(highlight)
    highlight.clear()
    for (const range of ranges) highlight.add(range)
  }
}

function isBlue(red: number, green: number, blue: number): boolean {
  return red < 20 && green < 20 && blue > 180
}

function mount() {
  const host = document.createElement('div')
  host.id = `paint-${mounted.length}`
  host.style.cssText = 'width:480px;height:80px;background:black;color:white;font:24px monospace'
  host.style.setProperty('--editor-background', '#000000')
  host.style.setProperty('--editor-foreground', '#ffffff')
  document.body.append(host)
  const view = new VirtualizedTextView(host, { rowHeight: 32, overscan: 0 })
  // The fades below are measured against black, which the view would otherwise paint white.
  view.setTheme({ type: 'dark', backgroundColor: '#000000', foregroundColor: '#ffffff' })
  view.setText('MMMMMMMMMMMM')
  view.setScrollMetrics(0, 80, 480)
  view.setTokens([{ start: 0, end: 12, style: { color: '#ff0000' } }])
  mounted.push({ host, view })
  return { host, view }
}

async function pixels(hostId: string, label?: string): Promise<ImageData> {
  const screenshot = await commands.proofHighlightPaintScreenshot(hostId, label)
  return decodePngScreenshot(screenshot)
}

function redInk(image: ImageData): number {
  return countInk(image, (red, green, blue) => red > 150 && green < 100 && blue < 100)
}

it('keeps an equal-priority range color above twins after a token refresh', async () => {
  const { host, view } = mount()
  view.setRangeHighlight('color', [{ start: 0, end: 12 }], { color: '#00ff00' })
  view.setRangeHighlight('fade', [{ start: 0, end: 6 }], { overlay: { dim: 0.5 } })
  view.setTokens([{ start: 0, end: 12, style: { color: '#ff0000' } }])
  const painted = await pixels(host.id)
  expect(redInk(painted)).toBe(0)
  expect(
    countInk(painted, (red, green, blue) => red < 20 && green > 70 && blue < 20),
  ).toBeGreaterThan(20)
})

it('refreshes only the revealed editor ranges and preserves shared syntax groups', () => {
  const peer = mount()
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:80px;visibility:hidden'
  document.body.append(host)
  const editor = new Editor(host, { presentationReady: false })
  try {
    editor.setText('MMMMMMMMMMMM')
    editor.setTokens([{ start: 0, end: 12, style: { color: '#ff0000' } }])
    const entry = [...CSS.highlights].find(([, group]) =>
      [...group].some((range) => host.contains(range.startContainer)),
    )!
    expect(entry).toBeDefined()
    const [name, group] = entry
    const ranges = [...group]
    const owned = ranges.filter((range) => host.contains(range.startContainer))
    const peerRanges = ranges.filter((range) => peer.host.contains(range.startContainer))
    expect(owned.length).toBeGreaterThan(0)
    expect(peerRanges.length).toBeGreaterThan(0)
    const removed = vi.spyOn(group, 'delete')
    host.style.visibility = 'visible'
    editor.setPresentationReady(true)
    expect(removed.mock.calls.map(([range]) => range)).toEqual(
      CSS.supports('-webkit-nbsp-mode', 'space') ? owned : [],
    )
    expect(CSS.highlights.get(name)).toBe(group)
    expect(new Set(group)).toEqual(new Set(ranges))
    removed.mockClear()
    editor.setPresentationReady(true)
    expect(removed).not.toHaveBeenCalled()
    editor.setPresentationReady(false)
    editor.setPresentationReady(true)
    expect(removed.mock.calls.map(([range]) => range)).toEqual(
      CSS.supports('-webkit-nbsp-mode', 'space') ? owned : [],
    )
    editor.dispose()
    expect([...group]).toEqual(peerRanges)
    removed.mockClear()
    editor.setPresentationReady(false)
    editor.setPresentationReady(true)
    expect(removed).not.toHaveBeenCalled()
    removed.mockRestore()
  } finally {
    editor.dispose()
    host.remove()
  }
})

it('limits native presentation invalidation to the engine capability that needs it', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:1280px;height:600px;visibility:hidden'
  document.body.append(host)
  const editor = new Editor(host, { presentationReady: false, lineHeight: 18 })
  try {
    editor.setText(('x '.repeat(100) + '\n').repeat(50_000))
    const styles = [{ color: '#ff0000' }, { color: '#0000ff' }]
    editor.setTokens(
      Array.from({ length: 40_000 }, (_, index) => {
        const start = Math.floor(index / 100) * 201 + (index % 100) * 2
        return { start, end: start + 1, style: styles[index % 2]! }
      }),
    )
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const entries = [...CSS.highlights].filter(([, group]) =>
      [...group].some((range) => host.contains(range.startContainer)),
    )
    const count = entries.reduce(
      (sum, [, group]) =>
        sum + [...group].filter((range) => host.contains(range.startContainer)).length,
      0,
    )
    expect(count).toBeGreaterThan(1_000)
    host.style.visibility = 'visible'
    const samples: number[] = []
    for (let index = 0; index < 10; index++) {
      editor.setPresentationReady(false)
      const start = performance.now()
      editor.setPresentationReady(true)
      samples.push(performance.now() - start)
    }
    console.info(
      'presentation membership cost',
      JSON.stringify({
        count,
        samples,
        nativeCapability: CSS.supports('-webkit-nbsp-mode', 'space'),
        touchCallout: CSS.supports('-webkit-touch-callout', 'none'),
        nbspMode: CSS.supports('-webkit-nbsp-mode', 'space'),
      }),
    )
    const removed = entries.map(([, group]) => vi.spyOn(group, 'delete'))
    try {
      editor.setPresentationReady(false)
      editor.setPresentationReady(true)
      expect(removed.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(
        CSS.supports('-webkit-nbsp-mode', 'space') ? count : 0,
      )
    } finally {
      for (const spy of removed) spy.mockRestore()
    }
  } finally {
    editor.dispose()
    host.remove()
  }
})

it.for(['light', 'dark'] as const)(
  'keeps plain text beside a Markdown link in foreground in %s',
  async (appearance) => {
    await init()
    const source = '[MMMM](https://example.com) MMMM\nlast'
    const parser = new MarkdownDocument()
    parser.setText(source)
    const host = document.createElement('div')
    host.id = `link-boundary-${appearance}`
    host.style.cssText = 'width:390px;height:100px;position:relative'
    host.style.setProperty('--editor-link-color', '#ff0000')
    document.body.append(host)
    const foreground = appearance === 'dark' ? '#ffffff' : '#000000'
    const editor = new Editor(host, {
      plugins: [createPaintSnapshotPlugin()],
      scrollMode: 'content',
      cursorLineHighlight: { rowBackground: false, gutterNumber: false, gutterBackground: false },
      fontSize: 24,
      lineHeight: 32,
      theme: {
        type: appearance,
        foregroundColor: foreground,
        backgroundColor: appearance === 'dark' ? '#000000' : '#ffffff',
      },
    })
    const target = document.createElement('div')
    target.id = `${host.id}-static`
    target.style.cssText = 'width:390px;position:relative'
    document.body.append(target)
    let restored: ReturnType<typeof mountPaintSnapshot> = null
    try {
      editor.setText(source)
      editor.setSelection(source.length)
      editor.add(
        inlineReplacements((context) =>
          markdownInlineReplacements(context.textSnapshot, parser.decorations(0, source.length), {
            linkTargets: parser.linkTargets(0, source.length),
          }),
        ),
      )
      editor.setTokens([{ start: 0, end: source.indexOf(')') + 1, style: { color: '#ff0000' } }])
      await expect.poll(() => host.querySelector('a')?.textContent).toBe('MMMM')
      const row = host.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')!
      const plain = row.lastChild as Text
      expect(plain.data).toBe(' MMMM')
      const bounds = document.createRange()
      bounds.selectNodeContents(plain)
      const left = Math.ceil(bounds.getBoundingClientRect().left - row.getBoundingClientRect().left)
      const live = await pixels(host.id, `${appearance}-live`)
      expect(redInkAfter(live, left)).toBe(0)
      expect(redInk(live)).toBeGreaterThan(0)
      const saved = editor.captureSnapshot({ scope: 'document' })
      expect(saved.status, JSON.stringify(saved)).toBe('ready')
      assert(saved.status === 'ready')
      restored = mountPaintSnapshot(target, decodePaintSnapshot(saved.paint)!, { width: 390 })
      expect(restored).toBeTruthy()
      const snapshot = await pixels(target.id, `${appearance}-static`)
      expect(redInkAfter(snapshot, left)).toBe(0)
      expect(Array.from(snapshot.data)).toEqual(Array.from(live.data))
      const ranges = [...CSS.highlights].flatMap(([, group]) =>
        [...group].filter((range) => host.contains(range.startContainer)),
      )
      expect(ranges.length).toBeGreaterThan(0)
      for (const range of ranges) {
        expect(range.endContainer === plain && range.endOffset === 0).toBe(false)
        if (range.startContainer.nodeType !== Node.TEXT_NODE) continue
        expect(range.startOffset).toBeLessThan((range.startContainer as Text).length)
      }
    } finally {
      restored?.dispose()
      editor.dispose()
      parser.dispose()
      host.remove()
      target.remove()
    }
  },
)

function redInkAfter(image: ImageData, left: number): number {
  const canvas = new OffscreenCanvas(image.width, image.height)
  const context = canvas.getContext('2d')!
  context.putImageData(image, 0, 0)
  return redInk(context.getImageData(left, 0, image.width - left, image.height))
}

it.each([
  [
    'Range',
    (...args: Parameters<typeof createStaticRangeForChunkRange>) =>
      createDomRangeForChunkRange(...args, 'highlight'),
  ],
  ['StaticRange', createStaticRangeForChunkRange],
] as const)(
  'bounds native ranges by their first and last covered text nodes (%s)',
  (_name, createRange) => {
    const { host, view } = mount()
    view.setTokens([])
    view.setText('AbbC')
    view.setInlineMap(
      createInlineMap(createPieceTableSnapshot('AbbC'), [
        {
          id: 'link',
          startIndex: 1,
          endIndex: 3,
          text: 'B',
          render(container) {
            const anchor = document.createElement('a')
            anchor.textContent = 'B'
            container.append(anchor)
          },
        },
      ]),
    )
    const row = view.getState().mountedRows[0]!
    const chunk = row.chunks[0]!
    expect(createRange(document, row, chunk, 1, 1)).toBeNull()
    const first = host.querySelector('[data-editor-virtual-row="0"]')!
    const nodes = document.createTreeWalker(first, NodeFilter.SHOW_TEXT)
    const covered: Text[] = []
    while (nodes.nextNode()) covered.push(nodes.currentNode as Text)
    expect(covered.map((node) => node.data)).toEqual(['A', 'B', 'C'])
    for (const [start, end, node] of [
      [0, 1, covered[0]!],
      [1, 3, covered[1]!],
      [3, 4, covered[2]!],
    ] as const) {
      const range = createRange(document, row, chunk, start, end)!
      expect(range.startContainer).toBe(node)
      expect(range.startOffset).toBe(0)
      expect(range.endContainer).toBe(node)
      expect(range.endOffset).toBe(1)
    }
  },
)

it.each([5, 7])(
  'paints the whole atomic widget selection through source offset %s',
  async (end) => {
    const { host, view } = mount()
    const source = 'A@foo Z'
    view.setTokens([])
    host.style.setProperty('--editor-selection-background', '#ff0000')
    view.setText(source)
    view.setInlineMap(
      createInlineMap(createPieceTableSnapshot(source), [
        {
          id: 'chip',
          startIndex: 1,
          endIndex: 5,
          text: '@foo',
          atomic: true,
          reveal: 'never',
          render(container) {
            container.style.cssText = 'width:120px;padding:0 10px;box-sizing:content-box'
            container.textContent = 'W'
          },
        },
      ]),
    )
    view.setSelection(1, end)
    const row = host.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')!
    const widget = row.querySelector<HTMLElement>('[data-editor-inline-widget]')!
    const box = widget.getBoundingClientRect()
    expect(box.width).toBe(140)
    const painted = await pixels(host.id, `atomic-selection-${end}`)
    const rectangles = row.querySelectorAll<HTMLElement>('.editor-virtualized-selection-range')
    expect(rectangles.length).toBe(1)
    const selection = rectangles[0]!.getBoundingClientRect()
    expect(selection.left).toBeCloseTo(box.left, 0)
    expect(selection.right).toBeGreaterThanOrEqual(box.right - 0.5)
    if (end > 5) {
      const nodes = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      let suffixText = nodes.nextNode()
      while (suffixText && !suffixText.textContent?.endsWith('Z')) suffixText = nodes.nextNode()
      assert(suffixText)
      const suffix = document.createRange()
      suffix.selectNodeContents(suffixText)
      expect(selection.right).toBeCloseTo(suffix.getBoundingClientRect().right, 0)
    }
    const left = Math.ceil(box.left - row.getBoundingClientRect().left) + 1
    const right = Math.floor(box.right - row.getBoundingClientRect().left) - 1
    for (let x = left; x < right; x++) {
      const offset = (29 * painted.width + x) * 4
      expect(painted.data[offset]).toBe(255)
      expect(painted.data[offset + 1]).toBe(0)
      expect(painted.data[offset + 2]).toBe(0)
    }
    expect(
      countInk(
        cropHorizontal(painted, left, right),
        (red, green, blue) => red > 180 && green > 180 && blue > 180,
      ),
    ).toBeGreaterThan(15)
  },
)

function cropHorizontal(image: ImageData, left: number, right: number): ImageData {
  const canvas = new OffscreenCanvas(image.width, image.height)
  const context = canvas.getContext('2d')
  assert(context)
  context.putImageData(image, 0, 0)
  return context.getImageData(left, 0, Math.max(1, right - left), image.height)
}

function nearRgb(
  red: number,
  green: number,
  blue: number,
  target: readonly [number, number, number],
  tolerance = 8,
): boolean {
  return (
    Math.abs(red - target[0]) <= tolerance &&
    Math.abs(green - target[1]) <= tolerance &&
    Math.abs(blue - target[2]) <= tolerance
  )
}

const OPAQUE_SELECTION_THEMES = [
  {
    appearance: 'dark' as const,
    background: '#000000',
    foreground: '#ffffff',
    selection: '#1f3b5c',
    selectionRgb: [31, 59, 92] as const,
    inactiveSelection: '#3a3d41',
    inactiveSelectionRgb: [58, 61, 65] as const,
    whitespaceColor: '#00ff00',
    matchesForeground: (red: number, green: number, blue: number) =>
      red > 180 && green > 180 && blue > 180,
    matchesWhitespace: (red: number, green: number, blue: number) =>
      green > 140 && green > red + 50 && green > blue + 35,
  },
  {
    appearance: 'light' as const,
    background: '#ffffff',
    foreground: '#000000',
    selection: '#cfe0ff',
    selectionRgb: [207, 224, 255] as const,
    inactiveSelection: '#e5e7eb',
    inactiveSelectionRgb: [229, 231, 235] as const,
    whitespaceColor: '#00aa00',
    matchesForeground: (red: number, green: number, blue: number) =>
      red < 80 && green < 80 && blue < 80,
    matchesWhitespace: (red: number, green: number, blue: number) =>
      green > red + 25 && green > blue + 25,
  },
] as const

it.for(OPAQUE_SELECTION_THEMES)(
  'paints opaque selectionColor behind code text, syntax tokens, and hidden whitespace in $appearance theme',
  async (spec) => {
    const host = document.createElement('div')
    host.id = `opaque-selection-${spec.appearance}`
    host.style.cssText = 'width:480px;height:80px;display:flex'
    document.body.append(host)
    const editor = new Editor(host, {
      cursorLineHighlight: { rowBackground: false, gutterNumber: false, gutterBackground: false },
      fontSize: 24,
      hiddenCharacters: 'show-on-selection',
      lineHeight: 32,
      theme: {
        type: spec.appearance,
        backgroundColor: spec.background,
        foregroundColor: spec.foreground,
        selectionColor: spec.selection,
        inactiveSelectionColor: spec.inactiveSelection,
      },
    })
    try {
      const editorRoot = host.querySelector<HTMLElement>('.editor-virtualized')
      assert(editorRoot)
      editorRoot.style.setProperty('--editor-hidden-character-foreground', spec.whitespaceColor)
      const source = 'MMMM NNNN'
      editor.setText(source)
      editor.setTokens([{ start: 0, end: 4, style: { color: '#ff0000' } }])
      editor.focus()
      editor.setSelection(0, source.length)
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const active = await pixels(host.id)
      expect(
        countInk(active, (red, green, blue) => nearRgb(red, green, blue, spec.selectionRgb)),
      ).toBeGreaterThan(200)
      expect(redInk(active)).toBeGreaterThan(20)
      expect(countInk(active, spec.matchesForeground)).toBeGreaterThan(20)
      expect(countInk(active, spec.matchesWhitespace)).toBeGreaterThan(0)

      const focused = document.activeElement
      if (focused instanceof HTMLElement) focused.blur()
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const inactive = await pixels(host.id)
      expect(
        countInk(inactive, (red, green, blue) =>
          nearRgb(red, green, blue, spec.inactiveSelectionRgb),
        ),
      ).toBeGreaterThan(200)
      expect(redInk(inactive)).toBeGreaterThan(20)
      expect(countInk(inactive, spec.matchesForeground)).toBeGreaterThan(20)
    } finally {
      editor.dispose()
      host.remove()
    }
  },
)

it('layers opaque selection above row backgrounds and behind search highlights, carets, and trailers in content mode', async () => {
  const host = document.createElement('div')
  host.id = 'opaque-selection-layers'
  host.style.cssText = 'width:480px;height:80px;background:black;color:white;font:24px monospace'
  host.style.setProperty('--editor-merge-current-header-background', '#442222')
  host.style.setProperty('--editor-merge-description-foreground', '#00ffff')
  document.body.append(host)
  const view = new VirtualizedTextView(host, {
    rowHeight: 32,
    overscan: 0,
    scrollMode: 'content',
    rowPositioning: 'top',
  })
  mounted.push({ host, view })
  view.setTheme({
    type: 'dark',
    backgroundColor: '#000000',
    foregroundColor: '#ffffff',
    selectionColor: '#1f3b5c',
    caretColor: '#00ff00',
  })
  view.setText('MMMM NNNN')
  view.setRowDecorations(new Map([[0, { className: 'editor-merge-conflict-current-header' }]]))
  view.setScrollMetrics(0, 80, 480)
  view.setTokens([{ start: 0, end: 4, style: { color: '#ff0000' } }])
  view.setRangeHighlight('find-match', [{ start: 5, end: 9 }], { backgroundColor: '#ff00ff' })
  const caretLayer = host.querySelector<HTMLElement>('.editor-virtualized-caret-layer')
  assert(caretLayer)
  // Prevent the 500ms blink timer from hiding the caret if a screenshot stalls.
  caretLayer.style.opacity = '1'
  view.focusInput()
  view.setSelection(9, 0)
  await new Promise((resolve) => requestAnimationFrame(resolve))

  const painted = await pixels(host.id)
  // Row background paints on the unselected right half; selection paints above it.
  expect(
    countInk(painted, (red, green, blue) => nearRgb(red, green, blue, [68, 34, 34])),
  ).toBeGreaterThan(200)
  expect(
    countInk(painted, (red, green, blue) => nearRgb(red, green, blue, [31, 59, 92])),
  ).toBeGreaterThan(100)
  // Search/match CSS Highlight background paints above selection.
  expect(
    countInk(painted, (red, green, blue) => red > 180 && green < 80 && blue > 180),
  ).toBeGreaterThan(50)
  // Syntax token and plain text glyphs paint above selection and search highlight.
  expect(redInk(painted)).toBeGreaterThan(20)
  expect(
    countInk(painted, (red, green, blue) => red > 180 && green > 180 && blue > 180),
  ).toBeGreaterThan(20)
  // Caret at the reversed selection head paints above the opaque selection.
  expect(
    countInk(painted, (red, green, blue) => red < 80 && green > 180 && blue < 80),
  ).toBeGreaterThan(10)
  // Merge-conflict ::after trailer paints above the row background.
  expect(
    countInk(painted, (red, green, blue) => red < 80 && green > 180 && blue > 180),
  ).toBeGreaterThan(20)
})

it.for(['virtualized', 'content'] as const)(
  'keeps opaque selection above row background and behind text in restored %s viewport snapshots',
  async (scrollMode) => {
    const originalHost = document.createElement('div')
    originalHost.id = `provisional-selection-source-${scrollMode}`
    originalHost.style.cssText = 'width:480px;height:80px;position:relative'
    originalHost.style.setProperty('--editor-merge-current-header-background', '#442222')
    document.body.append(originalHost)
    const restoredHost = document.createElement('div')
    restoredHost.id = `provisional-selection-restored-${scrollMode}`
    restoredHost.style.cssText = 'width:480px;height:80px;position:relative'
    document.body.append(restoredHost)
    const options = {
      cursorLineHighlight: { rowBackground: false, gutterNumber: false, gutterBackground: false },
      fontSize: 24,
      lineHeight: 32,
      plugins: [createPaintSnapshotPlugin()],
      scrollMode,
      theme: {
        type: 'dark' as const,
        backgroundColor: '#000000',
        foregroundColor: '#ffffff',
        selectionColor: '#1f3b5c',
      },
    }
    const original = new Editor(originalHost, options)
    const restored = new Editor(restoredHost, { ...options, presentationReady: false })
    try {
      const source = 'MMMM NNNN'
      original.setText(source)
      original.setTokens([{ start: 0, end: 4, style: { color: '#ff0000' } }])
      await expect
        .poll(() => originalHost.querySelector<HTMLElement>('[data-editor-virtual-row="0"]'))
        .not.toBeNull()
      const originalRow = originalHost.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')
      assert(originalRow)
      originalRow.classList.add('editor-merge-conflict-current-header')
      original.focus()
      original.setSelection(0, source.length)
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const saved = original.captureSnapshot()
      assert(saved)
      restored.setSnapshot(saved.paint, saved.documentKey)
      expect(restored.getPresentationState()).toBe('provisional')
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const painted = await pixels(restoredHost.id)
      // Row background stays visible outside the selection; selection paints above it.
      expect(
        countInk(painted, (red, green, blue) => nearRgb(red, green, blue, [68, 34, 34])),
      ).toBeGreaterThan(200)
      expect(
        countInk(painted, (red, green, blue) => nearRgb(red, green, blue, [31, 59, 92])),
      ).toBeGreaterThan(200)
      // Saved syntax token and plain text spans paint above the opaque selection.
      expect(redInk(painted)).toBeGreaterThan(20)
      expect(
        countInk(painted, (red, green, blue) => red > 180 && green > 180 && blue > 180),
      ).toBeGreaterThan(20)
    } finally {
      restored.dispose()
      original.dispose()
      restoredHost.remove()
      originalHost.remove()
    }
  },
)
