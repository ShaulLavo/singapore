import { browserPollTimeout } from '../../../scripts/browser-test-timeouts.ts'
import { beforeAll, expect, test } from 'vitest'
import { commands, page } from 'vitest/browser'

import { init, MarkdownDocument } from 'tree-sitter-md'
import { markdownInlineReplacements } from '../../markdown/src/replacements'
import { createMarkdownPlugin, reconfigureMarkdownPlugin } from '../../markdown/src/plugin'
import { createStringTextSnapshot } from '@singapore-editor/core'
import { Editor } from '../src/editor/Editor'
import {
  glyphAdvancesFor,
  PROPORTIONAL_WRAP_MARGIN_PX,
} from '../src/virtualization/projection/glyphAdvances'
import { clearBrowserTextMetricsCache } from '../src/virtualization/browserMetrics'
import { decodePaintSnapshot, mountPaintSnapshot } from '../src/paint'
import { createPaintSnapshotPlugin } from '../src/paintSnapshotPlugin'
import quickStart from '../../../site/src/content/docs/docs/start-here/quick-start.md?raw'
import codeMirror from '../../../site/src/content/docs/docs/start-here/codemirror.md?raw'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofStyledWrapScreenshot(width: number): Promise<string>
  }
}

beforeAll(() => init())

const LABEL = 'the long label with words and averylongidentifier'
const LINE = `read [${LABEL}](https://example.com) now`
const TEXT = `${LINE}\nlast`

function rowText(container: HTMLElement): string {
  return [...container.querySelectorAll<HTMLElement>('[data-editor-virtual-row]')]
    .filter((row) => row.style.display !== 'none')
    .sort(
      (left, right) =>
        Number(left.dataset.editorVirtualRow) - Number(right.dataset.editorVirtualRow),
    )
    .map((row) => row.textContent ?? '')
    .join('')
}

function expectContained(container: HTMLElement): void {
  const scroller = container.querySelector<HTMLElement>('.editor-virtualized')!
  expect(scroller.scrollWidth).toBe(scroller.clientWidth)
  const edge = scroller.getBoundingClientRect().left + scroller.clientWidth
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let checked = 0
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (!node.parentElement?.closest('[data-editor-virtual-row]')) continue
    const end = node.data.trimEnd().length
    if (end === 0) continue
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, end)
    expect(range.getBoundingClientRect().right, node.data).toBeLessThanOrEqual(edge + 0.5)
    checked += 1
  }
  expect(checked).toBeGreaterThan(1)
}

test.each([160, 320, 390])(
  'wraps link fragments and releases their mounts on resize and reveal at %i px',
  async (width) => {
    const container = document.createElement('div')
    container.style.cssText = `display:flex;width:${width}px;height:600px`
    document.body.append(container)
    const editor = new Editor(container, {
      wordWrap: true,
      wordWrapBreak: 'word',
      fontFamily: 'monospace',
      fontSize: 16,
    })
    const parser = new MarkdownDocument()
    let mounted = 0
    let disposed = 0
    const opened: string[] = []
    try {
      parser.setText(TEXT)
      const specs = markdownInlineReplacements(
        createStringTextSnapshot(TEXT),
        parser.decorations(0, TEXT.length),
        {
          linkTargets: parser.linkTargets(0, TEXT.length),
          openLink: (href) => opened.push(href),
          registerKeymapNode: () => {
            mounted += 1
            return {
              dispose: () => {
                disposed += 1
              },
            }
          },
        },
      )
      editor.setText(TEXT)
      editor.setSelection(TEXT.length)
      editor.setInlineReplacementProvider(() => specs, { trigger: 'edit' })
      await expect.poll(() => rowText(container)).toBe(`read ${LABEL} nowlast`)
      await expect.poll(() => container.querySelectorAll('a').length).toBeGreaterThan(1)
      expectContained(container)
      const links = [...container.querySelectorAll('a')]
      expect(links.map((anchor) => anchor.textContent ?? '').join('')).toBe(LABEL)
      for (const anchor of links) {
        expect(anchor.href).toBe('https://example.com/')
        anchor.click()
      }
      expect(opened).toEqual(links.map(() => 'https://example.com'))
      const initialMounts = mounted
      container.style.width = '120px'
      // Refresh the preview while ResizeObserver delivery is pending.
      editor.setInlineReplacementProvider(() => specs, { trigger: 'edit' })
      await expect.poll(() => disposed).toBeGreaterThanOrEqual(initialMounts)
      await expect.poll(() => rowText(container)).toBe(`read ${LABEL} nowlast`)
      // Replacement disposal can finish before the resize frame updates the editor's extent.
      const scroller = container.querySelector<HTMLElement>('.editor-virtualized')!
      await expect.poll(() => scroller.clientWidth).toBe(120)
      await expect.poll(() => scroller.scrollWidth).toBe(120)
      expectContained(container)
      const resizedMounts = mounted
      editor.setSelection(TEXT.indexOf('long') + 1)
      await expect.poll(() => container.querySelectorAll('a').length).toBe(0)
      await expect.poll(() => rowText(container)).toBe(`${LINE}last`)
      await expect.poll(() => disposed).toBe(resizedMounts)
      expectContained(container)
      editor.setSelection(TEXT.length)
      await expect.poll(() => rowText(container)).toBe(`read ${LABEL} nowlast`)
      expectContained(container)
      await page.elementLocator(container).screenshot()
    } finally {
      editor.dispose()
      parser.dispose()
      container.remove()
    }
    expect(disposed).toBe(mounted)
  },
)

test.each([
  [
    'read **averylongidentifier** and _emphasized words_ now',
    'read averylongidentifier and emphasized words now',
  ],
  [
    'use `@singapore-editor/tree-sitter-languages` now',
    'use @singapore-editor/tree-sitter-languages now',
  ],
])(
  'keeps Markdown preview and revealed marks inside a narrow row for %s',
  async (line, preview) => {
    const container = document.createElement('div')
    container.style.cssText = 'display:flex;width:160px;height:600px'
    document.body.append(container)
    const editor = new Editor(container, { wordWrap: true, wordWrapBreak: 'word' })
    const parser = new MarkdownDocument()
    const text = `${line}\nlast`
    try {
      parser.setText(text)
      const specs = markdownInlineReplacements(
        createStringTextSnapshot(text),
        parser.decorations(0, text.length),
      )
      editor.setText(text)
      editor.setSelection(text.length)
      editor.setInlineReplacementProvider(() => specs, { trigger: 'edit' })
      await expect.poll(() => rowText(container)).toBe(`${preview}last`)
      expectContained(container)
      const target = line.includes('**') ? line.indexOf('averylongidentifier') : line.indexOf('@')
      editor.setSelection(target + 2)
      await expect
        .poll(() =>
          rowText(container).includes(
            line.includes('**')
              ? '**averylongidentifier**'
              : '`@singapore-editor/tree-sitter-languages`',
          ),
        )
        .toBe(true)
      expectContained(container)
    } finally {
      editor.dispose()
      parser.dispose()
      container.remove()
    }
  },
)

test('wraps padded Markdown table links without repeating the label', async () => {
  const container = document.createElement('div')
  container.style.cssText = 'display:flex;width:160px;height:600px'
  document.body.append(container)
  const editor = new Editor(container, { wordWrap: true, wordWrapBreak: 'word' })
  const parser = new MarkdownDocument()
  const text = `| Item |\n| --- |\n| [**${LABEL}**](https://example.com) |\nlast`
  try {
    parser.setText(text)
    const specs = markdownInlineReplacements(
      createStringTextSnapshot(text),
      parser.decorations(0, text.length),
      { linkTargets: parser.linkTargets(0, text.length) },
    )
    editor.setText(text)
    editor.setSelection(text.length)
    editor.setInlineReplacementProvider(() => specs, { trigger: 'edit' })
    await expect
      .poll(() =>
        Array.from(container.querySelectorAll('a'), (anchor) => anchor.textContent ?? '').join(''),
      )
      .toBe(LABEL)
    expectContained(container)
  } finally {
    editor.dispose()
    parser.dispose()
    container.remove()
  }
})

const HEADINGS =
  '# Give the editor a container with enough room for every heading\n## 2. Give the editor a container\n### A longer heading with preview styling and wrapping enabled\nlast'

test.each([320, 390])(
  'wraps each heading font and replays identical rows at %i px',
  async (width) => {
    await checkStyledPreview(HEADINGS, width, true)
  },
)

test.each([
  ['Quick start', quickStart],
  ['CodeMirror', codeMirror],
])('contains the live %s manual at phone widths', async (_name, text) => {
  for (const width of [312, 320, 390]) await checkStyledPreview(text, width, false)
})

async function checkStyledPreview(text: string, width: number, replay: boolean): Promise<void> {
  const container = document.createElement('div')
  container.style.cssText = `position:relative;width:${width}px`
  document.body.append(container)
  container.dataset.styledWrapProof = ''
  const editor = new Editor(container, {
    plugins: [createPaintSnapshotPlugin(), createMarkdownPlugin({ mode: 'reveal' })],
    scrollMode: 'content',
    wordWrap: true,
    wordWrapBreak: 'word',
    fontFamily: 'monospace',
    fontSize: 14,
    lineHeight: 26,
  })
  let paintHost: HTMLElement | null = null
  let disposePaint: (() => void) | undefined
  try {
    editor.setText(text, { languageId: 'markdown' })
    editor.setSelection(text.length)
    const scroller = container.querySelector<HTMLElement>('.editor-virtualized')!
    await expect
      .poll(
        () =>
          container.querySelectorAll('[data-editor-virtual-row].editor-markdown-heading-2').length,
        { timeout: browserPollTimeout },
      )
      .toBeGreaterThan(0)
    await expect.poll(() => scroller.clientWidth).toBe(width)
    await expect.poll(() => scroller.scrollWidth).toBe(width)
    expectContained(container)
    if (!replay) return
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    const decoded = decodePaintSnapshot(saved.paint)!
    expect(decoded.format).toBe(6)
    if (decoded.format !== 6) return
    // Engines quantize computed font sizes to their subpixel layout units.
    for (const [index, size] of [18.9, 16.8, 15.4].entries())
      expect(Number.parseFloat(decoded.rows[index]!.style.fontSize)).toBeCloseTo(size, 1)
    const rowElements = [...container.querySelectorAll<HTMLElement>('[data-editor-virtual-row]')]
    for (const [index, row] of decoded.rows.entries()) {
      const live = rowElements.find((element) =>
        element.textContent?.startsWith(row.runs[0]?.text.slice(0, 8) ?? ''),
      )
      expect(live).toBeDefined()
      expect(row.characterWidth).toBe(glyphAdvancesFor(live!)!.advance(48))
      if (index < 3) expect(row.characterWidth).toBeGreaterThan(decoded.characterWidth)
    }
    const liveRows = [...container.querySelectorAll<HTMLElement>('[data-editor-virtual-row]')]
      .sort((a, b) => Number(a.dataset.editorVirtualRow) - Number(b.dataset.editorVirtualRow))
      .map((row) => row.textContent)
    paintHost = document.createElement('div')
    paintHost.style.width = `${width}px`
    document.body.append(paintHost)
    const paint = mountPaintSnapshot(paintHost, decoded, { width })!
    expect(paint).not.toBeNull()
    disposePaint = () => paint.dispose()
    const staticRows = [...paintHost.querySelectorAll('[data-editor-document-paint-row]')]
    expect(staticRows.map((row) => row.textContent)).toEqual(liveRows)
    expect(paintHost.scrollWidth).toBe(paintHost.clientWidth)
    console.info('Styled wrap evidence', await commands.proofStyledWrapScreenshot(width))
    container.style.width = `${width === 320 ? 390 : 320}px`
    await expect.poll(() => scroller.clientWidth).toBe(width === 320 ? 390 : 320)
    await expect.poll(() => scroller.scrollWidth).toBe(scroller.clientWidth)
    expectContained(container)
    const heading = () =>
      container.querySelector<HTMLElement>('[data-editor-virtual-row].editor-markdown-heading-2')
    const fontSize = getComputedStyle(heading()!).fontSize
    editor.setSelection(text.indexOf('2. Give') + 2)
    await expect.poll(() => heading()?.textContent).toMatch(/^## /)
    expect(getComputedStyle(heading()!).fontSize).toBe(fontSize)
    expectContained(container)
    editor.setSelection(text.length)
    await expect.poll(() => heading()?.textContent).toMatch(/^2\. Give/)
    expectContained(container)
  } finally {
    disposePaint?.()
    paintHost?.remove()
    editor.dispose()
    container.remove()
  }
}

async function settleStyledRows(): Promise<void> {
  for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame)
}

async function waitForSyntaxSettled(editor: Editor): Promise<void> {
  await expect
    .poll(
      () => {
        const state = editor.getState()
        return state.syntaxStatus === 'ready' && state.initialHighlightStatus !== 'loading'
      },
      { timeout: browserPollTimeout },
    )
    .toBe(true)
}

function previewRows(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll('[data-editor-virtual-row]')].map((row) => row.textContent)
}

async function expectStyledReplay(editor: Editor, container: HTMLElement): Promise<void> {
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const decoded = decodePaintSnapshot(saved.paint)!
  if (decoded.format === 6) {
    const row = container.querySelector<HTMLElement>('[data-editor-virtual-row]')!
    expect(decoded.rows[0]!.characterWidth).toBe(glyphAdvancesFor(row)!.advance(48))
  }
  const host = document.createElement('div')
  host.style.width = `${container.clientWidth}px`
  document.body.append(host)
  const paint = mountPaintSnapshot(host, decoded, { width: container.clientWidth })
  try {
    expect(paint).not.toBeNull()
    expect(host.scrollWidth).toBe(host.clientWidth)
    expect(
      [...host.querySelectorAll('[data-editor-document-paint-row]')].map((row) => row.textContent),
    ).toEqual(previewRows(container))
  } finally {
    paint?.dispose()
    host.remove()
  }
}

test.each(['theme', 'stylesheet', 'font'] as const)(
  'rewraps a heading-only %s change while the base font stays unchanged',
  async (change) => {
    const sheet = document.createElement('style')
    const family = 'Styled Wrap Late Heading'
    const fallbackFamily = 'Styled Wrap Heading Fallback'
    let fallback: FontFace | undefined
    if (change === 'font') {
      fallback = new FontFace(
        fallbackFamily,
        `url("${new URL('./fixtures/fonts/jetbrains-mono.woff2', import.meta.url).href}")`,
      )
      document.fonts.add(await fallback.load())
      clearBrowserTextMetricsCache()
    }
    sheet.textContent =
      change === 'theme'
        ? '.editor-virtualized[data-editor-theme-type="dark"] .editor-markdown-heading-1 {font-size:24px}'
        : ''
    if (change === 'font')
      sheet.textContent = `.editor-markdown-heading-1 {font-family:"${family}","${fallbackFamily}"}`
    document.head.append(sheet)
    const container = document.createElement('div')
    container.style.cssText = 'position:relative;width:320px'
    container.dataset.styledWrapProof = ''
    document.body.append(container)
    const text = '# ' + 'WWWWW WWWWW '.repeat(10) + '\nlast'
    const editor = new Editor(container, {
      plugins: [createPaintSnapshotPlugin(), createMarkdownPlugin({ mode: 'reveal' })],
      scrollMode: 'content',
      wordWrap: true,
      wordWrapBreak: 'word',
      fontFamily: 'monospace',
      fontSize: 14,
      lineHeight: 32,
    })
    let face: FontFace | undefined
    try {
      editor.setText(text, { languageId: 'markdown' })
      editor.setSelection(text.length)
      await expect
        .poll(
          () =>
            container.querySelectorAll('[data-editor-virtual-row].editor-markdown-heading-1')
              .length,
        )
        .toBeGreaterThan(1)
      await settleStyledRows()
      expectContained(container)
      const before = previewRows(container)
      const initialHeading = container.querySelector<HTMLElement>(
        '[data-editor-virtual-row].editor-markdown-heading-1',
      )!
      const beforeAdvance = glyphAdvancesFor(initialHeading)!.advance(87)
      const scroller = container.querySelector<HTMLElement>('.editor-virtualized')!
      const baseFont = getComputedStyle(scroller).font
      if (change === 'theme') editor.setTheme({ type: 'dark' })
      if (change === 'stylesheet')
        sheet.textContent = '.editor-virtualized-row.editor-markdown-heading-1 {font-size:24px}'
      if (change === 'font') {
        face = new FontFace(
          family,
          `url("${new URL('./fixtures/freefont/FreeSans.ttf', import.meta.url).href}")`,
        )
        document.fonts.add(await face.load())
        await document.fonts.ready
      }
      await settleStyledRows()
      expect(getComputedStyle(scroller).font).toBe(baseFont)
      await expect.poll(() => scroller.scrollWidth).toBe(scroller.clientWidth)
      if (change !== 'font') await expect.poll(() => previewRows(container)).not.toEqual(before)
      expectContained(container)
      const heading = container.querySelector<HTMLElement>(
        '[data-editor-virtual-row].editor-markdown-heading-1',
      )!
      if (change === 'font') {
        const node = document.createTextNode('W')
        const probe = document.createElement('span')
        probe.append(node)
        heading.append(probe)
        const range = document.createRange()
        range.selectNodeContents(probe)
        expect(glyphAdvancesFor(heading)!.advance(87)).not.toBeCloseTo(beforeAdvance, 1)
        // Canvas and DOM shaping may differ within the wrapper's native-layout reserve.
        expect(
          Math.abs(glyphAdvancesFor(heading)!.advance(87) - range.getBoundingClientRect().width),
        ).toBeLessThanOrEqual(PROPORTIONAL_WRAP_MARGIN_PX)
        probe.remove()
      }
      await expectStyledReplay(editor, container)
      console.info(
        'Styled invalidation evidence',
        change,
        await commands.proofStyledWrapScreenshot(320),
      )
    } finally {
      editor.dispose()
      container.remove()
      sheet.remove()
      if (face) document.fonts.delete(face)
      if (fallback) document.fonts.delete(fallback)
      clearBrowserTextMetricsCache()
    }
  },
)

test.each([
  ['default', 316, ''],
  ['30px', 320, '.editor-virtualized-row.editor-markdown-heading-1 {font-size:30px}'],
] as const)(
  'reserves the effective %s heading caret width for live and static hanging spaces',
  async (_name, width, css) => {
    const sheet = document.createElement('style')
    sheet.textContent = css
    document.head.append(sheet)
    const container = document.createElement('div')
    container.style.cssText = `position:relative;width:${width}px`
    container.dataset.styledWrapProof = ''
    document.body.append(container)
    const text =
      width === 316
        ? '# ' + 'W'.repeat(27) + ' ' + 'W'.repeat(10) + '\nlast'
        : '# ' + 'WWWWW WWWWW '.repeat(10) + '\nlast'
    const editor = new Editor(container, {
      plugins: [createPaintSnapshotPlugin(), createMarkdownPlugin({ mode: 'reveal' })],
      scrollMode: 'content',
      wordWrap: true,
      wordWrapBreak: 'word',
      fontFamily: 'monospace',
      fontSize: 14,
      lineHeight: 32,
    })
    try {
      editor.setText(text, { languageId: 'markdown' })
      editor.setSelection(text.length)
      await expect
        .poll(
          () =>
            container.querySelectorAll('[data-editor-virtual-row].editor-markdown-heading-1')
              .length,
        )
        .toBeGreaterThan(1)
      await settleStyledRows()
      expectContained(container)
      await expectStyledReplay(editor, container)
      console.info('Styled budget evidence', _name, await commands.proofStyledWrapScreenshot(width))
    } finally {
      editor.dispose()
      container.remove()
      sheet.remove()
      clearBrowserTextMetricsCache()
    }
  },
)

const UNREPRESENTED_HEADING_RULES = [
  [
    'border',
    '.editor-virtualized-row.editor-markdown-heading-1 { border-bottom: 1px solid #000; }',
  ],
  ['padding', '.editor-virtualized-row.editor-markdown-heading-1 { padding-left: 8px; }'],
  ['margin', '.editor-virtualized-row.editor-markdown-heading-1 { margin-left: 8px; }'],
  ['outline', '.editor-virtualized-row.editor-markdown-heading-1 { outline: 1px solid #000; }'],
  ['border-radius', '.editor-virtualized-row.editor-markdown-heading-1 { border-radius: 4px; }'],
  [
    'box-shadow',
    '.editor-virtualized-row.editor-markdown-heading-1 { box-shadow: 0 1px 2px #000; }',
  ],
  [
    'text-shadow',
    '.editor-virtualized-row.editor-markdown-heading-1 { text-shadow: 1px 1px red; }',
  ],
  ['opacity', '.editor-virtualized-row.editor-markdown-heading-1 { opacity: 0.5; }'],
  ['filter', '.editor-virtualized-row.editor-markdown-heading-1 { filter: blur(1px); }'],
  [
    'background-image',
    '.editor-virtualized-row.editor-markdown-heading-1 { background-image: linear-gradient(red, blue); }',
  ],
  [
    'transform',
    '.editor-virtualized-row.editor-markdown-heading-1 { transform: translateX(4px) !important; }',
  ],
  ['text-indent', '.editor-virtualized-row.editor-markdown-heading-1 { text-indent: 8px; }'],
  [
    'text-transform',
    '.editor-virtualized-row.editor-markdown-heading-1 { text-transform: uppercase; }',
  ],
  ['text-align', '.editor-virtualized-row.editor-markdown-heading-1 { text-align: center; }'],
  ['height', '.editor-virtualized-row.editor-markdown-heading-1 { height: 44px !important; }'],
  ['line-height', '.editor-virtualized-row.editor-markdown-heading-1 { line-height: 44px; }'],
  [
    'pseudo-element',
    ".editor-virtualized-row.editor-markdown-heading-1::after { content: ' tag'; }",
  ],
  [
    'font-variant-caps',
    '.editor-virtualized-row.editor-markdown-heading-1 { font-variant-caps: small-caps; }',
  ],
  [
    'font-variant-numeric',
    '.editor-virtualized-row.editor-markdown-heading-1 { font-variant-numeric: oldstyle-nums; }',
  ],
  [
    'font-stretch',
    '.editor-virtualized-row.editor-markdown-heading-1 { font-stretch: condensed; }',
  ],
  [
    'text-decoration-style',
    '.editor-virtualized-row.editor-markdown-heading-1 { text-decoration: underline wavy; }',
  ],
  [
    'text-decoration-color',
    '.editor-virtualized-row.editor-markdown-heading-1 { text-decoration: underline; text-decoration-color: rgb(255, 0, 0); }',
  ],
  ['width', '.editor-virtualized-row.editor-markdown-heading-1 { width: 36px; }'],
  [
    'clipped-width',
    '.editor-virtualized-row.editor-markdown-heading-1 { width: 36px; overflow: hidden; }',
  ],
  [
    'clipped-max-width',
    '.editor-virtualized-row.editor-markdown-heading-1 { max-width: 36px; overflow: hidden; }',
  ],
  [
    'right-inset',
    '.editor-virtualized-row.editor-markdown-heading-1 { right: 200px; overflow: hidden; }',
  ],
  ['overflow-hidden', '.editor-virtualized-row.editor-markdown-heading-1 { overflow: hidden; }'],
  [
    'text-overflow',
    '.editor-virtualized-row.editor-markdown-heading-1 { text-overflow: ellipsis; }',
  ],
  [
    'contain-paint',
    '.editor-virtualized-row.editor-markdown-heading-1 { contain: paint; width: 36px; }',
  ],
  [
    'clip-rect',
    '.editor-virtualized-row.editor-markdown-heading-1 { clip: rect(0px, 36px, 26px, 0px); }',
  ],
  [
    'mask-image',
    '.editor-virtualized-row.editor-markdown-heading-1 { mask-image: linear-gradient(black, transparent); -webkit-mask-image: linear-gradient(black, transparent); }',
  ],
  [
    'content-visibility-hidden',
    '.editor-virtualized-row.editor-markdown-heading-1 { content-visibility: hidden; }',
  ],
] as const

test('refuses unsupported row decoration contracts and unrepresented heading effects', async () => {
  const sheet = document.createElement('style')
  sheet.textContent = '.test-heading-bg { background-color: rgb(245, 245, 245); }'
  document.head.append(sheet)
  const container = document.createElement('div')
  container.style.cssText = 'position:relative;width:320px'
  document.body.append(container)
  const text = '# Heading text\nlast'
  const editor = new Editor(container, {
    plugins: [createPaintSnapshotPlugin(), createMarkdownPlugin({ mode: 'reveal' })],
    scrollMode: 'content',
    wordWrap: true,
    wordWrapBreak: 'word',
    fontFamily: 'monospace',
    fontSize: 14,
    lineHeight: 26,
  })
  try {
    editor.setText(text, { languageId: 'markdown' })
    editor.setSelection(text.length)
    await expect
      .poll(
        () =>
          container.querySelectorAll('[data-editor-virtual-row].editor-markdown-heading-1').length,
      )
      .toBe(1)
    await settleStyledRows()

    expect(editor.captureSnapshot()).toBeNull()
    expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'ready' })

    editor.setRowDecorations(
      new Map([[0, { className: 'test-heading-bg', snapshotStyle: 'colors' }]]),
    )
    expect(editor.captureSnapshot()).toBeNull()
    expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'ready' })

    editor.setRowDecorations(new Map([[0, { className: 'test-arbitrary-row' }]]))
    expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
      status: 'unsupported',
      reason: 'plugin-row-style',
    })

    editor.setRowDecorations(
      new Map([
        [1, { className: 'test-metric-color', affectsMetrics: true, snapshotStyle: 'colors' }],
      ]),
    )
    expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
      status: 'unsupported',
      reason: 'plugin-row-style',
    })

    editor.setRowDecorations(
      new Map([[1, { gutterClassName: 'test-gutter-typography', snapshotStyle: 'typography' }]]),
    )
    expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
      status: 'unsupported',
      reason: 'plugin-gutter-style',
    })

    editor.setRowDecorations(new Map())
    for (const [label, rule] of UNREPRESENTED_HEADING_RULES) {
      sheet.textContent = rule
      expect(editor.captureSnapshot({ scope: 'document' }), label).toEqual({
        status: 'unsupported',
        reason: 'plugin-row-style',
      })
    }

    sheet.textContent =
      '.editor-virtualized-row.editor-markdown-heading-1 { font-size: 24px; font-style: italic; letter-spacing: 0.5px; color: rgb(16, 64, 128); text-decoration: underline; }'
    expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'ready' })

    sheet.textContent = ''
    expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'ready' })
  } finally {
    editor.dispose()
    container.remove()
    sheet.remove()
  }
})

test('refuses partial 88 KB visual Markdown document paint and restores naturally covered visual Markdown', async () => {
  const fillerLine = 'Plain prose paragraph sentence kept strictly within supported Markdown.'
  const largeDoc =
    '# Top heading\n\n' +
    Array.from({ length: 1220 }, (_, index) => `${fillerLine} ${index}`).join('\n') +
    '\n\n# Offscreen heading\n\n**offscreen bold**\nlast'
  expect(largeDoc.length).toBeGreaterThan(88_000)

  const container = document.createElement('div')
  container.style.cssText = 'position:relative;width:390px'
  document.body.append(container)
  const markdown = createMarkdownPlugin({ mode: 'visual' })
  const editor = new Editor(container, {
    plugins: [createPaintSnapshotPlugin(), markdown],
    scrollMode: 'content',
    wordWrap: true,
    wordWrapBreak: 'word',
    fontFamily: 'monospace',
    fontSize: 14,
    lineHeight: 26,
  })
  let paintHost: HTMLElement | null = null
  let disposePaint: (() => void) | undefined
  try {
    editor.setText(largeDoc, { languageId: 'markdown' })
    editor.setSelection(0, 0, { reveal: false })
    await waitForSyntaxSettled(editor)
    await expect
      .poll(
        () =>
          container.querySelector<HTMLElement>(
            '[data-editor-virtual-row].editor-markdown-heading-1',
          )?.textContent,
      )
      .toBe('Top heading')
    await settleStyledRows()
    await waitForSyntaxSettled(editor)

    expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
      status: 'unsupported',
      reason: 'incomplete-document-projection',
    })

    expect(reconfigureMarkdownPlugin(markdown, { mode: 'reveal' })).toBe(true)
    await settleStyledRows()
    await waitForSyntaxSettled(editor)
    expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
      status: 'unsupported',
      reason: 'incomplete-document-projection',
    })

    expect(reconfigureMarkdownPlugin(markdown, { mode: 'source' })).toBe(true)
    await expect
      .poll(
        () =>
          container.querySelectorAll('[data-editor-virtual-row].editor-markdown-heading-1').length,
      )
      .toBe(0)
    await settleStyledRows()
    await waitForSyntaxSettled(editor)
    const sourceSaved = editor.captureSnapshot({ scope: 'document' })
    expect(sourceSaved.status, JSON.stringify(sourceSaved)).toBe('ready')
    if (sourceSaved.status === 'ready') {
      const sourcePaint = decodePaintSnapshot(sourceSaved.paint)
      expect(sourcePaint?.format).toBe(6)
      if (sourcePaint?.format === 6) {
        expect(sourcePaint.rows[0]?.runs.map((run) => run.text).join('')).toBe('# Top heading')
      }
    }

    const smallSupported = [
      '# Visual title',
      '',
      '## Section overview',
      '',
      'Read [the architecture guide](https://example.com) now.',
      '',
      'Plain trailing paragraph.',
      'last',
    ].join('\n')
    expect(reconfigureMarkdownPlugin(markdown, { mode: 'visual' })).toBe(true)
    editor.setText(smallSupported, { languageId: 'markdown' })
    editor.setSelection(0, 0, { reveal: false })
    await waitForSyntaxSettled(editor)
    await expect
      .poll(
        () =>
          container.querySelector<HTMLElement>(
            '[data-editor-virtual-row].editor-markdown-heading-1',
          )?.textContent,
      )
      .toBe('Visual title')
    await settleStyledRows()
    await waitForSyntaxSettled(editor)

    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    const decoded = decodePaintSnapshot(saved.paint)!
    expect(decoded.format).toBe(6)
    if (decoded.format !== 6) return
    expect(decoded.rows[0]?.heading).toEqual({
      id: 'visual-title',
      level: 1,
      name: 'Visual title',
    })
    expect(decoded.rows[0]?.style.fontWeight).toBe('700')
    expect(
      decoded.rows.some((row) => row.runs.some((run) => run.href === 'https://example.com')),
    ).toBe(true)

    paintHost = document.createElement('div')
    paintHost.style.width = '390px'
    document.body.append(paintHost)
    const mountedPaint = mountPaintSnapshot(paintHost, decoded, { width: 390 })!
    expect(mountedPaint).not.toBeNull()
    disposePaint = () => mountedPaint.dispose()
    expect(
      [...paintHost.querySelectorAll('[data-editor-document-paint-row]')].map(
        (row) => row.textContent,
      ),
    ).toEqual(previewRows(container))

    editor.setText('# Title\n\n**bold text**\nlast', { languageId: 'markdown' })
    await expect
      .poll(() => container.querySelector<HTMLElement>('.editor-markdown-strong')?.textContent, {
        timeout: browserPollTimeout,
      })
      .toBe('bold text')
    await settleStyledRows()
    await waitForSyntaxSettled(editor)
    expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
      status: 'unsupported',
      reason: 'unsafe-or-unsupported-fragment',
    })
  } finally {
    disposePaint?.()
    paintHost?.remove()
    editor.dispose()
    container.remove()
  }
})
