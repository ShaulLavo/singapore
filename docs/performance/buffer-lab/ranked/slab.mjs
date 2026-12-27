// A compact immutable version of an AVL node. Keep stable left and right
// object identities for diff, inspection and reclamation. Group adjacent
// numeric fields in short slabs. Editing uses the unchanged own() to copy
// a visited path back into ordinary mutable nodes.
import { bulkRoot } from './tree.js'
import { PIECE_ORDER_STEP } from './orders.js'

const stride = 10
const perSlab = 128

class SlabNode {
  constructor(slab, rank, left, right) {
    this.slab = slab
    this.rank = rank
    this.left = left
    this.right = right
  }

  get epoch() {
    return NaN
  }
  get at() {
    return (this.rank % perSlab) * stride
  }
  get subtreeVisibleLength() {
    return this.slab[this.at + 5]
  }
  get subtreeOriginalLength() {
    return this.slab[this.at + 6]
  }
  get subtreeLineBreaks() {
    return this.slab[this.at + 7]
  }
  get subtreeMinBuffer() {
    return this.slab[this.at + 8]
  }
  get subtreePieces() {
    return this.slab[this.at + 9] >>> 6
  }
  get height() {
    return this.slab[this.at + 9] & 63
  }
  get piece() {
    const a = this.slab
    const i = this.at
    const length = a[i + 2] | 0
    return {
      buffer: a[i],
      start: a[i + 1],
      length: Math.abs(length),
      order: (this.rank + 1) * PIECE_ORDER_STEP,
      lineBreaks: a[i + 3],
      firstLineBreak: a[i + 4],
      visible: length > 0,
    }
  }
}

function fill(node, p, count) {
  const { slab, at, left, right } = node
  slab[at] = p.buffer
  slab[at + 1] = p.start
  slab[at + 2] = p.visible ? p.length : -p.length
  slab[at + 3] = p.lineBreaks
  slab[at + 4] = p.firstLineBreak
  slab[at + 5] =
    (left?.subtreeVisibleLength ?? 0) +
    (right?.subtreeVisibleLength ?? 0) +
    (p.visible ? p.length : 0)
  slab[at + 6] =
    (left?.subtreeOriginalLength ?? 0) +
    (right?.subtreeOriginalLength ?? 0) +
    (p.buffer === 0 ? p.length : 0)
  slab[at + 7] =
    (left?.subtreeLineBreaks ?? 0) +
    (right?.subtreeLineBreaks ?? 0) +
    (p.visible ? p.lineBreaks : 0)
  slab[at + 8] = Math.min(
    p.buffer,
    left?.subtreeMinBuffer ?? Infinity,
    right?.subtreeMinBuffer ?? Infinity,
  )
  slab[at + 9] = count * 64 + Math.max(left?.height ?? 0, right?.height ?? 0) + 1
  return node
}

function subtree(pieces, slabs, from, to) {
  if (from >= to) return null
  const mid = (from + to) >>> 1
  const left = subtree(pieces, slabs, from, mid)
  const right = subtree(pieces, slabs, mid + 1, to)
  const slab = slabs[Math.floor(mid / perSlab)]
  return fill(new SlabNode(slab, mid, left, right), pieces[mid], to - from)
}

function fits(pieces) {
  if (pieces.length >= 2 ** 26) return false
  let units = 0
  for (const p of pieces) {
    if (!p.length || p.length > 0x7fffffff) return false
    if (Math.max(p.start, p.firstLineBreak, p.lineBreaks, p.buffer) > 0xffffffff) return false
    units += p.length
  }
  return units <= 0xffffffff
}

export function build(pieces, epoch) {
  if (!fits(pieces)) return bulkRoot(pieces, epoch)
  const slabs = []
  for (let i = 0; i < pieces.length; i += perSlab)
    slabs.push(new Uint32Array(stride * Math.min(pieces.length - i, perSlab)))
  return subtree(pieces, slabs, 0, pieces.length)
}
