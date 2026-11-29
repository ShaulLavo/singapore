import { afterEach, expect, it, vi } from 'vitest'
import { Editor, type EditorChangeHandler, type EditorSaveCheckpoint } from '@singapore-editor/core'
import {
  createDocumentSession,
  createEditorBufferSession,
  createEditorTextBuffer,
  type DocumentSessionChange,
} from '@singapore-editor/core/document'

const editors: Editor[] = []

function mountEditor(onChange = vi.fn()): Editor {
  const editor = new Editor(document.body.appendChild(document.createElement('div')), { onChange })
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
})

it('keeps edits made during a save dirty on the plain editor path', () => {
  const editor = mountEditor()
  editor.setText('a')
  const session = editor.getBufferSession()!
  session.applyText('b')
  const checkpoint: EditorSaveCheckpoint = session.captureSaveCheckpoint()
  session.breakTypingRun()
  session.applyText('c')

  session.markClean(checkpoint)

  expect(checkpoint.textSnapshot.materializeFullText()).toBe('ab')
  expect(editor.materializeFullText()).toBe('abc')
  expect(editor.getState().isDirty).toBe(true)
  expect(session.undo().isDirty).toBe(false)
  expect(editor.materializeFullText()).toBe('ab')
  expect(session.redo().isDirty).toBe(true)
})

it('compares branch and recreated text with the saved snapshot', () => {
  const buffer = createEditorTextBuffer('a')
  const session = createEditorBufferSession(buffer)
  session.applyText('b')
  const savedBranch = buffer.getHistoryGraph().currentId
  const checkpoint = buffer.captureSaveCheckpoint()
  session.undo()
  session.applyText('c')

  buffer.markClean(checkpoint)

  expect(session.isDirty()).toBe(true)
  expect(buffer.checkoutHistoryState(savedBranch).isDirty).toBe(false)
  session.undo()
  expect(session.applyText('b').isDirty).toBe(false)
})

it('can mark a captured snapshot clean after its undo history is cleared', () => {
  const buffer = createEditorTextBuffer('a')
  const session = createEditorBufferSession(buffer)
  session.applyText('b')
  const checkpoint = buffer.captureSaveCheckpoint()
  session.applyText('c')
  buffer.clearHistory()

  buffer.markClean(checkpoint)

  expect(session.isDirty()).toBe(true)
  expect(session.canUndo()).toBe(false)
  session.setSelection(3)
  expect(session.backspace().isDirty).toBe(false)
})

it('rejects foreign and fabricated checkpoints without changing the saved baseline', () => {
  const buffer = createEditorTextBuffer('a')
  const session = createEditorBufferSession(buffer)
  const foreign = createDocumentSession('ab').captureSaveCheckpoint()
  session.applyText('b')
  const checkpoint = buffer.captureSaveCheckpoint()
  const listener = vi.fn()
  const unsubscribe = buffer.subscribe(listener)

  try {
    expect(() => buffer.markClean(foreign)).toThrow(TypeError)
    expect(() => buffer.markClean({ ...checkpoint })).toThrow(TypeError)
    expect(buffer.isDirty()).toBe(true)
    expect(listener).not.toHaveBeenCalled()
    expect(session.undo().isDirty).toBe(false)
  } finally {
    unsubscribe()
  }
})

it('notifies both attached views once without producing content changes', () => {
  const buffer = createEditorTextBuffer('a')
  const firstSession = createEditorBufferSession(buffer)
  const secondSession = createEditorBufferSession(buffer)
  const firstChange = vi.fn()
  const secondChange = vi.fn()
  const sessionChange = vi.fn()
  const contributionUpdate = vi.fn()
  const first = mountEditor(firstChange)
  const second = mountEditor(secondChange)
  first.addPlugin({
    activate: (context) =>
      context.registerViewContribution({
        createContribution: () => ({ update: contributionUpdate, dispose() {} }),
      }),
  })
  first.attachSession(firstSession, { onChange: sessionChange })
  second.attachSession(secondSession)
  firstSession.applyText('b')
  const checkpoint = firstSession.captureSaveCheckpoint()
  firstSession.breakTypingRun()
  firstSession.applyText('c')
  const revision = buffer.getRevision()
  const syncPoint = buffer.getDocumentSyncPoint()
  const snapshot = buffer.getTextSnapshot()
  const selections = secondSession.getSelections()
  firstChange.mockClear()
  secondChange.mockClear()
  sessionChange.mockClear()
  contributionUpdate.mockClear()

  secondSession.markClean(checkpoint)
  firstSession.markClean(checkpoint)

  expect(firstChange).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ isDirty: true }),
    expect.objectContaining({
      kind: 'save-checkpoint',
      edits: [],
      transaction: null,
      isDirty: true,
      logicalRevisionCount: 0,
      textSnapshot: snapshot,
    }),
  )
  expect(secondChange).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ isDirty: true }),
    expect.objectContaining({ kind: 'save-checkpoint', selections }),
  )
  expect(sessionChange).toHaveBeenCalledTimes(1)
  expect(contributionUpdate).not.toHaveBeenCalled()
  expect(buffer.getRevision()).toBe(revision)
  expect(buffer.getDocumentSyncPoint()).toBe(syncPoint)
  expect(buffer.getTextSnapshot()).toBe(snapshot)
  expect(secondSession.getSelections()).toBe(selections)

  firstSession.markClean()
  expect(firstChange).toHaveBeenCalledTimes(2)
  expect(secondChange).toHaveBeenCalledTimes(2)
  expect(first.getState().isDirty).toBe(false)
  expect(second.getState().isDirty).toBe(false)
  expect(secondSession.undo().isDirty).toBe(true)
})

it('coalesces a save checkpoint with edits in the same editor operation', () => {
  const onChange = vi.fn()
  const editor = mountEditor(onChange)
  editor.setText('a')
  const session = editor.getBufferSession()!
  onChange.mockClear()

  editor.runInOperation(() => {
    session.applyText('b')
    editor.setSelection(0)
    session.markClean()
    expect(onChange).not.toHaveBeenCalled()
  })

  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ isDirty: false, cursor: { row: 0, column: 0 } }),
    expect.objectContaining({
      kind: 'edit',
      isDirty: false,
      edits: [{ from: 1, to: 1, text: 'b' }],
      logicalRevisionCount: 1,
      transaction: expect.any(Object),
      timings: expect.arrayContaining([
        expect.objectContaining({ name: 'editor.syncDomSelection' }),
        expect.objectContaining({ name: 'editor.bufferChange' }),
      ]),
    }),
  )
})

it('delivers each shared view selection from before buffer dispatch', () => {
  const buffer = createEditorTextBuffer('aaaa')
  const firstSession = createEditorBufferSession(buffer)
  const secondSession = createEditorBufferSession(buffer)
  secondSession.setSelection(1)
  const first = mountEditor()
  const onChange = vi.fn<EditorChangeHandler>()
  const second = mountEditor(onChange)
  first.attachSession(firstSession, {
    onChange: (change) => {
      if (change.kind !== 'edit' || change.textSnapshot.length !== 5) return
      firstSession.markClean()
      firstSession.applyEdits([{ from: 5, to: 5, text: 'YY' }])
      second.setSelection(3)
    },
  })
  second.attachSession(secondSession)
  onChange.mockClear()

  firstSession.applyEdits([{ from: 4, to: 4, text: 'X' }])

  expect(
    onChange.mock.calls.map(([state, change]) => [change?.kind, state.length, state.cursor.column]),
  ).toEqual([
    ['edit', 5, 1],
    ['save-checkpoint', 5, 1],
    ['edit', 7, 1],
    ['selection', 7, 3],
  ])
  expect(second.getState().cursor.column).toBe(3)
})

it.each([
  { kind: 'edit', chainedCheckpoint: false, expectedKinds: ['edit', 'edit', 'selection'] },
  {
    kind: 'save-checkpoint',
    chainedCheckpoint: false,
    expectedKinds: ['edit', 'save-checkpoint', 'selection'],
  },
  {
    kind: 'edit',
    chainedCheckpoint: true,
    expectedKinds: ['edit', 'edit', 'save-checkpoint', 'selection'],
  },
] as const)(
  'delivers a batched selection against the committed state for $expectedKinds',
  ({ kind, chainedCheckpoint, expectedKinds }) => {
    const buffer = createEditorTextBuffer('aaaa')
    const firstSession = createEditorBufferSession(buffer)
    const secondSession = createEditorBufferSession(buffer)
    const first = mountEditor()
    const onChange = vi.fn<EditorChangeHandler>()
    const second = mountEditor(onChange)
    first.attachSession(firstSession, {
      onChange: (change) => {
        if (change.kind !== 'edit') return
        if (chainedCheckpoint && change.textSnapshot.length === 7) return firstSession.markClean()
        if (change.textSnapshot.length !== 5) return
        second.runInOperation(() => {
          second.setSelection(3)
          if (kind === 'edit') firstSession.applyEdits([{ from: 0, to: 0, text: 'YY' }])
          else firstSession.markClean()
        })
      },
    })
    second.attachSession(secondSession)
    onChange.mockClear()

    firstSession.applyEdits([{ from: 4, to: 4, text: 'X' }])

    const expectedText = kind === 'edit' ? 'YYaaaaX' : 'aaaaX'
    const expectedColumn = kind === 'edit' ? 5 : 3
    const expectedDirty = kind === 'edit' && !chainedCheckpoint
    expect(onChange.mock.calls.map(([, change]) => change?.kind)).toEqual(expectedKinds)
    const [state, selection] = onChange.mock.calls.at(-1)!
    expect(state).toMatchObject({
      length: expectedText.length,
      cursor: { row: 0, column: expectedColumn },
      isDirty: expectedDirty,
    })
    expect(state).toEqual(second.getState())
    expect(selection?.textSnapshot.materializeFullText()).toBe(expectedText)
    expect(selection?.isDirty).toBe(expectedDirty)
  },
)

it('captures a deferred selection before another view publishes a checkpoint and edit', () => {
  const buffer = createEditorTextBuffer('aaaa')
  const firstSession = createEditorBufferSession(buffer)
  const secondSession = createEditorBufferSession(buffer)
  const first = mountEditor()
  let appendOnSelection = true
  const onChange = vi.fn<EditorChangeHandler>((_state, change) => {
    if (change?.kind !== 'selection' || !appendOnSelection) return
    appendOnSelection = false
    firstSession.applyEdits([{ from: 4, to: 4, text: 'X' }])
  })
  const second = mountEditor(onChange)
  first.attachSession(firstSession, {
    onChange: (change) => {
      if (change.textSnapshot.length !== 5) return
      if (change.kind === 'edit') {
        second.setSelection(3)
        first.setSelection(1)
      }
      if (change.kind === 'selection') {
        firstSession.markClean()
        firstSession.applyEdits([{ from: 0, to: 0, text: 'YY' }])
      }
    },
  })
  second.attachSession(secondSession)
  onChange.mockClear()

  second.setSelection(0)

  const received = onChange.mock.calls.map(([state, change]) => [
    change?.kind,
    change?.textSnapshot.materializeFullText(),
    state.cursor.column,
    state.isDirty,
  ])
  expect(received.map(([kind]) => kind)).toEqual([
    'selection',
    'edit',
    'selection',
    'save-checkpoint',
    'edit',
  ])
  expect(received.slice(-3)).toEqual([
    ['selection', 'aaaaX', 3, true],
    ['save-checkpoint', 'aaaaX', 3, false],
    ['edit', 'YYaaaaX', 5, true],
  ])
  expect(second.getState()).toMatchObject({
    length: 7,
    cursor: { row: 0, column: 5 },
    isDirty: true,
  })
})

it('delivers an edit before a checkpoint marked by the session change callback', () => {
  const onChange = vi.fn()
  const editor = mountEditor(onChange)
  const session = createDocumentSession('a')
  const sessionChange = vi.fn((change: DocumentSessionChange) => {
    if (change.kind === 'edit') session.markClean(session.captureSaveCheckpoint())
  })
  editor.attachSession(session, { onChange: sessionChange })
  onChange.mockClear()
  sessionChange.mockClear()

  editor.edit({ from: 1, to: 1, text: 'b' })

  expect(sessionChange.mock.calls.map(([change]) => change.kind)).toEqual([
    'edit',
    'save-checkpoint',
  ])
  expect(onChange).toHaveBeenCalledTimes(2)
  expect(onChange).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ isDirty: true }),
    expect.objectContaining({ kind: 'edit', isDirty: true }),
  )
  expect(onChange).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ isDirty: false }),
    expect.objectContaining({ kind: 'save-checkpoint', isDirty: false }),
  )
  expect(editor.getState().isDirty).toBe(false)
})

it.each(['editor', 'session'] as const)(
  'delivers checkpoint state after an edit from %s',
  (entry) => {
    const onChange = vi.fn<EditorChangeHandler>()
    const editor = mountEditor(onChange)
    const session = createDocumentSession('a')
    const sessionChange = vi.fn((change: DocumentSessionChange) => {
      if (change.kind !== 'edit' || change.textSnapshot.materializeFullText() !== 'ab') return
      session.setSelection(0)
      session.markClean(session.captureSaveCheckpoint())
      session.setSelection(1)
      editor.edit({ from: 2, to: 2, text: 'c' })
    })
    const observe = (change: DocumentSessionChange | null) => [
      change?.kind,
      change?.textSnapshot.materializeFullText(),
      change?.isDirty,
    ]
    editor.attachSession(session, { onChange: sessionChange })
    onChange.mockClear()

    const edit = { from: 1, to: 1, text: 'b' }
    if (entry === 'editor') editor.edit(edit)
    else session.applyEdits([edit])

    const expected = [
      ['edit', 'ab', true],
      ['save-checkpoint', 'ab', false],
      ['edit', 'abc', true],
    ]
    expect(sessionChange.mock.calls.map(([change]) => observe(change))).toEqual(expected)
    expect(onChange.mock.calls.map(([, change]) => observe(change))).toEqual(expected)
    expect(onChange.mock.calls.map(([state]) => [state.length, state.isDirty])).toEqual([
      [2, true],
      [2, false],
      [3, true],
    ])
    expect(onChange.mock.calls[1]?.[0].cursor).toEqual({ row: 0, column: 0 })
    expect(editor.getState().isDirty).toBe(true)
  },
)
