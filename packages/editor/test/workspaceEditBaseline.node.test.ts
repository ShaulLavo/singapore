import {
  acquireDocumentMutationLease,
  beginReverseDocumentTransactionSequence,
  commitPreparedDocumentTransaction,
  commitPreparedDocumentTransactionSequenceSegment,
  completePreparedDocumentTransactionSequence,
  completeReverseDocumentTransactionSequence,
  createDocumentLogicalRevisionScope,
  getDocumentMutationLeaseState,
  prepareDocumentTransaction,
  prepareDocumentTransactionSequence,
  releaseDocumentMutationLease,
  reverseDocumentTransaction,
  reverseNextDocumentTransactionSequenceSegment,
  type DocumentTransactionCommitOptions,
} from '@singapore-editor/core/internals'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { expect, test } from 'vitest'

const ownerId = 'workspace-edit'
const options = {
  history: { kind: 'external-barrier', groupId: ownerId },
} satisfies DocumentTransactionCommitOptions

function leaseDocument(text: string, retainedSuffix: string) {
  const buffer = createEditorTextBuffer(text)
  const session = createEditorBufferSession(buffer)
  if (retainedSuffix)
    session.applyEdits([{ from: text.length, to: text.length, text: retainedSuffix }])
  const end = text.length + retainedSuffix.length
  session.applyEdits([{ from: end, to: end, text: '?' }])
  session.undo()
  const acquired = acquireDocumentMutationLease(
    buffer,
    buffer.getRevision(),
    buffer.getSnapshot(),
    ownerId,
  )
  if (acquired.status !== 'acquired') expect.unreachable('Expected a mutation lease')
  return {
    buffer,
    session,
    target: { buffer, sourceView: null, mutationLease: acquired.lease },
  }
}

function commitSequence(target: ReturnType<typeof leaseDocument>['target']) {
  const buffer = target.buffer
  const revisionBefore = buffer.getRevision()
  const syncBefore = buffer.getDocumentSyncPoint()
  const scope = createDocumentLogicalRevisionScope()
  const sequence = prepareDocumentTransactionSequence(buffer, [
    {
      edits: [{ from: 0, to: 1, text: 'A' }],
      logicalRevisionCount: 2,
      logicalRevisionScope: scope,
    },
    {
      edits: [{ from: 0, to: 1, text: 'A' }],
      logicalRevisionCount: 3,
      logicalRevisionScope: scope,
    },
    {
      edits: [{ from: 1, to: 2, text: 'L' }],
      logicalRevisionCount: 1,
      logicalRevisionScope: scope,
    },
  ])
  expect(
    commitPreparedDocumentTransactionSequenceSegment(target, sequence, 0, options),
  ).toMatchObject({
    status: 'committed',
    change: { logicalRevisionCount: 2, logicalRevisionScope: scope },
  })
  expect(
    commitPreparedDocumentTransactionSequenceSegment(target, sequence, 1, options),
  ).toMatchObject({
    status: 'logical-only',
    change: { logicalRevisionCount: 3, logicalRevisionScope: scope },
  })
  expect(
    commitPreparedDocumentTransactionSequenceSegment(target, sequence, 2, options).status,
  ).toBe('committed')
  const completed = completePreparedDocumentTransactionSequence(target, sequence)
  expect(completed).toMatchObject({
    status: 'completed',
    receipt: { revisionBefore, revisionAfter: revisionBefore + 3, segmentCount: 2 },
  })
  expect(buffer.changesSinceDocumentSyncPoint(syncBefore, scope)?.logicalRevisionCount).toBe(6)
  if (completed.status !== 'completed' || !completed.receipt)
    expect.unreachable('Expected a completed sequence with a receipt')
  return completed.receipt
}

test('compensates two live WorkspaceEdit buffers and restores local history before releasing their leases', ({
  onTestFinished,
}) => {
  const first = leaseDocument('alpha', '!')
  const second = leaseDocument('beta', '')
  onTestFinished(() => {
    releaseDocumentMutationLease(first.buffer, first.target.mutationLease)
    releaseDocumentMutationLease(second.buffer, second.target.mutationLease)
  })

  const sequenceReceipt = commitSequence(first.target)
  const other = commitPreparedDocumentTransaction(
    second.target,
    prepareDocumentTransaction(second.buffer, [{ from: 0, to: 1, text: 'B' }], 1, null),
    options,
  )
  if (other.status !== 'committed') expect.unreachable('Expected the second commit')
  expect(first.buffer.materializeFullText()).toBe('ALpha!')
  expect(second.buffer.materializeFullText()).toBe('Beta')

  expect(reverseDocumentTransaction(second.target, other.receipt).status).toBe('reversed')
  expect(first.buffer.materializeFullText()).toBe('ALpha!')
  expect(second.buffer.materializeFullText()).toBe('beta')
  const reverse = beginReverseDocumentTransactionSequence(first.target, sequenceReceipt)
  if (reverse.status !== 'started') expect.unreachable('Expected a reverse cursor')
  expect(reverse.cursor.nextSegmentIndex).toBe(1)
  const remainder = reverseNextDocumentTransactionSequenceSegment(first.target, reverse.cursor, 1)
  if (remainder.status !== 'reversed') expect.unreachable('Expected the last text segment')
  expect(remainder.cursor.nextSegmentIndex).toBe(0)
  const reversed = reverseNextDocumentTransactionSequenceSegment(first.target, remainder.cursor, 0)
  if (reversed.status !== 'reversed') expect.unreachable('Expected the first text segment')
  expect(completeReverseDocumentTransactionSequence(first.target, reversed.cursor)).toMatchObject({
    status: 'completed',
    receipt: { segmentCount: 2 },
  })

  expect(first.buffer.materializeFullText()).toBe('alpha!')
  expect(second.buffer.materializeFullText()).toBe('beta')
  expect(first.buffer.isDirty()).toBe(true)
  expect(second.buffer.isDirty()).toBe(false)
  for (const { buffer, session, target } of [first, second]) {
    expect(getDocumentMutationLeaseState(buffer)).toEqual({ isLeased: true, ownerId })
    expect(session.applyText('blocked').kind).toBe('none')
    expect(session.undo().kind).toBe('none')
    expect(session.redo().kind).toBe('none')
    expect(releaseDocumentMutationLease(buffer, target.mutationLease).status).toBe('released')
  }
  expect(first.session.redo().kind).toBe('redo')
  expect(first.buffer.materializeFullText()).toBe('alpha!?')
  expect(first.session.undo().kind).toBe('undo')
  expect(first.session.undo().kind).toBe('undo')
  expect(first.buffer.materializeFullText()).toBe('alpha')
  expect(second.session.redo().kind).toBe('redo')
  expect(second.buffer.materializeFullText()).toBe('beta?')
})
