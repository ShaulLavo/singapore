import { expect, expectTypeOf, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { Editor as DomEditor, type EditorPlugin as DomPlugin } from '@singapore-editor/dom'
import { Editor, basicSetup, definePlugin, type EditorPlugin } from '@singapore-editor/singapore'

test('both entry points expose one constructor and one plugin contract', () => {
  expect(Editor).toBe(DomEditor)
  expectTypeOf<EditorPlugin>().toEqualTypeOf<DomPlugin>()
  for (const name of [
    'setFontSize',
    'setTheme',
    'setWordWrap',
    'setHeight',
    'setScrollMode',
    'getFeature',
    'reconfigure',
    'setPlugins',
    'addPlugin',
    'removePlugin',
    'openFind',
    'openFindReplace',
    'closeFind',
    'findNext',
    'findPrevious',
    'replaceOne',
    'replaceAll',
    'selectAllMatches',
    'setInlineMap',
    'setInlineReplacementProvider',
  ])
    expect(Editor.prototype).not.toHaveProperty(name)
})

test('the root loads CSS and accepts a plugin alongside the preset', async () => {
  const edits: string[] = []
  const listen = definePlugin({
    name: 'test.edits',
    setup(scope) {
      scope.onDidTransaction(({ edits: batch }) => edits.push(batch[0]!.text))
    },
  })
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:360px;height:180px'
  document.body.append(host)
  const editor = new Editor(host, { plugins: basicSetup.concat(listen()) })
  try {
    editor.setText('ab\n  child')
    const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
    expect(getComputedStyle(scroller).whiteSpace).toBe('pre')
    expect(getComputedStyle(scroller).overflow).toBe('auto')
    const label = host.querySelector<HTMLElement>('.editor-virtualized-line-number')!
    expect(label.style.counterSet).toBe('editor-line 1')
    editor.setSelection(2)
    editor.focus()
    await userEvent.keyboard('c')
    expect(edits).toEqual(['c'])
    expect(editor.getText()).toBe('abc\n  child')
    expect(editor.fold(0)).toBe(true)
    expect(host.querySelector('[data-editor-virtual-row="1"]')).toBeNull()
    expect(editor.unfold(0)).toBe(true)
    expect(host.querySelector('[data-editor-virtual-row="1"]')?.textContent).toBe('  child')
  } finally {
    editor.dispose()
    host.remove()
  }
})

test('two views share edits and history while keeping separate selections', () => {
  const container = document.createElement('div')
  container.style.cssText = 'display:flex;width:640px;height:150px'
  document.body.append(container)
  const buffer = createEditorTextBuffer('abc')
  const left = new Editor(container)
  const right = new DomEditor(container, { plugins: basicSetup })
  try {
    left.attachSession(createEditorBufferSession(buffer))
    right.attachSession(createEditorBufferSession(buffer))
    right.setSelection(2)
    left.setSelection(0)
    left.insertText('x')
    expect(right.getText()).toBe('xabc')
    expect(right.getState().cursor.column).toBe(3)
    right.edit({ from: 2, to: 3, text: 'B' })
    expect(left.getText()).toBe('xaBc')
    expect(left.getState().cursor.column).toBe(1)
    expect(left.undo()).toBe(true)
    expect(right.getText()).toBe('xabc')
  } finally {
    left.dispose()
    right.dispose()
    container.remove()
  }
})
