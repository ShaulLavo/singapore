// Loaded as tree.js inside the disposable packed build. Reuse the exact
// production landing helpers, including their changes to the reverse index.
import { coalescedPiece, lineBreaksBefore, orderAfter, placedPieces, slicePiece } from './avl.js'
import { PIECE_ORDER_STEP } from './orders.js'
import { ORIGINAL_BUFFER } from './node.js'

export const width = 16
// No zero-length stand-ins in this experiment. Negative length means hidden.
const stride = 6
const buffer = 0
const start = 1
const length = 2
const order = 3
const breaks = 4
const firstBreak = 5

function unpack(data, i) {
  return {
    buffer: data[i + buffer],
    start: data[i + start],
    length: Math.abs(data[i + length]),
    order: data[i + order],
    lineBreaks: data[i + breaks],
    firstLineBreak: data[i + firstBreak],
    visible: data[i + length] > 0,
  }
}

function write(data, i, piece) {
  data[i + buffer] = piece.buffer
  data[i + start] = piece.start
  data[i + length] = piece.visible ? piece.length : -piece.length
  data[i + order] = piece.order
  data[i + breaks] = piece.lineBreaks
  data[i + firstBreak] = piece.firstLineBreak
}

function leaf(data) {
  let visible = 0
  let original = 0
  let lines = 0
  let minimum = Infinity
  for (let i = 0; i < data.length; i += stride) {
    minimum = Math.min(minimum, data[i + buffer])
    if (data[i + buffer] === ORIGINAL_BUFFER) original += Math.abs(data[i + length])
    if (data[i + length] < 0) continue
    visible += data[i + length]
    lines += data[i + breaks]
  }
  return {
    data,
    children: null,
    first: data[order],
    last: data[data.length - stride + order],
    subtreePieces: data.length / stride,
    subtreeMinBuffer: minimum,
    subtreeVisibleLength: visible,
    subtreeOriginalLength: original,
    subtreeLineBreaks: lines,
  }
}

function branch(children) {
  let visible = 0
  let original = 0
  let lines = 0
  let pieces = 0
  let minimum = Infinity
  for (const child of children) {
    visible += child.subtreeVisibleLength
    original += child.subtreeOriginalLength
    lines += child.subtreeLineBreaks
    pieces += child.subtreePieces
    minimum = Math.min(minimum, child.subtreeMinBuffer)
  }
  return {
    data: null,
    children,
    first: children[0].first,
    last: children.at(-1).last,
    subtreePieces: pieces,
    subtreeMinBuffer: minimum,
    subtreeVisibleLength: visible,
    subtreeOriginalLength: original,
    subtreeLineBreaks: lines,
  }
}

// Spread overflows evenly, including a paste spanning more than two leaves.
// Pages never shrink because deletes keep their descriptors.
function split(values, unit, page) {
  const count = values.length / unit
  if (count <= width) return [page(values)]
  const pages = Math.ceil(count / width)
  const result = []
  let from = 0
  for (let n = 1; n <= pages; n++) {
    const to = Math.floor((n * count) / pages) * unit
    result.push(page(values.slice(from, to)))
    from = to
  }
  return result
}

function rootOf(pages) {
  while (pages.length > 1) pages = split(pages, 1, branch)
  return pages[0]
}

export function initial(piece) {
  if (!piece) return null
  const data = new Float64Array(stride)
  write(data, 0, piece)
  return leaf(data)
}

function cut(piece, at, upper, edit) {
  const before = lineBreaksBefore(edit.buffers, piece, at)
  const next = orderAfter(piece.order, upper, edit.context)
  const left = slicePiece(piece, 0, at, piece.order, 0, before, piece.visible)
  const right = slicePiece(
    piece,
    at,
    piece.length,
    next,
    before,
    piece.lineBreaks - before,
    piece.visible,
  )
  edit.context.changes.push(right)
  return [left, right]
}

function place(edit, lower, upper) {
  if (!edit.pending) return []
  return placedPieces(edit.buffers, edit.pending, lower, upper)
}

function insert(piece, at, upper, edit) {
  if (at === 0) return place(edit, null, piece.order).concat(piece)
  if (at < piece.length) {
    const [left, right] = cut(piece, at, upper, edit)
    return [left].concat(place(edit, left.order, right.order), right)
  }
  return [piece].concat(place(edit, piece.order, upper))
}

// For a replacement, insert before the first hidden unit, even if there
// are already tombstones immediately to its left. Only boundary pieces split.
function hide(piece, from, to, lower, upper, edit) {
  if (!piece.visible) return [piece]
  const result = []
  if (from > 0) {
    const [left, rest] = cut(piece, from, upper, edit)
    result.push(left)
    lower = left.order
    piece = rest
    to -= from
  }
  if (to < piece.length) {
    const [hidden, tail] = cut(piece, to, upper, edit)
    result.push({ ...hidden, visible: false }, tail)
  } else {
    result.push({ ...piece, visible: false })
  }
  if (from < 0 || !edit.pending) return result
  const additions = place(edit, lower, piece.order)
  return result.toSpliced(Number(from > 0), 0, ...additions)
}

function rewriteLeaf(data, from, to, lower, upper, edit) {
  let i = 0
  // Insert after the visible piece ending here. Offset zero precedes even
  // leading tombstones. A range instead seeks its first visible unit.
  while (i < data.length) {
    const size = Math.max(0, data[i + length])
    if (edit.inserting ? from <= size : from < size && size > 0) break
    from -= size
    to -= size
    lower = data[i + order]
    i += stride
  }
  if (edit.inserting && from > 0 && from === data[i + length]) {
    const probe = edit.context.probe
    const joined = coalescedPiece(edit.buffers, unpack(data, i), probe)
    if (joined) {
      probe.outcome = 'coalesce'
      const copy = data.slice()
      write(copy, i, joined)
      return [leaf(copy)]
    }
  }
  const begin = i
  const additions = []
  do {
    const piece = unpack(data, i)
    i += stride
    const after = i === data.length ? upper : data[i + order]
    if (edit.inserting) {
      additions.push(...insert(piece, from, after, edit))
      break
    }
    additions.push(...hide(piece, from, to, lower, after, edit))
    lower = piece.order
    const size = piece.visible ? piece.length : 0
    from -= size
    to -= size
  } while (to > 0 && i < data.length)

  const output = new Float64Array(begin + additions.length * stride + data.length - i)
  output.set(data.subarray(0, begin))
  for (let j = 0; j < additions.length; j++) write(output, begin + j * stride, additions[j])
  output.set(data.subarray(i), begin + additions.length * stride)
  return split(output, stride, leaf)
}

function replaceChild(children, i, pages) {
  if (pages.length === 1) {
    children[i] = pages[0]
    return
  }
  children.splice(i, 1, ...pages)
}

function rewrite(node, from, to, lower, upper, edit) {
  if (node.data) return rewriteLeaf(node.data, from, to, lower, upper, edit)
  const children = node.children
  const next = children.slice()
  let extra = 0
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    const size = child.subtreeVisibleLength
    const overlaps = size > 0 && from < size && to > 0
    if (edit.inserting ? from <= size : overlaps) {
      const after = children[i + 1]?.first ?? upper
      const pages = rewrite(child, from, to, lower, after, edit)
      replaceChild(next, i + extra, pages)
      extra += pages.length - 1
      if (edit.inserting || to <= size) break
    }
    lower = child.last
    from -= size
    to -= size
  }
  return split(next, 1, branch)
}

export function insertAtVisibleOffset(root, at, buffers, context) {
  const edit = { buffers, context, pending: context, inserting: true }
  if (root) return rootOf(rewrite(root, at, at, null, null, edit))
  const pieces = place(edit, null, null)
  const data = new Float64Array(pieces.length * stride)
  for (let i = 0; i < pieces.length; i++) write(data, i * stride, pieces[i])
  return rootOf(split(data, stride, leaf))
}

export function hideVisibleRange(root, from, to, buffers, context, _epoch, pending) {
  return rootOf(
    rewrite(root, from, to, null, null, { buffers, context, pending, inserting: false }),
  )
}

export function normalizePieceOrders(node, next, _epoch, relabel) {
  return normalizePage(node, next, relabel)
}

function normalizePage(node, next, relabel) {
  if (node.children) {
    return branch(node.children.map((child) => normalizePage(child, next, relabel)))
  }
  const data = node.data.slice()
  for (let i = 0; i < data.length; i += stride) {
    relabel(unpack(data, i), next.value)
    data[i + order] = next.value
    next.value += PIECE_ORDER_STEP
  }
  return leaf(data)
}

export function* pieces(node) {
  if (!node) return
  if (node.children) {
    for (const child of node.children) yield* pieces(child)
    return
  }
  for (let i = 0; i < node.data.length; i += stride) yield unpack(node.data, i)
}

// Original units and visible units use prefix sums. Inserted units use
// the reverse index's order and each child's inclusive high key.
function locate(node, key, by, prefix = 0) {
  if (!node || (key < 0 && by !== 'order')) return null
  if (!node.children) return locateInLeaf(node.data, key, by, prefix)
  for (const child of node.children) {
    if (by === 'order' ? key <= child.last : key < child[by]) {
      return locate(child, key, by, prefix)
    }
    if (by !== 'order') key -= child[by]
    prefix += child.subtreeVisibleLength
  }
  return null
}

function locateInLeaf(data, key, by, prefix) {
  for (let i = 0; i < data.length; i += stride) {
    const visible = Math.max(0, data[i + length])
    const original = data[i + buffer] === ORIGINAL_BUFFER ? Math.abs(data[i + length]) : 0
    const span = by === 'subtreeOriginalLength' ? original : visible
    if (by === 'order' ? key === data[i + order] : key < span) {
      return { piece: unpack(data, i), visibleStart: prefix }
    }
    if (by !== 'order') key -= span
    prefix += visible
  }
  return null
}

export const findOriginalPiece = (node, unit) => locate(node, unit, 'subtreeOriginalLength')
export const findPieceByOrder = (node, key) => locate(node, key, 'order')

export function findVisiblePieceContainingOffset(node, at) {
  const found = locate(node, at, 'subtreeVisibleLength')
  return found && found.visibleStart < at ? found : null
}

export function findVisiblePieceStartingAt(node, at) {
  const found = locate(node, at, 'subtreeVisibleLength')
  return found?.visibleStart === at ? found : null
}

export function findVisiblePieceEndingAt(node, at) {
  const found = locate(node, at - 1, 'subtreeVisibleLength')
  return found && found.visibleStart + found.piece.length === at ? found : null
}

// Scan away from a tombstone up to the first equally old or older
// descriptor. Skip complete subtrees on either side of the gap.
function scan(node, key, id, direction, gap) {
  const before = direction < 0
  if (before ? node.first >= key : node.last <= key) return
  if (node.subtreeMinBuffer > id) {
    gap.length += node.subtreeVisibleLength
    return
  }
  if (node.data) return scanLeaf(node.data, key, id, direction, gap)
  const children = node.children
  let i = before ? children.length - 1 : 0
  for (; !gap.done && children[i]; i += direction) scan(children[i], key, id, direction, gap)
}

function scanLeaf(data, key, id, direction, gap) {
  const before = direction < 0
  let i = before ? data.length - stride : 0
  for (; i >= 0 && i < data.length; i += direction * stride) {
    if (before ? data[i + order] >= key : data[i + order] <= key) continue
    if (data[i + buffer] <= id) {
      gap.done = true
      return
    }
    gap.length += Math.max(0, data[i + length])
  }
}

function newer(node, key, id, direction) {
  const gap = { done: false, length: 0 }
  scan(node, key, id, direction, gap)
  return gap.length
}

export const newerVisibleLengthBefore = (node, key, id) => newer(node, key, id, -1)
export const newerVisibleLengthAfter = (node, key, id) => newer(node, key, id, 1)

// Unused imports of the shared reads and anchors modules. Fail closed.
function unsupported() {
  throw new Error('Outside the packed benchmark API')
}
export {
  unsupported as flattenNodes,
  unsupported as collectTextInRange,
  unsupported as forEachTextInRange,
}
