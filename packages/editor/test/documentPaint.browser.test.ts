import { inlineReplacements } from '../src/inlineReplacements'
import { createFoldingPlugin } from '../src/foldingPlugin'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { commands } from 'vitest/browser'
import { init, MarkdownDocument } from 'tree-sitter-md'
import { Editor } from '../src/editor/Editor'
import {
  activatePaintSnapshotHighlights,
  decodePaintSnapshot,
  mountPaintSnapshot,
} from '../src/paint'
import { createLineGutterPlugin } from '../../gutters/src/lineGutter'
import { createMarkdownPlugin } from '../../markdown/src/plugin'
import { createEmptySyntaxResult } from '@singapore-editor/core'
import { createEmptySyntaxRuntime, createSyntaxPlugin } from './factories/syntaxRuntime'
import { createPaintSnapshotPlugin } from '../src/paintSnapshotPlugin'
import { createTreeSitterLanguagePlugin } from '../../tree-sitter/src/index'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '../../tree-sitter-languages/src/catalog.generated'
import type { DocumentPaintColdInput, proveDocumentPaintCold } from './env/document-paint-cold'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofDocumentPaintFirstFrame(
      payload: string,
      markup: string,
      width: number,
      javaScriptEnabled: boolean,
      activationMode?: 'success' | 'refused' | 'throws' | 'missing' | 'missing-deferred',
    ): Promise<{
      image: string
      text: string | null
      height: number
      rows: { text: string | null; x: number; y: number; width: number; height: number }[]
      heading?: string | null
      link?: string | null
      visibility: string
      gatePending: boolean
      pending: { visibility: string; height: number; loading: boolean }
      parsed: {
        visibility: string
        gatePending: boolean
        deferredLoaded: boolean
        readyState: string
      } | null
      frames: { visible: boolean; activated: boolean; highlights: number }[]
      inputs: string[]
      counts: number[]
      sizes: {
        activation: { bytes: number; gzipBytes: number }
        paint: { bytes: number; gzipBytes: number }
      }
    }>
    proofDocumentPaintScreenshot(label: string): Promise<string>
    proofDocumentPaintResult(result: Record<string, unknown>, payload: string): Promise<void>
    proofDocumentPaintThrottle(rate: number): Promise<boolean>
    proofDocumentPaintCold(input: DocumentPaintColdInput): ReturnType<typeof proveDocumentPaintCold>
  }
}

const monoUrl = new URL('./fixtures/fonts/jetbrains-mono.woff2', import.meta.url).href
const serifUrl = new URL('./fixtures/fonts/source-serif-4.woff2', import.meta.url).href
const sansUrl = new URL('./fixtures/freefont/FreeSans.ttf', import.meta.url).href
const mounted: { editor?: Editor; host: HTMLElement; dispose?: () => void }[] = []

beforeAll(async () => {
  const mask = document.createElement('style')
  mask.textContent = '.editor-virtualized-caret { visibility: hidden !important; }'
  document.head.append(mask)
  await init()
  for (const [family, url] of [
    ['Snapshot Mono', monoUrl],
    ['Snapshot Serif', serifUrl],
    ['Snapshot Sans', sansUrl],
  ]) {
    const face = new FontFace(family!, `url(${url})`)
    document.fonts.add(await face.load())
  }
  await document.fonts.ready
})

afterEach(() => {
  for (const item of mounted.splice(0)) {
    item.editor?.dispose()
    item.dispose?.()
    item.host.remove()
  }
})

function mount(text: string, markdown: boolean, family: string, dark: boolean) {
  const host = document.createElement('div')
  host.id = 'document-paint-proof'
  host.style.cssText = 'position:relative;width:1280px'
  document.body.append(host)
  const plugins = [createLineGutterPlugin(), createPaintSnapshotPlugin()]
  if (markdown) {
    const parser = new MarkdownDocument()
    try {
      parser.setText(text)
      const result = {
        ...createEmptySyntaxResult(),
        records: {
          languageId: 'markdown',
          data: parser.decorations(0, text.length),
          linkTargets: parser.linkTargets(0, text.length),
        },
      }
      // The paint fixture supplies full records, including headings outside the mounted window.
      plugins.push(
        createSyntaxPlugin(() => ({
          ...createEmptySyntaxRuntime(),
          analyze: async () => result,
          getResult: () => result,
        })),
        createMarkdownPlugin({ mode: 'reveal' }),
      )
    } finally {
      parser.dispose()
    }
  }
  const options = {
    scrollMode: 'content' as const,
    wordWrap: true,
    wordWrapBreak: 'word' as const,
    fontFamily: family,
    fontSize: 14,
    lineHeight: 22,
    tabSize: 4,
    gutterScroll: 'content' as const,
    plugins,
    cursorLineHighlight: { rowBackground: false, gutterNumber: false, gutterBackground: false },
    theme: {
      type: dark ? ('dark' as const) : ('light' as const),
      foregroundColor: dark ? '#dddddd' : '#222222',
      backgroundColor: dark ? '#202020' : '#ffffff',
      gutterForegroundColor: dark ? '#aaaaaa' : '#555555',
      gutterBackgroundColor: dark ? '#202020' : '#ffffff',
    },
  }
  const editor = new Editor(host, options)
  const item = { host, editor }
  mounted.push(item)
  editor.setText(text, markdown ? { languageId: 'markdown' } : undefined)
  editor.setSelection(text.length)
  if (!markdown) editor.setTokens([{ start: 0, end: 5, style: { color: '#cc3311' } }])
  return { host, editor, options, item }
}

async function awaitMarkdown(editor: Editor): Promise<void> {
  await expect.poll(() => editor.getSyntaxRecords()?.languageId).toBe('markdown')
}

async function frames() {
  await document.fonts.ready
  for (let index = 0; index < 3; index++) await new Promise(requestAnimationFrame)
  await document.fonts.ready
}

async function pixels(label: string): Promise<ImageData> {
  return imagePixels(await commands.proofDocumentPaintScreenshot(label))
}

async function imagePixels(screenshot: string): Promise<ImageData> {
  const bytes = Uint8Array.from(atob(screenshot), (character) => character.charCodeAt(0))
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')!
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  return context.getImageData(0, 0, canvas.width, canvas.height)
}

function changedPixels(before: ImageData, after: ImageData): number {
  expect(after.width).toBe(before.width)
  expect(after.height).toBe(before.height)
  let changed = 0
  for (let index = 0; index < before.data.length; index += 4) {
    if (
      before.data[index] !== after.data[index] ||
      before.data[index + 1] !== after.data[index + 1] ||
      before.data[index + 2] !== after.data[index + 2] ||
      before.data[index + 3] !== after.data[index + 3]
    )
      changed++
  }
  return changed
}

const code =
  'const value = "a long string with words and averylongidentifier";\n// spaces   tabs\tCJK 中文 combining é emoji 😀\nlast'

const SUPPORTED_MARKDOWN_FIXTURE = [
  '# Heading',
  'plain text run with words and spaces',
  'read [the long label with words and averylongidentifier](https://example.com) now',
  '',
  '# Quick start',
  '',
  'Mount an editable text view in a browser application. You need a client-side JavaScript entry point and a bundler that resolves ESM and CSS imports, such as Vite.',
  '',
  '## 1. Build the workspace',
  '',
  'Build the staged Singapore packages in a repository checkout:',
  '',
  '```sh',
  'bun install --frozen-lockfile',
  'bun run build',
  '```',
  '',
  '## 2. Give the editor a container',
  '',
  'Add an HTML element with the id editor. Set height 20rem, display flex and flex-direction column in your stylesheet. This constrains the scroll area to the element height.',
  '',
  '## 3. Mount it',
  '',
  'Save this as main.ts. The code kit adds gutters and common editing tools. The browser entries load their own CSS. Retain the editor so you can dispose it when the view closes.',
  '',
  '```ts',
  "import { Editor } from '@singapore-editor/singapore'",
  "const element = document.querySelector<HTMLElement>('#editor')!",
  'const editor = new Editor(element)',
  'editor.setText(\'const greeting = "Hello, Singapore"\\n\')',
  '```',
  '',
  'You should see one line of text and be able to move the caret, select text and type. If nothing shows, see [If it does not work](#if-it-does-not-work).',
  '',
  '## If it does not work',
  '',
  '### The editor has no visible rows',
  '',
  'Check the container height and flex layout, and make sure your bundler handles CSS imports.',
  '',
  '### Highlighting is absent',
  '',
  'Follow the [languages and Tree-sitter guide](https://example.com/guides/languages) to add a language package.',
  '',
  'Continue with [documents and sessions](https://example.com/guides/documents) or [themes](https://example.com/guides/themes).',
  'last',
].join('\n')

function buildSupportedLargeManualFixture(): string {
  const sections: string[] = [
    '# Framework integration guide',
    '',
    'Mount Singapore inside client-rendered applications with deterministic layout, clean disposal, and stable scroll state.',
    '',
  ]
  const frameworks = [
    'React',
    'Solid',
    'Vue',
    'Svelte',
    'Preact',
    'Lit',
    'Astro',
    'Angular',
    'Qwik',
    'Web Components',
    'Vanilla TypeScript',
    'Electron',
  ]
  for (let index = 0; index < frameworks.length; index++) {
    const name = frameworks[index]!
    const slug = name.toLowerCase().replace(/\s+/g, '-')
    sections.push(
      `## ${index + 1}. ${name} integration`,
      '',
      `Mount the editor once the ${name} host element is connected to the DOM. Keep the container width bounded so wrapped prose and headings match their painted snapshot across viewport widths.`,
      '',
      `### ${name} lifecycle and cleanup`,
      '',
      `- Create the editor inside the ${name} mount hook after the container ref is available.`,
      `- Pass the language identifier and initial content through setText or openDocument.`,
      `- Dispose the editor instance when the ${name} component unmounts to release observers and workers.`,
      '',
      '```ts',
      `// ${name} mount example ${index + 1}`,
      `const editor = new Editor(host, { scrollMode: 'content', wordWrap: true })`,
      `editor.setText(initialSource, { languageId: 'markdown' })`,
      '```',
      '',
      `Read the [${name} setup notes](https://example.com/guides/${slug}) and [API reference](https://example.com/reference/${slug}) for details.`,
      '',
    )
  }
  sections.push('last')
  return sections.join('\n')
}

const SUPPORTED_LARGE_MANUAL_FIXTURE = buildSupportedLargeManualFixture()

const UNSUPPORTED_MARKDOWN_INLINE_CASES = [
  {
    label: 'strong',
    line: '**bold**',
    expectedRowText: 'bold',
    selector: '.editor-markdown-strong',
    expectedText: 'bold',
    assertStyle: (style: CSSStyleDeclaration) => {
      expect(style.fontWeight).toBe('700')
    },
  },
  {
    label: 'emphasis',
    line: '*italic*',
    expectedRowText: 'italic',
    selector: '.editor-markdown-emphasis',
    expectedText: 'italic',
    assertStyle: (style: CSSStyleDeclaration) => {
      expect(style.fontStyle).toBe('italic')
    },
  },
  {
    label: 'strikethrough',
    line: '~~strike~~',
    expectedRowText: 'strike',
    selector: '.editor-markdown-strikethrough',
    expectedText: 'strike',
    assertStyle: (style: CSSStyleDeclaration) => {
      expect(style.textDecorationLine).toContain('line-through')
    },
  },
  {
    label: 'inline code',
    line: '`inline code`',
    expectedRowText: 'inline code',
    selector: '.editor-markdown-code',
    expectedText: 'inline code',
    assertStyle: (style: CSSStyleDeclaration) => {
      expect(style.fontFamily).toContain('monospace')
      expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
      expect(style.boxShadow).not.toBe('none')
    },
  },
  {
    label: 'link with styled label',
    line: '[**bold link**](https://example.com)',
    expectedRowText: 'bold link',
    selector: 'a.editor-markdown-link .editor-markdown-strong',
    expectedText: 'bold link',
    assertStyle: (style: CSSStyleDeclaration, element: HTMLElement) => {
      expect(element.closest('a')?.getAttribute('href')).toBe('https://example.com')
      expect(style.fontWeight).toBe('700')
    },
  },
  {
    label: 'styled link',
    line: '**[outer bold link](https://example.com)**',
    expectedRowText: 'outer bold link',
    selector: 'a.editor-markdown-link.editor-markdown-strong',
    expectedText: 'outer bold link',
    assertStyle: (style: CSSStyleDeclaration, element: HTMLElement) => {
      expect(element.getAttribute('href')).toBe('https://example.com')
      expect(style.fontWeight).toBe('700')
      expect(style.textDecorationLine).toContain('underline')
    },
  },
] as const

it('captures rows outside the live window without changing it or the scroll position', async () => {
  const lines = Array.from({ length: 150 }, (_, i) => `const row${i} = ${i}`)
  const text = lines.join('\n')
  const { host, editor } = mount(text, false, 'Snapshot Mono', false)
  editor.setTokens([
    {
      start: text.lastIndexOf('const'),
      end: text.lastIndexOf('const') + 5,
      style: { color: '#00820a' },
    },
  ])
  window.scrollTo(0, 0)
  await frames()
  const mounted = () => Array.from(host.querySelectorAll('[data-editor-virtual-row]'))
  const before = mounted()
  const scrollY = window.scrollY
  expect(before.length).toBeLessThan(lines.length)

  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const paint = decodePaintSnapshot(saved.paint)
  expect(paint?.format).toBe(6)
  if (paint?.format !== 6) return
  expect(paint.rows.map((row) => row.runs.map((run) => run.text).join(''))).toEqual(lines)
  expect(paint.rows.at(-1)?.runs[0]?.style.color).toBe('rgb(0, 130, 10)')
  expect(paint.rows.at(-1)?.gutter[0]?.text).toBe('150')
  expect(mounted()).toEqual(before)
  expect(window.scrollY).toBe(scrollY)
})

it('keeps a Markdown heading outside the live window in document paint', async () => {
  const { editor, host } = mount(
    'body\n\n'.repeat(90) + '# A distant heading',
    true,
    'Snapshot Mono',
    false,
  )
  editor.setSelection(0, 0, { reveal: false })
  await awaitMarkdown(editor)
  window.scrollTo(0, 0)
  await frames()
  expect(host.querySelector('[role="heading"]')).toBeNull()

  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const paint = decodePaintSnapshot(saved.paint)
  expect(paint?.format === 6 ? paint.rows.at(-1)?.heading : null).toEqual({
    id: 'a-distant-heading',
    level: 1,
    name: 'A distant heading',
  })
})

it.each([false, true])(
  'reflows one captured code document with zero changed pixels, dark=%s',
  async (dark) => {
    const { host, editor, options, item } = mount(code, false, 'Snapshot Mono', dark)
    await frames()
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    for (const width of [320, 390, 1280]) {
      host.style.width = `${width}px`
      await frames()
      const height = editor.getContentHeight()
      const label = `code-${dark}-${width}`
      const live = await pixels(`${label}-live`)
      const overlay = document.createElement('div')
      overlay.style.cssText = 'position:absolute;inset:0'
      host.append(overlay)
      const paint = decodePaintSnapshot(saved.paint)!
      const restored = mountPaintSnapshot(overlay, paint, { width })!
      expect(restored).not.toBeNull()
      expect(restored.height).toBe(height)
      const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
      scroller.style.visibility = 'hidden'
      const staticPaint = await pixels(`${label}-static`)
      expect(changedPixels(live, staticPaint), label).toBe(0)
      restored.dispose()
      overlay.remove()
      scroller.style.visibility = ''
      await benchmark(saved.paint, width, { fixture: 'code', dark, height })
    }
    const originalPixels = await pixels(`code-${dark}-before-takeover`)
    editor.dispose()
    const restoredEditor = new Editor(host, {
      ...options,
      snapshot: saved.paint,
      documentKey: 'code',
    })
    item.editor = restoredEditor
    expect(restoredEditor.getPresentationState()).toBe('provisional')
    expect(host.querySelector('a')).toBeNull()
    const provisionalPixels = await pixels(`code-${dark}-provisional`)
    expect(changedPixels(originalPixels, provisionalPixels)).toBe(0)
    restoredEditor.setText(code)
    restoredEditor.setTokens([{ start: 0, end: 5, style: { color: '#cc3311' } }])
    await frames()
    expect(restoredEditor.getPresentationState()).toBe('live')
    const livePixels = await pixels(`code-${dark}-takeover`)
    expect(changedPixels(provisionalPixels, livePixels)).toBe(0)
  },
)

it.each([
  ['Snapshot Mono', false],
  ['Snapshot Mono', true],
  ['Snapshot Serif', false],
  ['Snapshot Serif', true],
  ['Snapshot Sans', false],
  ['Snapshot Sans', true],
] as const)(
  'captures supported Markdown preview and preserves its links, headings and text in %s, dark=%s',
  async (family, dark) => {
    const text = SUPPORTED_MARKDOWN_FIXTURE
    const fixture = mount(text, true, family, dark)
    const { host, options, item } = fixture
    let editor = fixture.editor
    await awaitMarkdown(editor)
    await frames()
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    const paint = decodePaintSnapshot(saved.paint)!
    expect(paint.format).toBe(6)
    if (paint.format === 6) {
      expect(paint.rows[0]?.style.fontWeight).toBe('700')
      expect(Number.parseFloat(paint.rows[0]?.style.fontSize ?? '0')).toBeGreaterThan(
        Number.parseFloat(paint.style.fontSize),
      )
    }
    for (const width of [320, 390, 1280]) {
      host.style.width = `${width}px`
      await frames()
      const live = await pixels(`markdown-${family}-${dark}-${width}-live`)
      const liveText = [...host.querySelectorAll<HTMLElement>('[data-editor-virtual-row]')]
        .toSorted((a, b) => Number(a.dataset.editorVirtualRow) - Number(b.dataset.editorVirtualRow))
        .map((row) => row.textContent)
        .join('')
      const overlay = document.createElement('div')
      overlay.style.cssText = 'position:absolute;inset:0'
      host.append(overlay)
      const restored = mountPaintSnapshot(overlay, paint, { width })!
      expect(restored).not.toBeNull()
      expect(restored.height).toBe(editor.getContentHeight())
      expect(
        [...restored.element.querySelectorAll('[data-editor-document-paint-row]')]
          .map((row) => row.textContent)
          .join(''),
      ).toBe(liveText)
      expect(restored.element.querySelector('a')?.getAttribute('href')).toBe('https://example.com')
      expect(restored.element.querySelector('[role=heading]')?.getAttribute('aria-label')).toBe(
        'Heading',
      )
      expect(restored.element.querySelector('[role=heading]')?.id).toBe('heading')
      const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
      scroller.style.visibility = 'hidden'
      const staticPaint = await pixels(`markdown-${family}-${dark}-${width}-static`)
      expect(changedPixels(live, staticPaint)).toBe(0)
      const markup = restored.element.outerHTML
      restored.dispose()
      const inert = new DOMParser().parseFromString(markup, 'text/html').body.firstElementChild!
      overlay.append(inert)
      const highlights = activatePaintSnapshotHighlights(inert as HTMLElement, paint)!
      expect(highlights).not.toBeNull()
      const htmlPaint = await pixels(`markdown-${family}-${dark}-${width}-html`)
      expect(changedPixels(live, htmlPaint)).toBe(0)
      expect(inert.querySelector('script, iframe, style, img')).toBeNull()
      highlights.dispose()
      overlay.remove()
      scroller.style.visibility = ''
      await benchmark(saved.paint, width, {
        fixture: 'manual-supported-markdown',
        markdownMode: 'reveal',
        markdownSubset: 'headings-links-plain',
        family,
        dark,
      })
      editor.dispose()
      editor = new Editor(host, { ...options, snapshot: saved.paint })
      item.editor = editor
      expect(editor.getPresentationState()).toBe('provisional')
      expect(
        changedPixels(live, await pixels(`markdown-${family}-${dark}-${width}-provisional`)),
      ).toBe(0)
      editor.setText(text, { languageId: 'markdown' })
      editor.setSelection(text.length)
      await awaitMarkdown(editor)
      await frames()
      expect(editor.getPresentationState()).toBe('live')
      expect(
        changedPixels(live, await pixels(`markdown-${family}-${dark}-${width}-takeover`)),
      ).toBe(0)
      host.style.display = 'none'
      await frames()
      host.style.display = ''
      await frames()
      expect(
        changedPixels(live, await pixels(`markdown-${family}-${dark}-${width}-revealed`)),
      ).toBe(0)
    }
  },
)

it.each(UNSUPPORTED_MARKDOWN_INLINE_CASES)(
  'refuses live Markdown $label inline boxes under format 6 after canonical plugin styling renders',
  async ({ line, expectedRowText, selector, expectedText, assertStyle }) => {
    const { host, editor } = mount(`${line}\nlast`, true, 'Snapshot Serif', false)
    await awaitMarkdown(editor)
    await frames()
    await expect
      .poll(() => host.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')?.textContent)
      .toBe(expectedRowText)
    const row = host.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')!
    const styled = row.querySelector<HTMLElement>(selector)
    expect(styled).not.toBeNull()
    expect(styled?.textContent).toBe(expectedText)
    assertStyle(getComputedStyle(styled!), styled!)
    expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
      status: 'unsupported',
      reason: 'unsafe-or-unsupported-fragment',
    })
  },
)

it('refuses mixed Markdown inline boxes under format 6 after headings, links and canonical inline styles render', async () => {
  const text =
    '# Heading\n**bold** *italic* ~~strike~~ `inline code`\nread [link](https://example.com) now\nlast'
  const { host, editor } = mount(text, true, 'Snapshot Serif', false)
  await awaitMarkdown(editor)
  await frames()
  await expect
    .poll(() => host.querySelector<HTMLElement>('[data-editor-virtual-row="1"]')?.textContent)
    .toBe('bold italic strike inline code')
  const headingRow = host.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')!
  const inlineRow = host.querySelector<HTMLElement>('[data-editor-virtual-row="1"]')!
  const linkRow = host.querySelector<HTMLElement>('[data-editor-virtual-row="2"]')!
  expect(headingRow.getAttribute('role')).toBe('heading')
  expect(headingRow.classList.contains('editor-markdown-heading-1')).toBe(true)
  expect(getComputedStyle(headingRow).fontWeight).toBe('700')
  expect(getComputedStyle(inlineRow.querySelector('.editor-markdown-strong')!).fontWeight).toBe(
    '700',
  )
  expect(getComputedStyle(inlineRow.querySelector('.editor-markdown-emphasis')!).fontStyle).toBe(
    'italic',
  )
  expect(
    getComputedStyle(inlineRow.querySelector('.editor-markdown-strikethrough')!).textDecorationLine,
  ).toContain('line-through')
  const codeSpan = getComputedStyle(inlineRow.querySelector('.editor-markdown-code')!)
  expect(codeSpan.fontFamily).toContain('monospace')
  expect(codeSpan.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
  expect(codeSpan.boxShadow).not.toBe('none')
  expect(linkRow.querySelector('a.editor-markdown-link')?.getAttribute('href')).toBe(
    'https://example.com',
  )
  expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
    status: 'unsupported',
    reason: 'unsafe-or-unsupported-fragment',
  })
})

it('captures and mounts every row in a document above 400 rows', async () => {
  const text = Array.from({ length: 450 }, (_, index) => `line ${index} alpha beta gamma`).join(
    '\n',
  )
  const { host, editor } = mount(text, false, 'Snapshot Mono', false)
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const target = document.createElement('div')
  host.append(target)
  const restored = mountPaintSnapshot(target, decodePaintSnapshot(saved.paint)!, { width: 320 })!
  expect(restored.rowCount).toBeGreaterThanOrEqual(450)
  expect(restored.element.textContent).toContain('line 449 alpha beta gamma')
  const viewport = editor.captureSnapshot()
  const visible = viewport && decodePaintSnapshot(viewport.paint)
  expect(visible?.format).toBe(5)
  expect(visible?.rows.length).toBeLessThan(450)
  restored.dispose()
  target.remove()
  for (const width of [320, 390, 1280]) await benchmark(saved.paint, width, { fixture: '450-rows' })
})

it('refuses unsupported plugins and unsafe links without truncating the capture', async () => {
  const { editor } = mount('abc\nlast', false, 'Snapshot Mono', false)
  const replacement = editor.add(
    inlineReplacements(() => [
      {
        id: 'widget',
        startIndex: 0,
        endIndex: 3,
        text: 'abc',
        kind: 'foreign',
        render(container) {
          container.innerHTML = '<img src="data:,">'
        },
      },
    ]),
  )
  await frames()
  expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'unsupported' })
  replacement.replace(
    inlineReplacements(() => [
      {
        id: 'unsafe',
        startIndex: 0,
        endIndex: 3,
        text: 'abc',
        kind: 'link',
        className: 'editor-markdown-text',
        render(container) {
          const anchor = document.createElement('a')
          anchor.className = 'editor-markdown-link'
          anchor.textContent = 'abc'
          anchor.href = 'javascript:alert(1)'
          container.append(anchor)
        },
      },
    ]),
  )
  await frames()
  expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'unsupported' })
})

async function benchmark(payload: string, width: number, fixture: Record<string, unknown>) {
  const samples: number[] = []
  const decode: number[] = []
  const mount: number[] = []
  const layout: number[] = []
  let htmlBytes = 0
  let rowCount = 0
  const longTasks: { readonly start: number; readonly duration: number }[] = []
  const observerAvailable = PerformanceObserver.supportedEntryTypes.includes('longtask')
  const observer = observerAvailable
    ? new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          longTasks.push({ start: entry.startTime, duration: entry.duration })
      })
    : null
  observer?.observe({ type: 'longtask' })
  const target = document.createElement('div')
  target.style.cssText = 'position:absolute;left:0;top:0'
  document.body.append(target)
  for (let iteration = 0; iteration < 30; iteration++) {
    // Each restore gets its own task; the 30 samples must not form one artificial long task.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    const start = performance.now()
    const paint = decodePaintSnapshot(payload)!
    const decoded = performance.now()
    const mounted = mountPaintSnapshot(target, paint, { width })!
    const inserted = performance.now()
    mounted.element.getBoundingClientRect()
    const laidOut = performance.now()
    decode.push(decoded - start)
    mount.push(inserted - decoded)
    layout.push(laidOut - inserted)
    samples.push(laidOut - start)
    if (iteration === 29) {
      htmlBytes = new TextEncoder().encode(mounted.element.outerHTML).length
      rowCount = mounted.rowCount
    }
    mounted.dispose()
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  for (const entry of observer?.takeRecords() ?? [])
    longTasks.push({ start: entry.startTime, duration: entry.duration })
  observer?.disconnect()
  target.remove()
  const sorted = samples.toSorted((a, b) => a - b)
  await commands.proofDocumentPaintResult(
    {
      ...fixture,
      width,
      dpr: devicePixelRatio,
      samples,
      decode,
      mount,
      layout,
      p95: sorted[28],
      htmlBytes,
      rowCount,
      budgetMs: 50,
      p95WithinBudget: sorted[28]! <= 50,
      maximumMs: sorted.at(-1),
      maximumWithinBudget: sorted.at(-1)! <= 50,
      longTaskObserverAvailable: observerAvailable,
      longTasks,
      experiment: true,
    },
    payload,
  )
}

it('measures the fixed supported large-manual Markdown fixture at every required width', async () => {
  const text = SUPPORTED_LARGE_MANUAL_FIXTURE
  const { editor } = mount(text, true, 'Snapshot Serif', false)
  await awaitMarkdown(editor)
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const paint = decodePaintSnapshot(saved.paint)
  expect(paint?.format).toBe(6)
  if (paint?.format === 6) {
    expect(paint.rows.length).toBeGreaterThanOrEqual(200)
    expect(paint.rows.some((row) => row.heading !== null)).toBe(true)
    expect(paint.rows.some((row) => row.runs.some((run) => run.href !== null))).toBe(true)
  }
  for (const width of [320, 390, 1280])
    await benchmark(saved.paint, width, {
      fixture: 'largest-manual-supported-markdown',
      markdownMode: 'reveal',
      markdownSubset: 'headings-links-plain',
    })
})

it('admits equivalent font serialization and refuses different fonts and palettes', async () => {
  const { editor, options } = mount(code, false, 'Snapshot Mono', false)
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  for (const [fontFamily, dark, admitted] of [
    ['"Snapshot Mono"', false, true],
    ['Snapshot Serif', false, false],
    ['Snapshot Mono', true, false],
  ] as const) {
    const host = document.createElement('div')
    host.style.width = '390px'
    document.body.append(host)
    const restored = new Editor(host, {
      ...options,
      fontFamily,
      theme: {
        ...options.theme,
        backgroundColor: dark ? '#202020' : 'rgb(255, 255, 255)',
        foregroundColor: 'rgb(34, 34, 34)',
      },
      snapshot: saved.paint,
      documentKey: 'font-admission',
    })
    mounted.push({ host, editor: restored })
    expect(restored.getPresentationState()).toBe(admitted ? 'provisional' : 'empty')
  }
})

it('records Chromium CPU slowdown on the fixed supported large-manual Markdown fixture as a restore experiment', async () => {
  const chromium = await commands.proofDocumentPaintThrottle(1)
  if (!chromium) return
  const text = SUPPORTED_LARGE_MANUAL_FIXTURE
  const { editor } = mount(text, true, 'Snapshot Serif', false)
  await awaitMarkdown(editor)
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  try {
    await commands.proofDocumentPaintThrottle(4)
    for (const width of [320, 390, 1280])
      await benchmark(saved.paint, width, {
        fixture: 'largest-manual-supported-markdown',
        markdownMode: 'reveal',
        markdownSubset: 'headings-links-plain',
        cpuSlowdown: 4,
        experiment: true,
      })
  } finally {
    await commands.proofDocumentPaintThrottle(1)
  }
})

it('restores and resizes padded content at its live height and pixels', async () => {
  const text = 'alpha beta gamma delta epsilon zeta '.repeat(8)
  const { host, editor, options, item } = mount(text, false, 'Snapshot Mono', false)
  const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
  scroller.style.padding = '0 16px'
  const samples = []
  for (const width of [320, 390, 1280]) {
    host.style.width = `${width}px`
    await frames()
    samples.push({
      width,
      height: editor.getContentHeight(),
      pixels: await pixels(`padded-${width}-live`),
    })
  }
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  editor.dispose()
  const style = document.createElement('style')
  style.textContent = '#document-paint-proof .editor-virtualized { padding: 0 16px; }'
  host.append(style)
  const next = new Editor(host, { ...options, snapshot: saved.paint, documentKey: 'padding' })
  item.editor = next
  expect(next.getPresentationState()).toBe('provisional')
  for (const sample of samples) {
    host.style.width = `${sample.width}px`
    await frames()
    expect(next.getContentHeight()).toBe(sample.height)
    expect(changedPixels(sample.pixels, await pixels(`padded-${sample.width}-static`))).toBe(0)
  }
})
it('preserves active-line gutter backgrounds in static paint', async () => {
  const { host, editor, options, item } = mount('alpha\nbeta\nlast', false, 'Snapshot Mono', false)
  editor.dispose()
  const next = new Editor(host, {
    ...options,
    cursorLineHighlight: { rowBackground: false, gutterNumber: false, gutterBackground: true },
  })
  item.editor = next
  next.setText('alpha\nbeta\nlast')
  next.setSelection(0)
  host
    .querySelector<HTMLElement>('.editor-virtualized')!
    .style.setProperty('--editor-cursor-line-gutter-background', '#ff0000')
  next.focus()
  await frames()
  const saved = next.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const live = await pixels('active-gutter-live')
  const overlay = document.createElement('div')
  overlay.style.cssText = 'position:absolute;inset:0'
  host.append(overlay)
  const restored = mountPaintSnapshot(overlay, decodePaintSnapshot(saved.paint)!, { width: 1280 })!
  expect(restored).not.toBeNull()
  host.querySelector<HTMLElement>('.editor-virtualized')!.style.visibility = 'hidden'
  const after = await pixels('active-gutter-static')
  expect(changedPixels(live, after)).toBe(0)
})

it('waits for an unloaded document font before the first standalone paint', async () => {
  const { host, editor } = mount(code, false, 'Snapshot Mono', false)
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const decoded = decodePaintSnapshot(saved.paint)!
  if (decoded.format !== 6) return
  const fontFamily = 'Snapshot Cold'
  const style = { ...decoded.style, fontFamily }
  const paint = {
    ...decoded,
    style,
    rows: decoded.rows.map((row) => ({
      ...row,
      style: { ...row.style, fontFamily },
      runs: row.runs.map((run) => ({ ...run, style: { ...run.style, fontFamily } })),
    })),
  }
  const face = new FontFace(fontFamily, `url(${monoUrl})`)
  document.fonts.add(face)
  const target = document.createElement('div')
  host.append(target)
  try {
    expect(face.status).toBe('unloaded')
    expect(document.fonts.status).toBe('loaded')
    expect(mountPaintSnapshot(target, paint, { width: 390 })).toBeNull()
    expect(target.childElementCount).toBe(0)
    await face.load()
    await document.fonts.ready
    const restored = mountPaintSnapshot(target, paint, { width: 390 })!
    expect(restored).not.toBeNull()
    expect(restored.element.textContent).toContain('const value')
    restored.dispose()
  } finally {
    document.fonts.delete(face)
    target.remove()
  }
})

it.each(['source', 'bundle'] as const)(
  'paints a cold %s entry without editor, parser or worker requests',
  async (entry) => {
    const { host, editor } = mount(code, false, 'Snapshot Mono', false)
    host.style.width = '390px'
    await frames()
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    const live = await pixels(`cold-${entry}-live`)
    const sourceEntry =
      entry === 'source' ? new URL('../src/paint.ts', import.meta.url).href : undefined
    const result = await commands.proofDocumentPaintCold({
      payload: saved.paint,
      sourceEntry,
      fonts: [
        ['Snapshot Mono', monoUrl],
        ['Snapshot Serif', serifUrl],
      ],
      width: 390,
    })
    expect(result.height).toBe(editor.getContentHeight())
    expect(
      result.requests
        .concat(result.bundleInputs)
        .filter((path) =>
          /(?:Editor\.[jt]s|documentSession|worker|tree-sitter|shiki|\.wasm)/i.test(path),
        ),
    ).toEqual([])
    expect(changedPixels(live, await imagePixels(result.image))).toBe(0)
    if (sourceEntry) {
      expect(result.requests).toContain(new URL(sourceEntry).pathname)
      return
    }
    const { image: _, ...timings } = result
    await commands.proofDocumentPaintResult(
      {
        fixture: 'cold-paint-bundle',
        ...timings,
        width: 390,
        dpr: devicePixelRatio,
        experiment: true,
      },
      saved.paint,
    )
  },
)

it.each([
  ['Snapshot Serif', false],
  ['Snapshot Serif', true],
  ['Snapshot Sans', false],
  ['Snapshot Sans', true],
] as const)(
  'matches shaped proportional runs and native tabs in %s, dark=%s',
  async (family, dark) => {
    const text =
      'const ' + 'office ffi AV To WA iiii\t'.repeat(16) + '\n' + 'iiii\t'.repeat(24) + '\nlast'
    const { host, editor } = mount(text, false, family, dark)
    await frames()
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    for (const width of [320, 390, 1280]) {
      host.style.width = `${width}px`
      await frames()
      const live = await pixels(`shaped-${family}-${dark}-${width}-live`)
      const overlay = document.createElement('div')
      overlay.style.cssText = 'position:absolute;inset:0'
      host.append(overlay)
      const restored = mountPaintSnapshot(overlay, decodePaintSnapshot(saved.paint)!, { width })!
      expect(restored.height).toBe(editor.getContentHeight())
      host.querySelector<HTMLElement>('.editor-virtualized')!.style.visibility = 'hidden'
      expect(changedPixels(live, await pixels(`shaped-${family}-${dark}-${width}-static`))).toBe(0)
      restored.dispose()
      overlay.remove()
      host.querySelector<HTMLElement>('.editor-virtualized')!.style.visibility = ''
    }
  },
)

it.each([
  ['transform', 'translateX(4px)'],
  ['backgroundImage', 'linear-gradient(red, blue)'],
  ['opacity', '0.5'],
  ['textShadow', '1px 1px red'],
] as const)(
  'refuses supported-looking fragments with unrepresented %s paint',
  async (property, value) => {
    const { editor } = mount('abc\nlast', false, 'Snapshot Mono', false)
    editor.add(
      inlineReplacements(() => [
        {
          id: 'styled-fragment',
          startIndex: 0,
          endIndex: 3,
          text: 'abc',
          kind: 'link',
          className: 'editor-markdown-text',
          render(container) {
            container.style[property] = value
            const text = document.createElement('span')
            text.textContent = 'abc'
            container.append(text)
          },
        },
      ]),
    )
    await frames()
    expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'unsupported' })
  },
)

it('captures expanded fold candidates and refuses collapsed document paint', async () => {
  const text = 'root\n  child\nlast'
  const { editor } = mount(text, false, 'Snapshot Mono', false)
  editor.add(createFoldingPlugin())
  editor.setSyntaxFolds([{ startLine: 0, endLine: 1, startIndex: 0, endIndex: 12, type: 'block' }])
  await frames()
  expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'ready' })
  expect(editor.fold(0)).toBe(true)
  await frames()
  expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'unsupported' })
  expect(editor.unfold(0)).toBe(true)
  await frames()
  expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({ status: 'ready' })
})

it('refuses noncollapsed selection highlights without dropping their paint', async () => {
  const { editor } = mount('alpha beta\nlast', false, 'Snapshot Mono', false)
  editor.focus()
  editor.setSelection(0, 5)
  await frames()
  expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({
    status: 'unsupported',
    reason: 'unsafe-or-unsupported-fragment',
  })
})

it.each([false, true])(
  'captures real TypeScript language-plugin colours with the default theme, dark=%s',
  async (dark) => {
    const text = 'export const answer: number = 42;\nconst message = "hello";\n// comment\nlast'
    const { host, editor: initial, options, item } = mount(text, false, 'Snapshot Mono', dark)
    initial.dispose()
    const editor = new Editor(host, {
      ...options,
      theme: { type: dark ? 'dark' : 'light' },
      plugins: [
        createLineGutterPlugin(),
        createTreeSitterLanguagePlugin(TREE_SITTER_LANGUAGE_CONTRIBUTIONS),
        createPaintSnapshotPlugin(),
      ],
    })
    item.editor = editor
    editor.setText(text, { languageId: 'typescript' })
    editor.setSelection(text.length)
    await frames()
    await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    const paint = decodePaintSnapshot(saved.paint)!
    expect(paint.format).toBe(6)
    if (paint.format !== 6) return
    const runs = paint.rows.flatMap((row) => row.runs)
    expect(runs.some((run) => run.style.color !== paint.style.color)).toBe(true)
    for (const run of runs) {
      expect(run.style.color).not.toContain('var(')
      expect(run.style.backgroundColor).not.toContain('var(')
    }
    for (const width of [320, 390, 1280]) {
      host.style.width = `${width}px`
      await frames()
      const live = await pixels(`typescript-theme-${dark}-${width}-live`)
      const overlay = document.createElement('div')
      overlay.style.cssText = 'position:absolute;inset:0'
      host.append(overlay)
      const restored = mountPaintSnapshot(overlay, paint, { width })!
      expect(restored).not.toBeNull()
      expect(restored.height).toBe(editor.getContentHeight())
      host.querySelector<HTMLElement>('.editor-virtualized')!.style.visibility = 'hidden'
      expect(changedPixels(live, await pixels(`typescript-theme-${dark}-${width}-static`))).toBe(0)
      restored.dispose()
      overlay.remove()
      host.querySelector<HTMLElement>('.editor-virtualized')!.style.visibility = ''
    }
  },
)

it('resolves token foreground, background, fallbacks and currentColor in their CSS context', async () => {
  const { host, editor } = mount('alpha beta gamma\nlast', false, 'Snapshot Mono', false)
  host.style.setProperty('--snapshot-token', 'rgb(12, 34, 56)')
  host.style.setProperty('--snapshot-background', 'rgb(78, 90, 12)')
  editor.setTokens([
    {
      start: 0,
      end: 5,
      style: { color: 'var(--snapshot-token)', backgroundColor: 'var(--snapshot-background)' },
    },
    {
      start: 6,
      end: 10,
      style: { color: 'var(--missing-token, rgb(23, 45, 67))', backgroundColor: 'currentColor' },
    },
  ])
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const paint = decodePaintSnapshot(saved.paint)!
  if (paint.format !== 6) return
  expect(paint.rows[0]!.runs[0]!.style).toMatchObject({
    color: 'rgb(12, 34, 56)',
    backgroundColor: 'rgb(78, 90, 12)',
  })
  expect(paint.rows[0]!.runs.find((run) => run.text === 'beta')!.style).toMatchObject({
    color: 'rgb(23, 45, 67)',
    backgroundColor: 'rgb(23, 45, 67)',
  })
})

it.each([
  'url(https://example.com)',
  'expression(alert(1))',
  'var(--missing-token)',
  'var(--cycle-token)',
  'var(--invalid-token)',
])('refuses invalid or unresolved token colour %s', async (value) => {
  const { host, editor } = mount('alpha beta\nlast', false, 'Snapshot Mono', false)
  host.style.setProperty('--cycle-token', 'var(--cycle-token)')
  host.style.setProperty('--invalid-token', 'url(https://example.com)')
  for (const property of ['color', 'backgroundColor'] as const) {
    editor.setTokens([{ start: 0, end: 5, style: { [property]: value } }])
    await frames()
    expect(editor.captureSnapshot({ scope: 'document' }).status).toBe('unsupported')
  }
})

it.each(['light', 'dark'] as const)(
  'resolves colours in the active %s colour scheme',
  async (scheme) => {
    const { host, editor } = mount('alpha beta\nlast', false, 'Snapshot Mono', false)
    host.style.colorScheme = scheme
    editor.setTokens([
      { start: 0, end: 5, style: { color: 'light-dark(rgb(12, 34, 56), rgb(78, 90, 12))' } },
    ])
    await frames()
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    const paint = decodePaintSnapshot(saved.paint)!
    expect(paint.format).toBe(6)
    if (paint.format !== 6) return
    expect(paint.rows[0]!.runs[0]!.style.color).toBe(
      scheme === 'light' ? 'rgb(12, 34, 56)' : 'rgb(78, 90, 12)',
    )
  },
)

it('isolates token resolution from hostile descendant CSS', async () => {
  const { host, editor } = mount('alpha beta\nlast', false, 'Snapshot Mono', false)
  const stylesheet = document.createElement('style')
  stylesheet.textContent =
    '#document-paint-proof .editor-virtualized-row > span { color: rgb(0, 0, 255) !important; }'
  document.head.append(stylesheet)
  try {
    editor.setTokens([{ start: 0, end: 5, style: { color: 'rgb(255, 0, 0)' } }])
    await frames()
    const live = await pixels('hostile-css-live')
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    const paint = decodePaintSnapshot(saved.paint)!
    expect(paint.format).toBe(6)
    if (paint.format !== 6) return
    expect(paint.rows[0]!.runs[0]!.style.color).toBe('rgb(255, 0, 0)')
    const overlay = document.createElement('div')
    overlay.style.cssText = 'position:absolute;inset:0'
    host.append(overlay)
    const restored = mountPaintSnapshot(overlay, paint, { width: 1280 })!
    host.querySelector<HTMLElement>('.editor-virtualized')!.style.visibility = 'hidden'
    expect(changedPixels(live, await pixels('hostile-css-static'))).toBe(0)
    restored.dispose()
    overlay.remove()
  } finally {
    stylesheet.remove()
  }
})

it.each(['Snapshot Mono', 'Snapshot Serif'])(
  'preserves shaping across token boundaries in %s',
  async (family) => {
    const text =
      "AVATAR office affinity ffi fi fl To Wa\nconst first = createPieceTableSnapshot('hello')\ntext(first) // hello\nlast"
    const { host, editor } = mount(text, false, family, false)
    host.style.fontKerning = 'none'
    host.style.fontVariantLigatures = 'none'
    editor.setTokens([
      { start: 1, end: 2, style: { color: '#cc3311' } },
      { start: 9, end: 10, style: { color: '#cc3311' } },
      { start: text.indexOf('create'), end: text.indexOf('('), style: { color: '#cc3311' } },
    ])
    await frames()
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status, JSON.stringify(saved)).toBe('ready')
    if (saved.status !== 'ready') return
    const paint = decodePaintSnapshot(saved.paint)!
    for (const width of [320, 390, 1280]) {
      host.style.width = `${width}px`
      await frames()
      const live = await pixels(`shaping-${family}-${width}-live`)
      const overlay = document.createElement('div')
      overlay.style.cssText =
        'position:absolute;inset:0;font-kerning:auto;font-variant-ligatures:normal'
      host.append(overlay)
      const restored = mountPaintSnapshot(overlay, paint, { width })!
      expect(restored.height).toBe(editor.getContentHeight())
      host.querySelector<HTMLElement>('.editor-virtualized')!.style.visibility = 'hidden'
      expect(changedPixels(live, await pixels(`shaping-${family}-${width}-static`))).toBe(0)
      restored.dispose()
      overlay.remove()
      host.querySelector<HTMLElement>('.editor-virtualized')!.style.visibility = ''
    }
  },
)

it('activates emitted syntax synchronously at its first visible frame', async () => {
  const text =
    "AVATAR office affinity ffi fi fl To Wa\nconst first = createPieceTableSnapshot('hello')\nlast"
  const { host, editor } = mount(text, false, 'Snapshot Serif', false)
  host.style.fontKerning = 'none'
  host.style.fontVariantLigatures = 'none'
  editor.setTokens([
    { start: 1, end: 2, style: { color: '#cc3311' } },
    { start: 9, end: 10, style: { color: '#cc3311' } },
  ])
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status).toBe('ready')
  if (saved.status !== 'ready') return
  const paint = decodePaintSnapshot(saved.paint)!
  for (const width of [320, 390, 1280]) {
    host.style.width = `${width}px`
    await frames()
    const live = await pixels(`first-frame-${width}-live`)
    const overlay = document.createElement('div')
    host.append(overlay)
    const restored = mountPaintSnapshot(overlay, paint, { width })!
    restored.element.dataset.editorDocumentPaintReady = 'stale-document'
    const markup = restored.element.outerHTML
    restored.dispose()
    overlay.remove()
    const proof = await commands.proofDocumentPaintFirstFrame(saved.paint, markup, width, true)
    expect(proof.frames.length).toBeGreaterThan(0)
    expect(proof.pending).toEqual({
      visibility: 'hidden',
      height: editor.getContentHeight(),
      loading: true,
    })
    expect(
      proof.frames.every((frame) => !frame.visible || (frame.activated && frame.highlights > 0)),
    ).toBe(true)
    expect(proof.visibility).toBe('visible')
    expect(proof.gatePending).toBe(false)
    expect(changedPixels(live, await imagePixels(proof.image))).toBe(0)
    expect(proof.height).toBe(editor.getContentHeight())
    expect(proof.counts[0]).toBeGreaterThan(0)
    const count = proof.counts[0]!
    expect(proof.counts).toEqual([count, 2 * count, count, 2 * count, 2 * count])
    expect(
      proof.inputs.some((input) => /Editor\.ts|tree-sitter|\.wasm|[\\/]workers?[\\/]/.test(input)),
    ).toBe(false)
    expect(proof.sizes.paint.gzipBytes).toBeLessThan(16 * 1024)
  }
})

it.each([false, true])(
  'keeps emitted content readable with identical layout when JavaScript is disabled, Markdown=%s',
  async (markdown) => {
    const source = markdown
      ? '# Heading\n\nRead [link](https://example.com).\n\nLast paragraph.'
      : 'alpha beta\nlast'
    const { host, editor } = mount(source, markdown, 'Snapshot Serif', false)
    if (markdown) await awaitMarkdown(editor)
    await frames()
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status).toBe('ready')
    if (saved.status !== 'ready') return
    const paint = decodePaintSnapshot(saved.paint)!
    for (const width of [320, 390, 1280]) {
      host.style.width = `${width}px`
      await frames()
      const overlay = document.createElement('div')
      overlay.style.cssText = 'position:absolute;inset:0'
      host.append(overlay)
      const restored = mountPaintSnapshot(overlay, paint, { width })!
      const root = restored.element
      const bounds = root.getBoundingClientRect()
      const rows = [...root.querySelectorAll<HTMLElement>('[data-editor-document-paint-row]')].map(
        (row) => {
          const rect = row.getBoundingClientRect()
          return {
            text: row.textContent,
            x: rect.x - bounds.x,
            y: rect.y - bounds.y,
            width: rect.width,
            height: rect.height,
          }
        },
      )
      const text = root.textContent
      const markup = root.outerHTML
      restored.dispose()
      overlay.remove()
      const proof = await commands.proofDocumentPaintFirstFrame(saved.paint, markup, width, false)
      expect(proof.text).toBe(text)
      expect(proof.height).toBe(editor.getContentHeight())
      expect(proof.rows).toEqual(rows)
      if (markdown) {
        expect(proof.heading).toBe('Heading')
        expect(proof.link).toBe('https://example.com')
      }
      if (!markdown) {
        const live = await pixels(`javascript-off-code-${width}-live`)
        expect(changedPixels(live, await imagePixels(proof.image))).toBeGreaterThan(0)
      }
      expect(proof.pending.visibility).toBe('visible')
      expect(proof.pending.loading).toBe(true)
      expect(proof.gatePending).toBe(false)
      expect(proof.frames).toEqual([])
      expect(proof.counts).toEqual([])
    }
  },
)

it('refuses mismatched emitted text and preserves foreign highlight registrations on disposal', async () => {
  const { host, editor } = mount('alpha beta\nlast', false, 'Snapshot Mono', false)
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status).toBe('ready')
  if (saved.status !== 'ready') return
  const paint = decodePaintSnapshot(saved.paint)!
  const restored = mountPaintSnapshot(host, paint)!
  const markup = restored.element.outerHTML
  restored.dispose()
  const root = new DOMParser().parseFromString(markup, 'text/html').body
    .firstElementChild as HTMLElement
  host.append(root)
  const prior = new Set(CSS.highlights.keys())
  const handle = activatePaintSnapshotHighlights(root, paint)!
  expect(handle).not.toBeNull()
  const names = [...CSS.highlights.keys()].filter((name) => !prior.has(name))
  expect(names.length).toBeGreaterThan(0)
  const foreign = new Highlight()
  CSS.highlights.set(names[0]!, foreign)
  handle.dispose()
  handle.dispose()
  expect(CSS.highlights.get(names[0]!)).toBe(foreign)
  CSS.highlights.delete(names[0]!)
  root.querySelector<HTMLElement>('[data-editor-document-paint-source-row]')!.textContent = 'wrong'
  expect(activatePaintSnapshotHighlights(root, paint)).toBeNull()
  expect([...CSS.highlights.keys()]).toEqual([...prior])
  root.remove()
})

it.each(['refused', 'throws', 'missing', 'missing-deferred'] as const)(
  'reveals streamed emitted content when activation is %s',
  async (mode) => {
    const { host, editor } = mount('alpha beta\nlast', false, 'Snapshot Serif', false)
    await frames()
    const saved = editor.captureSnapshot({ scope: 'document' })
    expect(saved.status).toBe('ready')
    if (saved.status !== 'ready') return
    const paint = decodePaintSnapshot(saved.paint)!
    const restored = mountPaintSnapshot(host, paint, { width: 320 })!
    const markup = restored.element.outerHTML
    restored.dispose()
    const proof = await commands.proofDocumentPaintFirstFrame(saved.paint, markup, 320, true, mode)
    expect(proof.pending.visibility).toBe('hidden')
    expect(proof.pending.loading).toBe(true)
    expect(proof.visibility).toBe('visible')
    expect(proof.gatePending).toBe(false)
    expect(proof.text).toBe(new DOMParser().parseFromString(markup, 'text/html').body.textContent)
    expect(proof.height).toBe(editor.getContentHeight())
    expect(proof.frames.some((frame) => frame.visible)).toBe(true)
    if (mode === 'missing-deferred')
      expect(proof.parsed).toEqual({
        visibility: 'visible',
        gatePending: false,
        deferredLoaded: false,
        readyState: 'interactive',
      })
  },
)

it.each([
  'repeated',
  'overlap',
  'gap',
  'missing',
  'reordered',
  'nested',
  'oversized-text',
] as const)('refuses malformed emitted slices: %s before allocating ranges', async (mode) => {
  const { host, editor } = mount('alpha beta\nlast', false, 'Snapshot Mono', false)
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status).toBe('ready')
  if (saved.status !== 'ready') return
  const paint = decodePaintSnapshot(saved.paint)!
  const restored = mountPaintSnapshot(host, paint)!
  const root = restored.element.cloneNode(true) as HTMLElement
  restored.dispose()
  host.append(root)
  const rows = root.querySelectorAll<HTMLElement>('[data-editor-document-paint-source-row]')
  const first = rows[0]!
  if (mode === 'repeated') {
    const duplicates = document.createDocumentFragment()
    for (let index = 0; index < 10_001; index++) duplicates.append(first.cloneNode(true))
    root.append(duplicates)
  }
  if (mode === 'overlap') root.append(first.cloneNode(true))
  if (mode === 'gap') first.dataset.editorDocumentPaintStart = '1'
  if (mode === 'missing') first.remove()
  if (mode === 'reordered') root.insertBefore(rows[1]!, first)
  if (mode === 'nested') first.append(document.createElement('span'))
  if (mode === 'oversized-text') first.textContent = 'alpha beta'.repeat(10_001)
  const prior = [...CSS.highlights.entries()]
  const styles = document.head.querySelectorAll('style').length
  const createRange = document.createRange.bind(document)
  let allocations = 0
  document.createRange = () => {
    allocations++
    return createRange()
  }
  try {
    const handle = activatePaintSnapshotHighlights(root, paint)
    handle?.dispose()
    expect(handle).toBeNull()
    expect(allocations).toBe(0)
    expect([...CSS.highlights.entries()]).toEqual(prior)
    expect(document.head.querySelectorAll('style').length).toBe(styles)
  } finally {
    document.createRange = createRange
    root.remove()
  }
})

it('checks shaping eligibility once per decoded run across wrapped slices', async () => {
  const text = 'ab'.repeat(64) + '\nlast'
  const { host, editor } = mount(text, false, 'Snapshot Mono', false)
  editor.setTokens(
    Array.from({ length: 128 }, (_, start) => ({
      start,
      end: start + 1,
      style: { color: start % 2 ? '#cc3311' : '#1133cc' },
    })),
  )
  await frames()
  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status).toBe('ready')
  if (saved.status !== 'ready') return
  const paint = decodePaintSnapshot(saved.paint)!
  if (paint.format !== 6) return
  const restored = mountPaintSnapshot(host, paint, { width: 160 })!
  expect(restored.rowCount).toBeGreaterThan(paint.rows.length)
  const root = restored.element.cloneNode(true) as HTMLElement
  restored.dispose()
  host.append(root)
  let reads = 0
  const runs = paint.rows.flatMap((row) => row.runs)
  for (const run of runs) {
    const weight = run.style.fontWeight
    Object.defineProperty(run.style, 'fontWeight', {
      get() {
        reads++
        return weight
      },
    })
  }
  const handle = activatePaintSnapshotHighlights(root, paint)
  try {
    expect(handle).not.toBeNull()
    expect(reads).toBe(runs.length)
  } finally {
    handle?.dispose()
    root.remove()
  }
})

it('rejects incomplete 88 KB Reveal snapshots and restores fully covered Markdown', async () => {
  const host = document.createElement('div')
  host.id = 'document-paint-proof'
  host.style.cssText = 'position:relative;width:390px'
  document.body.append(host)
  const editor = new Editor(host, {
    scrollMode: 'content',
    wordWrap: true,
    wordWrapBreak: 'word',
    fontFamily: 'Snapshot Serif',
    fontSize: 14,
    lineHeight: 22,
    tabSize: 4,
    gutterScroll: 'content',
    plugins: [
      createLineGutterPlugin(),
      createPaintSnapshotPlugin(),
      createMarkdownPlugin({ mode: 'reveal' }),
    ],
    cursorLineHighlight: { rowBackground: false, gutterNumber: false, gutterBackground: false },
    theme: {
      type: 'light',
      foregroundColor: '#222222',
      backgroundColor: '#ffffff',
      gutterForegroundColor: '#555555',
      gutterBackgroundColor: '#ffffff',
    },
  })
  mounted.push({ host, editor })

  const filler = 'Plain prose paragraph sentence kept strictly within supported Markdown.'
  const largeDoc =
    '# Top heading\n\n' +
    Array.from({ length: 1220 }, (_, index) => `${filler} ${index}`).join('\n') +
    '\n\n# Offscreen heading\n\n**offscreen bold**\nlast'
  expect(largeDoc.length).toBeGreaterThan(88_000)

  editor.setText(largeDoc, { languageId: 'markdown' })
  editor.setSelection(largeDoc.indexOf(filler))
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  await expect
    .poll(
      () =>
        host.querySelector<HTMLElement>('[data-editor-virtual-row].editor-markdown-heading-1')
          ?.textContent,
    )
    .toBe('Top heading')
  await frames()

  expect(editor.captureSnapshot({ scope: 'document' })).toEqual({
    status: 'unsupported',
    reason: 'incomplete-document-projection',
  })

  const smallDoc = [
    '# Reveal heading',
    '',
    '## Section overview',
    '',
    'Plain paragraph with words and spaces.',
    'last',
  ].join('\n')
  editor.setText(smallDoc, { languageId: 'markdown' })
  editor.setSelection(smallDoc.length)
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  await expect
    .poll(
      () =>
        host.querySelector<HTMLElement>('[data-editor-virtual-row].editor-markdown-heading-1')
          ?.textContent,
    )
    .toBe('Reveal heading')
  await frames()

  const saved = editor.captureSnapshot({ scope: 'document' })
  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  if (saved.status !== 'ready') return
  const decoded = decodePaintSnapshot(saved.paint)!
  expect(decoded.format).toBe(6)
  if (decoded.format !== 6) return
  expect(decoded.rows[0]?.heading).toEqual({
    id: 'reveal-heading',
    level: 1,
    name: 'Reveal heading',
  })
  expect(decoded.rows[0]?.style.fontWeight).toBe('700')
  const live = await pixels('natural-reveal-markdown-live')
  const overlay = document.createElement('div')
  overlay.style.cssText = 'position:absolute;inset:0'
  host.append(overlay)
  const restored = mountPaintSnapshot(overlay, decoded, { width: 390 })!
  expect(restored).not.toBeNull()
  expect(restored.height).toBe(editor.getContentHeight())
  const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
  scroller.style.visibility = 'hidden'
  expect(changedPixels(live, await pixels('natural-reveal-markdown-static'))).toBe(0)
  restored.dispose()
  overlay.remove()
  scroller.style.visibility = ''

  const linkedDoc = '# Linked heading\n\nRead [the guide](https://example.com) for details.\nlast'
  editor.setText(linkedDoc, { languageId: 'markdown' })
  editor.setSelection(linkedDoc.length)
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  await expect
    .poll(() =>
      host.querySelector<HTMLAnchorElement>('a.editor-markdown-link')?.getAttribute('href'),
    )
    .toBe('https://example.com')
  await frames()

  const linkedSaved = editor.captureSnapshot({ scope: 'document' })
  expect(linkedSaved.status, JSON.stringify(linkedSaved)).toBe('ready')
  if (linkedSaved.status !== 'ready') return
  const linkedPaint = decodePaintSnapshot(linkedSaved.paint)!
  expect(linkedPaint.format).toBe(6)
  if (linkedPaint.format !== 6) return
  const linkedOverlay = document.createElement('div')
  linkedOverlay.style.cssText = 'position:absolute;inset:0'
  host.append(linkedOverlay)
  const linkedRestored = mountPaintSnapshot(linkedOverlay, linkedPaint, { width: 390 })!
  expect(linkedRestored).not.toBeNull()
  expect(linkedRestored.height).toBe(editor.getContentHeight())
  expect(linkedRestored.element.querySelector('[role=heading]')?.getAttribute('aria-label')).toBe(
    'Linked heading',
  )
  expect(linkedRestored.element.querySelector('a')?.getAttribute('href')).toBe(
    'https://example.com',
  )
  linkedRestored.dispose()
  linkedOverlay.remove()
})
