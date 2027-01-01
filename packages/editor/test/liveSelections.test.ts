import { afterEach, describe, expect, it } from 'vitest'
import {
  createEditorBufferSession,
  createPieceTableSnapshot,
  type TextEdit,
} from '@singapore-editor/core'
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

describe('an endpoint at the edge of a replaced range', () => {
  const routes: Record<string, (editor: Editor, edit: TextEdit) => void> = {
    syncText: (editor, { from, to, text }) => {
      const current = editor.materializeFullText()
      editor.syncText(current.slice(0, from) + text + current.slice(to))
    },
    replaceText: (editor, { from, to, text }) => {
      const current = editor.materializeFullText()
      editor.replaceText(current.slice(0, from) + text + current.slice(to))
    },
    edit: (editor, edit) => editor.edit(edit),
    'another view': (editor, edit) =>
      void createEditorBufferSession(bufferOf(editor)).applyEdits([edit]),
    'a reconciled edit': (editor, edit) => {
      const { from, to, text } = edit
      const current = editor.materializeFullText()
      const next = createPieceTableSnapshot(current.slice(0, from) + text + current.slice(to))
      editor.reconcile(next, [], { edits: [edit] })
    },
  }
  const letter = { text: 'axb', edit: { from: 1, to: 2, text: 'y' } }
  const emoji = { text: 'a👎b', edit: { from: 1, to: 3, text: '👍' } }
  const cases = [
    { name: 'a selection before a letter', ...letter, selection: [0, 1], typed: '!yb' },
    { name: 'a selection behind a letter', ...letter, selection: [2, 3], typed: 'ay!' },
    { name: 'a caret before a letter', ...letter, selection: [1, 1], typed: 'a!yb' },
    { name: 'a caret behind a letter', ...letter, selection: [2, 2], typed: 'ay!b' },
    { name: 'a selection before an emoji', ...emoji, selection: [0, 1], typed: '!👍b' },
    { name: 'a selection behind an emoji', ...emoji, selection: [3, 4], typed: 'a👍!' },
    { name: 'a caret before an emoji', ...emoji, selection: [1, 1], typed: 'a!👍b' },
    { name: 'a caret behind an emoji', ...emoji, selection: [3, 3], typed: 'a👍!b' },
  ]
  const grown = {
    name: 'a caret before an emoji that gets another one',
    text: 'aUV👎XYb',
    edit: { from: 3, to: 5, text: '👍👎' },
    selection: [3, 3],
    typed: 'aUV!👍👎XYb',
  }

  it.each(
    Object.keys(routes)
      .flatMap((route) => cases.map((example) => ({ route, ...example })))
      .concat({ route: 'edit', ...grown }),
  )('stays there: $name, replaced by $route', ({ route, text, edit, selection, typed }) => {
    const editor = mount(text)
    editor.setSelection(selection[0]!, selection[1]!)
    routes[route]!(editor, edit)
    editor.insertText('!')
    expect(editor.materializeFullText()).toBe(typed)
  })
})

describe('Join Lines', () => {
  it('keeps every caret across blank lines', () => {
    const editor = mount('a\n\n\nb')
    editor.setSelections([1, 2, 3, 4].map((anchor) => ({ anchor })))
    editor.dispatchCommand('editor.action.joinLines')
    editor.insertText('!')
    expect(editor.materializeFullText()).toBe('a! !b')
  })

  it('keeps a caret behind the letter that was just typed', () => {
    const editor = mount('a\nb')
    editor.setSelection(1)
    editor.insertText('k')
    editor.dispatchCommand('editor.action.joinLines')
    editor.insertText('!')
    expect(editor.materializeFullText()).toBe('ak! b')
  })
})
