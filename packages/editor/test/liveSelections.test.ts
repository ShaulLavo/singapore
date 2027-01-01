import { afterEach, describe, expect, it } from 'vitest'
import { createPieceTableSnapshot } from '@singapore-editor/core'
import { Editor } from '../src/editor'

const editors: Editor[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
})

function mount(defaultText: string): Editor {
  const container = document.createElement('div')
  document.body.append(container)
  const editor = new Editor(container, { defaultText })
  editors.push(editor)
  return editor
}

const bufferOf = (editor: Editor) => editor.getBufferSession()!.buffer

/** Deletes one piece of text after the other, as separate steps of history. */
function deleteEach(editor: Editor, texts: readonly string[]): void {
  for (const text of texts) {
    const from = editor.materializeFullText().indexOf(text)
    editor.edit({ from, to: from + text.length, text: '' })
  }
}

function select(editor: Editor, text: string): void {
  const from = editor.materializeFullText().indexOf(text)
  editor.setSelection(from, from + text.length)
}

describe('a selection through a history move that nobody claims', () => {
  const lines = Array.from({ length: 1000 }, (_, index) => `step(${index})\n`).join('')
  const file = `const a = read()\n  log(a)\n  ${lines}log("bye")\n}\n`

  it('replaces only its own line after a checkout over two separate deletions', () => {
    const editor = mount(file)
    const buffer = bufferOf(editor)
    const old = buffer.getHistoryGraph().currentId
    deleteEach(editor, ['log(a)\n  ', 'log("bye")\n'])
    const latest = buffer.getHistoryGraph().currentId
    buffer.checkoutHistoryState(old)
    select(editor, 'const a = read()\n  ')

    buffer.checkoutHistoryState(latest)
    editor.insertText('!')

    expect(editor.materializeFullText()).toBe(`!${lines}}\n`)
  })

  it('replaces only its own line after a redo that also brings back an unrecorded edit', () => {
    const editor = mount(file)
    const buffer = bufferOf(editor)
    deleteEach(editor, ['log(a)\n  '])
    const bye = editor.materializeFullText().indexOf('log("bye")\n')
    editor.edit({ from: bye, to: bye + 11, text: '' }, { history: 'skip' })
    buffer.undo()
    select(editor, 'const a = read()\n  ')

    buffer.redo()
    editor.insertText('!')

    expect(editor.materializeFullText()).toBe(`!${lines}}\n`)
  })

  it('replaces only its own line after a checkout past a reconcile', () => {
    const editor = mount(file)
    const session = editor.getBufferSession()!
    const old = session.buffer.getHistoryGraph().currentId
    deleteEach(editor, ['log("bye")\n'])
    session.reconcile(
      createPieceTableSnapshot(editor.materializeFullText().replace('const', 'class')),
      [],
      { edits: [{ from: 0, to: 5, text: 'class' }] },
    )
    select(editor, 'step(500)\n')

    session.buffer.checkoutHistoryState(old)
    editor.insertText('!')

    expect(editor.materializeFullText()).toBe(file.replace('step(500)\n', '!'))
  })
})
