import { afterEach, expect, test } from 'vitest'
import { commands, server } from 'vitest/browser'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { FixedRowEditor, basicSetup } from '../bench/fixedRows'

let host: HTMLDivElement
let editor: FixedRowEditor

function open(text: string) {
  host = document.createElement('div')
  host.style.cssText = 'width:460px;height:160px;display:flex'
  document.body.append(host)
  editor = new FixedRowEditor(host, { plugins: basicSetup })
  editor.setText(text)
  editor.focus()
}

afterEach(() => {
  editor?.dispose()
  host?.remove()
})

test('a browser IME commits once at a scrolled selection, and undo restores the selection', async () => {
  const prefix = 'header\n'.repeat(5000)
  open(prefix + 'before text')
  editor.setSelection(prefix.length + 7, prefix.length + 11)
  await commands.proofImeComposition('に')
  await commands.proofImeComposition('にほ')
  await commands.proofInsertText('日本')
  expect(editor.getTextSnapshot().materializeFullText()).toBe(prefix + 'before 日本')
  expect(editor.getState().cursor).toEqual({ row: 5000, column: 9 })
  expect(editor.undo()).toBe(true)
  expect(editor.getTextSnapshot().materializeFullText()).toBe(prefix + 'before text')
  expect(editor.getSelections()[0]).toMatchObject({
    startOffset: prefix.length + 7,
    endOffset: prefix.length + 11,
  })
})

test('composition cancellation keeps the original text without adding an undo step', async () => {
  open('abc')
  editor.setSelection(1)
  await commands.proofImeComposition('あ')
  await commands.proofImeComposition('')
  expect(editor.getTextSnapshot().materializeFullText()).toBe('abc')
  expect(editor.getState().canUndo).toBe(false)
  await commands.proofType('!')
  expect(editor.getTextSnapshot().materializeFullText()).toBe('a!bc')
})

test('composition keeps the insertion point inside repeated text', async () => {
  open('いいいいい')
  editor.setSelection(1)
  await commands.proofImeComposition('い')
  await commands.proofInsertText('い')
  expect(editor.getTextSnapshot().materializeFullText()).toBe('いいいいいい')
  expect(editor.getState().cursor.column).toBe(2)
})

test('a blocked native update cannot write through a document replacement', async () => {
  open('abc')
  editor.setSelection(1)
  await commands.proofImeComposition('す')
  editor.setText('new document')
  await commands.proofImeComposition('')
  expect(editor.getTextSnapshot().materializeFullText()).toBe('new document')
  expect(editor.content.textContent).toBe('new document')
})

test('a browser IME can finish a replacement after a peer edits an earlier line', async () => {
  const buffer = createEditorTextBuffer('header\na word')
  const peer = createEditorBufferSession(buffer)
  open('')
  editor.attachSession(createEditorBufferSession(buffer))
  editor.setSelection(9, 13)
  await commands.proofImeComposition('に')
  peer.setSelection(0)
  peer.applyText('new\n')
  await commands.proofImeComposition('にほ')
  await commands.proofInsertText('日本')
  expect(editor.getTextSnapshot().materializeFullText()).toBe('new\nheader\na 日本')
  expect(editor.getState().cursor).toEqual({ row: 2, column: 4 })
  expect(editor.undo()).toBe(true)
  expect(editor.getTextSnapshot().materializeFullText()).toBe('new\nheader\na word')
})

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofTouchHold(x: number, y: number): Promise<void>
  }
}

// Linux headless Chromium delivers the touch events without selecting a word.
// The text-range path after a touch is also exercised in every editing engine.
test.runIf(server.platform === 'darwin')(
  'a Chromium touch hold on a folded heading selects the word alone',
  async () => {
    open('heading\n  secret')
    editor.setSelection(0)
    expect(editor.dispatchCommand('fold')).toBe(true)
    editor.setSelection(0)
    const rect = editor.range(2, 3)!.getBoundingClientRect()
    await commands.proofTouchHold(rect.left + 2, rect.top + rect.height / 2)
    await expect.poll(() => document.getSelection()?.toString(), { timeout: 2500 }).toBe('heading')
    expect(editor.getSelections()[0]).toMatchObject({ startOffset: 0, endOffset: 7 })
    await commands.proofKeyPress('Backspace')
    expect(editor.getTextSnapshot().materializeFullText()).toBe('\n  secret')
  },
)
