import {
  applyBatchToPieceTable,
  normalizeLineEndings,
  pieceTableSnapshotsHaveSameText,
  readPieceTableTextRange,
  snapBatchEditRanges,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import { copyTextRange } from '@singapore-editor/textbuffer/internal/buffers'
import type { PreparedDocumentTransaction } from './model/documentSession'
import type { DocumentLogicalRevisionScope } from './model/editChain'
import type { TextEdit } from '../tokens'

// Line endings are flattened here rather than inside insertIntoPieceTable so
// that the edits recorded for history, the inverse edits, and the tree all
// describe the same text; undo derives its ranges from edit.text.length.
export function normalizeTextEdits(edits: readonly TextEdit[]): readonly TextEdit[] {
  return edits
    .map((edit) => ({ from: edit.from, to: edit.to, text: normalizeLineEndings(edit.text) }))
    .sort((left, right) => left.from - right.from || left.to - right.to)
}

export function isEffectiveTextEdit(edit: TextEdit): boolean {
  return edit.from !== edit.to || edit.text.length > 0
}

export function invertTextEdits(
  snapshot: PieceTableSnapshot,
  edits: readonly TextEdit[],
): readonly TextEdit[] {
  let delta = 0
  const inverse: TextEdit[] = []
  const sorted = edits.toSorted((left, right) => left.from - right.from || left.to - right.to)
  for (const edit of sorted) {
    const from = edit.from + delta
    const to = from + edit.text.length
    const text = readPieceTableTextRange(snapshot, edit.from, edit.to)
    inverse.push({
      from,
      to,
      // Small undo slices must not pin a whole source; large deletions stay off this copy path.
      text: text.length <= 1024 ? copyTextRange(text, 0, text.length) : text,
    })
    delta += edit.text.length - (edit.to - edit.from)
  }

  // Equal-offset insertions apply in reverse text order, including adjacent deletions' inverses.
  return inverse.reverse().sort((left, right) => left.from - right.from || left.to - right.to)
}

export function prepareDocumentTransactionForSnapshot(
  expectedRevision: number,
  snapshotBefore: PieceTableSnapshot,
  edits: readonly TextEdit[],
  logicalRevisionCount: number,
  logicalRevisionScope: DocumentLogicalRevisionScope | null,
): PreparedDocumentTransaction {
  const normalized = normalizeTextEdits(edits)
  const applied = snapBatchEditRanges(snapshotBefore, normalized).filter(isEffectiveTextEdit)
  const candidate = applyBatchToPieceTable(snapshotBefore, applied)
  const hasTextChange = !pieceTableSnapshotsHaveSameText(snapshotBefore, candidate)
  const snapshotAfter = hasTextChange ? candidate : snapshotBefore
  return Object.freeze({
    hasTextChange,
    logicalRevisionCount,
    logicalRevisionScope,
    expectedRevision,
    snapshotBefore,
    snapshotAfter,
    edits: applied,
    inverseEdits: invertTextEdits(snapshotBefore, applied),
  })
}
