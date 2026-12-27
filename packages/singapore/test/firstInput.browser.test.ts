import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/singapore'
import { composer } from '@singapore-editor/singapore/composer'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:480px;height:200px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  host.remove()
})

test('a bare editor accepts and undoes the first keystroke without a load', async () => {
  editor = new Editor(host)
  const edits: string[] = []
  editor.onDidTransaction(({ edits: batch }) => edits.push(batch[0]!.text))
  editor.focus()
  expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 0 }])
  expect(editor.getPresentationState()).toBe('empty')
  await expect
    .poll(() => host.querySelector('.editor-virtualized-caret:not([hidden])'))
    .toBeTruthy()
  await userEvent.keyboard('a')
  expect(editor.materializeFullText()).toBe('a')
  expect(edits).toEqual(['a'])
  expect(editor.getPresentationState()).toBe('live')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
  expect(editor.getPresentationState()).toBe('live')
  expect(editor.dispatchCommand('redo')).toBe(true)
  expect(editor.materializeFullText()).toBe('a')
})

test('a composer accepts a multiline draft and submits it once without a load', async () => {
  const drafts: string[] = []
  editor = new Editor(host, {
    kit: composer({
      placeholder: 'Write a reply',
      onSubmit: (_, context) => drafts.push(context.editor.materializeFullText()),
    }),
  })
  editor.focus()
  const placeholder = host.querySelector<HTMLElement>('.editor-composer-placeholder')!
  expect(placeholder.hidden).toBe(false)
  await userEvent.keyboard('a{Shift>}{Enter}{/Shift}b{Enter}')
  expect(drafts).toEqual(['a\nb'])
  expect(editor.materializeFullText()).toBe('a\nb')
  expect(placeholder.hidden).toBe(true)
})

test.each(['defaultText', 'setText'])(
  'explicit empty %s starts live and editable',
  async (load) => {
    editor = load === 'defaultText' ? new Editor(host, { defaultText: '' }) : new Editor(host)
    if (load === 'setText') editor.setText('')
    expect(editor.getPresentationState()).toBe('live')
    editor.focus()
    await userEvent.keyboard('a')
    expect(editor.materializeFullText()).toBe('a')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('')
  },
)

const emptyEditors = ['editor', 'composer'] as const

function focusEmpty(kind: (typeof emptyEditors)[number]): HTMLElement {
  editor = kind === 'composer' ? new Editor(host, { kit: composer() }) : new Editor(host)
  editor.focus()
  return editor.getInputElement()
}

function paste(input: HTMLElement): void {
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', 'first paste')
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  input.dispatchEvent(event)
}

test.each(emptyEditors)('a fresh %s can paste and undo', (kind) => {
  paste(focusEmpty(kind))
  expect(editor.materializeFullText()).toBe('first paste')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
})

test.each(emptyEditors)('a fresh %s commits only the final IME candidate', (kind) => {
  const input = focusEmpty(kind)
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'に' }))
  expect(editor.getPresentationState()).toBe('empty')
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
  expect(editor.materializeFullText()).toBe('日本')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
})

test('clear discards a pending IME candidate from the previous draft', async () => {
  const input = focusEmpty('composer')
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'に' }))
  editor.clear()
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
  expect(editor.getPresentationState()).toBe('empty')
  await userEvent.keyboard('a')
  expect(editor.materializeFullText()).toBe('a')
})

test.each(['clear', 'replace'])('a late IME commit cannot cross %s', (action) => {
  const input = focusEmpty('editor')
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'に' }))
  if (action === 'clear') editor.clear()
  else editor.setText('replacement')
  const commit = new InputEvent('beforeinput', {
    inputType: 'insertFromComposition',
    data: '日本',
    bubbles: true,
    cancelable: true,
  })
  input.dispatchEvent(commit)
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
  const expected = action === 'clear' ? '' : 'replacement'
  expect(editor.materializeFullText()).toBe(expected)
  expect(editor.getState().canUndo).toBe(false)
  if (commit.inputType === 'insertFromComposition') expect(commit.defaultPrevented).toBe(true)
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '語' }))
  expect(editor.materializeFullText()).toBe(expected + '語')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe(expected)
})

test('first paint can replace the document without republishing the obsolete edit', async () => {
  const lengths: number[] = []
  const edits: string[] = []
  let replace = true
  editor = new Editor(host, {
    onInitialPaint(event) {
      if (!replace || event.phase !== 'text') return
      replace = false
      editor.setText('replacement')
    },
    onChange: (state) => lengths.push(state.length),
  })
  editor.onDidTransaction((event) => edits.push(event.edits[0]!.text))
  editor.focus()
  await userEvent.keyboard('x')
  expect(editor.materializeFullText()).toBe('replacement')
  expect(edits).toEqual(['x', 'replacement'])
  expect(lengths).toContain(11)
  expect(lengths.slice(lengths.indexOf(11))).not.toContain(1)
})

test.each(['fresh', 'clear'])(
  'Tab cannot accept an unpainted suggestion on %s input',
  async (state) => {
    focusEmpty('editor')
    if (state === 'clear') editor.clear()
    const suggestion = { from: 0, to: 0, text: 'invisible' }
    expect(editor.setInlineSuggestion(suggestion)).toBe(false)
    expect(editor.getKeymapContext().inlineSuggestionVisible).toBe(false)
    expect(editor.getPresentationState()).toBe('empty')
    await userEvent.keyboard('{Tab}')
    expect(editor.materializeFullText()).not.toContain('invisible')
    editor.setText('')
    expect(editor.setInlineSuggestion(suggestion)).toBe(true)
    expect(editor.getKeymapContext().inlineSuggestionVisible).toBe(true)
  },
)

test.each(emptyEditors)('a fresh %s can start with a newline', async (kind) => {
  focusEmpty(kind)
  await userEvent.keyboard('{Enter}')
  expect(editor.materializeFullText()).toBe('\n')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
})

test('read-only input stays pristine across clear until editing is enabled', async () => {
  editor = new Editor(host, { editability: 'readonly' })
  editor.focus()
  await userEvent.keyboard('a{Enter}')
  paste(editor.getInputElement())
  expect(editor.getPresentationState()).toBe('empty')
  editor.clear()
  await userEvent.keyboard('b')
  expect(editor.materializeFullText()).toBe('')
  expect(editor.getKeymapContext().writable).toBe(false)
  editor.setEditability('editable')
  await userEvent.keyboard('c')
  expect(editor.materializeFullText()).toBe('c')
})

test('detach freezes a borrowed snapshot and clear starts a new editable draft', async () => {
  const buffer = createEditorTextBuffer('ab')
  const session = createEditorBufferSession(buffer)
  session.setSelection(1)
  session.applyText('!')
  editor = new Editor(host)
  editor.focus()
  editor.attachSession(session)
  expect(editor.getSelections()[0]?.headOffset).toBe(2)
  expect(editor.getState().canUndo).toBe(true)
  editor.detachSession()
  session.undo()
  expect(buffer.materializeFullText()).toBe('ab')
  expect(editor.getKeymapContext().writable).toBe(false)
  editor.setEditability('readonly')
  editor.setEditability('editable')
  await userEvent.keyboard('x{Enter}')
  paste(editor.getInputElement())
  editor.edit({ from: 0, to: 0, text: 'x' })
  expect(editor.materializeFullText()).toBe('a!b')
  expect(editor.dispatchCommand('undo')).toBe(false)

  editor.attachSession(session)
  expect(editor.materializeFullText()).toBe('ab')
  editor.clear()
  expect(editor.getPresentationState()).toBe('empty')
  expect(editor.materializeFullText()).toBe('')
  await userEvent.keyboard('c')
  expect(editor.materializeFullText()).toBe('c')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
  session.redo()
  expect(buffer.materializeFullText()).toBe('a!b')
  expect(editor.materializeFullText()).toBe('')
})

test('a render-only snapshot stays inert until an explicit load', async () => {
  editor = new Editor(host)
  editor.focus()
  editor.setContent('preview')
  await userEvent.keyboard('x')
  expect(editor.materializeFullText()).toBe('preview')
  editor.setText('')
  await userEvent.keyboard('y')
  expect(editor.materializeFullText()).toBe('y')
})
