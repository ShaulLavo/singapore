import { sizeAt, linesAt, pieceAt } from './tree.js'
import { countPieceLineBreaksBefore, pieceLineIndex } from './buffers.js'
import { lineBreakOffset } from './lineIndex.js'
function breakEnd(buffers, p, n) {
  return 1 + lineBreakOffset(pieceLineIndex(buffers, p), p.firstLineBreak + n - 1) - p.start
}
function select(node, buffers, n, base) {
  if (!node.children) return selectLeaf(node, buffers, n, base)
  for (const child of node.children) {
    if (n <= child.subtreeLineBreaks) return select(child, buffers, n, base)
    n -= child.subtreeLineBreaks
    base += child.subtreeVisibleLength
  }
  throw Error('Bad line count')
}
function selectLeaf(node, buffers, n, base) {
  for (let i = 0; i < node.subtreePieces; i++) {
    const size = sizeAt(node.data, i)
    if (!size) continue
    const lines = linesAt(node.data, i)
    if (n <= lines) return base + breakEnd(buffers, pieceAt(node.data, i), n)
    n -= lines
    base += size
  }
  throw Error('Bad leaf')
}
export function lineStartOffset(s, row) {
  if (row <= 0) return 0
  if (!s.root || row > s.root.subtreeLineBreaks) return s.length
  return select(s.root, s.buffers, row, 0)
}
function point(s, node, offset, at, row) {
  if (!node.children) return leafPoint(s, node, offset, at, row)
  for (const child of node.children) {
    if (at <= child.subtreeVisibleLength) return point(s, child, offset, at, row)
    at -= child.subtreeVisibleLength
    row += child.subtreeLineBreaks
  }
  throw Error('Bad offset')
}
function leafPoint(s, node, offset, at, row) {
  for (let i = 0; i < node.subtreePieces; i++) {
    const size = sizeAt(node.data, i)
    if (!size) continue
    if (at > size) {
      at -= size
      row += linesAt(node.data, i)
      continue
    }
    const p = pieceAt(node.data, i)
    const n = p.lineBreaks ? countPieceLineBreaksBefore(s.buffers, p, at) : 0
    if (n) return { row: row + n, column: at - breakEnd(s.buffers, p, n) }
    break
  }
  return { row, column: offset - lineStartOffset(s, row) }
}
export function offsetToPoint(s, offset) {
  if (offset < 0 || offset > s.length) throw RangeError('invalid offset')
  return offset ? point(s, s.root, offset, offset, 0) : { row: 0, column: 0 }
}
export function findLineRange(s, row, out) {
  row = Math.max(0, row)
  out.start = lineStartOffset(s, row)
  out.end = row < (s.root?.subtreeLineBreaks ?? 0) ? lineStartOffset(s, row + 1) - 1 : s.length
  out.piece = null
  out.pieceOffset = 0
}
export function pointToOffset(s, p) {
  const range = {}
  findLineRange(s, p.row, range)
  return Math.min(range.end, range.start + Math.max(0, p.column))
}
