import {
  applyBatchToPieceTable,
  pieceTableSnapshotsHaveSameText,
  retainPieceTableSnapshot,
  snapBatchEditRanges,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import type { TextEdit } from '../tokens'
import { EditorBufferChangeQueue } from './bufferChangeQueue'
import { createDocumentTransaction, recordDocumentEdit, type DocumentHistory } from './historyEdits'
import type {
  DocumentSessionEditSelection,
  DocumentTransaction,
  EditorTextBuffer,
  EditorViewSession,
} from './model/documentSession'
import type { DocumentLogicalRevisionScope, DocumentSyncPoint } from './model/editChain'
import { pieceTableBuffer, type PieceTableEditorTextBuffer } from './pieceTableTextBuffer'
import { programmaticEditMetadata } from './sessionChange'
import { isEffectiveTextEdit, normalizeTextEdits } from './textEdits'
import { checkBufferEditViews, selectionsAfterProgrammaticEdit } from './viewSession'

/** A single batch of UTF-16 edits against the buffer's captured starting point. */
export type TextBufferEditTarget = {
  readonly buffer: EditorTextBuffer
  readonly expectedSnapshot: PieceTableSnapshot
  readonly expectedRevision: number
  readonly expectedSyncPoint: DocumentSyncPoint
  readonly sourceView: EditorViewSession | null
  readonly edits: readonly TextEdit[]
  /** Optional anchor and head offsets in the final text for the source view. */
  readonly selections?: readonly DocumentSessionEditSelection[]
  readonly logicalRevisionScope: DocumentLogicalRevisionScope | null
  /** Count zero checks an unchanged target without publishing a revision. */
  readonly logicalRevisionCount: number
}

/**
 * Check all targets and publish one undo step per changed buffer. A stale
 * target or invalid batch throws before the group changes any buffer.
 */
export function applyTextBufferEditGroup(targets: readonly TextBufferEditTarget[]): void {
  const seen = new Set<EditorTextBuffer>()
  const pending = targets.map((target) => prepareEdit(target, seen))
  // Each clock belongs to the host. It can edit a different target, even
  // one whose clock has already run. Recheck the entire group afterwards.
  const ready = pending.map((edit) => ({ edit, history: nextHistory(edit) }))
  for (const edit of pending) checkCurrent(edit, edit.transaction)
  const batches = []
  for (const { edit, history } of ready) {
    if (!edit.transaction.metadata.logicalRevisionCount) continue
    batches.push(edit.buffer.recordGroupEdit(history, edit.transaction, edit.sourceView))
  }
  EditorBufferChangeQueue.drainGroup(batches)
}

function prepareEdit(target: TextBufferEditTarget, seen: Set<EditorTextBuffer>): PendingEdit {
  const buffer = pieceTableBuffer(target.buffer)
  if (seen.has(buffer)) throw new TypeError('A buffer can appear only once in an edit group')
  seen.add(buffer)
  const { expectedSnapshot, expectedRevision, expectedSyncPoint, sourceView } = target
  const { logicalRevisionCount, logicalRevisionScope, selections } = target
  const history = buffer.groupHistory
  const base = {
    buffer,
    history,
    expectedSnapshot,
    expectedRevision,
    expectedSyncPoint,
    sourceView,
  }
  checkCurrent(base)
  if (!Number.isSafeInteger(logicalRevisionCount) || logicalRevisionCount < 0)
    throw new RangeError('Invalid logical revision count')
  const { snapshot, edits } = projectEdits(expectedSnapshot, target.edits)
  if (edits.length && !logicalRevisionCount)
    throw new RangeError('A text change needs at least one logical revision')
  const selectionBefore = sourceView?.getSelections() ?? history.selections
  if (selections) checkSelections(snapshot, sourceView, selections)
  const selectionAfter = selectionsAfterProgrammaticEdit(
    expectedSnapshot,
    snapshot,
    edits,
    selectionBefore,
    { selections },
  )
  const transaction = createDocumentTransaction(
    expectedSnapshot,
    snapshot,
    selectionBefore,
    selectionAfter,
    edits,
    programmaticEditMetadata(logicalRevisionCount, logicalRevisionScope),
  )
  return { ...base, transaction }
}

type EditBase = Pick<
  TextBufferEditTarget,
  'expectedSnapshot' | 'expectedRevision' | 'expectedSyncPoint' | 'sourceView'
> & {
  readonly buffer: PieceTableEditorTextBuffer
  readonly history: DocumentHistory
}

type PendingEdit = EditBase & { readonly transaction: DocumentTransaction }

function nextHistory({ buffer, history, transaction }: PendingEdit): DocumentHistory {
  if (!transaction.edits.length) return history
  const committedAt = buffer.now()
  if (!Number.isFinite(committedAt)) throw new RangeError('Invalid buffer clock')
  return recordDocumentEdit(history, transaction, null, committedAt, false)
}

function checkCurrent(edit: EditBase, transaction?: DocumentTransaction): void {
  const { buffer, sourceView } = edit
  checkBufferEditViews(buffer, sourceView)
  if (
    buffer.groupHistory !== edit.history ||
    edit.history.current !== edit.expectedSnapshot ||
    buffer.getRevision() !== edit.expectedRevision ||
    buffer.getDocumentSyncPoint() !== edit.expectedSyncPoint ||
    (sourceView && transaction && sourceView.getSelections() !== transaction.selectionBefore)
  )
    throw new RangeError('The edit target changed')
}

function projectEdits(before: PieceTableSnapshot, input: readonly TextEdit[]) {
  if (!input.length) return { snapshot: before, edits: [] }
  const normalized = normalizeTextEdits(input)
  for (const edit of normalized) {
    if (!Number.isSafeInteger(edit.from) || !Number.isSafeInteger(edit.to))
      throw new RangeError('Invalid edit offsets')
  }
  const applied = snapBatchEditRanges(before, normalized)
  const snapshot = applyBatchToPieceTable(retainPieceTableSnapshot(before), applied)
  if (pieceTableSnapshotsHaveSameText(before, snapshot)) return { snapshot: before, edits: [] }
  return { snapshot, edits: applied.filter(isEffectiveTextEdit) }
}

function checkSelections(
  snapshot: PieceTableSnapshot,
  sourceView: EditorViewSession | null,
  selections: readonly DocumentSessionEditSelection[],
): void {
  if (!sourceView || !selections.length)
    throw new TypeError('Final selections need a source view and at least one range')
  for (const { anchor, head = anchor } of selections) {
    if (
      !Number.isSafeInteger(anchor) ||
      !Number.isSafeInteger(head) ||
      Math.min(anchor, head) < 0 ||
      Math.max(anchor, head) > snapshot.length
    )
      throw new RangeError('Invalid selection offsets')
  }
}
