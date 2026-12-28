import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import {
  definePlugin,
  Editor,
  multiCursor,
  type EditorDiagnostic,
} from '@singapore-editor/singapore'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'

let host: HTMLElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:420px;height:180px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  host.remove()
})

test('insertText edits a fresh editor and replaces a selection in a single undo step', () => {
  editor = new Editor(host)
  expect(editor.insertText('abc')).toBe(true)
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('')
  expect(editor.redo()).toBe(true)
  editor.setSelection(1, 2)
  expect(editor.insertText('xy')).toBe(true)
  expect(editor.getText()).toBe('axyc')
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('abc')
  expect(editor.edit([])).toBe(false)
  expect(editor.edit({ from: 0, to: 1, text: 'A' })).toBe(true)
  expect(editor.getText()).toBe('Abc')
})

test('insertion at multiple selections produces one undo step', () => {
  editor = new Editor(host, { plugins: [multiCursor()] })
  editor.setText('abc abc')
  editor.setSelection(1, 2)
  expect(editor.dispatchCommand('addNextOccurrence')).toBe(true)
  expect(editor.getSelections()).toHaveLength(2)
  expect(editor.insertText('•')).toBe(true)
  expect(editor.getText()).toBe('a•c a•c')
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('abc abc')
  expect(editor.undo()).toBe(false)
})

test.each([true, false])(
  'the first requested range stays primary after normalization with reveal %s',
  (reveal) => {
    editor = new Editor(host, { defaultText: '0123456789', plugins: [multiCursor()] })
    editor.setSelections([{ anchor: 8 }, { anchor: 1 }, { anchor: 4 }], { reveal })
    expect(editor.getSelections().map(({ headOffset }) => headOffset)).toEqual([8, 1, 4])
    expect(editor.getState().cursor).toEqual({ row: 0, column: 8 })
    expect(editor.dispatchCommand('clearSecondarySelections')).toBe(true)
    expect(editor.getSelections()).toMatchObject([{ anchorOffset: 8, headOffset: 8 }])
  },
)

test('an application sets multiple carets or ranges and can undo their edits together', () => {
  editor = new Editor(host, { defaultText: 'red\ngreen\nblue' })
  editor.setSelections([{ anchor: 3, head: 0 }, { anchor: 10 }], { reveal: false })
  expect(editor.getSelections()).toMatchObject([
    { anchorOffset: 3, headOffset: 0 },
    { anchorOffset: 10, headOffset: 10 },
  ])
  expect(editor.insertText('!')).toBe(true)
  expect(editor.getText()).toBe('!\ngreen\n!blue')
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('red\ngreen\nblue')
  expect(editor.undo()).toBe(false)
})

test('the primary caret moves and survives typing, undo and secondary selection removal', () => {
  editor = new Editor(host, { defaultText: '0123456789', plugins: [multiCursor()] })
  editor.setSelections([{ anchor: 4 }, { anchor: 8 }, { anchor: 1 }])
  const heads = () => editor.getSelections().map(({ headOffset }) => headOffset)
  expect(heads()).toEqual([4, 1, 8])
  expect(editor.dispatchCommand('cursorRight')).toBe(true)
  expect(heads()).toEqual([5, 2, 9])
  expect(editor.insertText('!')).toBe(true)
  expect(heads()).toEqual([7, 3, 12])
  expect(editor.undo()).toBe(true)
  expect(heads()).toEqual([5, 2, 9])
  expect(editor.dispatchCommand('clearSecondarySelections')).toBe(true)
  expect(heads()).toEqual([5])
})

test('typing and undo keep the active caret visible across a distant secondary edit', async () => {
  editor = new Editor(host, { defaultText: 'abc\n'.repeat(200), plugins: [multiCursor()] })
  editor.focus()
  editor.setSelections([{ anchor: 600 }, { anchor: 0 }])
  expect(editor.getScrollPosition().top).toBeGreaterThan(1000)
  await userEvent.keyboard('x')
  expect(editor.getSelections().map(({ headOffset }) => headOffset)).toEqual([602, 1])
  expect(editor.getScrollPosition().top).toBeGreaterThan(1000)
  await userEvent.keyboard('{Backspace}')
  expect(editor.getScrollPosition().top).toBeGreaterThan(1000)
  expect(editor.undo()).toBe(true)
  expect(editor.getSelections()[0]?.headOffset).toBe(602)
  expect(editor.getScrollPosition().top).toBeGreaterThan(1000)
})

test.each(['editor.action.selectHighlights', 'editor.action.changeAll'] as const)(
  '%s uses the primary word even when another range sorts first',
  (command) => {
    editor = new Editor(host, { defaultText: 'one two two one', plugins: [multiCursor()] })
    editor.setSelections([
      { anchor: 4, head: 7 },
      { anchor: 0, head: 3 },
    ])
    expect(editor.dispatchCommand(command)).toBe(true)
    expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: 4, headOffset: 7 })
    editor.insertText('X')
    expect(editor.getText()).toBe('one X X one')
    expect(editor.undo()).toBe(true)
    expect(editor.getSelections()[0]?.anchorOffset).toBe(4)
  },
)

test('Change All keeps the selected occurrence when an earlier match overlaps it', () => {
  editor = new Editor(host, { defaultText: 'aaaaaa', plugins: [multiCursor()] })
  editor.setSelection(3, 1)
  expect(editor.dispatchCommand('editor.action.changeAll')).toBe(true)
  expect(editor.getSelections()).toMatchObject([
    { anchorOffset: 3, headOffset: 1 },
    { anchorOffset: 3, headOffset: 5 },
  ])
  editor.insertText('X')
  expect(editor.getText()).toBe('aXXa')
})

test('a controlled transformation keeps typing forward at each caret', async () => {
  editor = new Editor(host, {
    defaultText: 'XY',
    onTextChange: (text) => editor.syncText(text.toUpperCase()),
  })
  editor.focus()
  editor.setSelections([{ anchor: 0 }, { anchor: 2 }])
  await userEvent.keyboard('ab')
  expect(editor.getText()).toBe('ABXYAB')
  expect(editor.getSelections().map((selection) => selection.headOffset)).toEqual([2, 6])
})

test('smart selection follows the active caret through expansion and shrink', () => {
  editor = new Editor(host, { defaultText: 'abc def ghi', plugins: [multiCursor()] })
  editor.setSelections([{ anchor: 5 }, { anchor: 1 }, { anchor: 9 }])
  expect(editor.dispatchCommand('editor.action.smartSelect.expand')).toBe(true)
  expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: 4, headOffset: 7 })
  expect(editor.dispatchCommand('editor.action.smartSelect.shrink')).toBe(true)
  expect(editor.getSelections().map(({ headOffset }) => headOffset)).toEqual([5, 1, 9])
})

test('replaceText keeps the shared buffer and history while setText opens fresh text', () => {
  const buffer = createEditorTextBuffer('one')
  const peerHost = host.cloneNode() as HTMLElement
  host.after(peerHost)
  const peer = new Editor(peerHost)
  editor = new Editor(host)
  try {
    editor.attachSession(createEditorBufferSession(buffer))
    peer.attachSession(createEditorBufferSession(buffer))
    editor.syncText('two')
    expect(editor.undo()).toBe(false)
    expect(editor.replaceText('two')).toBe(false)
    expect(editor.replaceText('three')).toBe(true)
    expect(peer.getText()).toBe('three')
    expect(editor.undo()).toBe(true)
    expect(peer.getText()).toBe('two')
    expect(editor.undo()).toBe(false)
    editor.setText('four')
    expect(peer.getText()).toBe('two')
    expect(editor.getText()).toBe('four')
  } finally {
    peer.dispose()
    peerHost.remove()
  }
})

test('only an attempted programmatic write reports read-only and the report clears on recovery', async () => {
  const reports: EditorDiagnostic[] = []
  editor = new Editor(host, {
    defaultText: 'draft',
    readOnly: true,
    onDiagnostic: (report) => reports.push(report),
  })
  editor.focus()
  await userEvent.keyboard('x')
  expect(reports).toEqual([])
  expect(editor.edit({ from: 0, to: 1, text: 'private' })).toBe(false)
  expect(editor.insertText('private')).toBe(false)
  expect(editor.replaceText('private')).toBe(false)
  expect(editor.getText()).toBe('draft')
  expect(editor.getState().canUndo).toBe(false)
  expect(reports).toHaveLength(1)
  expect(reports[0]).toMatchObject({
    code: 'READ_ONLY_EDIT',
    operation: 'edit',
    reason: 'preference',
  })
  expect(JSON.stringify(reports)).not.toMatch(/private|draft/)
  expect(editor.inspect().diagnostics).toEqual(reports)
  editor.update({ readOnly: false })
  expect(editor.inspect().diagnostics).toEqual([])
  expect(editor.replaceText('saved')).toBe(true)
  const lock = definePlugin({
    name: 'test.lock',
    setup(scope) {
      scope.requireReadOnly()
    },
  })
  const hold = editor.add(lock())
  expect(editor.replaceText('private')).toBe(false)
  expect(reports[1]).toMatchObject({
    code: 'READ_ONLY_EDIT',
    operation: 'replaceText',
    reason: 'plugin',
  })
  expect(editor.getText()).toBe('saved')
  hold.dispose()
  expect(editor.inspect().diagnostics).toEqual([])
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('draft')
})
