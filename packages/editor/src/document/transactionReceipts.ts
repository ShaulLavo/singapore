import {
  diffPieceTableSnapshots,
  type PieceTableAnchor,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import type {
  DocumentTransaction,
  DocumentTransactionCommitOptions,
  DocumentTransactionHistory,
  DocumentTransactionReceipt,
  DocumentTransactionSequenceReverseCursor,
  EditorTextBuffer,
  EditorHistoryBarrier,
  PreparedDocumentTransaction,
} from './model/documentSession'
import type { SelectionSet } from '../text/selections'
import type { TextEdit } from '../tokens'
import type { DocumentHistory } from './historyEdits'
import { ordinaryTransactionMetadata } from './sessionChange'

export type DocumentBarrierState = {
  readonly buffer: EditorTextBuffer
  historyBefore: DocumentHistory
  older: DocumentBarrierState | null
  phase: 'provisional' | 'sealed'
  released: boolean
  installed: boolean
  readonly revisionBefore: number
  revisionAfter: number
  readonly history: DocumentTransactionHistory
  readonly segments: DocumentTransaction[]
}

export type ReverseSequenceState = {
  readonly barrier: DocumentBarrierState
  expectedCurrentBarrier: DocumentBarrierState | null
  expectedRevision: number
  readonly historyBeforeReverse: DocumentHistory
  readonly receipt: DocumentTransactionReceipt
  readonly revisionBefore: number
  readonly wasInstalled: boolean
  completed: boolean
  nextSegmentIndex: number
  readonly reversedTransactions: DocumentTransaction[]
}

export const receiptStates = new WeakMap<DocumentTransactionReceipt, DocumentBarrierState>()
export const reverseCursorStates = new WeakMap<
  DocumentTransactionSequenceReverseCursor,
  ReverseSequenceState
>()

export function preparedTransactionRecord(
  prepared: PreparedDocumentTransaction,
  selectionBefore: SelectionSet<PieceTableAnchor>,
  selectionAfter: SelectionSet<PieceTableAnchor>,
  options: DocumentTransactionCommitOptions,
): DocumentTransaction {
  return {
    edits: prepared.edits,
    inverseEdits: prepared.inverseEdits,
    snapshotBefore: prepared.snapshotBefore,
    snapshotAfter: prepared.snapshotAfter,
    selectionBefore,
    selectionAfter,
    metadata: {
      source: 'programmatic',
      intent: 'programmatic-edit',
      undoGroup: options.history.kind === 'record' ? options.history.undoGroup : undefined,
      logicalRevisionCount: prepared.logicalRevisionCount,
      logicalRevisionScope: prepared.logicalRevisionScope,
    },
  }
}

export function reciprocalTransaction(transaction: DocumentTransaction): DocumentTransaction {
  return {
    edits: transaction.inverseEdits,
    inverseEdits: transaction.edits,
    snapshotBefore: transaction.snapshotAfter,
    snapshotAfter: transaction.snapshotBefore,
    selectionBefore: transaction.selectionAfter,
    selectionAfter: transaction.selectionBefore,
    metadata: ordinaryTransactionMetadata('history', 'undo'),
  }
}

export function createDetachedBarrier(
  buffer: EditorTextBuffer,
  historyBefore: DocumentHistory,
  older: DocumentBarrierState | null,
  history: DocumentTransactionHistory,
  transaction: DocumentTransaction,
  revisionBefore: number,
  phase: DocumentBarrierState['phase'] = 'provisional',
): DocumentBarrierState {
  return {
    buffer,
    historyBefore,
    older,
    phase,
    released: false,
    installed: false,
    revisionBefore,
    revisionAfter: revisionBefore,
    history,
    segments: [transaction],
  }
}

export function createReceipt(barrier: DocumentBarrierState): DocumentTransactionReceipt {
  const first = barrier.segments[0]!
  const last = barrier.segments.at(-1)!
  const edits = receiptEdits(first.snapshotBefore, last.snapshotAfter, barrier.segments, false)
  const inverseEdits = receiptEdits(
    first.snapshotBefore,
    last.snapshotAfter,
    barrier.segments,
    true,
  )
  const receipt = Object.freeze({
    edits,
    history: barrier.history,
    inverseEdits,
    logicalRevisionCount: barrier.segments.reduce(
      (count, segment) => count + segment.metadata.logicalRevisionCount,
      0,
    ),
    phase: barrier.phase,
    revisionAfter: barrier.revisionAfter,
    revisionBefore: barrier.revisionBefore,
    segmentCount: barrier.segments.length,
    snapshotAfter: last.snapshotAfter,
    snapshotBefore: first.snapshotBefore,
  }) as DocumentTransactionReceipt
  receiptStates.set(receipt, barrier)
  return receipt
}

export function refreshReceipt(receipt: DocumentTransactionReceipt): DocumentTransactionReceipt {
  const barrier = receiptStates.get(receipt)
  if (!barrier) throw new RangeError('document transaction receipt lost its barrier')
  return createReceipt(barrier)
}

export function createReverseCursor(
  nextSegmentIndex: number,
): DocumentTransactionSequenceReverseCursor {
  return Object.freeze({ nextSegmentIndex }) as DocumentTransactionSequenceReverseCursor
}

function receiptEdits(
  snapshotBefore: PieceTableSnapshot,
  snapshotAfter: PieceTableSnapshot,
  segments: readonly DocumentTransaction[],
  inverse: boolean,
): readonly TextEdit[] {
  if (segments.length === 1) return inverse ? segments[0]!.inverseEdits : segments[0]!.edits
  const edit = inverse
    ? diffPieceTableSnapshots(snapshotAfter, snapshotBefore)
    : diffPieceTableSnapshots(snapshotBefore, snapshotAfter)
  return edit ? [edit] : []
}

export function describeDocumentBarrier(
  barrier: DocumentBarrierState | null,
): EditorHistoryBarrier | null {
  if (!barrier || barrier.history.kind !== 'external-barrier') return null
  return {
    groupId: barrier.history.groupId,
    phase: barrier.phase,
    segmentCount: barrier.segments.length,
  }
}
