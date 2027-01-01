import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  createEditorBufferSession,
  createEditorTextBuffer,
  createEditorViewSession,
  createPieceTableSnapshot,
  type EditorCommandId,
} from '@singapore-editor/core'
import { Editor, type EditorOptions, setHighlightRegistry } from '@singapore-editor/dom'
import { find } from '../src/plugin'

const editors: Editor[] = []
const containers = new WeakMap<Editor, HTMLElement>()
class TestHighlight extends Set<Range> {}
const highlights = new Map<string, TestHighlight>()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Highlight', TestHighlight)
  setHighlightRegistry({
    delete: (name) => highlights.delete(name),
    set: (name, highlight) => {
      if (highlight instanceof TestHighlight) highlights.set(name, highlight)
    },
  })
})

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
  setHighlightRegistry(undefined)
  highlights.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount(options: EditorOptions = {}): Editor {
  const container = document.createElement('div')
  document.body.append(container)
  const editor = new Editor(container, options)
  editor['view'].setScrollMetrics(0, 240, 640)
  editors.push(editor)
  containers.set(editor, container)
  return editor
}

function setInput(editor: Editor, label: string, value: string): void {
  const input = containers
    .get(editor)
    ?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  expect(input).toBeInstanceOf(HTMLInputElement)
  if (!input) return
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test.each([
  { command: 'replaceAll', inSelection: false },
  { command: 'replaceAll', inSelection: true },
  { command: 'replaceOne', inSelection: false },
  { command: 'replaceOne', inSelection: true },
])(
  '$command searches committed text with selection scope $inSelection after a queued edit',
  ({ command, inSelection }) => {
    const buffer = createEditorTextBuffer('foo abc foo')
    const first = mount()
    let reentered = false
    const handled: boolean[] = []
    const second = mount({
      plugins: [find({ seedSearchStringFromSelection: 'never' })],
      onChange: (_state, change) => {
        if (change?.kind !== 'edit' || reentered) return
        reentered = true
        second.edit({ from: 0, to: 0, text: 'PREFIX' })
        const controls = second.get(find)!
        handled.push(command === 'replaceAll' ? controls.replaceAll() : controls.replaceOne())
      },
    })
    first.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'first')))
    second.attachSession(
      createEditorBufferSession(buffer, createEditorViewSession(buffer, 'second')),
    )
    second.get(find)?.openReplace()
    setInput(second, 'Find', 'foo')
    setInput(second, 'Replace', 'bar')
    if (inSelection) second.dispatchCommand('toggleFindInSelection')

    first.edit({ from: 4, to: 5, text: 'A' })

    expect(handled).toEqual([true])
    const expected =
      command === 'replaceAll' && !inSelection ? 'PREFIXbar Abc bar' : 'PREFIXbar Abc foo'
    expect(buffer.materializeFullText()).toBe(expected)
    expect(second['view'].contentElement.textContent).toBe(expected)
    const paintedMatches = [...highlights].flatMap(([name, ranges]) =>
      name.endsWith('-find-match') ? Array.from(ranges, (range) => range.toString()) : [],
    )
    expect(paintedMatches).toEqual(command === 'replaceOne' && !inSelection ? ['foo'] : [])
  },
)

test('queued replacement painting preserves a later explicit selection', () => {
  const buffer = createEditorTextBuffer('foo foo abc')
  const first = mount()
  let reentered = false
  const replacementCursors: number[] = []
  const second = mount({
    plugins: [find({ seedSearchStringFromSelection: 'never' })],
    onChange: (_state, change) => {
      if (change?.kind !== 'edit' || reentered) return
      reentered = true
      second.edit({ from: 0, to: 0, text: 'PREFIX' })
      second.get(find)?.replaceOne()
      replacementCursors.push(second.getState().cursor.column)
      second.setSelection(0)
    },
  })
  first.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'first')))
  second.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'second')))
  second.get(find)?.openReplace()
  setInput(second, 'Find', 'foo')
  setInput(second, 'Replace', 'bar')

  first.edit({ from: 8, to: 9, text: 'A' })

  expect(buffer.materializeFullText()).toBe('PREFIXbar foo Abc')
  expect(replacementCursors).toEqual([13])
  expect(second.getState().cursor).toEqual({ row: 0, column: 0 })
})

test.each(['findNext', 'findPrevious', 'selectAllMatches'] satisfies EditorCommandId[])(
  '%s selects committed match ranges before subsequent typing',
  (command) => {
    const buffer = createEditorTextBuffer('foo foo abc')
    const first = mount()
    let reentered = false
    const second = mount({
      plugins: [find({ seedSearchStringFromSelection: 'never' })],
      onChange: (_state, change) => {
        if (change?.kind !== 'edit' || reentered) return
        reentered = true
        second.edit({ from: 0, to: 0, text: 'PREFIX' })
        second.dispatchCommand(command)
        second.getInputElement().dispatchEvent(
          new InputEvent('beforeinput', {
            inputType: 'insertText',
            data: 'X',
            bubbles: true,
            cancelable: true,
          }),
        )
      },
    })
    first.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'first')))
    second.attachSession(
      createEditorBufferSession(buffer, createEditorViewSession(buffer, 'second')),
    )
    second.get(find)?.open()
    setInput(second, 'Find', 'foo')

    first.edit({ from: 8, to: 9, text: 'A' })

    expect(buffer.materializeFullText()).toBe(
      command === 'selectAllMatches' ? 'PREFIXX X Abc' : 'PREFIXfoo X Abc',
    )
  },
)

test('a scope created after a queued edit contains the current selection', () => {
  const buffer = createEditorTextBuffer('foo foo abc')
  const first = mount()
  let reentered = false
  const second = mount({
    plugins: [find({ seedSearchStringFromSelection: 'never' })],
    onChange: (_state, change) => {
      if (change?.kind !== 'edit' || reentered) return
      reentered = true
      second.edit({ from: 0, to: 0, text: 'fooXXX' })
      second.dispatchCommand('toggleFindInSelection')
      second.get(find)?.replaceAll()
    },
  })
  first.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'first')))
  second.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'second')))
  second.get(find)?.openReplace()
  setInput(second, 'Find', 'foo')
  setInput(second, 'Replace', 'bar')

  first.edit({ from: 8, to: 9, text: 'A' })

  expect(buffer.materializeFullText()).toBe('fooXXXbar foo Abc')
})

test('opening find seeds and scopes the committed selection after a queued edit', () => {
  const buffer = createEditorTextBuffer('foo foo abc')
  const first = mount()
  let reentered = false
  const second = mount({
    plugins: [
      find({
        seedSearchStringFromSelection: 'selection',
        autoFindInSelection: 'always',
      }),
    ],
    onChange: (_state, change) => {
      if (change?.kind !== 'edit' || reentered) return
      reentered = true
      second.edit({ from: 0, to: 0, text: 'BARXXX' })
      second.get(find)?.openReplace()
      setInput(second, 'Replace', 'bar')
      second.get(find)?.replaceAll()
    },
  })
  first.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'first')))
  second.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'second')))
  second.setSelection(0, 3)

  first.edit({ from: 8, to: 9, text: 'A' })

  expect(buffer.materializeFullText()).toBe('BARXXXbar foo Abc')
})

test('a selection listener edit carries the current match onto the committed text', () => {
  let armed = false
  let reentered = false
  const editor = mount({
    defaultText: 'foo foo abc',
    plugins: [find({ seedSearchStringFromSelection: 'never' })],
    onChange: (_state, change) => {
      if (!armed || change?.kind !== 'selection' || reentered) return
      reentered = true
      editor.edit({ from: 0, to: 0, text: 'PREFIX' })
    },
  })
  editor.get(find)?.open()
  setInput(editor, 'Find', 'foo')
  armed = true

  editor.get(find)?.next()

  const currentMatches = [...highlights].flatMap(([name, ranges]) =>
    name.endsWith('-find-current') ? Array.from(ranges, (range) => range.toString()) : [],
  )
  expect(editor.materializeFullText()).toBe('PREFIXfoo foo abc')
  expect(currentMatches).toEqual(['foo'])
})

const removeLetter = { from: 4, to: 5, text: '' }

test.each([
  ['this editor', (editor: Editor) => void editor.edit(removeLetter)],
  [
    'another view',
    (editor: Editor) =>
      void createEditorBufferSession(editor.getBufferSession()!.buffer).applyEdits([removeLetter]),
  ],
  [
    'a reconciled edit',
    (editor: Editor) =>
      editor.reconcile(createPieceTableSnapshot('foo  foo end'), [], { edits: [removeLetter] }),
  ],
])('Replace All stays in its scope after %s deletes the letter beside it', (_name, remove) => {
  const editor = mount({
    defaultText: 'a foo end',
    plugins: [find({ seedSearchStringFromSelection: 'never' })],
  })
  editor.setSelection(0)
  editor.insertText('foo ')
  editor.setSelection(5, 9)
  editor.get(find)?.openReplace()
  editor.dispatchCommand('toggleFindInSelection')
  setInput(editor, 'Find', 'foo')
  setInput(editor, 'Replace', 'BAR')

  remove(editor)
  editor.get(find)?.replaceAll()

  expect(editor.materializeFullText()).toBe('foo  BAR end')
})

test('Replace All stays in its scope after a checkout over two separate deletions', () => {
  const editor = mount({ defaultText: 'a foo x foo end', plugins: [find()] })
  const { buffer } = editor.getBufferSession()!
  const old = buffer.getHistoryGraph().currentId
  editor.edit({ from: 6, to: 7, text: '' })
  editor.edit({ from: 11, to: 12, text: '' })
  const latest = buffer.getHistoryGraph().currentId
  buffer.checkoutHistoryState(old)
  editor.setSelection(0, 6)
  editor.get(find)?.openReplace()
  editor.dispatchCommand('toggleFindInSelection')
  setInput(editor, 'Find', 'foo')
  setInput(editor, 'Replace', 'BAR')

  buffer.checkoutHistoryState(latest)
  editor.get(find)?.replaceAll()

  expect(editor.materializeFullText()).toBe('a BAR  foo nd')
})

test('Replace All stays in its scope after an undo past a reconcile', () => {
  const lines = Array.from({ length: 40 }, (_, index) => `foo ${index}\n`).join('')
  const editor = mount({ defaultText: `const a = 1\n${lines}end\n`, plugins: [find()] })
  const end = editor.materializeFullText().indexOf('end')
  editor.edit({ from: end, to: end + 3, text: 'END!' })
  editor
    .getBufferSession()!
    .reconcile(
      createPieceTableSnapshot(editor.materializeFullText().replace('a = 1', 'b = 2')),
      [],
      { edits: [{ from: 6, to: 11, text: 'b = 2' }] },
    )
  const scope = editor.materializeFullText().indexOf('foo 20')
  editor.setSelection(scope, scope + 7)
  editor.get(find)?.openReplace()
  editor.dispatchCommand('toggleFindInSelection')
  setInput(editor, 'Find', 'foo')
  setInput(editor, 'Replace', 'BAR')

  editor.dispatchCommand('undo')
  editor.get(find)?.replaceAll()

  expect(editor.materializeFullText()).toBe(
    `const a = 1\n${lines.replace('foo 20', 'BAR 20')}end\n`,
  )
})
