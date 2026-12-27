import { expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { Editor as FullEditor } from '@singapore-editor/dom'
import { Editor, basicSetup, type EditorPlugin } from '../src/base'

test('the base subpath loads its CSS and accepts a plugin alongside the preset', async () => {
  const edits: string[] = []
  const listen: EditorPlugin = {
    activate(editor) {
      return {
        update({ kind }) {
          if (kind === 'edit') edits.push(editor.getTextSnapshot().readRange(0, 3))
        },
      }
    },
  }
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:360px;height:180px'
  document.body.append(host)
  const editor = new Editor(host, { plugins: basicSetup.concat(listen) })
  try {
    editor.setText('ab\n  child')
    expect(getComputedStyle(editor.content).whiteSpace).toBe('pre')
    expect(getComputedStyle(editor.scrollElement).overflow).toBe('auto')
    editor.setSelection(2)
    editor.focus()
    await userEvent.keyboard('c')
    expect(edits).toEqual(['abc'])
    expect(editor.dispatchCommand('fold')).toBe(true)
    expect(editor.visibleRows).toHaveLength(1)
  } finally {
    editor.dispose()
    host.remove()
  }
})

test('a base view shares edits and history with a full editor using separate selections', () => {
  const container = document.createElement('div')
  container.style.cssText = 'display:flex;width:640px;height:150px'
  document.body.append(container)
  const buffer = createEditorTextBuffer('abc')
  const base = new Editor(container, { session: createEditorBufferSession(buffer) })
  const full = new FullEditor(container)
  try {
    full.attachSession(createEditorBufferSession(buffer))
    full.setSelection(2)
    base.setSelection(0)
    base.insertText('x')
    expect(full.materializeFullText()).toBe('xabc')
    expect(full.getState().cursor.column).toBe(3)
    full.edit({ from: 2, to: 3, text: 'B' })
    expect(base.content.textContent).toBe('xaBc')
    expect(base.getState().cursor.column).toBe(1)
    expect(base.undo()).toBe(true)
    expect(full.materializeFullText()).toBe('xabc')
  } finally {
    base.dispose()
    full.dispose()
    container.remove()
  }
})
