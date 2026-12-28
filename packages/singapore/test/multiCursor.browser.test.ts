import { find } from '@singapore-editor/find'
import { basicSetup, Editor, multiCursor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
import { afterEach, beforeEach, expect, test } from 'vitest'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:360px;height:180px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  host.remove()
})

test('interactive multiple cursors attach and detach without replacing the document', () => {
  editor = new Editor(host, { wordWrap: true })
  editor.setText('one\ntwo')
  editor.setSelection(1)
  const buffer = editor.getBufferSession()
  const below = () => editor.dispatchCommand('editor.action.insertCursorBelow')
  expect(below()).toBe(false)
  expect(editor.dispatchCommand('cursorColumnSelectDown')).toBe(false)
  const first = editor.add(multiCursor())
  const second = editor.add([multiCursor()])
  first.dispose()
  expect(below()).toBe(true)
  expect(editor.getSelections()).toHaveLength(2)
  expect(editor.insertText('!')).toBe(true)
  expect(editor.getText()).toBe('o!ne\nt!wo')
  second.dispose()
  expect(editor.getBufferSession()).toBe(buffer)
  expect(editor.isWordWrapEnabled()).toBe(true)
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('one\ntwo')
  editor.setSelection(0)
  expect(below()).toBe(false)
  editor.update({ plugins: [multiCursor()] })
  expect(editor.dispatchCommand('cursorColumnSelectDown')).toBe(true)
  expect(editor.getSelections()).toHaveLength(2)
})

test('column selection reads the current tab width', () => {
  editor = new Editor(host, {
    defaultText: '\tx\nabcdef',
    detectIndentation: false,
    tabSize: 4,
    plugins: [multiCursor()],
  })
  for (const tabSize of [2, 4, 3]) {
    editor.update({ tabSize })
    editor.setSelection(1)
    expect(editor.dispatchCommand('cursorColumnSelectDown')).toBe(true)
    expect(editor.getSelections().map((s) => s.headOffset)).toEqual([3 + tabSize, 1])
    expect(editor.dispatchCommand('clearSecondarySelections')).toBe(true)
    expect(editor.getSelections().map((s) => s.headOffset)).toEqual([3 + tabSize])
  }
})

test('column selection uses displayed tabs even with a different detected indent', () => {
  editor = new Editor(host, { plugins: [multiCursor()], tabSize: 4 })
  editor.setText('\tx\nabcdef\n  first\n    second\nend')
  editor.setSelection(1)
  expect(editor.dispatchCommand('cursorColumnSelectDown')).toBe(true)
  expect(editor.getSelections().map((selection) => selection.headOffset)).toEqual([7, 1])
  editor.insertText('!')
  expect(editor.getText()).toBe('\t!x\nabcd!ef\n  first\n    second\nend')
})

test('a basic setup is an ordinary plugin array reused by the code preset', () => {
  editor = new Editor(host, { plugins: basicSetup })
  editor.setText('word\n  word\nend')
  editor.setSelection(0, 4)
  expect(editor.dispatchCommand('addNextOccurrence')).toBe(true)
  expect(editor.getSelections()).toHaveLength(2)
  const gutter = host.querySelector('.editor-virtualized-line-number')
  expect(gutter).toBeTruthy()
  expect(editor.get(find)).toBeNull()
  editor.update(codeEditor())
  expect(host.querySelector('.editor-virtualized-line-number')).toBe(gutter)
  expect(editor.get(find)?.open()).toBe(true)
  editor.get(find)?.close()
  editor.update({ plugins: [] })
  expect(editor.dispatchCommand('addNextOccurrence')).toBe(false)
  expect(host.querySelector('.editor-virtualized-line-number')).toBeNull()
})
