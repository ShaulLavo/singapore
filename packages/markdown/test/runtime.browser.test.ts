import { Editor, type EditorPlugin } from '@singapore-editor/dom'
import {
  createTreeSitterSyntaxPlugin,
  createViewTreeSitterProvider,
  type TreeSitterSyntaxProvider,
} from '@singapore-editor/tree-sitter'
import {
  createHighlightingPlugin,
  createHighlightingService,
} from '../../highlighting/dist/index.js'
import '../../editor/src/style.css'
import {
  createMarkdownPlugin,
  reconfigureMarkdownPlugin,
  type MarkdownPluginOptions,
} from '@singapore-editor/markdown'
import { afterEach, expect, it, vi } from 'vitest'

function mount(options: MarkdownPluginOptions) {
  const plugin = createMarkdownPlugin(options)
  const host = document.createElement('div')
  host.style.cssText = 'width: 600px; height: 240px'
  document.body.append(host)
  const editor = new Editor(host, { plugins: [plugin] })
  const configure = (next: MarkdownPluginOptions) =>
    expect(reconfigureMarkdownPlugin(plugin, next)).toBe(true)
  const heading = () => host.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')
  return { editor, host, configure, heading, dispose: () => dispose(editor, host) }
}

function dispose(editor: Editor, host: HTMLElement) {
  editor.dispose()
  host.remove()
}

afterEach(() => vi.restoreAllMocks())

it('loads Markdown on demand and switches presentation in place', async () => {
  const terminate = vi.spyOn(Worker.prototype, 'terminate')
  const workers = vi.spyOn(globalThis, 'Worker')
  const view = mount({ mode: 'source' })
  const { editor, host, configure, heading } = view
  const tail = '\n\nRead [docs](https://example.com)\n' + 'more text\n'.repeat(90)
  const source = '# Title' + tail
  const edited = '# Title!' + tail
  const oldLinkHandler = vi.fn()
  const activeLinkHandler = vi.fn()
  try {
    editor.setText(source, { languageId: 'markdown' })
    editor.edit({ from: 7, to: 7, text: '!' })
    editor.setSelection(8)
    expect(heading()?.textContent).toBe('# Title!')
    expect(editor.getState().syntaxStatus).toBe('plain')
    expect(workers).not.toHaveBeenCalled()

    configure({ mode: 'reveal', openLink: oldLinkHandler })
    expect(heading()?.textContent).toBe('# Title!')
    await expect.poll(() => editor.getSyntaxRecords()?.languageId).toBe('markdown')
    editor.setSelection(edited.indexOf('Read'))
    await expect.poll(() => heading()?.textContent).toBe('Title!')
    expect(getComputedStyle(heading()!).fontWeight).toBe('700')
    expect(getComputedStyle(host.querySelector('a')!).textDecorationLine).toBe('underline')
    expect(workers).toHaveBeenCalledTimes(1)

    editor.setSelection(4, 2)
    await expect.poll(() => heading()?.textContent).toBe('# Title!')
    editor.setScrollPosition({ top: 40 })
    const scroll = editor.getScrollPosition()
    expect(scroll.top).toBe(40)
    const selections = editor.getSelections()

    configure({ mode: 'preview', openLink: activeLinkHandler })
    await expect.poll(() => host.querySelector('article h1')?.textContent).toBe('Title!')
    expect(editor.materializeFullText()).toBe(edited)
    expect(editor.getSelections()).toEqual(selections)
    editor.setScrollPosition(scroll)
    expect(editor.getScrollPosition()).toEqual(scroll)
    expect(workers).toHaveBeenCalledTimes(1)
    host
      .querySelector('article a')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(activeLinkHandler).toHaveBeenCalledWith('https://example.com')
    expect(oldLinkHandler).not.toHaveBeenCalled()

    configure({ mode: 'source' })
    expect(heading()?.textContent).toBe('# Title!')
    expect(host.querySelector('[role="heading"]')).toBeNull()
    expect(editor.materializeFullText()).toBe(edited)
    expect(editor.getSelections()).toEqual(selections)
    expect(editor.getScrollPosition()).toEqual(scroll)
    expect(terminate).not.toHaveBeenCalled()
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe(source)
    expect(editor.dispatchCommand('redo')).toBe(true)
    expect(editor.materializeFullText()).toBe(edited)
    configure({ mode: 'reveal' })
    editor.setSelection(edited.indexOf('Read'))
    await expect.poll(() => heading()?.textContent).toBe('Title!')
    expect(workers).toHaveBeenCalledTimes(1)
  } finally {
    view.dispose()
  }
  await expect.poll(() => terminate.mock.calls.length).toBe(1)
})

const workbenchOptions: MarkdownPluginOptions = {
  // @ts-expect-error Workbench 0.1.26 sends this value at runtime only.
  mode: 'visual',
}

it('keeps Workbench 0.1.26 editable with markers hidden on creation and reconfiguration', async () => {
  const view = mount(workbenchOptions)
  const { editor, configure, heading } = view
  const firstRow = () => heading()?.textContent
  try {
    editor.setText('# Title', { languageId: 'markdown' })
    editor.setSelection(3)
    await expect.poll(firstRow).toBe('Title')
    editor.edit({ from: 7, to: 7, text: '!' })
    expect(editor.materializeFullText()).toBe('# Title!')

    editor.setSelection(3)
    configure({})
    await expect.poll(firstRow).toBe('# Title!')
    await expect.poll(() => heading()?.getAttribute('role')).toBe('heading')
    configure(workbenchOptions)
    await expect.poll(firstRow).toBe('Title!')
    editor.edit({ from: 7, to: 8, text: '?' })
    expect(editor.materializeFullText()).toBe('# Title?')
    await expect.poll(firstRow).toBe('Title?')
  } finally {
    view.dispose()
  }
})

it('steps through every column of a ** typed just before the worker parses it', async () => {
  const view = mount({ mode: 'reveal' })
  const { editor, heading } = view
  try {
    editor.setText('**@App*', { languageId: 'markdown' })
    await expect.poll(() => heading()?.querySelector('.editor-markdown-emphasis')).toBeTruthy()

    // No await until the caret has moved, so the worker cannot answer in between.
    editor.edit({ from: 7, to: 7, text: '*' }, { selection: { anchor: 8 } })
    expect(editor.getSyntaxRecords()).toBeNull()
    expect(heading()?.textContent).toBe('**@App**')
    editor.dispatchCommand('cursorLeft')
    expect(editor.getSelections()[0]?.headOffset).toBe(7)
    editor.dispatchCommand('cursorLeft')
    expect(editor.getSelections()[0]?.headOffset).toBe(6)

    await expect.poll(() => heading()?.querySelector('.editor-markdown-strong')).toBeTruthy()
    expect(heading()?.textContent).toBe('**@App**')
  } finally {
    view.dispose()
  }
})

it('enables authoring independently and parses the first structural command in source', async () => {
  const workers = vi.spyOn(globalThis, 'Worker')
  const view = mount({ mode: 'source', authoring: true })
  const { editor, configure, heading } = view
  try {
    editor.setText('hello\ntail', { languageId: 'markdown' })
    editor.setSelection(0, 5)
    expect(workers).not.toHaveBeenCalled()
    expect(editor.dispatchCommand('markdown.bold')).toBe(true)
    expect(editor.materializeFullText()).toBe('hello\ntail')
    await expect.poll(() => heading()?.textContent).toBe('**hello**')
    expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: 2, headOffset: 7 })

    editor.setSelection(editor.getTextSnapshot().length)
    configure({ mode: 'reveal', authoring: false })
    await expect.poll(() => heading()?.textContent).toBe('hello')
    editor.setSelection(2, 7)
    expect(editor.dispatchCommand('markdown.bold')).toBe(false)
    expect(editor.materializeFullText()).toBe('**hello**\ntail')

    configure({ mode: 'reveal', authoring: true })
    expect(editor.dispatchCommand('markdown.bold')).toBe(true)
    await expect.poll(() => editor.materializeFullText()).toBe('hello\ntail')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('**hello**\ntail')
  } finally {
    view.dispose()
  }
})

it('leaves the latest source visible when projection or authoring is turned off during loading', async () => {
  const workers = vi.spyOn(globalThis, 'Worker')
  const view = mount({ mode: 'reveal', authoring: true })
  const { editor, configure, heading } = view
  try {
    editor.setText('original', { languageId: 'markdown' })
    editor.setSelection(0, 8)
    expect(editor.dispatchCommand('markdown.bold')).toBe(true)
    configure({ mode: 'source' })
    editor.setText('# Current\ntail', { languageId: 'markdown' })
    await expect.poll(() => heading()?.textContent).toBe('# Current')
    configure({ mode: 'reveal' })
    editor.setSelection(editor.getTextSnapshot().length)
    await expect.poll(() => heading()?.textContent).toBe('Current')
    expect(editor.materializeFullText()).toBe('# Current\ntail')
    expect(workers).toHaveBeenCalledTimes(1)
  } finally {
    view.dispose()
  }
})

it('paints the four inline styles, keeps heading names stable, and reveals formatted links', async () => {
  const view = mount({ mode: 'reveal' })
  const { editor, host } = view
  const text =
    '# [**bold**](https://example.com) tail\n' +
    '**bold** *italic* ~~strike~~ `code` ***nested***\n' +
    '[**bold** and `code`](https://example.com)\n' +
    '**[link](https://example.com)**\n' +
    '| one | two |\n| --- | --- |\n| **bold** | `code` |\n\nlast'
  const row = (index: number) =>
    host.querySelector<HTMLElement>(`[data-editor-virtual-row="${index}"]`)!
  const style = (kind: string) =>
    getComputedStyle(row(1).querySelector(`.editor-markdown-${kind}`)!)
  try {
    editor.setText(text, { languageId: 'markdown' })
    editor.setSelection(text.length)
    await expect.poll(() => row(1)?.textContent).toBe('bold italic strike code nested')
    expect(style('strong').fontWeight).toBe('700')
    expect(style('emphasis').fontStyle).toBe('italic')
    expect(style('strikethrough').textDecorationLine).toContain('line-through')
    expect(style('code').fontFamily).toContain('monospace')
    expect(style('code').backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    const nested = row(1).querySelector('.editor-markdown-strong.editor-markdown-emphasis')!
    expect(nested.textContent).toBe('nested')
    expect(getComputedStyle(nested).fontStyle).toBe('italic')
    expect(getComputedStyle(nested).fontWeight).toBe('700')

    await expect.poll(() => row(0).getAttribute('aria-label')).toBe('bold tail')
    const headingSize = getComputedStyle(row(0)).fontSize
    const headingId = row(0).id
    expect(getComputedStyle(row(3).querySelector('a')!).fontWeight).toBe('700')
    const link = row(2).querySelector('a')!
    expect(link.textContent).toBe('bold and code')
    expect(link.querySelector('.editor-markdown-strong')?.textContent).toBe('bold')
    expect(link.querySelector('.editor-markdown-code')?.textContent).toBe('code')
    expect(row(6).querySelector('.editor-markdown-code-table')?.textContent).toBe('code')

    editor.setSelection(1)
    await expect.poll(() => row(0).textContent).toMatch(/^# /)
    expect(row(0).id).toBe(headingId)
    expect(row(0).getAttribute('aria-label')).toBe('bold tail')
    expect(getComputedStyle(row(0)).fontSize).toBe(headingSize)

    editor.setSelection(text.indexOf(' and '))
    await expect.poll(() => row(2).querySelector('a')).toBeNull()
    expect(row(2).querySelector('.editor-markdown-strong')?.textContent).toBe('bold')
    expect(row(2).querySelector('.editor-markdown-code')?.textContent).toBe('code')
    expect(row(2).textContent).toContain('](https://example.com)')
  } finally {
    view.dispose()
  }
})

it.each([false, true])(
  'reuses the highlighting worker with Markdown first %s',
  async (markdownFirst) => {
    const workers = vi.spyOn(globalThis, 'Worker')
    const service = createHighlightingService({ preloadLanguages: () => [] })
    const highlighting = createHighlightingPlugin({ service })
    const markdown = createMarkdownPlugin({ mode: 'reveal' })
    let fallbackViewResources = 0
    const observed: EditorPlugin = {
      activate: (context) =>
        markdown.activate({
          ...context,
          acquireViewResource: (create) => {
            fallbackViewResources += 1
            return context.acquireViewResource(create)
          },
        }),
    }
    const host = document.createElement('div')
    host.style.cssText = 'display:flex;width:600px;height:240px'
    document.body.append(host)
    const editor = new Editor(host, {
      plugins: markdownFirst ? [observed, highlighting] : [highlighting, observed],
    })
    try {
      editor.setText('Notes: **with shared syntax**', { languageId: 'markdown' })
      await expect
        .poll(() => host.querySelector('.editor-markdown-strong')?.textContent)
        .toBe('with shared syntax')
      expect(fallbackViewResources).toBe(0)
      expect(workers).toHaveBeenCalledTimes(1)
    } finally {
      dispose(editor, host)
      await service.dispose()
    }
  },
)

it('keeps one worker and grammar when a primary shares the standalone registry', async () => {
  const workers = vi.spyOn(globalThis, 'Worker')
  let shared: TreeSitterSyntaxProvider | undefined
  let reloads = 0
  const fixture: EditorPlugin = {
    activate(context) {
      const lease = context.acquireViewResource(createViewTreeSitterProvider)
      shared = lease.value.provider
      const logging = context.registerLogger((event) => {
        if (event.action === 'editor.syntax.reloaded') reloads += 1
      })
      return [lease, logging]
    },
  }
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:600px;height:240px'
  document.body.append(host)
  const editor = new Editor(host, { plugins: [fixture, createMarkdownPlugin({ mode: 'reveal' })] })
  try {
    editor.setText('**first**\ntail', { languageId: 'markdown' })
    editor.setSelection(editor.getTextSnapshot().length)
    await expect
      .poll(() => host.querySelector('.editor-markdown-strong')?.textContent)
      .toBe('first')
    const provider = shared!
    const operation = provider.operation
    const before = reloads
    const primary = editor.addPlugin(createTreeSitterSyntaxPlugin(provider))
    await Promise.resolve()
    expect(provider.operation).toBe(operation)
    expect(reloads).toBe(before)

    primary.dispose()
    editor.edit({ from: 2, to: 7, text: 'second' })
    editor.setSelection(editor.getTextSnapshot().length)
    await expect
      .poll(() => host.querySelector('.editor-markdown-strong')?.textContent)
      .toBe('second')
    expect(provider.operation).toBe(operation)
    expect(workers).toHaveBeenCalledTimes(1)
  } finally {
    dispose(editor, host)
  }
})

it('resolves off-screen reference edits, GFM autolinks, unsafe URL rejection, and markdown.link without loading math WASM', async () => {
  const opened: string[] = []
  const view = mount({ mode: 'reveal', authoring: true, openLink: (href) => opened.push(href) })
  const { editor, host } = view
  const top = [
    'Ref [target][eof] and [inline](https://inline.example/a(b))',
    'Auto www.tok.example/p https://bare.example (www.fb.example/q) alice@example.com',
    'Bad [js](javascript:alert(1)) [data](data:text/html,hi)',
  ].join('\n')
  const filler = '\n\n' + 'Plain filler paragraph.\n\n'.repeat(120)
  const source = `${top}${filler}[eof]: https://ref.example/v1\n`
  try {
    editor.setText(source, { languageId: 'markdown' })
    const anchorSummary = () =>
      Array.from(host.querySelectorAll('a'), (anchor) => [
        anchor.textContent,
        anchor.getAttribute('href'),
      ])
    await expect.poll(anchorSummary).toEqual([
      ['target', 'https://ref.example/v1'],
      ['inline', 'https://inline.example/a(b)'],
      ['www.tok.example/p', 'http://www.tok.example/p'],
      ['https://bare.example', 'https://bare.example'],
      ['www.fb.example/q', 'http://www.fb.example/q'],
      ['alice@example.com', 'mailto:alice@example.com'],
    ])

    // Clicking GFM autolinks and reference links delivers their resolved native destinations.
    const anchors = Array.from(host.querySelectorAll('a'))
    for (const anchor of anchors) anchor.click()
    expect(opened).toEqual([
      'https://ref.example/v1',
      'https://inline.example/a(b)',
      'http://www.tok.example/p',
      'https://bare.example',
      'http://www.fb.example/q',
      'mailto:alice@example.com',
    ])

    // Editing the remote off-screen definition at EOF updates the mounted link href live.
    const v1At = source.lastIndexOf('/v1')
    editor.edit({ from: v1At, to: v1At + 3, text: '/v2' })
    await expect
      .poll(() => host.querySelector('a')?.getAttribute('href'))
      .toBe('https://ref.example/v2')

    // markdown.link authoring still selects the authored destination range via destinationEnd.
    const inlineLabel = source.indexOf('inline')
    editor.setSelection(inlineLabel + 2)
    expect(editor.dispatchCommand('markdown.link')).toBe(true)
    const destStart = source.indexOf('https://inline.example/a(b)')
    expect(editor.getSelections()[0]).toMatchObject({
      anchorOffset: destStart,
      headOffset: destStart + 'https://inline.example/a(b)'.length,
    })

    // Default Markdown initialization never fetches tree-sitter-markdown-math.wasm.
    const mathLoads = performance
      .getEntriesByType('resource')
      .filter((entry) => entry.name.includes('tree-sitter-markdown-math'))
    expect(mathLoads).toEqual([])
  } finally {
    view.dispose()
  }
})
