// A retained compact subtree occupies consecutive rows. For a range that
// spans several rows in one slab, walk the rows directly. Edited paths
// have ordinary nodes and continue to use the production traversal.
function scanRows(node, buffers, start, end, acc, base) {
  const first = node.at - 10 * (node.left?.subtreePieces ?? 0)
  const last = first + 10 * node.subtreePieces
  if (first < 0 || last > node.slab.length) return false
  if (start >= base + node.subtreeVisibleLength) return true
  const append = (text, i, j) => acc.push(text.slice(i, j))
  const d = node.slab
  let offset = base
  for (let i = first; i < last && offset < end; i += 10) {
    const length = d[i + 2] | 0
    if (length <= 0) continue
    if (offset + length > start) {
      const a = d[i + 1] + Math.max(0, start - offset)
      const b = d[i + 1] + Math.min(length, end - offset)
      forEachBufferSpan(buffers, d[i], a, b, append)
    }
    offset += length
  }
  return true
}
