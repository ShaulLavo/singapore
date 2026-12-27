// Installed beside the compiled buffer. Runs only after its range validation,
// Unicode repair and sort. A whole rebuild spends work on every stored Piece,
// so keep the existing path for small batches and sparse edits in large trees.
import { appendChunksToBuffers, countPieceLineBreaksBefore } from './buffers.js'
import { applyReverseIndexChanges, relabelReverseIndex } from './reverseIndex.js'
import { createSnapshot } from './snapshot.js'
import { PIECE_ORDER_STEP } from './orders.js'
import { rows, build } from './layout.js'

export function eligible(snapshot, edits) {
  if (snapshot.charIds || edits.length < 128 || snapshot.pieceCount > 4 * edits.length) return false
  return edits.every((edit) => edit.to > edit.from)
}

// Buffer IDs determine anchor bias at a deleted gap. Assign them from the
// right as usual, then emit Pieces from the left in final rank order.
function additions(buffers, edits) {
  const fresh = []
  const ends = new Uint32Array(edits.length + 1)
  for (let i = edits.length - 1; i >= 0; i--) {
    const text = edits[i].text
    ends[i + 1] = fresh.length
    if (!text.length) continue
    const next = appendChunksToBuffers(buffers, text)
    buffers = next.buffers
    for (const p of next.pieces) fresh.push(p)
  }
  ends[0] = fresh.length
  return { buffers, fresh, ends }
}

const order = (out) => (out.length + 1) * PIECE_ORDER_STEP

function insert(state) {
  const { out, fresh, ends, index } = state
  for (let j = ends[index + 1]; j < ends[index]; j++) {
    const piece = fresh[j]
    piece.order = order(out)
    out.push(piece)
  }
}

// Only the first part keeps the original reverse-index key. A later cut
// may belong to a previously inserted buffer, including one with stand-ins.
function emit(state, original, start, end, before, after, visible) {
  const piece = {
    buffer: original.buffer,
    start: original.start + start,
    length: end - start,
    order: order(state.out),
    lineBreaks: after - before,
    firstLineBreak: original.firstLineBreak + before,
    visible,
  }
  state.out.push(piece)
  if (piece.length === 0) return void state.standIns.push(piece.start, piece.order)
  if (piece.buffer === 0) return
  if (start === 0) return void state.moves.push(piece.buffer, piece.start, piece.order)
  state.cuts.push(piece)
}

function emitRow(state, piece, offset) {
  if (!piece.visible) {
    emit(state, piece, 0, piece.length, 0, piece.lineBreaks, false)
    return offset
  }
  let from = 0
  let breaks = 0
  while (from < piece.length) {
    const edit = state.edits[state.index]
    const here = offset + from
    const covered = edit !== undefined && edit.from <= here
    if (edit?.from === here) insert(state)
    const boundary = covered ? edit.to : (edit?.from ?? Infinity)
    const end = Math.min(piece.length, boundary - offset)
    const next =
      end === piece.length || !piece.lineBreaks
        ? piece.lineBreaks
        : countPieceLineBreaksBefore(state.buffers, piece, end)
    emit(state, piece, from, end, breaks, next, !covered)
    if (covered && end + offset === edit.to) state.index++
    from = end
    breaks = next
  }
  return offset + piece.length
}

export function buildBatch(snapshot, edits, epoch) {
  const input = additions(snapshot.buffers, edits)
  const state = { ...input, out: [], moves: [], standIns: [], cuts: [], edits, index: 0 }
  let offset = 0
  for (const p of rows(snapshot.root)) offset = emitRow(state, p, offset)
  if (state.index !== edits.length) throw Error('unapplied range')
  let index = applyReverseIndexChanges(snapshot.reverseIndex, input.fresh)
  index = applyReverseIndexChanges(index, state.cuts)
  if (state.moves.length || state.standIns.length)
    index = relabelReverseIndex(index, state.moves, state.standIns)
  return createSnapshot(input.buffers, build(state.out, epoch), index)
}
