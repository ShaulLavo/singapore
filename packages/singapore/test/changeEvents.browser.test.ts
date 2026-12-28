import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/singapore'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'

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

test('a state listener can follow the caret without sending loads or selections to autosave', async () => {
  const texts: string[] = []
  const states: number[] = []
  editor = new Editor(host, {
    defaultText: 'abc',
    onTextChange: (text) => texts.push(text),
    onStateChange: (state) => states.push(state.length),
  })
  expect(states).toEqual([])
  editor.setSelection(1, 2)
  expect(states.at(-1)).toBe(3)
  editor.setText('hello')
  expect(states.at(-1)).toBe(5)
  editor.syncText('world!')
  expect(states.at(-1)).toBe(6)
  editor.setSelection(0, 5)
  expect(texts).toEqual([])
  editor.focus()
  await userEvent.keyboard('x')
  expect(texts).toEqual(['x!'])
  editor.undo()
  editor.redo()
  editor.update({ readOnly: true })
  expect(editor.replaceText('lost')).toBe(false)
  editor.clear()
  expect(states.at(-1)).toBe(0)
  expect(texts).toEqual(['x!', 'world!', 'x!'])
})

test('a text listener receives one complete string for a batch and transactions preserve every edit', () => {
  const texts: string[] = []
  const edits: string[] = []
  editor = new Editor(host, { onTextChange: (text) => texts.push(text) })
  editor.onDidTransaction((change) => edits.push(change.edits[0]!.text))
  editor.runInOperation(() => {
    editor.insertText('a')
    editor.edit({ from: 1, to: 1, text: 'b' })
    editor.setSelection(0)
  })
  expect(edits).toEqual(['a', 'b'])
  expect(texts).toEqual(['ab'])
  editor.replaceText('ab')
  editor.edit([])
  expect(texts).toEqual(['ab'])
  editor.replaceText('different')
  expect(texts).toEqual(['ab', 'different'])
})

test.each(['same session', 'separate sessions'])(
  'only the writer emits local text with %s',
  (sharing) => {
    const left: string[] = []
    const right: string[] = []
    const lengths: number[] = []
    const buffer = createEditorTextBuffer('a')
    const peerHost = host.cloneNode() as HTMLElement
    host.after(peerHost)
    editor = new Editor(host, { onTextChange: (text) => left.push(text) })
    const peer = new Editor(peerHost, {
      onTextChange: (text) => right.push(text),
      onStateChange: (state) => lengths.push(state.length),
    })
    try {
      const session = createEditorBufferSession(buffer)
      editor.attachSession(session)
      peer.attachSession(sharing === 'same session' ? session : createEditorBufferSession(buffer))
      editor.edit({ from: 1, to: 1, text: 'b' })
      expect(lengths.at(-1)).toBe(2)
      expect(peer.undo()).toBe(true)
      editor.syncText('external')
      expect(editor.getText()).toBe('external')
      expect(lengths.at(-1)).toBe(8)
      expect(left).toEqual(['ab'])
      expect(right).toEqual(['a'])
      peer.replaceText('new')
      expect(editor.getText()).toBe('new')
      expect(left).toEqual(['ab'])
      expect(right).toEqual(['a', 'new'])
    } finally {
      peer.dispose()
      peerHost.remove()
    }
  },
)

test('a shared-session change remains local to the originating editor during nested publication', () => {
  const session = createEditorBufferSession(createEditorTextBuffer('a'))
  const peerHost = host.cloneNode() as HTMLElement
  host.after(peerHost)
  const left: string[] = []
  const right: string[] = []
  editor = new Editor(host, { onTextChange: (text) => left.push(text) })
  const other = new Editor(peerHost, { onTextChange: (text) => right.push(text) })
  try {
    editor.attachSession(session)
    other.attachSession(session)
    const transactions: string[] = []
    editor.onDidTransaction(({ edits }) => {
      transactions.push(edits[0]!.text)
      if (editor.getText() === 'b') other.replaceText('c')
    })
    editor.replaceText('b')
    // The peer change is last in the first editor's coalesced batch.
    expect(left).toEqual([])
    expect(transactions).toEqual(['b', 'c'])
    expect(right).toEqual(['c'])
    expect(editor.getText()).toBe('c')
  } finally {
    other.dispose()
    peerHost.remove()
  }
})

test('identical replacements leave history and autosave unchanged', () => {
  const texts: string[] = []
  editor = new Editor(host, {
    defaultText: 'draft\ntext',
    onTextChange: (text) => texts.push(text),
  })
  expect(editor.edit({ from: 0, to: 5, text: 'draft' })).toBe(false)
  expect(
    editor.edit([
      { from: 0, to: 5, text: 'draft' },
      { from: 7, to: 7, text: '' },
    ]),
  ).toBe(false)
  expect(
    editor.edit([
      { from: 6, to: 10, text: 'text' },
      { from: 0, to: 6, text: 'draft\r\n' },
    ]),
  ).toBe(false)
  expect(editor.undo()).toBe(false)
  expect(texts).toEqual([])
  expect(
    editor.edit([
      { from: 0, to: 5, text: 'draft' },
      { from: 6, to: 10, text: 'body' },
    ]),
  ).toBe(true)
  expect(texts).toEqual(['draft\nbody'])
})

test('an explicit external origin and a host sync stay out of the text listener', () => {
  const texts: string[] = []
  editor = new Editor(host, { defaultText: 'a', onTextChange: (text) => texts.push(text) })
  editor.edit({ from: 0, to: 1, text: 'b' }, { origin: 'remote' })
  editor.edit({ from: 0, to: 1, text: 'c' }, { origin: 'external' })
  editor.syncText('d')
  expect(editor.getText()).toBe('d')
  expect(texts).toEqual([])
  editor.edit({ from: 0, to: 1, text: 'e' }, { history: 'skip' })
  expect(texts).toEqual(['e'])
})

test('reentrant text edits deliver each committed revision in order', () => {
  const texts: string[] = []
  editor = new Editor(host, {
    onTextChange(text) {
      texts.push(text)
      if (text === 'one') editor.replaceText('two')
    },
  })
  editor.insertText('one')
  expect(texts).toEqual(['one', 'two'])
  expect(editor.getText()).toBe('two')
})
