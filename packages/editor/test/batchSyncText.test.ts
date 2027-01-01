import { expect, test } from 'vitest'
import {
  createEditorBufferSession,
  createEditorTextBuffer,
  createEditorViewSession,
} from '@singapore-editor/core'
import type { Editor } from '../src/editor'
import { createVisibleEditor } from './factories/visibleEditor'
import { setupEditorTestEnvironment } from './factories/editorTestEnvironment'

const { editors } = setupEditorTestEnvironment({ fakeTimers: true })

function sharedEditors(text: string) {
  const buffer = createEditorTextBuffer(text)
  const first = createVisibleEditor(document.body.appendChild(document.createElement('div')))
  const second = createVisibleEditor(document.body.appendChild(document.createElement('div')))
  editors.push(first, second)
  first.attachSession(createEditorBufferSession(buffer))
  second.attachSession(createEditorBufferSession(buffer))
  return [first, second] as const
}

test('a repeated change before both carets moves each past the whole change', () => {
  const [editor, other] = sharedEditors('ßßABCD')
  editor.setSelections([{ anchor: 4 }, { anchor: 5 }])
  other.setSelection(5, 3)
  editor.syncText('SSSSABCD')
  expect(editor.getSelections().map(({ headOffset }) => headOffset)).toEqual([6, 7])
  expect(other.getSelections()).toMatchObject([{ anchorOffset: 7, headOffset: 5 }])
  editor.insertText('!')
  expect(editor.getText()).toBe('SSSSAB!C!D')
})

test('sync applies changes between repeated replacements and keeps the middle caret active', () => {
  const editor = createVisibleEditor(document.body.appendChild(document.createElement('div')))
  editors.push(editor)
  editor.setText('xyz')
  editor.setSelections([{ anchor: 1 }, { anchor: 3 }, { anchor: 0 }])
  editor.insertText('a')
  editor.syncText('AXAYZA')
  expect(editor.getText()).toBe('AXAYZA')
  expect(editor.getSelections().map(({ headOffset }) => headOffset)).toEqual([3, 1, 6])
})

test.each([
  { typed: 'a', replacement: 'A' },
  { typed: 'ß', replacement: 'SS' },
])(
  'transforming $typed at every caret preserves the other view’s selection',
  ({ typed, replacement }) => {
    const [first, second] = sharedEditors('XYZ')
    first.setSelections([{ anchor: 3 }, { anchor: 0 }])
    second.setSelection(2, 1)
    first.insertText(typed)
    first.syncText(first.getText().toUpperCase())
    const length = replacement.length
    expect(first.getSelections().map(({ headOffset }) => headOffset)).toEqual([
      3 + 2 * length,
      length,
    ])
    expect(second.getSelections()).toMatchObject([
      { anchorOffset: 2 + length, headOffset: 1 + length },
    ])
    first.insertText('!')
    expect(second.getText()).toBe(`${replacement}!XYZ${replacement}!`)
    expect(first.undo()).toBe(true)
    expect(first.getText()).toBe(`${replacement}XYZ${replacement}`)
    expect(first.getSelections().map(({ headOffset }) => headOffset)).toEqual([
      3 + 2 * length,
      length,
    ])
  },
)

test('a parent transformation keeps the local caret and the other view’s selection', () => {
  const [first, second] = sharedEditors('AßBC')
  first.setSelection(2)
  second.setSelection(4, 3)
  first.syncText('ASSBC')
  expect(first.getSelections()).toMatchObject([{ anchorOffset: 3, headOffset: 3 }])
  expect(second.getSelections()).toMatchObject([{ anchorOffset: 5, headOffset: 4 }])
  expect(first.getState().canUndo).toBe(false)
  first.insertText('y')
  expect(second.getText()).toBe('ASSyBC')
  expect(first.undo()).toBe(true)
  expect(second.getText()).toBe('ASSBC')
})

test.each([
  { text: '👎\ud83dab', synced: '👍\udc4e👍ab' },
  { text: '👎\ud83da', synced: '👍\udc4e👍a' },
])('sync keeps the whole text when repeated changes would cut an emoji: $text', (example) => {
  const [editor, other] = sharedEditors(example.text)
  editor.setSelections([{ anchor: 2 }, { anchor: 4 }])
  editor.syncText(example.synced)
  expect(editor.getText()).toBe(example.synced)
  expect(other.getText()).toBe(example.synced)
})

const replaceSteps = {
  syncText: (editor: Editor, text: string) => editor.syncText(text),
  replaceText: (editor: Editor, text: string) => editor.replaceText(text),
  redo: (editor: Editor, text: string) => {
    editor.replaceText(text)
    editor.undo()
    editor.redo()
  },
}

type Placement = {
  readonly insertAt: number
  readonly selection: readonly [anchor: number, head: number]
  readonly step: keyof typeof replaceSteps
}

/** Replaces `from` after XYZ was typed beside it, then types over the selection. */
function replaceBesideInsertion(from: string, to: string, placement: Placement) {
  const { insertAt, selection, step } = placement
  const views = sharedEditors(`a${from}b`)
  const [first, second] = views
  first.edit({ from: insertAt, to: insertAt, text: 'XYZ' })
  for (const editor of views) editor.setSelection(...selection)

  replaceSteps[step](first, first.getText().replace(from, to))

  const selections = views.map((editor) =>
    editor.getSelections().map(({ anchorOffset, headOffset }) => [anchorOffset, headOffset]),
  )
  first.insertText('!')
  return { selections, text: second.getText().replace(to, '<new>') }
}

test.each<Placement>([
  { insertAt: 3, selection: [0, 1], step: 'syncText' },
  { insertAt: 3, selection: [0, 1], step: 'replaceText' },
  { insertAt: 3, selection: [0, 1], step: 'redo' },
  { insertAt: 3, selection: [1, 0], step: 'syncText' },
  { insertAt: 3, selection: [1, 1], step: 'syncText' },
  { insertAt: 1, selection: [6, 7], step: 'syncText' },
])('$step moves selection $selection beside a replaced emoji as beside letters', (placement) => {
  const emoji = replaceBesideInsertion('👍', '👎', placement)
  expect(emoji).toEqual(replaceBesideInsertion('QQ', 'RR', placement))
  expect(emoji.text).toContain('XYZ')
})

test.each([
  { text: 'XAbc!', revision: 3 },
  { text: 'Abc', revision: 3 },
  { text: 'XAbc', revision: 2 },
])('syncText uses the queued buffer contents when synchronizing to $text', ({ text, revision }) => {
  const buffer = createEditorTextBuffer('abc')
  const first = createVisibleEditor(document.body.appendChild(document.createElement('div')))
  let reentered = false
  const second = createVisibleEditor(document.body.appendChild(document.createElement('div')), {
    onChange: (_state, change) => {
      if (change?.kind !== 'edit' || reentered) return
      reentered = true
      second.edit([{ from: 0, to: 0, text: 'X' }])
      second.syncText(text)
    },
  })
  editors.push(first, second)
  for (const editor of editors) editor['view'].setScrollMetrics(0, 240, 640)
  first.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'first')))
  second.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'second')))

  first.edit([{ from: 0, to: 1, text: 'A' }])

  expect(buffer.materializeFullText()).toBe(text)
  expect(buffer.getRevision()).toBe(revision)
  for (const editor of editors) {
    expect(editor.materializeFullText()).toBe(text)
    expect(editor['view'].contentElement.textContent).toBe(text)
  }
})

test('snapshot-based edits use the current buffer while source publication is queued', () => {
  const buffer = createEditorTextBuffer('abc')
  const first = createVisibleEditor(document.body.appendChild(document.createElement('div')))
  let reentered = false
  let snapshotText: string | null = null
  const second = createVisibleEditor(document.body.appendChild(document.createElement('div')), {
    onChange: (_state, change) => {
      if (change?.kind !== 'edit' || reentered) return
      reentered = true
      second.edit({ from: 0, to: 0, text: 'PREFIX' })
      const snapshot = second.getTextSnapshot()
      snapshotText = snapshot.materializeFullText()
      second.edit({ from: snapshot.length, to: snapshot.length, text: '!' })
    },
  })
  editors.push(first, second)
  for (const editor of editors) editor['view'].setScrollMetrics(0, 240, 640)
  first.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'first')))
  second.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'second')))

  first.edit([{ from: 0, to: 1, text: 'A' }])

  expect(snapshotText).toBe('PREFIXAbc')
  expect(buffer.materializeFullText()).toBe('PREFIXAbc!')
  for (const editor of editors) expect(editor.getTextSnapshot()).toBe(buffer.getTextSnapshot())
})
