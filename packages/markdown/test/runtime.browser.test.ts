import { Editor } from '@singapore-editor/dom'
import {
  createMarkdownPlugin,
  reconfigureMarkdownPlugin,
  type MarkdownPluginOptions,
} from '@singapore-editor/markdown'
import { afterEach, expect, it, vi } from 'vitest'

const parseWait = { timeout: 20_000 }

function mount(options: MarkdownPluginOptions) {
  const plugin = createMarkdownPlugin(options)
  const host = document.createElement('div')
  host.style.cssText = 'width: 600px; height: 240px'
  document.body.append(host)
  const editor = new Editor(host, { plugins: [plugin] })
  const configure = (next: MarkdownPluginOptions) =>
    expect(reconfigureMarkdownPlugin(plugin, next)).toBe(true)
  const heading = () => host.querySelector<HTMLElement>('.editor-virtualized-row')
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
  const tail = '\n\nRead [docs](https://example.com)\n' + 'more text\n'.repeat(40)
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
    await expect.poll(() => editor.getSyntaxRecords()?.languageId, parseWait).toBe('markdown')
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

    configure({ mode: 'visual', openLink: activeLinkHandler })
    await expect.poll(() => heading()?.textContent).toBe('Title!')
    expect(editor.materializeFullText()).toBe(edited)
    expect(editor.getSelections()).toEqual(selections)
    expect(editor.getScrollPosition()).toEqual(scroll)
    expect(workers).toHaveBeenCalledTimes(1)
    host.querySelector('a')?.click()
    expect(activeLinkHandler).toHaveBeenCalledWith('https://example.com')
    expect(oldLinkHandler).not.toHaveBeenCalled()

    configure({ mode: 'source' })
    expect(heading()?.textContent).toBe('# Title!')
    expect(host.querySelector('[role="heading"]')).toBeNull()
    expect(editor.materializeFullText()).toBe(edited)
    expect(editor.getSelections()).toEqual(selections)
    expect(editor.getScrollPosition()).toEqual(scroll)
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe(source)
    expect(editor.dispatchCommand('redo')).toBe(true)
    expect(editor.materializeFullText()).toBe(edited)
  } finally {
    view.dispose()
  }
})

it('enables authoring independently and parses the first structural command in source', async () => {
  const workers = vi.spyOn(globalThis, 'Worker')
  const view = mount({ mode: 'source', authoring: true })
  const { editor, configure, heading } = view
  try {
    editor.setText('hello', { languageId: 'markdown' })
    editor.setSelection(0, 5)
    expect(workers).not.toHaveBeenCalled()
    expect(editor.dispatchCommand('markdown.bold')).toBe(true)
    expect(editor.materializeFullText()).toBe('hello')
    await expect.poll(() => heading()?.textContent, parseWait).toBe('**hello**')
    expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: 2, headOffset: 7 })

    configure({ mode: 'visual', authoring: false })
    await expect.poll(() => heading()?.textContent, parseWait).toBe('hello')
    expect(editor.dispatchCommand('markdown.bold')).toBe(false)
    expect(editor.materializeFullText()).toBe('**hello**')

    configure({ mode: 'visual', authoring: true })
    expect(editor.dispatchCommand('markdown.bold')).toBe(true)
    await expect.poll(() => editor.materializeFullText(), parseWait).toBe('hello')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('**hello**')
  } finally {
    view.dispose()
  }
})

it('leaves the latest source visible when projection or authoring is turned off during loading', async () => {
  const workers = vi.spyOn(globalThis, 'Worker')
  const view = mount({ mode: 'visual', authoring: true })
  const { editor, configure, heading } = view
  try {
    editor.setText('original', { languageId: 'markdown' })
    editor.setSelection(0, 8)
    expect(editor.dispatchCommand('markdown.bold')).toBe(true)
    configure({ mode: 'source' })
    editor.setText('# Current', { languageId: 'markdown' })
    await expect.poll(() => heading()?.textContent).toBe('# Current')
    configure({ mode: 'visual' })
    editor.setSelection(0)
    await expect.poll(() => heading()?.textContent, parseWait).toBe('Current')
    expect(editor.materializeFullText()).toBe('# Current')
    expect(workers).toHaveBeenCalledTimes(1)
  } finally {
    view.dispose()
  }
})
