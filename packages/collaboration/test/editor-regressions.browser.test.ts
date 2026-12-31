import { afterEach, expect, test } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import { applyBatchToPieceTable, materializePieceTableFullText } from '@singapore-editor/textbuffer'
import { createEditorBufferSession } from '@singapore-editor/core'
import { CollaborationDocument } from '../src/document'
import { createCollaborationPlugin } from '../src/editor'
import { CollaborationSession } from '../src/index'
import { EditorRoom } from './editor-fixture'
let room: EditorRoom | undefined
const standalone: Editor[] = []
afterEach(() => {
  room?.dispose()
  room = undefined
  for (const editor of standalone.splice(0)) editor.dispose()
  document.body.replaceChildren()
})
const text = (editor: Editor) => editor.getTextSnapshot().materializeFullText()
function mount(initial: string) {
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor(element, { defaultText: initial })
  standalone.push(editor)
  return editor
}

test('review: adversarial author A undo preserves B typing inside A text', () => {
  room = new EditorRoom(2, 'seed')
  room.editors[0]!.edit({ from: 4, to: 4, text: 'AX' })
  room.flush()
  room.editors[1]!.edit({ from: 5, to: 5, text: 'b' })
  room.editors[0]!.dispatchCommand('undo')
  room.flush()
  expect(room.texts()).toEqual(['seedb', 'seedb'])
  room.editors[0]!.dispatchCommand('redo')
  room.flush()
  expect(room.texts()).toEqual(['seedAbX', 'seedAbX'])
})

test('review: multi-cursor batch converges and undoes once', () => {
  room = new EditorRoom(2, 'abcd')
  room.editors[0]!.edit([
    { from: 0, to: 0, text: 'X' },
    { from: 4, to: 4, text: 'Y' },
  ])
  room.flush()
  expect(room.texts()).toEqual(['XabcdY', 'XabcdY'])
  room.editors[0]!.dispatchCommand('undo')
  room.flush()
  expect(room.texts()).toEqual(['abcd', 'abcd'])
})

test('review: anonymous setText replacement survives', () => {
  room = new EditorRoom(2, 'old')
  room.editors[0]!.setText('new')
  expect(text(room.editors[0]!)).toBe('new')
})

test('review: same-start insertion and replacement matches ordinary editor', () => {
  room = new EditorRoom(2, 'ab')
  const native = mount('ab')
  const edits = [
    { from: 0, to: 0, text: 'X' },
    { from: 0, to: 1, text: 'Y' },
  ]
  native.edit(edits)
  room.editors[0]!.edit(edits)
  room.flush()
  expect(text(native)).toBe('XYb')
  expect(room.texts()).toEqual(['XYb', 'XYb'])
})

test('review: failed batch is atomic in participant and editor', () => {
  room = new EditorRoom(2, '😀ab')
  expect(() =>
    room!.editors[0]!.edit([
      { from: 4, to: 4, text: 'X' },
      { from: 1, to: 2, text: '\ud800' },
    ]),
  ).toThrow()
  expect(text(room.editors[0]!)).toBe('😀ab')
  expect(room.connections[0]!.document.engine.text()).toBe('😀ab')
  expect(room.connections[0]!.document.participant.state().pending).toEqual([])
  expect(room.connections[0]!.document.participant.undoManager.state().undo).toEqual([])
  room.editors[0]!.edit({ from: 4, to: 4, text: 'ok' })
  room.flush()
  expect(room.texts()).toEqual(['😀abok', '😀abok'])
  room.editors[0]!.dispatchCommand('undo')
  room.flush()
  expect(room.texts()).toEqual(['😀ab', '😀ab'])
})

test('review: syncText supports valid emoji replacement', () => {
  room = new EditorRoom(2, '😀')
  expect(() => room!.editors[0]!.syncText('😁')).not.toThrow()
  room.flush()
  expect(room.texts()).toEqual(['😁', '😁'])
})

const deleteThumbsUp = {
  edit: (editor: Editor) => editor.edit({ from: 1, to: 3, text: '' }),
  syncText: (editor: Editor) => editor.syncText('x👎y'),
  replaceText: (editor: Editor) => editor.replaceText('x👎y'),
}

test.each(['edit', 'syncText', 'replaceText'] as const)(
  'deleting one of two neighbouring emoji with %s reaches the peer and keeps its typing',
  (method) => {
    room = new EditorRoom(2, 'x👍👎y')
    deleteThumbsUp[method](room.editors[0]!)
    room.flush()
    expect(room.texts()).toEqual(['x👎y', 'x👎y'])
    room.editors[1]!.edit({ from: 4, to: 4, text: '!' })
    room.flush()
    expect(room.texts()).toEqual(['x👎y!', 'x👎y!'])
  },
)

test.each([
  ['a high half before the change', '\ud800a', '\ud800b'],
  ['a high half after the change', 'a\ud800', 'b\ud800'],
  ['a low half before the change', '\udc00a', '\udc00b'],
  ['a low half after the change', 'a\udc00', 'b\udc00'],
  ['halves on both sides', '\ud800a\udc00', '\ud800b\udc00'],
  ['a high half before an insertion', '\ud800', '\ud800b'],
  ['a high half before a deletion', '\ud800a', '\ud800'],
  ['a low half after an insertion', '\udc00', 'b\udc00'],
  ['a low half after a deletion', 'a\udc00', '\udc00'],
  ['a high half between a pair and the change', '👍\ud83da', '👍\ud83db'],
  ['a low half between the change and a pair', 'a\udc4d👎', 'b\udc4d👎'],
])('an unchanged lone half stays out of the edit: %s', (_name, before, after) => {
  for (const method of ['syncText', 'replaceText'] as const) {
    room = new EditorRoom(2, before)
    room.editors[0]![method](after)
    room.flush()
    expect(room.texts()).toEqual([after, after])
    room.dispose()
    room = undefined
  }
})

test('review: native undo after detachment publishes matching inverse and preserves remote insertion', () => {
  const editor = mount('seed')
  editor.edit({ from: 4, to: 4, text: 'own' })
  const host = new CollaborationSession({
    peer: 'a',
    room: 'r',
    document: 'd',
    epoch: 'e',
    text: 'seedown',
    clock: 'manual',
  })
  const plugin = createCollaborationPlugin({ host })
  const participation = editor.add(plugin)
  const remote = new CollaborationDocument({
    peer: 'b',
    document: 'd',
    epoch: 'e',
    text: 'seedown',
  })
  host.document.apply(
    remote.sequence(remote.participant.local({ offset: 7, deleteCount: 0, text: 'remote' })),
  )
  expect(text(editor)).toBe('seedownremote')
  participation.dispose()
  const before = editor.getBufferSession()!.getSnapshot()
  let edits: readonly import('@singapore-editor/textbuffer').PieceTableEdit[] | undefined
  editor.getBufferSession()!.buffer.subscribe((event) => {
    if (event.change.kind === 'undo') edits = event.change.edits
  })
  editor.dispatchCommand('undo')
  if (edits)
    expect(materializePieceTableFullText(applyBatchToPieceTable(before, edits))).toBe(text(editor))
  expect(text(editor)).toBe('seedownremote')
  editor.dispatchCommand('redo')
  expect(text(editor)).toBe('seedownremote')
})

test('review: branch install retains origins before replaying pending dependent', () => {
  const losing = new CollaborationDocument({ peer: 'b', document: 'd', epoch: 'e', text: 'seed' })
  losing.sequence(losing.participant.local({ offset: 4, deleteCount: 0, text: 'A' }))
  losing.participant.local({ offset: 5, deleteCount: 0, text: 'B' })
  expect(() => losing.install([])).not.toThrow()
})

test('review: history skip is honored in collaborative undo', () => {
  room = new EditorRoom(2, 'seed')
  room.editors[0]!.edit({ from: 4, to: 4, text: 'skip' }, { history: 'skip' })
  room.flush()
  room.editors[0]!.dispatchCommand('undo')
  room.flush()
  expect(room.texts()).toEqual(['seedskip', 'seedskip'])
})

test('review: public canUndo reflects selective history', () => {
  room = new EditorRoom(2, 'seed')
  room.editors[0]!.edit({ from: 4, to: 4, text: 'A' })
  room.flush()
  expect(room.editors[0]!.getState().canUndo).toBe(true)
  room.editors[0]!.dispatchCommand('undo')
  room.flush()
  expect(room.editors[0]!.getState().canRedo).toBe(true)
})

test('review: session retains one confirmation object per edit, shared by tip histories', () => {
  room = new EditorRoom(1)
  for (let key = 0; key < 100; key++) {
    room.editors[0]!.edit({ from: key, to: key, text: 'a' })
    room.flush(1)
  }
  const { histories } = room.connections[0]!.session as unknown as {
    readonly histories: Map<string, readonly object[]>
  }
  const objects = new Set([...histories.values()].flat())
  console.log(
    'review history counts',
    JSON.stringify({ edits: 100, tips: histories.size, retainedRecords: objects.size }),
  )
  expect(objects.size).toBeLessThanOrEqual(100)
  expect(
    [...histories.values()].reduce((sum, history) => sum + history.length, 0),
  ).toBeLessThanOrEqual(100)
})

test('failed competing binding leaves the existing author and shared buffer unchanged', () => {
  room = new EditorRoom(1, 'seed')
  room.editors[0]!.edit({ from: 4, to: 4, text: 'live' })
  room.flush()
  const second = mount('seed')
  second.attachSession(createEditorBufferSession(room.editors[0]!.getBufferSession()!.buffer))
  let ready = false
  second.add(
    createCollaborationPlugin({
      host: new CollaborationSession({
        peer: 'fresh-peer',
        room: 'test-room',
        document: 'test-document',
        epoch: 'test-epoch',
        text: 'seed',
        clock: 'manual',
      }),
      onReady() {
        ready = true
      },
    }),
  )
  expect(ready).toBe(false)
  expect(text(second)).toBe('seedlive')
  expect(room.texts()).toEqual(['seedlive'])
  room.editors[0]!.edit({ from: 8, to: 8, text: 'more' })
  room.flush()
  expect(text(second)).toBe('seedlivemore')
  expect(room.connections[0]!.document.engine.text()).toBe('seedlivemore')
})

test('a repaired surrogate seam within a batch remains a valid whole-pair edit', () => {
  room = new EditorRoom(2, '😀ab')
  room.editors[0]!.edit([
    { from: 4, to: 4, text: 'X' },
    { from: 1, to: 2, text: '\ude01' },
  ])
  room.flush()
  expect(room.texts()).toEqual(['😁abX', '😁abX'])
})

test('split rejoin recovers confirmed losing origins before mid-election typing', () => {
  room = new EditorRoom(2, 'seed')
  const a = room.connections[0]!.session
  const b = room.connections[1]!.session
  a.disconnect(b.peer)
  b.disconnect(a.peer)
  room.flush()
  room.editors[0]!.edit({ from: 4, to: 4, text: 'A' })
  room.flush()
  room.editors[1]!.edit({ from: 0, to: 0, text: 'X' })
  room.flush()
  room.editors[1]!.edit({ from: 0, to: 0, text: 'Y' })
  room.flush()
  a.connect(b.peer)
  b.connect(a.peer)
  room.editors[0]!.edit({ from: 5, to: 5, text: 'B' })
  room.flush()
  expect(room.texts()).toEqual(['YXseedAB', 'YXseedAB'])
  expect(room.connections[0]!.document.participant.state().pending).toEqual([])
  expect(room.connections[0]!.document.participant.state().blocked).toEqual([])
})

test('participant departure drains pending typing before closing its session', () => {
  room = new EditorRoom(2, 'seed')
  room.editors[1]!.edit({ from: 4, to: 4, text: 'departure' })
  room.connections[1]!.session.leave()
  room.flush()
  expect(room.connections[1]!.session.status).toBe('left')
  expect(room.texts()).toEqual(['seeddeparture', 'seeddeparture'])
})

test('detached native Undo and Redo use the merged text as their fresh base', () => {
  room = new EditorRoom(2, 'seed')
  room.editors[0]!.edit({ from: 4, to: 4, text: 'own' })
  room.flush()
  room.editors[1]!.edit({ from: 7, to: 7, text: 'remote' })
  room.flush()
  const editor = room.editors[0]!
  editor.update({ plugins: [] })
  editor.edit({ from: 13, to: 13, text: 'native' })
  editor.dispatchCommand('undo')
  expect(text(editor)).toBe('seedownremote')
  editor.dispatchCommand('redo')
  expect(text(editor)).toBe('seedownremotenative')
})

test('same-start insertions keep their native order when both ranges are empty', () => {
  room = new EditorRoom(2, 'ab')
  const native = mount('ab')
  const edits = [
    { from: 0, to: 0, text: 'X' },
    { from: 0, to: 0, text: 'Z' },
  ]
  native.edit(edits)
  room.editors[0]!.edit(edits)
  room.flush()
  expect(text(native)).toBe('ZXab')
  expect(room.texts()).toEqual([text(native), text(native)])
})

test('constructor plugins retain authorship on the initialized default-text buffer', () => {
  room = new EditorRoom(2, 'seed')
  for (const [index, editor] of room.editors.entries()) {
    expect(editor.getBufferSession()!.getSnapshot()).toBe(
      room.connections[index]!.document.engine.snapshot().buffer,
    )
  }
  room.editors[0]!.edit({ from: 4, to: 4, text: 'live' })
  room.flush()
  expect(room.texts()).toEqual(['seedlive', 'seedlive'])
})
