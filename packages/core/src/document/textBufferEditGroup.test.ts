import { expect, it, vi } from 'vitest'
import {
  applyBatchToPieceTable,
  applyTextBufferEditGroup,
  createEditorBufferSession,
  createEditorTextBuffer,
  createEditorViewSession,
  createPieceTableSnapshot,
  DocumentSessionChangeKind,
  EditorWorkScheduler,
  resolveSelection,
  SelectionAffinity,
  type EditorBufferSession,
  type EditorTextBufferChange,
  type EditorViewSession,
  type TextBufferEditTarget,
} from '../index'
import {
  afterPendingBufferChanges,
  createDocumentLogicalRevisionScope,
  createEditorDocumentSession,
  createEditorSnapshotBuffer,
  publishedSelectionForView,
  rotateDocumentSyncSegment,
  subscribeDocumentTransactions,
} from '../internals'
import { EditorBufferDocumentSession } from './viewSession'

const scope = createDocumentLogicalRevisionScope()

function open(text = 'abc', now?: () => number) {
  return createEditorBufferSession(createEditorTextBuffer(text, { now }))
}

function target(session: EditorBufferSession, text = 'xyz'): TextBufferEditTarget {
  const { buffer, view } = session
  return {
    buffer,
    expectedSnapshot: buffer.getSnapshot(),
    expectedRevision: buffer.getRevision(),
    expectedSyncPoint: buffer.getDocumentSyncPoint(),
    sourceView: view,
    edits: [{ from: 0, to: 1, text }],
    logicalRevisionCount: 1,
    logicalRevisionScope: scope,
  }
}

function withRedo() {
  const session = open()
  session.applyText('d')
  session.breakTypingRun()
  session.applyText('e')
  session.undo()
  session.markClean()
  session.setSelection(3, 1)
  return session
}

function selection(session: EditorBufferSession, view: EditorViewSession = session.view) {
  return resolveSelection(session.getSnapshot(), view.getSelections().selections[0]!)
}

it('preserves the saved checkpoint, selections and both history directions on a stale last target', () => {
  const first = withRedo()
  const split = createEditorViewSession(first.buffer)
  split.setSelection(4, 2)
  const history = first.buffer.serializeHistory()
  const before = target(first)
  const selections = first.getSelections()
  const peerSelections = split.getSelections()
  const listener = vi.fn()
  first.buffer.subscribe(listener)
  subscribeDocumentTransactions(first.buffer, listener)
  const second = open()
  const stale = target(second)
  second.applyText('!')
  second.undo()
  expect(second.getSnapshot()).toBe(stale.expectedSnapshot)
  expect(() => applyTextBufferEditGroup([before, stale])).toThrow(/changed/)
  expect(listener).not.toHaveBeenCalled()
  expect(first.getSnapshot()).toBe(before.expectedSnapshot)
  expect(first.buffer.getDocumentSyncPoint()).toBe(before.expectedSyncPoint)
  expect(first.buffer.serializeHistory()).toEqual(history)
  expect(first.getSelections()).toBe(selections)
  expect(split.getSelections()).toBe(peerSelections)
  expect(first.isDirty()).toBe(false)
  first.redo()
  expect(first.materializeFullText()).toBe('abcde')
  first.undo()
  expect(first.isDirty()).toBe(false)
  first.undo()
  expect(first.materializeFullText()).toBe('abc')
})

it.each([
  { edits: [{ from: 0, to: 4, text: 'z' }] },
  { edits: [{ from: 0.5, to: 1, text: 'z' }] },
  { edits: [{ from: 0, to: NaN, text: 'z' }] },
  {
    edits: [
      { from: 0, to: 2, text: 'z' },
      { from: 1, to: 2, text: 'q' },
    ],
  },
  { selections: [{ anchor: 2, head: 6 }] },
  { selections: [{ anchor: -1 }] },
  { logicalRevisionCount: 0 },
  { logicalRevisionCount: 1.5 },
  { expectedRevision: 12 },
  { expectedSnapshot: createPieceTableSnapshot('abc') },
])('checks every target before writing the first buffer, case %#', (invalid) => {
  const first = open()
  const last = open()
  expect(() => applyTextBufferEditGroup([target(first), { ...target(last), ...invalid }])).toThrow()
  expect(first.buffer.getRevision()).toBe(0)
  expect(last.buffer.getRevision()).toBe(0)
  expect(first.canUndo()).toBe(false)
})

it('requires distinct buffers and native source views owned by the matching buffer', () => {
  const first = open()
  const second = open()
  const foreign = createEditorViewSession(second.buffer, first.view.viewId)
  const edit = target(first)
  expect(() => applyTextBufferEditGroup([edit, edit])).toThrow(/once/)
  expect(() => applyTextBufferEditGroup([{ ...edit, sourceView: foreign }])).toThrow(/view/)
  expect(first.buffer.getRevision()).toBe(0)
})

it('checks an unchanged origin and catches a rotated segment without a text edit', () => {
  const first = open()
  const second = open()
  const guard = { ...target(first), edits: [], logicalRevisionCount: 0 }
  const observed = vi.fn()
  first.buffer.subscribe(observed)
  applyTextBufferEditGroup([guard, target(second)])
  expect(observed).not.toHaveBeenCalled()
  expect(first.buffer.getDocumentSyncPoint()).toBe(guard.expectedSyncPoint)
  expect(first.canUndo()).toBe(false)
  expect(second.materializeFullText()).toBe('xyzbc')
  rotateDocumentSyncSegment(first.buffer, guard.expectedSyncPoint)
  expect(() => applyTextBufferEditGroup([target(second), guard])).toThrow(/changed/)
  expect(second.buffer.getRevision()).toBe(1)
})

it('skips authors entirely and rejects character identities even without an author', () => {
  const first = open()
  const second = open()
  const author = vi.fn(applyBatchToPieceTable)
  second.buffer.setEditAuthor(author)
  expect(() => applyTextBufferEditGroup([target(first), target(second)])).toThrow(/authored/)
  expect(author).not.toHaveBeenCalled()
  const snapshot = createPieceTableSnapshot('abc', { charIds: { bunch: 'base', counter: 0 } })
  const identified = createEditorBufferSession(createEditorSnapshotBuffer(snapshot))
  expect(() => applyTextBufferEditGroup([target(first), target(identified, '')])).toThrow(
    /authored/,
  )
  expect(first.canUndo()).toBe(false)
  expect(identified.materializeFullText()).toBe('abc')
})

it('rechecks earlier buffers after the final clock edits one of them', () => {
  const first = open()
  let armed = false
  const second = open('second', () => {
    if (armed) first.applyText('!')
    return 42
  })
  armed = true
  expect(() => applyTextBufferEditGroup([target(first), target(second)])).toThrow(/changed/)
  expect(first.materializeFullText()).toBe('abc!')
  expect(second.materializeFullText()).toBe('second')
  first.undo()
  expect(first.canUndo()).toBe(false)
})

it('rechecks the author and selection after clocks, even without a revision change', () => {
  const first = open()
  let act = () => {}
  const second = open('second', () => {
    act()
    return 42
  })
  act = () => first.setSelection(2, 0)
  expect(() => applyTextBufferEditGroup([target(first), target(second)])).toThrow(/changed/)
  expect(selection(first)).toMatchObject({ anchorOffset: 2, headOffset: 0 })
  const author = vi.fn(applyBatchToPieceTable)
  act = () => first.buffer.setEditAuthor(author)
  expect(() => applyTextBufferEditGroup([target(first), target(second)])).toThrow(/authored/)
  expect(author).not.toHaveBeenCalled()
  expect(second.canUndo()).toBe(false)
})

it('rejects invalid and throwing clocks without consuming existing history', () => {
  const first = withRedo()
  let read = () => 1
  const second = open('second', () => read())
  const edits = [target(first), target(second)]
  read = () => Infinity
  expect(() => applyTextBufferEditGroup(edits)).toThrow(/clock/)
  read = () => {
    throw new Error('unavailable')
  }
  expect(() => applyTextBufferEditGroup(edits)).toThrow('unavailable')
  expect(first.canRedo()).toBe(true)
  expect(first.isDirty()).toBe(false)
})

it('keeps reversed source and split selections, normalizes edits and records one undo step', () => {
  const session = open('abcdef')
  session.setSelection(5, 1, { affinity: SelectionAffinity.before })
  const peer = createEditorViewSession(session.buffer)
  peer.setSelection(6, 4)
  const edit = {
    ...target(session, 'A\r\n+'),
    logicalRevisionCount: 3,
    selections: [{ anchor: 6, head: 3, affinity: SelectionAffinity.before }],
  }
  const observed: EditorTextBufferChange[] = []
  session.buffer.subscribe((event) => observed.push(event))
  applyTextBufferEditGroup([edit])
  expect(session.materializeFullText()).toBe('A\n+bcdef')
  expect(session.buffer.getHistoryGraph().nodes).toHaveLength(2)
  expect(observed[0]).toMatchObject({
    sourceViewId: session.view.viewId,
    change: { kind: 'edit', edits: [{ from: 0, to: 1, text: 'A\n+' }], logicalRevisionCount: 3 },
  })
  expect(observed[0]!.change.logicalRevisionScope).toBe(scope)
  expect(selection(session)).toMatchObject({ anchorOffset: 6, headOffset: 3, affinity: 'before' })
  expect(selection(session, peer)).toMatchObject({ anchorOffset: 8, headOffset: 6 })
  expect(
    session.buffer.changesSinceDocumentSyncPoint(edit.expectedSyncPoint, scope)
      ?.logicalRevisionCount,
  ).toBe(3)
  expect(
    session.buffer.changesSinceDocumentSyncPoint(edit.expectedSyncPoint, null)
      ?.logicalRevisionCount,
  ).toBe(1)
  session.undo()
  expect(session.materializeFullText()).toBe('abcdef')
  expect(session.canUndo()).toBe(false)
  expect(session.isDirty()).toBe(false)
  expect(selection(session)).toMatchObject({ anchorOffset: 5, headOffset: 1, affinity: 'before' })
  expect(selection(session, peer)).toMatchObject({ anchorOffset: 6, headOffset: 4 })
  session.redo()
  expect(selection(session)).toMatchObject({ anchorOffset: 6, headOffset: 3, affinity: 'before' })
})

it.each([{ edits: [] }, { edits: [{ from: 0, to: 1, text: 'a' }] }])(
  'retains scoped steps that cancel without creating a text undo or discarding redo, case %#',
  ({ edits }) => {
    const session = withRedo()
    const { buffer } = session
    const before = target(session)
    const history = buffer.serializeHistory()
    const observed: EditorTextBufferChange[] = []
    buffer.subscribe((event) => observed.push(event))
    applyTextBufferEditGroup([{ ...before, edits, logicalRevisionCount: 2 }])
    expect(observed).toHaveLength(1)
    expect(observed[0]!.change.kind).toBe(DocumentSessionChangeKind.synchronize)
    expect(observed[0]!.change.logicalRevisionCount).toBe(2)
    expect(buffer.getSnapshot()).toBe(before.expectedSnapshot)
    expect(buffer.getDocumentSyncPoint().textVersion).toBe(before.expectedSyncPoint.textVersion)
    expect(buffer.getRevision()).toBe(before.expectedRevision + 1)
    expect(buffer.changesSinceDocumentSyncPoint(before.expectedSyncPoint, scope)).toMatchObject({
      edits: [],
      logicalRevisionCount: 2,
    })
    expect(
      buffer.changesSinceDocumentSyncPoint(before.expectedSyncPoint, null)?.logicalRevisionCount,
    ).toBe(0)
    expect(buffer.serializeHistory()).toEqual(history)
    expect(buffer.isDirty()).toBe(false)
    session.redo()
    expect(session.materializeFullText()).toBe('abcde')
  },
)

it.each(['transaction', 'change'])(
  'commits both buffers before a %s listener edits the sibling',
  (phase) => {
    const first = open()
    const second = open('def')
    const transitions: string[] = []
    const snapshots: string[] = []
    const observed: EditorTextBufferChange[] = []
    const peer = createEditorViewSession(second.buffer)
    peer.setSelection(3, 1)
    const peerBefore = peer.getSelections()
    const before = target(second, 'D')
    const inspect = () => {
      if (snapshots.length) return
      snapshots.push(first.materializeFullText(), second.materializeFullText())
      snapshots.push(String(first.buffer.getRevision()), String(second.buffer.getRevision()))
      snapshots.push(String(first.canUndo()), String(second.canUndo()))
      snapshots.push(String(first.isDirty()), String(second.isDirty()))
      snapshots.push(String(selection(second).anchorOffset), String(selection(second).headOffset))
      afterPendingBufferChanges(second.buffer, () => transitions.push('done'))
      peer.setSelection(1)
      second.setSelection(3)
      second.applyText('!')
    }
    if (phase === 'transaction') subscribeDocumentTransactions(first.buffer, inspect)
    else first.buffer.subscribe(inspect)
    subscribeDocumentTransactions(second.buffer, (event) => {
      transitions.push(`transaction ${event.revisionAfter}`)
    })
    second.buffer.subscribe((event) => {
      transitions.push(`change ${event.revisionAfter}`)
      observed.push(event)
    })
    applyTextBufferEditGroup([
      target(first, 'A'),
      { ...before, selections: [{ anchor: 3, head: 1 }] },
    ])
    expect(snapshots).toEqual(['Abc', 'Def', '1', '1', 'true', 'true', 'true', 'true', '3', '1'])
    expect(transitions).toEqual(['transaction 1', 'transaction 2', 'change 1', 'change 2', 'done'])
    expect(observed.map((event) => event.change.textSnapshot.materializeFullText())).toEqual([
      'Def',
      'Def!',
    ])
    const change = observed[0]!.change
    const saved = publishedSelectionForView(change, peer)
    // The replaced character held the peer's start. The peer selected only the text after it, so the
    // start stays there. The listener moves the peer later, and that doesn't reach this change.
    expect(saved.selections[0]!.id).toBe(peerBefore.selections[0]!.id)
    expect(resolveSelection(change.snapshot, saved.selections[0]!)).toMatchObject({
      anchorOffset: 3,
      headOffset: 1,
    })
    expect(
      observed[0]!.changesSinceDocumentSyncPoint(before.expectedSyncPoint, scope),
    ).toMatchObject({
      revisionAfter: 1,
      edits: before.edits,
    })
    second.undo()
    expect(second.materializeFullText()).toBe('Def')
    second.undo()
    expect(second.materializeFullText()).toBe('def')
    first.undo()
    expect(first.materializeFullText()).toBe('abc')
  },
)

it('delivers nested groups to every transaction and change listener in revision order', () => {
  const first = open()
  const second = open()
  const transactions: number[] = []
  const changes: number[] = []
  subscribeDocumentTransactions(first.buffer, ({ revisionAfter }) => {
    if (revisionAfter === 1) applyTextBufferEditGroup([target(second, '2'), target(first, '2')])
  })
  subscribeDocumentTransactions(first.buffer, ({ revisionAfter }) =>
    transactions.push(revisionAfter),
  )
  first.buffer.subscribe(({ revisionAfter }) => changes.push(revisionAfter))
  applyTextBufferEditGroup([target(first, '1'), target(second, '1')])
  expect(transactions).toEqual([1, 2])
  expect(changes).toEqual([1, 2])
  expect(first.materializeFullText()).toBe('2bc')
  expect(second.materializeFullText()).toBe('2bc')
})

it('keeps a nested group behind the capture of the group it overlaps', () => {
  const first = open()
  const shared = open()
  const last = open()
  const extra = open()
  const order: string[] = []
  subscribeDocumentTransactions(first.buffer, () => {
    applyTextBufferEditGroup([target(shared, 'second'), target(extra)])
  })
  subscribeDocumentTransactions(last.buffer, () => order.push('last capture'))
  extra.buffer.subscribe(() => order.push('extra change'))
  applyTextBufferEditGroup([target(first), target(shared), target(last)])
  extra.applyText('!')
  expect(order).toEqual(['last capture', 'extra change', 'extra change'])
})

it('isolates failing observers and delivers every committed change', () => {
  const first = open()
  const second = open()
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fail = () => {
    throw new Error('broken listener')
  }
  subscribeDocumentTransactions(first.buffer, fail)
  first.buffer.subscribe(fail)
  const observed = vi.fn()
  second.buffer.subscribe(observed)
  try {
    applyTextBufferEditGroup([target(first), target(second)])
    expect(observed).toHaveBeenCalledOnce()
    expect(report).toHaveBeenCalledTimes(2)
    expect(first.materializeFullText()).toBe('xyzbc')
    expect(second.materializeFullText()).toBe('xyzbc')
  } finally {
    report.mockRestore()
  }
})

it('edits a bare text buffer and round-trips its history through serialization', () => {
  const buffer = createEditorTextBuffer('a😀b')
  applyTextBufferEditGroup([
    {
      buffer,
      expectedSnapshot: buffer.getSnapshot(),
      expectedRevision: buffer.getRevision(),
      expectedSyncPoint: buffer.getDocumentSyncPoint(),
      sourceView: null,
      edits: [{ from: 2, to: 3, text: 'z' }],
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
    },
  ])
  expect(buffer.materializeFullText()).toBe('azb')
  const restored = createEditorTextBuffer('azb')
  expect(restored.restoreHistory(buffer.serializeHistory()!)).toBe(true)
  restored.undo()
  expect(restored.materializeFullText()).toBe('a😀b')
  restored.redo()
  expect(restored.materializeFullText()).toBe('azb')
})

it('still delivers the committed group if scheduling storage work throws', async () => {
  const scheduled = Promise.withResolvers<void>()
  let fail = false
  const scheduler = new EditorWorkScheduler({
    now() {
      if (fail) throw new Error('scheduler clock')
      return 1
    },
    onEvent: () => scheduled.resolve(),
  })
  const first = createEditorBufferSession(createEditorTextBuffer('a', { workScheduler: scheduler }))
  const second = open()
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  const observed = vi.fn()
  first.buffer.subscribe(observed)
  second.buffer.subscribe(observed)
  try {
    first.markClean()
    await scheduled.promise
    fail = true
    applyTextBufferEditGroup([target(first), target(second)])
    expect(observed).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenCalledOnce()
    expect(first.materializeFullText()).toBe('xyz')
    expect(second.materializeFullText()).toBe('xyzbc')
  } finally {
    fail = false
    scheduler.dispose()
    report.mockRestore()
  }
})

it('rechecks that an editor-owned buffer still records history after the clock runs', () => {
  const document = createEditorDocumentSession('abc', 'session')
  if (!(document.session instanceof EditorBufferDocumentSession)) throw new Error('Missing buffer')
  const first = target(document.session)
  let armed = false
  const second = open('second', () => {
    if (armed) document.setMode('static')
    return 10
  })
  armed = true
  expect(() => applyTextBufferEditGroup([first, target(second)])).toThrow(/static/)
  expect(document.session.materializeFullText()).toBe('abc')
  expect(second.canUndo()).toBe(false)
})

it('uses the configured history retention limit and starts a fresh typing run', () => {
  const session = createEditorBufferSession(
    createEditorTextBuffer('abc', { retainedHistoryStates: 1 }),
  )
  session.applyText('d')
  applyTextBufferEditGroup([target(session, 'A')])
  expect(session.materializeFullText()).toBe('Abcd')
  session.undo()
  expect(session.materializeFullText()).toBe('abcd')
  expect(session.canUndo()).toBe(false)
  session.redo()
  session.applyText('!')
  session.undo()
  expect(session.materializeFullText()).toBe('Abcd')
})

it('distinguishes an explicit author from the default edit path even for the same function', () => {
  const session = open()
  const author = session.buffer.setEditAuthor(applyBatchToPieceTable)
  expect(() => applyTextBufferEditGroup([target(session)])).toThrow(/authored/)
  expect(session.materializeFullText()).toBe('abc')
  author.dispose()
  applyTextBufferEditGroup([target(session)])
  expect(session.materializeFullText()).toBe('xyzbc')
  session.undo()
  expect(session.materializeFullText()).toBe('abc')
})
