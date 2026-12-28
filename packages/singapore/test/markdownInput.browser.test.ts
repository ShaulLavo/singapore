import { Editor, lineNumbers } from '@singapore-editor/singapore'
import { MarkdownMode, markdown, markdownEditor } from '@singapore-editor/singapore/markdown'
import { expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'

function copy(editor: Editor) {
  const clipboardData = new DataTransfer()
  const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData })
  editor.getInputElement().dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  return event.clipboardData?.getData('text/plain')
}

test('one view keeps its Markdown selection and undo through composition, reflow and remount', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:320px;height:260px'
  document.body.append(host)
  const mixed =
    'alpha 😀 **bold** left שלום עברית middle words across the line and [docs](https://example.org) bridge'
  const source =
    'intro\n\n' + mixed + ' more words مثال עברית'.repeat(5) + '\n\n' + 'spacer\n'.repeat(500)
  const boundary = source.indexOf('bold')
  const start = source.indexOf('alpha')
  const end = source.indexOf('bridge') + 3
  const changes: string[] = []
  const issues: string[] = []
  const notes = markdownEditor({ mode: 'reveal' })
  const editor = new Editor(host, {
    ...notes,
    plugins: [notes.plugins, lineNumbers()],
    inputRoute: 'textarea',
    onTextChange: (text) => changes.push(text),
    onDiagnostic: (issue) => issues.push(issue.code),
  })
  try {
    editor.setText(source)
    editor.setSelection(0)
    editor.focus()
    const input = editor.getInputElement()
    const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
    const link = () => host.querySelector('a')?.textContent
    await expect.poll(link).toBe('docs')
    expect(host.querySelector('.editor-markdown-strong')?.textContent).toBe('bold')
    expect(editor.isWordWrapEnabled()).toBe(true)
    editor.setSelection(boundary, boundary, { affinity: 'before' })
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'に' }))
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
    expect(changes).toEqual([source.slice(0, boundary) + '日本' + source.slice(boundary)])
    expect(editor.undo()).toBe(true)
    expect(editor.undo()).toBe(false)
    expect(editor.getText()).toBe(source)
    expect(changes.at(-1)).toBe(source)
    editor.setSelection(end, start, { affinity: 'after' })
    const selected = editor.getSelections()
    expect(selected).toMatchObject([{ anchorOffset: end, headOffset: start, affinity: 'after' }])
    expect(copy(editor)).toBe(source.slice(start, end))
    const height = scroller.scrollHeight
    host.style.width = '192px'
    await expect.poll(() => scroller.scrollHeight).toBeGreaterThan(height)
    editor.setScrollPosition({ top: scroller.scrollHeight })
    await expect.poll(() => host.querySelector('[data-editor-virtual-row="2"]')).toBeNull()
    editor.setScrollPosition({ top: 0 })
    await expect.poll(() => host.querySelector('[data-editor-virtual-row="2"]')).toBeTruthy()
    expect(editor.getSelections()).toEqual(selected)
    expect(copy(editor)).toBe(source.slice(start, end))
    expect(issues).toEqual([])
    editor.update({ plugins: [], languageId: null })
    expect(editor.getInputElement()).toBe(input)
    expect(editor.getSelections()).toEqual(selected)
    expect(editor.getState().canRedo).toBe(true)
    expect(changes).toHaveLength(2)
  } finally {
    editor.dispose()
    host.remove()
  }
})

test('visual mode edits formatted text with the keyboard and restores authoring after preview', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:320px;height:240px'
  document.body.append(host)
  const editor = new Editor(host, markdownEditor({ mode: 'visual' }))
  const row = () => host.querySelector('[data-editor-virtual-row="0"]')?.textContent
  const mac = /mac/i.test(`${navigator.platform} ${navigator.userAgent}`)
  const bold = mac ? '{Meta>}b{/Meta}' : '{Control>}b{/Control}'
  try {
    editor.setText('word')
    editor.setSelection(0, 4)
    editor.focus()
    await userEvent.keyboard(bold)
    await expect.poll(() => editor.getText()).toBe('**word**')
    await expect.poll(() => host.querySelector('.editor-markdown-strong')?.textContent).toBe('word')
    expect(row()).toBe('word')
    const selections = editor.getSelections()

    editor.update(markdownEditor({ mode: 'preview', authoring: true }))
    await expect.poll(() => host.querySelector('article strong')?.textContent).toBe('word')
    expect(editor.insertText('x')).toBe(false)
    expect(editor.dispatchCommand('markdown.bold')).toBe(false)
    expect(editor.getText()).toBe('**word**')

    editor.update(markdownEditor({ mode: MarkdownMode.visual }))
    await expect.poll(row).toBe('word')
    expect(editor.getSelections()).toEqual(selections)
    editor.focus()
    await userEvent.keyboard(bold)
    await expect.poll(() => editor.getText()).toBe('word')
    expect(editor.undo()).toBe(true)
    expect(editor.getText()).toBe('**word**')
    expect(editor.undo()).toBe(true)
    expect(editor.getText()).toBe('word')
  } finally {
    editor.dispose()
    host.remove()
  }
})

test('a standalone Markdown plugin selects its language before the parser loads', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:320px;height:240px'
  document.body.append(host)
  const issues: string[] = []
  const editor = new Editor(host, {
    plugins: [markdown({ mode: 'source' })],
    onDiagnostic: (issue) => issues.push(issue.code),
  })
  try {
    editor.setText('**strong**\n\nlast')
    expect(editor.getState().languageId).toBe('markdown')
    editor.update({ plugins: [markdown({ mode: 'reveal' })] })
    await expect
      .poll(() => host.querySelector('.editor-markdown-strong')?.textContent)
      .toBe('strong')
    expect(issues).toEqual([])
    editor.update({ plugins: [] })
    expect(editor.getState().languageId).toBeNull()
    expect(editor.inspect().diagnostics).toEqual([])
  } finally {
    editor.dispose()
    host.remove()
  }
})

test('declaring a language clears its diagnostic before a lazy provider has been needed', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:320px;height:240px'
  document.body.append(host)
  const reports: string[] = []
  const editor = new Editor(host, {
    languageId: 'markdown',
    defaultText: 'a source paragraph',
    onDiagnostic: (report) => reports.push(report.code),
  })
  const active = () => editor.inspect().diagnostics.map((issue) => issue.code)
  try {
    await expect.poll(active).toEqual(['MISSING_LANGUAGE_PROVIDER'])
    const tools = editor.add(markdown({ mode: 'source', authoring: false }))
    await expect.poll(active).toEqual([])
    tools.dispose()
    await expect.poll(active).toEqual(['MISSING_LANGUAGE_PROVIDER'])
    editor.setLanguage('plaintext')
    await expect.poll(active).toEqual([])
    expect(reports).toEqual(['MISSING_LANGUAGE_PROVIDER', 'MISSING_LANGUAGE_PROVIDER'])
  } finally {
    editor.dispose()
    host.remove()
  }
})
