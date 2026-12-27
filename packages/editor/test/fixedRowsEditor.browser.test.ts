import { afterEach, expect, test, vi } from 'vitest'
import { commands, userEvent, server } from 'vitest/browser'
import { detectPlatform } from '@shaulavo/hotkeys'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import {
  FixedRowEditor,
  basicSetup,
  folding,
  lineNumbers,
  multiCursor,
  shortcuts,
  type EditorOptions,
  type EditorPlugin,
} from '../bench/fixedRows'

const mounted: Array<{ editor: FixedRowEditor; host: HTMLDivElement }> = []
const mod = detectPlatform() === 'mac' ? 'Meta' : 'Control'
// Headless Firefox does not implement the native macOS Control+Shift letter motions.
const nativeMacMotions = server.platform === 'darwin' && server.browser !== 'firefox'

function open(text: string, options: EditorOptions = {}, height = 180) {
  const host = document.createElement('div')
  host.style.cssText = 'width:400px;display:flex'
  host.style.height = height + 'px'
  document.body.append(host)
  const editor = new FixedRowEditor(host, options)
  mounted.push({ editor, host })
  if (!options.session) editor.setText(text)
  editor.focus()
  return editor
}

function read(editor: FixedRowEditor) {
  return editor.getTextSnapshot().materializeFullText()
}

function numbered(row: Element) {
  return !['none', 'normal', '""'].includes(getComputedStyle(row, '::before').content)
}

function frame() {
  return new Promise((resolve) => requestAnimationFrame(resolve))
}

afterEach(() => {
  for (const { editor, host } of mounted.splice(0)) {
    editor.dispose()
    host.remove()
  }
  document.getSelection()?.removeAllRanges()
})

test('edits the simple path, including an empty row and a backward selection', async () => {
  const editor = open('one\ntwo')
  editor.setSelection(7, 4)
  await commands.proofType('word')
  expect(read(editor)).toBe('one\nword')
  await commands.proofKeyPress('Enter')
  await commands.proofType('new')
  await commands.proofKeyPress('Backspace')
  expect(read(editor)).toBe('one\nword\nne')
  expect(editor.content.lastElementChild?.textContent).toBe('ne')
  expect(editor.getState().cursor).toEqual({ row: 2, column: 2 })
  editor.setText('')
  await commands.proofType('a')
  expect(read(editor)).toBe('a')
})

test('undoes and redoes two large replacement batches as separate steps', () => {
  const original = 'let a = 1\n'.repeat(256)
  const editor = open(original)
  const rename = (text: string) =>
    Array.from({ length: 256 }, (_, i) => ({ from: i * 10 + 4, to: i * 10 + 5, text }))
  editor.edit(rename('b'))
  const first = 'let b = 1\n'.repeat(256)
  expect(read(editor)).toBe(first)
  editor.edit(rename('value'))
  const second = 'let value = 1\n'.repeat(256)
  expect(read(editor)).toBe(second)
  expect(editor.undo()).toBe(true)
  expect(read(editor)).toBe(first)
  expect(editor.undo()).toBe(true)
  expect(read(editor)).toBe(original)
  expect(editor.redo()).toBe(true)
  expect(read(editor)).toBe(first)
  expect(editor.redo()).toBe(true)
  expect(read(editor)).toBe(second)
})

test('clicking the blank area of an empty editor focuses the input', async () => {
  const editor = open('')
  editor.content.blur()
  await userEvent.click(editor.scrollElement)
  await commands.proofType('first')
  expect(read(editor)).toBe('first')
})

test('fresh text opens at the first visible character, but an attached session keeps its caret', async () => {
  const text = 'line\n'.repeat(1200)
  const editor = open(text)
  expect(editor.getState().cursor).toEqual({ row: 0, column: 0 })
  await commands.proofType('!')
  expect(read(editor)).toBe('!' + text)
  const session = createEditorBufferSession(createEditorTextBuffer(text))
  session.setSelection(15)
  editor.attachSession(session)
  expect(editor.getSelections()[0]?.headOffset).toBe(15)
  editor.setText(text)
  expect(editor.getSelections()[0]?.headOffset).toBe(0)
})

test('keeps the caret visible on a wide line and scrolls back to its start', async () => {
  const source = 'code '.repeat(100)
  const editor = open(source)
  editor.setSelection(source.length)
  await commands.proofType('x')
  await frame()
  const edge = editor.scrollElement.getBoundingClientRect().right
  const last = editor.range(source.length, source.length + 1)!.getBoundingClientRect()
  expect(last.right).toBeLessThanOrEqual(edge + 1)
  editor.setSelection(0)
  await frame()
  expect(editor.scrollElement.scrollLeft).toBe(0)
})

test('a composition after a collapsed range lands in its source line', () => {
  const editor = open('root\n  hidden\nend', { plugins: [folding()] })
  editor.setSelection(0)
  editor.dispatchCommand('fold')
  editor.setSelection(read(editor).length)
  const input = editor.content
  input.dispatchEvent(new CompositionEvent('compositionstart'))
  input.lastElementChild!.textContent = 'end結'
  input.dispatchEvent(new CompositionEvent('compositionend', { data: '結' }))
  expect(read(editor)).toBe('root\n  hidden\nend結')
})

test('preserves keyboard and programmatic selections across viewport changes', async () => {
  const editor = open('alpha bravo')
  editor.setSelection(5)
  await commands.proofKeyPress('Shift+ArrowLeft')
  await commands.proofKeyPress('Shift+ArrowLeft')
  await commands.proofType('!')
  expect(read(editor)).toBe('alp! bravo')
  const text = 'editable row\n'.repeat(35_000)
  editor.setText(text)
  editor.setSelection(text.length)
  expect(editor.visibleRows.at(-1)?.row).toBe(35_000)
  expect(editor.visibleRows.length).toBeLessThan(120)
  await commands.proofType('end')
  expect(read(editor)).toBe(text + 'end')
  editor.setScrollPosition({ top: 0 })
  await frame()
  expect(editor.visibleRows[0]?.row).toBe(0)
  expect(editor.getSelections()[0]?.headOffset).toBe(text.length + 3)
  await commands.proofKeyPress(mod + '+a')
  await commands.proofType('only')
  expect(read(editor)).toBe('only')
})

test('a selection larger than the viewport collapses at the document boundaries', async () => {
  const text = 'part of a long document\n'.repeat(2500)
  const editor = open(text)
  await commands.proofKeyPress(mod + '+a')
  await commands.proofKeyPress('ArrowRight')
  await commands.proofType('!')
  expect(read(editor)).toBe(text + '!')
  await commands.proofKeyPress(mod + '+a')
  await commands.proofKeyPress('ArrowLeft')
  await commands.proofType('!')
  expect(read(editor)).toBe('!' + text + '!')
})

test('typing after scrolling the caret out of view returns to its logical position', async () => {
  const text = 'first\n' + 'next\n'.repeat(3000)
  const editor = open(text)
  editor.setSelection(5)
  editor.setScrollPosition({ top: 10000 })
  await frame()
  await frame()
  expect(editor.visibleRows[0]!.row).toBeGreaterThan(10)
  await commands.proofType('!')
  expect(read(editor).slice(0, 7)).toBe('first!\n')
  expect(editor.visibleRows[0]!.row).toBe(0)
})

test('shift movement keeps the offscreen anchor of an extended selection', async () => {
  const text = 'hello\n'.repeat(500) + 'end'
  const editor = open(text)
  editor.setSelection(2, text.length)
  await commands.proofKeyPress('Shift+ArrowLeft')
  await commands.proofType('!')
  expect(read(editor)).toBe('he!d')
})

test('moves beyond the rendered window using page and document keys', async () => {
  const text = 'a line\n'.repeat(1000)
  const editor = open(text)
  editor.setSelection(2)
  await commands.proofKeyPress('PageDown')
  const page = editor.getState().cursor
  expect(page.row).toBeGreaterThan(0)
  expect(page.column).toBe(2)
  await commands.proofKeyPress('PageUp')
  expect(editor.getState().cursor).toEqual({ row: 0, column: 2 })
  await commands.proofKeyPress('Control+End')
  expect(editor.getSelections()[0]?.headOffset).toBe(text.length)
  expect(editor.visibleRows.at(-1)?.row).toBe(1000)
  await commands.proofKeyPress('Control+Shift+Home')
  await commands.proofType('done')
  expect(read(editor)).toBe('done')
})

test('shows the logical row requested past the native scroll height limit', async () => {
  const editor = open('x\n'.repeat(900_000))
  const row = 850_000
  editor.setScrollPosition({ top: row * editor.lineHeight })
  await frame()
  await frame()
  const target = editor.visibleRows.find((line) => line.row === row)!
  const viewport = editor.scrollElement.getBoundingClientRect()
  expect(Math.abs(target.element.getBoundingClientRect().top - viewport.top)).toBeLessThan(3)
  editor.setSelection(1_800_000)
  await commands.proofType('last')
  expect(editor.visibleRows.at(-1)?.element.textContent).toBe('last')
  expect(editor.visibleRows.at(-1)!.element.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    viewport.bottom + 2,
  )
})

test('select-all and copy use offscreen text, paste accepts plain text only', async () => {
  const source = 'first row\n'.repeat(501)
  const editor = open(source)
  editor.setSelection(0, source.length, { reveal: false })
  const copy = new ClipboardEvent('copy', {
    clipboardData: new DataTransfer(),
    bubbles: true,
    cancelable: true,
  })
  let written: string | undefined
  editor.content.addEventListener(
    'copy',
    (event) => {
      written = event.clipboardData?.getData('text/plain')
    },
    { once: true },
  )
  editor.content.dispatchEvent(copy)
  expect(copy.defaultPrevented).toBe(true)
  expect(written).toBe(source)
  const clipboard = new DataTransfer()
  clipboard.setData('text/html', '<b>bad</b>')
  clipboard.setData('text/plain', 'replacement\r\ntext')
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: clipboard })
  editor.content.dispatchEvent(paste)
  expect(paste.defaultPrevented).toBe(true)
  await frame()
  expect(read(editor)).toBe('replacement\ntext')
  expect(editor.content.querySelector('b')).toBeNull()
  editor.setSelection(0, 11)
  editor.content.dispatchEvent(
    new ClipboardEvent('cut', {
      clipboardData: new DataTransfer(),
      bubbles: true,
      cancelable: true,
    }),
  )
  expect(read(editor)).toBe('\ntext')
  editor.undo()
  expect(read(editor)).toBe('replacement\ntext')
})

test('edits shared buffers through independent sessions and detaches on setText', () => {
  const buffer = createEditorTextBuffer('abc')
  const left = open('', { session: createEditorBufferSession(buffer) })
  const right = open('', { session: createEditorBufferSession(buffer) })
  right.setSelection(1)
  left.setSelection(0)
  left.insertText('added ')
  expect(read(right)).toBe('added abc')
  expect(right.content.textContent).toBe('added abc')
  expect(right.getSelections()[0]?.headOffset).toBe(7)
  left.setText('detached')
  right.insertText('!')
  expect(read(right)).toBe('added a!bc')
  expect(read(left)).toBe('detached')
})

test('a native composition commits once and loses ownership when the document changes', () => {
  const editor = open('before')
  editor.setSelection(6)
  const content = editor.content
  content.dispatchEvent(new CompositionEvent('compositionstart'))
  content.firstElementChild!.textContent = 'before日本'
  content.dispatchEvent(new CompositionEvent('compositionend', { data: '日本' }))
  expect(read(editor)).toBe('before日本')
  expect(editor.undo()).toBe(true)
  expect(read(editor)).toBe('before')
  content.dispatchEvent(new CompositionEvent('compositionstart'))
  content.firstElementChild!.textContent = 'pending'
  editor.setText('fresh')
  content.dispatchEvent(new CompositionEvent('compositionend', { data: 'pending' }))
  expect(read(editor)).toBe('fresh')
  expect(content.textContent).toBe('fresh')
})

test('plugins install per view, update on edits and unwind in reverse order', () => {
  const released: string[] = []
  const edits = vi.fn()
  const make = (name: string): EditorPlugin => ({
    name,
    activate: () => ({
      update(update) {
        if (update.kind === 'edit') edits(name)
      },
      dispose: () => released.push(name),
    }),
  })
  const a = make('a')
  const b = make('b')
  const editor = open('text', { plugins: [a, a, b] })
  const second = open('text', { plugins: [a] })
  editor.insertText('!')
  expect(edits.mock.calls).toEqual([['a'], ['b']])
  editor.setPlugins([])
  expect(released).toEqual(['b', 'a'])
  const handle = editor.addPlugin(a)
  handle.dispose()
  handle.dispose()
  second.dispose()
  expect(released).toEqual(['b', 'a', 'a', 'a'])
})

test('a failing plugin cannot strand other installations or replace the current ones', () => {
  const release = vi.fn()
  const editor = open('x', { plugins: [lineNumbers()] })
  expect(() =>
    editor.setPlugins([
      { activate: () => ({ dispose: release }) },
      {
        activate: () => {
          throw new Error('activation failed')
        },
      },
    ]),
  ).toThrow('activation failed')
  expect(release).toHaveBeenCalledTimes(1)
  editor.setText('x\ny')
  expect(editor.content.lastElementChild?.getAttribute('data-line')).toBe('2')
  expect(numbered(editor.content.lastElementChild!)).toBe(true)
})

test('rejecting a second fold map leaves the first plugin and its gutter intact', () => {
  const editor = open('head\n  child\nlast', { plugins: [folding()] })
  expect(() => editor.addPlugin(folding())).toThrow(/Only one plugin/)
  expect(editor.content.hasAttribute('data-fold-gutter')).toBe(true)
  expect(editor.scrollElement.querySelectorAll('.sg-base-folds')).toHaveLength(1)
  expect(editor.dispatchCommand('fold')).toBe(true)
  expect(editor.visibleRows.map((line) => line.row)).toEqual([0, 2])
})

test('folding alone collapses a block, follows edits above it and expands for a reveal', () => {
  const editor = open('first\nhead\n  body\nlast')
  editor.setSelection(6)
  expect(editor.dispatchCommand('fold')).toBe(false)
  const fold = editor.addPlugin(folding())
  expect(editor.dispatchCommand('fold')).toBe(true)
  expect(editor.visibleRows.map((line) => line.row)).toEqual([0, 1, 3])
  editor.edit({ from: 0, to: 0, text: 'above\n' })
  expect(editor.visibleRows.map((line) => line.row)).toEqual([0, 1, 2, 4])
  editor.setSelection(editor.getTextSnapshot().lineStart(3))
  expect(editor.visibleRows).toHaveLength(5)
  editor.dispatchCommand('foldAll')
  fold.dispose()
  expect(editor.visibleRows).toHaveLength(5)
  expect(editor.content.querySelector('[data-folded]')).toBeNull()
})

test('numbering uses the original line after a fold and clears on removal', async () => {
  const editor = open('top\n  child\nbottom\n' + 'later\n'.repeat(200), { plugins: [folding()] })
  expect(numbered(editor.content.firstElementChild!)).toBe(false)
  const labels = editor.addPlugin(lineNumbers())
  expect(editor.dispatchCommand('fold')).toBe(true)
  const next = editor.visibleRows[1]!.element
  expect(next.dataset.line).toBe('3')
  expect(numbered(next)).toBe(true)
  editor.setScrollPosition({ top: 2000 })
  await frame()
  expect(editor.visibleRows[0]!.row).toBeGreaterThan(20)
  for (const { element, row } of editor.visibleRows) {
    expect(element.dataset.line).toBe(String(row + 1))
  }
  labels.dispose()
  expect(numbered(editor.content.firstElementChild!)).toBe(false)
})

test('the folding plugin exposes accessible controls and cleans them up on removal', async () => {
  const editor = open('heading\n  child\nend')
  const registration = editor.addPlugin(folding())
  const control = () =>
    editor.scrollElement.querySelector<HTMLButtonElement>('.sg-base-folds button')
  await expect.poll(() => control()?.ariaLabel).toBe('Fold line 1')
  control()!.click()
  expect(control()?.ariaExpanded).toBe('false')
  expect(editor.visibleRows.map((line) => line.row)).toEqual([0, 2])
  control()!.click()
  expect(editor.visibleRows.map((line) => line.row)).toEqual([0, 1, 2])
  registration.dispose()
  expect(control()).toBeNull()
  expect(editor.content.hasAttribute('data-fold-gutter')).toBe(false)
})

test('multiple cursors are opt-in and one undo restores the whole edit', async () => {
  const editor = open('one\ntwo')
  const ranges = [{ anchor: 0 }, { anchor: 4 }]
  editor.setSelections(ranges)
  expect(editor.getSelections()).toHaveLength(1)
  const registration = editor.addPlugin(multiCursor())
  editor.setSelections(ranges)
  expect(editor.getSelections()).toHaveLength(2)
  await commands.proofType('>')
  expect(read(editor)).toBe('>one\n>two')
  editor.undo()
  expect(read(editor)).toBe('one\ntwo')
  registration.dispose()
  expect(editor.getSelections()).toHaveLength(1)
})

test('cursor commands and arrow keys keep the cursors together and skip folded rows', async () => {
  const editor = open('root\n  nested\nnext', { plugins: basicSetup })
  editor.setSelection(0)
  editor.dispatchCommand('fold')
  editor.setSelection(1)
  expect(editor.dispatchCommand('addCursorBelow')).toBe(true)
  await commands.proofKeyPress('ArrowLeft')
  await commands.proofType('!')
  expect(read(editor)).toBe('!root\n  nested\n!next')
  await commands.proofKeyPress('Escape')
  expect(editor.getSelections()).toHaveLength(1)
})

test('one preset installs optional behavior, custom bindings can be removed independently', async () => {
  const editor = open('line\n  nested', { plugins: basicSetup })
  expect(editor.visibleRows.every(({ element }) => numbered(element))).toBe(true)
  editor.setSelection(0)
  expect(editor.dispatchCommand('fold')).toBe(true)
  expect(editor.dispatchCommand('unfold')).toBe(true)
  const custom = vi.fn()
  const registration = editor.addPlugin(shortcuts([{ key: 'F8', run: custom }]))
  await commands.proofKeyPress('F8')
  expect(custom).toHaveBeenCalledOnce()
  registration.dispose()
  await commands.proofKeyPress('F8')
  expect(custom).toHaveBeenCalledOnce()
  editor.setSelection(0)
  await commands.proofType('new')
  await commands.proofKeyPress(mod + '+z')
  expect(read(editor)).toBe('line\n  nested')
})

test('a read-only base keeps its text even when commands are installed', async () => {
  const editor = open('stable', { readOnly: true, plugins: basicSetup })
  editor.setSelection(3)
  await commands.proofType('x')
  expect(editor.insertText('y')).toBe(false)
  expect(editor.edit({ from: 0, to: 3, text: '' })).toBe(false)
  expect(read(editor)).toBe('stable')
})

test('Alt-click adds a visible second caret at the pointed glyph', async () => {
  const editor = open('one\ntwo', { plugins: basicSetup })
  editor.setSelection(0)
  const first = editor.range(4, 5)!.getBoundingClientRect()
  const line = editor.visibleRows[1]!.element
  const row = line.getBoundingClientRect()
  await userEvent.click(line, {
    modifiers: ['Alt'],
    position: { x: first.left - row.left + 1, y: first.top - row.top + first.height / 2 },
  })
  expect(editor.getSelections().map((range) => range.headOffset)).toEqual([0, 4])
  const mark = editor.scrollElement.querySelector('.sg-base-multiple span')!
  expect(Math.abs(mark.getBoundingClientRect().left - first.left)).toBeLessThan(2)
  await commands.proofType('>')
  expect(editor.getTextSnapshot().materializeFullText()).toBe('>one\n>two')
})

test('a second caret on an empty row lines up with the text after the gutters', () => {
  const editor = open('text\n\nnext', { plugins: basicSetup })
  editor.setSelections([{ anchor: 0 }, { anchor: 5 }])
  const start = editor.range(0, 1)!.getBoundingClientRect()
  const caret = editor.scrollElement
    .querySelector('.sg-base-multiple span')!
    .getBoundingClientRect()
  expect(Math.abs(caret.left - start.left)).toBeLessThan(2)
})

test('a secondary selection crossing the viewport is painted on the mounted lines', () => {
  const text = 'heading\n' + 'body\n'.repeat(500)
  const editor = open(text, { plugins: basicSetup })
  editor.setSelections([{ anchor: 0 }, { anchor: 8, head: text.length }])
  const selection = editor.scrollElement.querySelectorAll('.sg-base-multiple [data-selection]')
  expect(selection.length).toBeGreaterThan(0)
})

test('secondary carets stay at the text offset when the editor is scaled', () => {
  const editor = open('first\nsecond', { plugins: basicSetup })
  editor.scrollElement.style.transform = 'scale(0.75)'
  editor.setSelections([{ anchor: 0 }, { anchor: 10 }])
  const glyph = editor.range(10, 11)!.getBoundingClientRect()
  const caret = editor.scrollElement
    .querySelector('.sg-base-multiple span')!
    .getBoundingClientRect()
  expect(Math.abs(caret.left - glyph.left)).toBeLessThan(1)
  expect(Math.abs(caret.top - glyph.top)).toBeLessThan(1)
})

const wordModifier = mod === 'Meta' ? 'Alt' : 'Control'

function deleteInput(editor: FixedRowEditor, type: string) {
  const event = new InputEvent('beforeinput', { inputType: type, bubbles: true, cancelable: true })
  editor.content.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
}

test('uses native word deletion chords on both sides of the caret', async () => {
  const editor = open('one two')
  editor.setSelection(7)
  await commands.proofKeyPress(wordModifier + '+Backspace')
  expect(read(editor)).toBe('one ')
  expect(editor.undo()).toBe(true)
  editor.setSelection(4)
  await commands.proofKeyPress(wordModifier + '+Delete')
  expect(read(editor)).toBe('one ')
})

test.runIf(mod === 'Meta')('uses macOS line delete commands', async () => {
  const editor = open('one two\nthree')
  editor.setSelection(3)
  await commands.proofKeyPress('Control+k')
  expect(read(editor)).toBe('one\nthree')
  editor.setSelection(3)
  await commands.proofKeyPress('Meta+Backspace')
  expect(read(editor)).toBe('\nthree')
})

test.each([
  ['deleteWordBackward', 7, 'one '],
  ['deleteWordForward', 4, 'one '],
  ['deleteSoftLineBackward', 4, 'two'],
  ['deleteHardLineBackward', 4, 'two'],
  ['deleteSoftLineForward', 3, 'one'],
  ['deleteHardLineForward', 3, 'one'],
] as const)('handles %s without native target ranges', (type, at, expected) => {
  const editor = open('one two\nlast')
  editor.setSelection(at)
  deleteInput(editor, type)
  expect(read(editor)).toBe(expected + '\nlast')
  expect(editor.undo()).toBe(true)
  expect(editor.getSelections()[0]?.headOffset).toBe(at)
})

test('word deletes across fold boundaries never consume the folded text', async () => {
  const text = 'head\n  hidden1\n  hidden2\nend'
  const editor = open(text, { plugins: [folding()] })
  expect(editor.dispatchCommand('fold')).toBe(true)
  editor.setSelection(text.indexOf('end'))
  await commands.proofKeyPress(wordModifier + '+Backspace')
  expect(read(editor)).toBe('head\n  hidden1\n  hidden2end')
  editor.setText(text)
  expect(editor.dispatchCommand('fold')).toBe(true)
  editor.setSelection(4)
  await commands.proofKeyPress(wordModifier + '+Delete')
  expect(read(editor)).toBe('head  hidden1\n  hidden2\nend')
})

test('deletes one word per cursor in a single undo step, retaining edge cursors', async () => {
  const editor = open('zero\none two\nred fox', { plugins: [multiCursor()] })
  editor.setSelections([{ anchor: 0 }, { anchor: 12 }, { anchor: 20 }])
  await commands.proofKeyPress(wordModifier + '+Backspace')
  expect(read(editor)).toBe('zero\none \nred ')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([0, 9, 14])
  expect(editor.undo()).toBe(true)
  expect(read(editor)).toBe('zero\none two\nred fox')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([0, 12, 20])
  editor.setSelections([{ anchor: 5 }, { anchor: 6 }, { anchor: 13 }])
  deleteInput(editor, 'deleteSoftLineForward')
  expect(read(editor)).toBe('zero\n\n')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([5, 6])
})

test('word and line movement and Shift extensions keep multiple selections', async () => {
  const editor = open('one two\nred fox', { plugins: basicSetup })
  editor.setSelections([{ anchor: 7 }, { anchor: 15 }])
  const offsets = () => editor.getSelections().map((s) => s.headOffset)
  await commands.proofKeyPress(wordModifier + '+ArrowLeft')
  expect(offsets()).toEqual([4, 12])
  await commands.proofKeyPress(wordModifier + '+Shift+ArrowRight')
  expect(offsets()).toEqual([7, 15])
  expect(editor.getSelections().map((s) => s.anchorOffset)).toEqual([4, 12])
  await commands.proofType('X')
  expect(read(editor)).toBe('one X\nred X')
  await commands.proofKeyPress('Home')
  expect(offsets()).toEqual([0, 6])
  await commands.proofKeyPress('End')
  expect(offsets()).toEqual([5, 11])
  await commands.proofKeyPress('Meta+ArrowLeft')
  expect(offsets()).toEqual([0, 6])
  await commands.proofKeyPress('Meta+ArrowRight')
  expect(offsets()).toEqual([5, 11])
})

test('page motion preserves all carets and document movement merges coincident carets', async () => {
  const editor = open('line\n'.repeat(250), { plugins: [multiCursor()] })
  editor.setSelections([{ anchor: 2 }, { anchor: 7 }])
  const offsets = () => editor.getSelections().map((s) => s.headOffset)
  await commands.proofKeyPress('PageDown')
  expect(offsets()).toEqual([42, 47])
  await commands.proofKeyPress('PageUp')
  expect(offsets()).toEqual([2, 7])
  await commands.proofKeyPress('Control+End')
  expect(offsets()).toEqual([1250])
})

test('native menu Select All covers unmounted lines before copy, cut and typing', async () => {
  const text = 'row\n'.repeat(5000)
  const editor = open(text)
  editor.setSelection(10000)
  expect(document.execCommand('selectAll')).toBe(true)
  await frame()
  const clipboard = new DataTransfer()
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboard })
  editor.content.dispatchEvent(event)
  expect(clipboard.getData('text/plain').length).toBe(text.length)
  await commands.proofType('X')
  expect(read(editor)).toBe('X')
  expect(editor.undo()).toBe(true)
  editor.setSelection(0)
  document.execCommand('selectAll')
  const cut = new Event('cut', { bubbles: true, cancelable: true })
  Object.defineProperty(cut, 'clipboardData', { value: clipboard })
  editor.content.dispatchEvent(cut)
  expect(read(editor)).toBe('')
})

test('an empty line after Enter reveals the caret at the left edge', async () => {
  const text = 'a'.repeat(500)
  const editor = open(text)
  editor.setSelection(text.length)
  await frame()
  expect(editor.scrollElement.scrollLeft).toBeGreaterThan(0)
  await commands.proofKeyPress('Enter')
  await frame()
  await frame()
  expect(editor.getState().cursor).toEqual({ row: 1, column: 0 })
  expect(editor.scrollElement.scrollLeft).toBe(0)
})

test('an update failure is reported without skipping later plugins or onChange', () => {
  const failure = new Error('plugin failed')
  const broken: EditorPlugin = {
    activate: () => ({
      update: ({ kind }) => {
        if (kind === 'edit') throw failure
      },
    }),
  }
  const onPluginError = vi.fn()
  const updated = vi.fn()
  const onChange = vi.fn()
  const editor = open('hello', {
    plugins: [broken, { activate: () => ({ update: updated }) }],
    onPluginError,
    onChange,
  })
  onChange.mockClear()
  editor.setSelection(5)
  expect(editor.insertText('!')).toBe(true)
  expect(onPluginError).toHaveBeenCalledWith(failure, broken)
  expect(updated).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit' }))
  expect(onChange).toHaveBeenCalledTimes(1)
  expect(onChange.mock.calls[0]![0].readRange(0, 6)).toBe('hello!')
})

test('a peer edit before a pending composition rebases its insertion', () => {
  const buffer = createEditorTextBuffer('abc')
  const peer = createEditorBufferSession(buffer)
  const editor = open('', { session: createEditorBufferSession(buffer) })
  editor.setSelection(1)
  editor.content.dispatchEvent(new CompositionEvent('compositionstart'))
  editor.content.firstElementChild!.textContent = 'aにbc'
  peer.setSelection(0)
  peer.applyText('P')
  editor.content.dispatchEvent(new CompositionEvent('compositionend', { data: 'に' }))
  expect(read(editor)).toBe('Paにbc')
  expect(editor.content.textContent).toBe('Paにbc')
  expect(editor.undo()).toBe(true)
  expect(read(editor)).toBe('Pabc')
})

test('a peer edit inside a composition keeps both inputs and undo keeps the peer edit', () => {
  const buffer = createEditorTextBuffer('abcd')
  const peer = createEditorBufferSession(buffer)
  const editor = open('', { session: createEditorBufferSession(buffer) })
  editor.setSelection(1, 3)
  editor.content.dispatchEvent(new CompositionEvent('compositionstart'))
  editor.content.firstElementChild!.textContent = 'aにd'
  peer.setSelection(2)
  peer.applyText('X')
  editor.content.dispatchEvent(new CompositionEvent('compositionend', { data: 'に' }))
  expect(read(editor)).toBe('aにbXcd')
  expect(editor.undo()).toBe(true)
  expect(read(editor)).toBe('abXcd')
})

test('a caret at the document start does not block Backspace at the other carets', async () => {
  const editor = open('one\ntwo', { plugins: [multiCursor()] })
  editor.setSelections([{ anchor: 0 }, { anchor: 7 }])
  await commands.proofKeyPress('Backspace')
  expect(read(editor)).toBe('one\ntw')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([0, 6])
})

test('word motion crosses a line boundary without losing secondary carets', async () => {
  const editor = open('one\ntwo\nred\nfox', { plugins: [multiCursor()] })
  editor.setSelections([{ anchor: 4 }, { anchor: 12 }])
  await commands.proofKeyPress(wordModifier + '+ArrowLeft')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([3, 11])
  await commands.proofKeyPress(wordModifier + '+ArrowRight')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([4, 12])
})

test.runIf(mod === 'Meta')(
  'Control+A moves to column zero on macOS while Command+A selects all',
  async () => {
    const editor = open('zero\none two\nthree')
    editor.setSelection(11)
    await commands.proofKeyPress('Control+a')
    expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: 5, headOffset: 5 })
    await commands.proofType('>')
    expect(read(editor)).toBe('zero\n>one two\nthree')
    await commands.proofKeyPress('Meta+a')
    expect(editor.getSelections()[0]).toMatchObject({ startOffset: 0, endOffset: 19 })
  },
)

function sharedHeaderEditor() {
  const blocks = folding({
    ranges: (snapshot) =>
      [1, 3].map((startLine) => ({
        startLine,
        endLine: startLine + 2,
        startIndex: snapshot.lineRange(startLine).end,
        endIndex: snapshot.lineStart(startLine + 2) + 1,
        type: 'block',
      })),
  })
  return open('zero\nif {\n  one\n} else {\n  two\n}\nend', { plugins: [blocks] })
}

test.each(['foldAll', 'second then first', 'first then all'])(
  'custom folds sharing a row keep the first header using %s',
  (order) => {
    const editor = sharedHeaderEditor()
    const rows = () => editor.visibleRows.map((r) => r.row)
    const go = (line: number) => editor.setSelection(editor.getTextSnapshot().lineStart(line))
    if (order === 'second then first') {
      go(3)
      expect(editor.dispatchCommand('fold')).toBe(true)
      expect(rows()).toEqual([0, 1, 2, 3, 6])
    }
    go(1)
    if (order === 'first then all') expect(editor.dispatchCommand('fold')).toBe(true)
    expect(editor.dispatchCommand(order === 'second then first' ? 'fold' : 'foldAll')).toBe(true)
    expect(rows()).toEqual([0, 1, 6])
    expect(editor.getState().cursor.row).toBe(1)
    expect(editor.dispatchCommand('unfold')).toBe(true)
    expect(rows()).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(editor.dispatchCommand('foldAll')).toBe(true)
    go(4)
    expect(rows()).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(editor.getState().cursor.row).toBe(4)
  },
)

test('Escape keeps the original cursor after adding cursors on both sides', async () => {
  const editor = open('a\nb\nc\nd', { plugins: basicSetup })
  editor.setSelection(4)
  for (const command of ['addCursorAbove', 'addCursorAbove', 'addCursorBelow'])
    expect(editor.dispatchCommand(command)).toBe(true)
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([0, 2, 4, 6])
  await commands.proofKeyPress('Escape')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([4])
})

test('vertical multicursor motion remembers each column even across short lines', async () => {
  const editor = open('abcdefg\nx\nabcd\ny', { plugins: [multiCursor()] })
  editor.setSelections([{ anchor: 7 }, { anchor: 13 }])
  await commands.proofKeyPress('ArrowDown')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([9, 16])
  await commands.proofKeyPress('ArrowUp')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([7, 13])
  await commands.proofKeyPress('ArrowLeft')
  await commands.proofKeyPress('ArrowDown')
  await commands.proofKeyPress('ArrowUp')
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([6, 12])
})

const fileLines = Array.from({ length: 200 }, (_, i) => 'line' + i).join('\n')
const extendLineEnd = 'Shift+End'
const extendLineStart = 'Shift+Home'

async function extendToEdge(direction: string, key: string) {
  const editor = open(fileLines, {}, 160)
  const down = direction === 'down'
  const snapshot = editor.getTextSnapshot()
  const anchor = down ? snapshot.lineStart(160) : snapshot.lineRange(39).end
  editor.setScrollPosition({ top: (down ? 158 : 34) * editor.lineHeight })
  await frame()
  editor.setSelection(anchor)
  for (let i = 0; i < 6; i++) await commands.proofKeyPress(down ? 'Shift+PageDown' : 'Shift+PageUp')
  expect(editor.getState().cursor.row).toBe(down ? 199 : 0)
  expect(down ? editor.visibleRows[0]!.start : editor.visibleRows.at(-1)!.end).toBe(anchor)
  await commands.proofKeyPress(key)
  await frame()
  expect(editor.getSelections()[0]).toMatchObject({
    anchorOffset: anchor,
    headOffset: down ? fileLines.length : 0,
  })
  await commands.proofKeyPress('Backspace')
  expect(read(editor)).toBe(down ? fileLines.slice(0, anchor) : fileLines.slice(anchor))
  expect(editor.undo()).toBe(true)
  expect(read(editor)).toBe(fileLines)
}

test.each(['down', 'up'])(
  'extending %s to a file edge selects only from the real mounted anchor',
  (direction) => extendToEdge(direction, direction === 'down' ? extendLineEnd : extendLineStart),
)

test.runIf(nativeMacMotions)('macOS Control+Shift+E preserves the offscreen prefix', () =>
  extendToEdge('down', 'Control+Shift+e'),
)

const foldedTail = 'a\nfn {\n  one\n  two\n  three'
function openFoldedTail() {
  const editor = open(foldedTail, { plugins: [folding()] })
  editor.setSelection(2)
  expect(editor.dispatchCommand('fold')).toBe(true)
  expect(editor.visibleRows.map((row) => row.row)).toEqual([0, 1])
  return editor
}

test('extending to the end of a folded header cannot delete the hidden tail', async () => {
  const editor = openFoldedTail()
  editor.setSelection(0)
  await commands.proofKeyPress('Shift+ArrowDown')
  await commands.proofKeyPress(extendLineEnd)
  await frame()
  expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: 0, headOffset: 6 })
  await commands.proofKeyPress('Backspace')
  expect(read(editor)).toBe(foldedTail.slice(6))
})

test('a Shift motion that goes nowhere cannot suppress the next native Select All', async () => {
  const editor = openFoldedTail()
  editor.setSelection(6)
  await commands.proofKeyPress(extendLineEnd)
  expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: 6, headOffset: 6 })
  expect(document.execCommand('selectAll')).toBe(true)
  await expect
    .poll(() => editor.getSelections()[0], { timeout: 2000 })
    .toMatchObject({
      anchorOffset: 0,
      headOffset: foldedTail.length,
    })
  await commands.proofType('new')
  expect(read(editor)).toBe('new')
})

test('a double-click on a one-word fold header selects just the word', async () => {
  const editor = oneWordFold()
  const row = editor.visibleRows[0]!.element
  await userEvent.dblClick(row, { position: { x: 16, y: 10 } })
  await frame()
  expect(editor.getSelections()[0]).toMatchObject({ startOffset: 0, endOffset: 7 })
  await commands.proofKeyPress('Backspace')
  expect(read(editor)).toBe('\n  hidden')
})

test('a one-character Shift extension can reach the last mounted character without consuming a fold', async () => {
  const editor = openFoldedTail()
  editor.setSelection(0, 5)
  await commands.proofKeyPress('Shift+ArrowRight')
  await frame()
  expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: 0, headOffset: 6 })
  await commands.proofKeyPress('Backspace')
  expect(read(editor)).toBe(foldedTail.slice(6))
})

function oneWordFold() {
  const editor = open('heading\n  hidden', { plugins: [folding({ gutter: false })] })
  expect(editor.dispatchCommand('fold')).toBe(true)
  return editor
}

test.runIf(nativeMacMotions).each([
  ['Control+Shift+e', 0],
  ['Control+Shift+f', 6],
] as const)('macOS native extension %s keeps folded content', async (key, head) => {
  const editor = oneWordFold()
  editor.setSelection(0, head)
  await commands.proofKeyPress(key)
  await expect
    .poll(() => editor.getSelections()[0], { timeout: 2000 })
    .toMatchObject({ anchorOffset: 0, headOffset: 7 })
  await commands.proofKeyPress('Backspace')
  expect(read(editor)).toBe('\n  hidden')
})

test.each(['native', 'touch'])(
  'an unannounced %s text range covering the mounted window leaves the hidden source alone',
  async (kind) => {
    const editor = oneWordFold()
    editor.setSelection(3)
    const node = editor.visibleRows[0]!.element.firstChild!
    if (kind === 'touch')
      node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    document.getSelection()!.setBaseAndExtent(node, 0, node, 7)
    if (kind === 'touch') node.dispatchEvent(new Event('contextmenu', { bubbles: true }))
    await expect.poll(() => editor.getSelections()[0]?.anchorOffset).toBe(0)
    expect(editor.getSelections()[0]!.headOffset).toBe(7)
    await commands.proofKeyPress('Backspace')
    expect(read(editor)).toBe('\n  hidden')
  },
)

test('menu Select All expands an existing header-only range with identical native endpoints', async () => {
  const editor = oneWordFold()
  editor.setSelection(0, 7)
  expect(document.execCommand('selectAll')).toBe(true)
  await expect.poll(() => editor.getSelections()[0]?.headOffset, { timeout: 1500 }).toBe(16)
  await commands.proofKeyPress('Backspace')
  expect(read(editor)).toBe('')
})

test('double-clicking editable padding beside a fold cannot select its hidden body', async () => {
  const editor = oneWordFold()
  editor.content.style.paddingLeft = '16px'
  await userEvent.dblClick(editor.content, { position: { x: 6, y: 10 } })
  await frame()
  await frame()
  const selection = editor.getSelections()[0]!
  expect(selection.endOffset).toBeLessThanOrEqual(7)
  if (server.browser !== 'firefox')
    expect(selection).toMatchObject({ startOffset: 0, endOffset: 7 })
  await commands.proofKeyPress('Backspace')
  expect(read(editor).endsWith('\n  hidden')).toBe(true)
})

function copySelection(editor: FixedRowEditor) {
  const clipboard = new DataTransfer()
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboard })
  editor.content.dispatchEvent(event)
  if (!event.defaultPrevented) return null
  return clipboard.getData('text/plain')
}

test('Mod+A in a read-only editor copies the entire document', async () => {
  const text = 'row\n'.repeat(5000)
  const editor = open(text, { readOnly: true })
  await commands.proofKeyPress(mod + '+a')
  expect(copySelection(editor)?.length).toBe(text.length)
})

test.runIf(server.browser !== 'firefox')(
  'read-only menu Select All confined to a view copies unmounted rows',
  async () => {
    const text = 'row\n'.repeat(5000)
    const editor = open(text, { readOnly: true })
    expect(document.execCommand('selectAll')).toBe(true)
    await expect
      .poll(() => editor.getSelections()[0]?.headOffset, { timeout: 2500 })
      .toBe(text.length)
    expect(copySelection(editor)?.length).toBe(text.length)
  },
)

test('a page-wide selection crossing a read-only view stays with the browser', async () => {
  const editor = open('row\n'.repeat(5000), { readOnly: true })
  const host = editor.scrollElement.parentElement!
  host.prepend('outside before')
  host.append('outside after')
  editor.setSelection(0, 3)
  expect(document.execCommand('selectAll')).toBe(true)
  await frame()
  expect(document.getSelection()?.toString()).toContain('outside after')
  expect(copySelection(editor)).toBeNull()
})
