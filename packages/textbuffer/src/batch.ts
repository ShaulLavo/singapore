import { appendChunksToBuffers, countPieceLineBreaksBefore } from './buffers'
import { balancedRun } from './node'
import { PIECE_ORDER_STEP } from './orders'
import type {
  Piece,
  PieceTableBuffers,
  PieceTableEdit,
  PieceTableTreeSnapshot,
} from './pieceTableTypes'
import { applyReverseIndexChanges } from './reverseIndex'
import { createSnapshot } from './snapshot'
import { slicePiece } from './tree'

// Deleted anchors compare buffer IDs by age. Allocate right to left just as
// incremental edits do, keeping the chunks of each replacement together.
function appendReplacements(buffers: PieceTableBuffers, edits: readonly PieceTableEdit[]) {
  const inserted: Piece[] = []
  // Edit i owns [ends[i + 1], ends[i]) in this reverse-ordered list.
  const ends = new Uint32Array(edits.length + 1)
  for (let i = edits.length - 1; i >= 0; i--) {
    const { text } = edits[i]!
    ends[i + 1] = inserted.length
    if (!text.length) continue
    const appended = appendChunksToBuffers(buffers, text)
    buffers = appended.buffers
    for (const piece of appended.pieces) inserted.push(piece)
  }
  ends[0] = inserted.length
  return { buffers, inserted, ends }
}

// The caller has validated, sorted and snapped the batch. With just the
// original Piece every source offset is a cut in that Piece. No existing
// insertion, split or stand-in needs its reverse entry moved.
export function buildOriginalBatch(
  snapshot: PieceTableTreeSnapshot,
  edits: readonly PieceTableEdit[],
  epoch: number,
): PieceTableTreeSnapshot | null {
  if (snapshot.pieceCount !== 1 || snapshot.charIds) return null
  const original = snapshot.root!.piece
  if (!original.visible || original.buffer !== snapshot.buffers.original) return null
  if (!edits.every((edit) => edit.from < edit.to)) return null

  const { buffers, inserted, ends } = appendReplacements(snapshot.buffers, edits)
  const pieces: Piece[] = []
  let offset = 0
  let breaks = 0

  function emitOriginal(end: number, visible: boolean) {
    if (offset === end) return
    const next =
      end === original.length || original.lineBreaks === 0
        ? original.lineBreaks
        : countPieceLineBreaksBefore(buffers, original, end)
    const order = (pieces.length + 1) * PIECE_ORDER_STEP
    pieces.push(slicePiece(original, offset, end, order, breaks, next - breaks, visible))
    offset = end
    breaks = next
  }

  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i]!
    emitOriginal(edit.from, true)
    // A replacement precedes its tombstone, even at touching ranges.
    for (let j = ends[i + 1]!; j < ends[i]!; j++) {
      const piece = { ...inserted[j]!, order: (pieces.length + 1) * PIECE_ORDER_STEP }
      inserted[j] = piece
      pieces.push(piece)
    }
    emitOriginal(edit.to, false)
  }
  emitOriginal(original.length, true)

  const root = balancedRun(pieces, 0, pieces.length, epoch)
  const index = applyReverseIndexChanges(snapshot.reverseIndex, inserted)
  return createSnapshot(buffers, root, index)
}
