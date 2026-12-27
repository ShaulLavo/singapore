// Installed in edits.js on request. A sorted batch of nonempty ranges on
// one original Piece leaves a shrinking untouched prefix during the descent.
import { bulkRoot, splitOriginal } from './tree.js'
function tryBulk(state, ordered, epoch) {
  const head = state.root
  if (!head || head.subtreePieces !== 1 || ordered.length < 128) return false
  if (ordered.some((edit) => edit.to <= edit.from)) return false
  let prefix = head.piece ?? head.dataPiece
  if (!prefix || prefix.buffer !== 0 || !prefix.visible) return false
  const reversed = []
  for (const edit of ordered) {
    const context = insertContext(state, edit.text, false)
    const pending = edit.text ? context : null
    const upper = reversed.at(-1)?.order ?? null
    const run = splitOriginal(prefix, edit.from, edit.to, null, upper, {
      buffers: state.buffers,
      context,
      pending,
    })
    if (pending) state.buffers = context.appendedBuffers
    state.normalizeOrders ||= context.normalizeOrders
    const keep = Number(edit.from > 0)
    for (let i = run.length - 1; i >= keep; i--) reversed.push(run[i])
    prefix = keep ? run[0] : null
  }
  if (prefix) reversed.push(prefix)
  state.root = bulkRoot(reversed.reverse(), epoch)
  return true
}
