import { describe, expect, it } from 'vitest'
import {
  applyTextBufferEditGroup,
  createDocumentSession,
  createEditorBufferSession,
  createEditorTextBuffer,
  createPieceTableSnapshot,
  resolveSelection,
  SelectionAffinity,
  type EditorBufferSession,
} from '../index'
import { createDocumentLogicalRevisionScope, lastAddedSelectionIndex } from '../internals'

type Session = Pick<EditorBufferSession, 'getSelections' | 'getSnapshot'>

/** `abXYZc`, where XYZ was typed after the original b. */
function typedBetween(): EditorBufferSession {
  const session = createEditorBufferSession(createEditorTextBuffer('abc'))
  session.setSelection(2)
  session.applyText('XYZ')
  session.breakTypingRun()
  return session
}

function peerOf(session: EditorBufferSession): EditorBufferSession {
  return createEditorBufferSession(session.buffer)
}

function offsets(session: Session): number[][] {
  const snapshot = session.getSnapshot()
  return session.getSelections().selections.map((selection) => {
    const { anchorOffset, headOffset } = resolveSelection(snapshot, selection)
    return [anchorOffset, headOffset]
  })
}

const deleteB = { from: 1, to: 2, text: '' }

describe('selections beside a deletion', () => {
  it('leaves the caret where the text was deleted', () => {
    const session = typedBetween()
    session.setSelection(1)

    const change = session.applyEdits([deleteB])

    expect(offsets(session)).toEqual([[1, 1]])
    expect(change.selections).toBe(session.getSelections())
    session.applyText('!')
    expect(session.materializeFullText()).toBe('a!XYZc')
  })

  it('keeps a selection on its own letter', () => {
    const session = createDocumentSession('abc')
    session.setSelection(0)
    session.applyText('XY')
    session.setSelection(3, 4)

    session.applyEdits([{ from: 2, to: 3, text: '' }])

    expect(offsets(session)).toEqual([[2, 3]])
    session.applyText('!')
    expect(session.materializeFullText()).toBe('XY!c')
  })

  it('keeps identity, direction, affinity and the primary while one endpoint moves', () => {
    const session = typedBetween()
    session.setSelection(1, 1, { affinity: SelectionAffinity.before })
    session.addSelection(6, 5)
    const before = session.getSelections()
    const [caret, range] = before.selections

    session.applyEdits([deleteB])

    const after = session.getSelections()
    expect(offsets(session)).toEqual([
      [1, 1],
      [5, 4],
    ])
    expect(after.selections[0]).toMatchObject({
      id: caret!.id,
      affinity: SelectionAffinity.before,
    })
    // The range lost nothing, so its anchors are the ones it had.
    expect(after.selections[1]).toBe(range)
    expect(lastAddedSelectionIndex(after)).toBe(lastAddedSelectionIndex(before))
  })

  it('uses explicit selections as given', () => {
    const session = typedBetween()
    session.setSelection(1)
    session.applyEdits([deleteB], { selection: { anchor: 3, head: 2 } })
    expect(offsets(session)).toEqual([[3, 2]])
  })

  it('restores recorded selections through undo and redo', () => {
    const session = typedBetween()
    session.setSelection(1)
    const before = session.getSelections()
    session.applyEdits([deleteB])
    const after = session.getSelections()

    session.undo()
    expect(session.getSelections()).toBe(before)
    expect(offsets(session)).toEqual([[1, 1]])
    session.redo()
    expect(session.getSelections()).toBe(after)
    expect(offsets(session)).toEqual([[1, 1]])
  })

  it('maps an implicit selection once in an edit group', () => {
    const session = typedBetween()
    const peer = peerOf(session)
    session.setSelection(1)
    peer.setSelection(1)
    applyTextBufferEditGroup([
      {
        buffer: session.buffer,
        expectedSnapshot: session.getSnapshot(),
        expectedRevision: session.buffer.getRevision(),
        expectedSyncPoint: session.buffer.getDocumentSyncPoint(),
        sourceView: session.view,
        edits: [{ from: 0, to: 2, text: 'long' }],
        logicalRevisionCount: 1,
        logicalRevisionScope: createDocumentLogicalRevisionScope(),
      },
    ])
    expect(session.materializeFullText()).toBe('longXYZc')
    expect([offsets(session), offsets(peer)]).toEqual([[[4, 4]], [[4, 4]]])
  })
})

describe('selections in another view', () => {
  it.each([
    ['an edit', (session: EditorBufferSession) => session.applyEdits([deleteB])],
    [
      'Backspace',
      (session: EditorBufferSession) => {
        session.setSelection(2)
        session.backspace()
      },
    ],
    [
      'skipped history',
      (session: EditorBufferSession) => session.applyEdits([deleteB], { history: 'skip' }),
    ],
  ])('stay beside text deleted by %s', (_name, remove) => {
    const session = typedBetween()
    const peer = peerOf(session)
    peer.setSelection(1)
    const published: number[][][] = []
    session.buffer.subscribe(() => published.push(offsets(peer)))

    remove(session)

    expect(session.materializeFullText()).toBe('aXYZc')
    expect(offsets(peer)).toEqual([[1, 1]])
    expect(published).toEqual([[[1, 1]]])
    peer.applyText('!')
    expect(session.materializeFullText()).toBe('a!XYZc')
  })

  it('return into restored text, and leave it again on redo', () => {
    const session = createEditorBufferSession(createEditorTextBuffer('one word end'))
    const peer = peerOf(session)
    peer.setSelection(5, 7)
    session.applyEdits([{ from: 4, to: 8, text: 'X' }])
    session.applyEdits([{ from: 0, to: 4, text: '' }])
    expect(offsets(peer)).toEqual([[0, 1]])

    session.undo()
    expect(offsets(peer)).toEqual([[4, 5]])
    session.undo()
    expect(offsets(peer)).toEqual([[5, 7]])
    session.redo()
    expect(offsets(peer)).toEqual([[4, 5]])
  })

  it('return one step at a time when the text after a caret went in steps', () => {
    const session = createEditorBufferSession(createEditorTextBuffer('abcd'))
    const peer = peerOf(session)
    peer.setSelection(1)
    session.applyEdits([deleteB])
    session.applyEdits([deleteB])

    session.undo()
    expect(session.materializeFullText()).toBe('acd')
    expect(offsets(peer)).toEqual([[1, 1]])
    session.undo()
    expect(offsets(peer)).toEqual([[1, 1]])
  })

  it('return to a word at the end of the document', () => {
    const session = createEditorBufferSession(createEditorTextBuffer('a word!'))
    const peer = peerOf(session)
    session.applyEdits([{ from: 6, to: 7, text: '' }])
    peer.setSelection(2, 6)
    session.applyEdits([{ from: 2, to: 6, text: '' }])
    expect(offsets(peer)).toEqual([[2, 2]])
    session.undo()
    expect(offsets(peer)).toEqual([[2, 6]])
  })

  it.each([
    { edge: 'end', text: 'abcX', held: [2, 3], typedAt: 4, deletedText: 'abcY', typed: 'ab!Y' },
    { edge: 'start', text: 'Xabc', held: [0, 1], typedAt: 0, deletedText: 'Yabc', typed: 'Y!bc' },
  ])(
    'leave out text typed beside a deletion at the document $edge',
    ({ text, held, typedAt, deletedText, typed }) => {
      const session = createEditorBufferSession(createEditorTextBuffer(text))
      const peer = peerOf(session)
      const deleteX = () => {
        const from = session.materializeFullText().indexOf('X')
        session.applyEdits([{ from, to: from + 1, text: '' }])
      }
      deleteX()
      peer.setSelection(held[0]!, held[1]!)
      session.undo()
      session.applyEdits([{ from: typedAt, to: typedAt, text: 'Y' }])

      // The selected letter survives, but the X its outer endpoint was beside doesn't.
      deleteX()

      expect(session.materializeFullText()).toBe(deletedText)
      peer.applyText('!')
      expect(session.materializeFullText()).toBe(typed)
    },
  )

  it('return to their letter when two replacements that touch are undone', () => {
    const session = createEditorBufferSession(createEditorTextBuffer('abcd'))
    const peer = peerOf(session)
    peer.setSelection(2, 3)
    session.applyEdits([
      { from: 0, to: 1, text: 'X' },
      { from: 1, to: 3, text: 'Y' },
    ])

    session.undo()

    expect(offsets(peer)).toEqual([[2, 3]])
  })

  it('ignore text typed on another branch of history', () => {
    const session = createEditorBufferSession(createEditorTextBuffer('one two'))
    const peer = peerOf(session)
    session.applyEdits([{ from: 3, to: 3, text: 'ABCD' }])
    peer.setSelection(5)
    session.undo()
    expect(offsets(peer)).toEqual([[3, 3]])

    // This text gets the buffer id that ABCD had.
    session.applyEdits([{ from: 7, to: 7, text: 'wxyz' }])
    session.applyEdits([{ from: 0, to: 1, text: '' }])
    session.undo()
    expect(offsets(peer)).toEqual([[3, 3]])
  })

  it('follow undo past a reconcile', () => {
    const session = createEditorBufferSession(createEditorTextBuffer('one two'))
    const peer = peerOf(session)
    session.applyEdits([{ from: 0, to: 0, text: 'zero ' }])
    session.reconcile(createPieceTableSnapshot('0 one two'), [], {
      edits: [{ from: 0, to: 4, text: '0' }],
    })
    peer.setSelection(6, 9)

    session.undo()
    expect(session.materializeFullText()).toBe('one two')
    expect(offsets(peer)).toEqual([[4, 7]])
  })

  it('follow a history checkout', () => {
    const session = typedBetween()
    const typed = session.buffer.getHistoryGraph().currentId
    const peer = peerOf(session)
    session.applyEdits([deleteB])
    const deleted = session.buffer.getHistoryGraph().currentId
    session.buffer.checkoutHistoryState(typed, session.view)
    peer.setSelection(1)

    session.buffer.checkoutHistoryState(deleted, session.view)

    expect(session.materializeFullText()).toBe('aXYZc')
    expect(offsets(peer)).toEqual([[1, 1]])
  })

  it.each([
    {
      name: 'one deletion',
      text: 'ab',
      other: { from: 2, to: 2, text: '!' },
      letter: [1, 2],
      edits: [{ from: 0, to: 2, text: '' }],
    },
    {
      name: 'a deletion and a replacement that touch',
      text: 'abc',
      other: { from: 3, to: 3, text: 'de' },
      letter: [2, 3],
      edits: [
        { from: 1, to: 4, text: '' },
        { from: 4, to: 5, text: 'Y' },
      ],
    },
  ])('return to their letter on a checkout past $name', ({ text, other, letter, edits }) => {
    const session = createEditorBufferSession(createEditorTextBuffer(text))
    session.applyEdits([other])
    const peer = peerOf(session)
    peer.setSelection(letter[0]!, letter[1]!)
    session.applyEdits(edits)

    session.buffer.checkoutHistoryState(0)

    expect(session.materializeFullText()).toBe(text)
    expect(offsets(peer)).toEqual([letter])
  })

  it('stay on text that two branches of history share', () => {
    const session = createEditorBufferSession(createEditorTextBuffer(''))
    session.applyText('one two three')
    const shared = session.buffer.getHistoryGraph().currentId
    session.applyEdits([{ from: 0, to: 3, text: 'ONE' }])
    session.applyEdits([{ from: 8, to: 13, text: 'THREE' }])
    const left = session.buffer.getHistoryGraph().currentId
    session.buffer.checkoutHistoryState(shared)
    session.applyEdits([{ from: 0, to: 0, text: '> ' }])
    const peer = peerOf(session)
    peer.setSelection(6, 9)

    session.buffer.checkoutHistoryState(left)

    expect(session.materializeFullText()).toBe('ONE two THREE')
    expect(offsets(peer)).toEqual([[4, 7]])
  })

  it('stay behind a letter that came back before the one they held', () => {
    const session = createEditorBufferSession(createEditorTextBuffer('a12b'))
    const { buffer } = session
    const stateAfter = (deletion: { from: number; to: number }) => {
      buffer.checkoutHistoryState(0)
      session.applyEdits([{ ...deletion, text: '' }])
      return buffer.getHistoryGraph().currentId
    }
    const withoutBoth = stateAfter({ from: 1, to: 3 })
    const withoutFirst = stateAfter({ from: 1, to: 2 })
    buffer.checkoutHistoryState(0)
    const peer = peerOf(session)
    peer.setSelection(1)

    buffer.checkoutHistoryState(withoutBoth)
    buffer.checkoutHistoryState(withoutFirst)
    expect(session.materializeFullText()).toBe('a2b')
    expect(offsets(peer)).toEqual([[2, 2]])
    buffer.checkoutHistoryState(0)
    expect(offsets(peer)).toEqual([[3, 3]])
  })

  it('keep the same set while nothing they hold is deleted', () => {
    const session = typedBetween()
    const peer = peerOf(session)
    peer.setSelection(5)
    const held = peer.getSelections()
    session.applyText('typed')
    session.applyEdits([deleteB])
    expect(peer.getSelections()).toBe(held)
  })
})

it('reconciles insertions and a replacement that share an offset', () => {
  const session = createDocumentSession('abcdef')
  session.setSelection(3)
  const edits = [
    { from: 2, to: 2, text: 'XX' },
    { from: 2, to: 4, text: 'Q' },
  ]
  session.reconcile(createPieceTableSnapshot('abXXQef'), [], { edits })
  expect(offsets(session)).toEqual([[5, 5]])
})
