import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/dom'
import { find } from '@singapore-editor/find'
import { expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { markdown, markdownEditor } from '../src/markdown'

function container() {
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:180px'
  document.body.append(host)
  return host
}

test('a requested preview stays read-only before loading and during an ownership conflict', () => {
  const host = container()
  const editor = new Editor(host, markdownEditor({ mode: 'preview' }))
  try {
    expect(editor.inspect('readOnly').effective).toBe(true)
    editor.setText('# Original')
    const conflict = editor.add(markdown({ mode: 'source' }))
    expect(editor.inspect().diagnostics.map((issue) => issue.code)).toContain('PLUGIN_CONFLICT')
    expect(editor.insertText('x')).toBe(false)
    expect(editor.getText()).toBe('# Original')
    editor.update({ plugins: [] })
    expect(editor.inspect('readOnly').effective).toBe(false)
    expect(editor.insertText('y')).toBe(true)
    conflict.dispose()
  } finally {
    editor.dispose()
    host.remove()
  }
})

test('uses plain setText and releases the hold, focus and Find on mode switches', async () => {
  const host = container()
  const preview = markdownEditor({ mode: 'preview' })
  const editor = new Editor(host, preview)
  const tools = editor.add(find())
  try {
    editor.setText('# Plain text')
    await expect.poll(() => host.querySelector('article h1')?.textContent).toBe('Plain text')
    editor.focus()
    expect(document.activeElement?.classList.contains('editor-markdown-preview')).toBe(true)
    expect(editor.get(find)).toBeNull()
    await userEvent.keyboard('xyz')
    expect(editor.materializeFullText()).toBe('# Plain text')
    editor.update(markdownEditor())
    expect(host.querySelector('article')).toBeNull()
    expect(editor.get(find)?.open()).toBe(true)
    editor.get(find)?.close()
    tools.dispose()
    expect(editor.get(find)).toBeNull()
    editor.edit({ from: 0, to: 2, text: '' })
    expect(editor.materializeFullText()).toBe('Plain text')
  } finally {
    editor.dispose()
    host.remove()
  }
})

test('sibling edits reach Preview without moving the source selection or adding history', async () => {
  const left = container(),
    right = container()
  const buffer = createEditorTextBuffer('# Left')
  const source = new Editor(left, markdownEditor({ mode: 'source' }))
  const preview = new Editor(right, markdownEditor({ mode: 'preview' }))
  try {
    source.attachSession(createEditorBufferSession(buffer), { languageId: 'markdown' })
    preview.attachSession(createEditorBufferSession(buffer), { languageId: 'markdown' })
    const heading = () => right.querySelector('article h1')?.textContent
    await expect.poll(heading).toBe('Left')
    source.focus()
    source.edit({ from: 2, to: 6, text: 'Changed' })
    source.setSelection(3, 5)
    const selections = source.getSelections()
    await expect.poll(heading).toBe('Changed')
    expect(source.getSelections()).toEqual(selections)
    expect(document.activeElement).toBe(source.getInputElement())
    expect(preview.dispatchCommand('undo')).toBe(false)
    expect(source.dispatchCommand('undo')).toBe(true)
    await expect.poll(heading).toBe('Left')
    expect(source.getState().canUndo).toBe(false)
  } finally {
    preview.dispose()
    source.dispose()
    right.remove()
    left.remove()
  }
})
