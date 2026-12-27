// The narrower candidate selected after the two threshold checks. The broad
// guard in batch.mjs remains available for experiments with edited trees.
export function useBuilder(snapshot, edits) {
  if (edits.length < 256 || snapshot.charIds || snapshot.pieceCount !== 1) return false
  const piece = snapshot.root.piece
  if (!piece.visible || piece.buffer !== snapshot.buffers.original) return false
  return edits.every((edit) => edit.from < edit.to)
}
