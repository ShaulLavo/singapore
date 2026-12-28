import { createHighlightingPlugin } from '../../highlighting/dist/index.js'
import { editorColorValue } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/dom'
import { createMarkdownPlugin, type MarkdownPluginOptions } from '@singapore-editor/markdown'
import { afterEach, expect, it, vi } from 'vitest'
import '../../editor/src/style.css'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
})

function mount(options: MarkdownPluginOptions = {}) {
  const host = document.createElement('div')
  host.style.cssText = 'width:440px;height:200px'
  document.body.append(host)
  const plugin = createMarkdownPlugin({ mode: 'preview', ...options })
  const editor = new Editor(host, { plugins: [plugin] })
  cleanup.push(() => {
    editor.dispose()
    host.remove()
  })
  const text = (selector: string) => host.querySelector('article ' + selector)?.textContent
  const set = (value: string) => editor.setText(value, { languageId: 'markdown' })
  return { host, plugin, editor, text, set }
}

it('owns only the Markdown view and renders a full semantic page', async () => {
  const { editor, host, text, set, plugin } = mount({ authoring: true })
  const source =
    '# Heading\n\nHello\nworld\n\n> - [x] **task**\n\n| A | B |\n|---|---:|\n| x | y |\n\n---\n\n```ts\nconst n = 1\n```'
  set(source)
  expect(editor.getState().editability).toBe('readonly')
  editor.edit({ from: 0, to: 0, text: 'bad' })
  expect(editor.dispatchCommand('markdown.bold')).toBe(false)
  expect(editor.materializeFullText()).toBe(source)
  await expect.poll(() => text('h1'), { timeout: 4000 }).toBe('Heading')
  expect(text('p')).toBe('Hello world')
  expect(text('blockquote li strong')).toBe('task')
  expect(host.querySelector('article input:checked:disabled')).toBeTruthy()
  expect(text('tbody tr td:last-child')).toBe('y')
  expect(host.querySelector('article hr')).toBeTruthy()
  expect(text('pre code')).toBe('const n = 1')
  editor.configureDocument({ languageId: 'plaintext' })
  expect(host.querySelector('article')).toBeNull()
  editor.edit({ from: 0, to: 0, text: 'ok' })
  expect(editor.materializeFullText()).toBe('ok' + source)
  set('# Fresh')
  await expect.poll(() => text('h1'), { timeout: 4000 }).toBe('Fresh')
  editor.setEditability('readonly')
  plugin.configure({ mode: 'reveal' })
  expect(editor.getState().editability).toBe('readonly')
})

it('keeps two streaming views independent and finalizes without an edit', async () => {
  const one = mount({ previewInput: 'open' })
  const two = mount({ previewInput: 'open' })
  one.set('**bold')
  two.set('**bold')
  await expect.poll(() => one.text('strong'), { timeout: 4000 }).toBe('bold')
  await expect.poll(() => two.text('strong')).toBe('bold')
  one.plugin.configure({ mode: 'preview', previewInput: 'ended' })
  await expect.poll(() => one.text('p')).toBe('**bold')
  expect(two.text('strong')).toBe('bold')
  two.editor.syncText('**bold text**')
  await expect.poll(() => two.text('strong')).toBe('bold text')
})

it('escapes HTML and blocks image requests until approved', async () => {
  const { host, plugin, set, text } = mount()
  set(
    '---\ntitle: Demo\n---\n\n# Hi\n\n![cat](https://example.org/cat)\n\n<script>alert(1)</script>\n\nSee [^a] and [^a]\n\n[^a]: first',
  )
  await expect.poll(() => text('h1'), { timeout: 4000 }).toBe('Hi')
  expect(host.querySelector('article img[src], article script')).toBeNull()
  expect(text('pre')).toContain('title: Demo')
  expect(host.querySelectorAll('article sup')).toHaveLength(2)
  expect(text('ol li')).toContain('first')
  const resolveImage = vi.fn(() => URL.createObjectURL(new Blob(['image'])))
  plugin.configure({ mode: 'preview', resolveImage })
  expect(resolveImage).toHaveBeenCalledTimes(1)
  URL.revokeObjectURL(resolveImage.mock.results[0]!.value)
})

it('keeps selected text while updating siblings and flushes on print', async () => {
  const { host, set, editor, text } = mount()
  set('select me\n\nother')
  await expect.poll(() => text('p')).toBe('select me')
  const selection = document.getSelection()!
  const node = host.querySelector('article p')!.firstChild!
  selection.setBaseAndExtent(node, 8, node, 1)
  editor.syncText('selected text changed\n\nother\n\nappended')
  await expect.poll(() => text('p:last-child')).toBe('appended')
  expect(selection.toString()).toBe('elect m')
  expect(selection.anchorOffset).toBe(8)
  expect(text('p')).toBe('select me')
  window.dispatchEvent(new Event('beforeprint'))
  expect(text('p')).toBe('selected text changed')
  window.dispatchEvent(new Event('afterprint'))
  selection.removeAllRanges()
})

it('applies the editor palette to pending fenced code and replaces the preview on success', async () => {
  let finish!: (value: []) => void
  const worker = new Promise<[]>((resolve) => {
    finish = resolve
  })
  const style = { color: editorColorValue('syntax.keywordDeclaration') }
  const previewCode = vi.fn(() => [{ start: 0, end: 5, style }])
  const highlightCode = vi.fn(() => worker)
  const { editor, host, set, text } = mount({ previewCode, highlightCode })
  editor.update({ theme: { syntax: { keywordDeclaration: '#13579b' } } })
  set('```ts\nconst total = 42\n```')
  await expect.poll(() => text('pre code span')).toBe('const')
  expect(previewCode).toHaveBeenCalledWith('const total = 42', 'ts')
  expect(highlightCode).toHaveBeenCalledBefore(previewCode)
  const token = host.querySelector('article pre code span')!
  expect(getComputedStyle(token).color).toBe('rgb(19, 87, 155)')
  editor.update({ theme: { syntax: { keywordDeclaration: '#2468ac' } } })
  await expect.poll(() => getComputedStyle(token).color).toBe('rgb(36, 104, 172)')
  editor.update({ theme: null })
  await expect.poll(() => getComputedStyle(token).color).toBe('rgb(0, 0, 255)')
  finish([])
  await expect.poll(() => text('pre code span')).toBeUndefined()
  expect(text('pre code')).toBe('const total = 42')
})

it('keeps finished fences when only the provisional callback changes', async () => {
  const highlightCode = vi.fn(async () => [{ start: 0, end: 5, style: { color: 'green' } }])
  const { set, plugin, host } = mount({ highlightCode })
  set('```ts\nconst n = 1\n```')
  const token = () => host.querySelector<HTMLElement>('article pre code span')
  await expect.poll(() => token()?.style.color).toBe('green')
  const original = token()
  const previewCode = vi.fn(() => [{ start: 0, end: 5, style: { color: 'red' } }])
  plugin.configure({ mode: 'preview', highlightCode, previewCode })
  await Promise.resolve()
  expect(highlightCode).toHaveBeenCalledTimes(1)
  expect(previewCode).not.toHaveBeenCalled()
  expect(token()).toBe(original)
})

it('replaces or clears pending spans without restarting the worker', async () => {
  let finish!: (tokens: []) => void
  const worker = new Promise<[]>((resolve) => {
    finish = resolve
  })
  const highlightCode = vi.fn(() => worker)
  const previewCode = () => [{ start: 0, end: 5, style: { color: 'red' } }]
  const { set, plugin, text } = mount({ highlightCode, previewCode })
  const update = (next?: MarkdownPluginOptions['previewCode']) =>
    plugin.configure({ mode: 'preview', highlightCode, previewCode: next })
  set('```ts\nconst n = 1\n```')
  await expect.poll(() => text('pre code span')).toBe('const')
  update(() => [])
  expect(text('pre code span')).toBeUndefined()
  update(previewCode)
  expect(text('pre code span')).toBe('const')
  update()
  expect(text('pre code span')).toBeUndefined()
  expect(text('pre code')).toBe('const n = 1')
  expect(highlightCode).toHaveBeenCalledTimes(1)
  finish([])
})

it('can still preview when the worker throws before returning a promise', async () => {
  const { set, text } = mount({
    highlightCode() {
      throw new Error('worker not started')
    },
    previewCode: () => [{ start: 0, end: 5, style: { color: 'red' } }],
  })
  set('```ts\nconst total = 42\n```')
  await expect.poll(() => text('pre code span')).toBe('const')
})

it('keeps preview colors on worker failure and recovers from a failed preview', async () => {
  const { set, text, plugin } = mount({
    previewCode: () => [{ start: 0, end: 5, style: { color: 'red' } }],
    highlightCode: async () => {
      throw new Error('worker unavailable')
    },
  })
  set('```ts\nconst total = 42\n```')
  await expect.poll(() => text('pre code span')).toBe('const')
  plugin.configure({
    mode: 'preview',
    previewCode: () => {
      throw new Error('preview unavailable')
    },
    highlightCode: async () => [{ start: 14, end: 16, style: { color: 'green' } }],
  })
  await expect.poll(() => text('pre code span')).toBe('42')
})

it('highlights the exact nested code value and ignores late colors after a theme switch', async () => {
  type Colors = readonly { start: number; end: number; style: { color: string } }[]
  let resolve!: (value: Colors) => void
  const slow = new Promise<Colors>((done) => {
    resolve = done
  })
  const first = vi.fn(() => slow)
  const { host, set, plugin, text } = mount({ highlightCode: first })
  set('> ```ts\n> const answer = 42\n> ```')
  await expect.poll(() => first.mock.calls.length).toBe(1)
  expect(first).toHaveBeenCalledWith('const answer = 42', 'ts', expect.any(AbortSignal))
  plugin.configure({
    mode: 'preview',
    highlightCode: async () => [{ start: 15, end: 17, style: { color: 'green' } }],
  })
  await expect.poll(() => text('blockquote pre code span')).toBe('42')
  resolve([{ start: 0, end: 5, style: { color: 'red' } }])
  await slow
  expect(host.querySelector<HTMLElement>('article code span')!.style.color).toBe('green')
  set('```ts\n' + 'x'.repeat(16385) + '\n```')
  await expect.poll(() => text('pre code')?.length).toBe(16385)
  expect(host.querySelector('article pre span')).toBeNull()
})

it('renders the last block, falls back above the ceiling and resumes below the lower limit', async () => {
  const { editor, host, set, text } = mount()
  const start = '[guide][end]\n\n'
  const end = '\n\n[end]: https://example.com\n\n# Final'
  const source = (length: number) =>
    start +
    'paragraph of plain text.\n'.repeat(6000).slice(0, length - start.length - end.length) +
    end
  set(source(131072))
  await expect.poll(() => text('h1')).toBe('Final')
  expect(host.querySelector('article a')?.getAttribute('href')).toBe('https://example.com')
  editor.syncText(source(131073))
  expect(host.querySelector('article')).toBeNull()
  expect(editor.getState().editability).toBe('readonly')
  editor.syncText(source(122880))
  expect(host.querySelector('article')).toBeNull()
  editor.syncText(source(122879))
  await expect.poll(() => text('h1')).toBe('Final')
})

it('suspends early and late row plugins and leaves native Find unclaimed', async () => {
  const { editor, host, set, plugin } = mount()
  const active = new Set<string>()
  const rows = (name: string) => ({
    name,
    requiresRows: true,
    activate() {
      active.add(name)
      return {
        dispose: () => {
          active.delete(name)
        },
      }
    },
  })
  editor.addPlugin(rows('early'))
  set('# Title')
  editor.addPlugin(rows('late'))
  expect(active.size).toBe(0)
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
    key: 'f',
  })
  host.querySelector('article')!.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
  plugin.configure({ mode: 'source' })
  expect(active).toEqual(new Set(['early', 'late']))
  plugin.configure({ mode: 'preview' })
  editor.configureDocument({ languageId: 'mdx' })
  expect(active.size).toBe(2)
  expect(editor.getState().editability).not.toBe('readonly')
})

it('does not recreate an approved image when a later streaming block changes', async () => {
  const url = URL.createObjectURL(
    new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/svg+xml' }),
  )
  const resolveImage = vi.fn(() => url)
  const { host, editor, set, text } = mount({ resolveImage, previewInput: 'open' })
  const first = '[![cat](cat.svg)](./post)\n\nfirst'
  try {
    set(first)
    await expect.poll(() => host.querySelector('article img')?.getAttribute('src')).toBe(url)
    const image = host.querySelector('article img')
    editor.syncText(first + ' update')
    await expect.poll(() => text('p:last-child')).toBe('first update')
    expect(host.querySelector('article img')).toBe(image)
    expect(resolveImage).toHaveBeenCalledTimes(1)
  } finally {
    URL.revokeObjectURL(url)
  }
})

it('bounds concurrent highlighting and drops pending work when Preview closes', async () => {
  let finish!: () => void
  const wait = new Promise<void>((resolve) => {
    finish = resolve
  })
  const requests: AbortSignal[] = []
  const { set, plugin } = mount({
    highlightCode: async (_value, _language, signal) => {
      requests.push(signal)
      await wait
      return []
    },
  })
  set('```ts\nconst a = 1\n```\n\n'.repeat(25))
  await expect.poll(() => requests.length).toBe(2)
  plugin.configure({ mode: 'source' })
  expect(requests.every((request) => request.aborted)).toBe(true)
  finish()
  await wait
  expect(requests).toHaveLength(2)
})

it('avoids rebuilding the article while the selection stays inside a deferred paragraph', async () => {
  const { host, editor, set, text } = mount()
  set('selected\n\nnext')
  await expect.poll(() => text('p')).toBe('selected')
  const selection = document.getSelection()!
  const node = host.querySelector('article p')!.firstChild!
  selection.setBaseAndExtent(node, 1, node, 5)
  editor.syncText('selected text\n\nupdated')
  await expect.poll(() => text('p:last-child')).toBe('updated')
  const build = vi.spyOn(document, 'createElement')
  try {
    selection.setBaseAndExtent(node, 1, node, 6)
    document.dispatchEvent(new Event('selectionchange'))
    expect(build).not.toHaveBeenCalled()
  } finally {
    build.mockRestore()
    selection.removeAllRanges()
  }
  await expect.poll(() => text('p')).toBe('selected text')
})

it('waits for new ranges if a selection clears during a shrinking edit', async () => {
  const { host, editor, set, text } = mount()
  set('selected\n\nsecond paragraph\n\nlast paragraph')
  await expect.poll(() => text('p')).toBe('selected')
  const selection = document.getSelection()!
  const node = host.querySelector('article p')!.firstChild!
  selection.setBaseAndExtent(node, 1, node, 5)
  editor.syncText('selected text\n\nupdated paragraph\n\nlast paragraph')
  await expect.poll(() => text('p:nth-child(2)')).toBe('updated paragraph')
  expect(text('p')).toBe('selected')
  const last = host.querySelector('article p:last-child')
  editor.syncText('x')
  selection.removeAllRanges()
  document.dispatchEvent(new Event('selectionchange'))
  expect(host.querySelector('article p:last-child')).toBe(last)
  await expect.poll(() => text('p:only-child')).toBe('x')
})

it('recovers the final stream presentation after a worker crash without another edit', async () => {
  const workers = vi.spyOn(globalThis, 'Worker')
  try {
    const { plugin, set, text, editor } = mount({ previewInput: 'open' })
    set('**unfinished')
    await expect.poll(() => text('strong')).toBe('unfinished')
    const worker = workers.mock.results[0]!.value as Worker
    worker.dispatchEvent(new ErrorEvent('error', { message: 'Controlled Markdown worker restart' }))
    plugin.configure({ mode: 'preview', previewInput: 'ended' })
    await expect.poll(() => text('p'), { timeout: 5000 }).toBe('**unfinished')
    expect(workers).toHaveBeenCalledTimes(2)
    expect(editor.getState().editability).toBe('readonly')
    editor.syncText('**restored**')
    await expect.poll(() => text('strong')).toBe('restored')
  } finally {
    workers.mockRestore()
  }
})

it('keeps heading, footnote and backlink targets distinct', async () => {
  const { host, set, text } = mount()
  set('# Note 1\n\n# Ref 1 1\n\nSee [^a]\n\n[^a]: first')
  await expect.poll(() => text('sup')).toBe('1')
  const ids = Array.from(host.querySelectorAll('article [id]'), (el) => el.id)
  expect(new Set(ids).size).toBe(ids.length)
  const note = host.querySelector<HTMLElement>('article ol li')!
  const reference = host.querySelector<HTMLAnchorElement>('article sup a')!
  const goToNote = vi.spyOn(note, 'scrollIntoView')
  const goBack = vi.spyOn(reference, 'scrollIntoView')
  reference.click()
  expect(goToNote).toHaveBeenCalledOnce()
  note.querySelector('a')!.click()
  expect(goBack).toHaveBeenCalledOnce()
})

it('decodes local fragments and ignores malformed escapes', async () => {
  const { host, set, text } = mount()
  set('# Café\n\n[encoded](#caf%C3%A9) [literal](#café) [bad](#caf%ZZ)')
  await expect.poll(() => text('h1')).toBe('Café')
  const heading = host.querySelector('article h1')!
  const scroll = vi.spyOn(heading, 'scrollIntoView')
  const links = host.querySelectorAll<HTMLAnchorElement>('article a')
  expect(links).toHaveLength(3)
  links[0]!.click()
  expect(scroll).toHaveBeenCalledOnce()
  links[1]!.click()
  links[2]!.click()
  expect(scroll).toHaveBeenCalledTimes(2)
})

it('keeps the existing code colors until a new theme finishes', async () => {
  const { host, plugin, set } = mount({
    highlightCode: async () => [{ start: 0, end: 3, style: { color: 'red' } }],
  })
  set('```js\nlet value\n```')
  const color = () => host.querySelector<HTMLElement>('article code span')?.style.color
  await expect.poll(color).toBe('red')
  let finish!: () => void
  const pending = new Promise<void>((done) => {
    finish = done
  })
  plugin.configure({
    mode: 'preview',
    highlightCode: async () => {
      await pending
      return [{ start: 0, end: 3, style: { color: 'green' } }]
    },
  })
  expect(color()).toBe('red')
  finish()
  await expect.poll(color).toBe('green')
  plugin.configure({ mode: 'preview' })
  expect(color()).toBeUndefined()
  expect(host.querySelector('article code')?.textContent).toBe('let value')
})

it('retries a failed read once and accepts new records for the same source', async () => {
  const workers = vi.spyOn(globalThis, 'Worker')
  try {
    const { editor, host, plugin, set, text } = mount({ previewInput: 'open' })
    set('**unfinished')
    await expect.poll(() => text('strong')).toBe('unfinished')
    const worker = workers.mock.results[0]!.value as Worker
    const send = worker.postMessage.bind(worker)
    const initial = editor.getSyntaxRecords()!.data
    const reads = new Map<Uint32Array, number>()
    vi.spyOn(worker, 'postMessage').mockImplementation((request) => {
      if (request.payload.type !== 'markdownPresentation') return send(request)
      const records = editor.getSyntaxRecords()!.data
      reads.set(records, (reads.get(records) ?? 0) + 1)
      const data = { id: request.id, ok: false, error: 'Presentation unavailable' }
      worker.dispatchEvent(new MessageEvent('message', { data }))
    })
    plugin.configure({ mode: 'preview', previewInput: 'ended' })
    await expect.poll(() => host.querySelector('.editor-markdown-fallback')).toBeTruthy()
    expect(reads.get(initial)).toBe(2)
    expect(Math.max(...reads.values())).toBe(2)
    expect(editor.getState().editability).toBe('readonly')
    editor.addPlugin(createHighlightingPlugin())
    await expect.poll(() => text('p'), { timeout: 5000 }).toBe('**unfinished')
    expect(host.querySelector('.editor-markdown-fallback')).toBeNull()
  } finally {
    vi.restoreAllMocks()
  }
})
