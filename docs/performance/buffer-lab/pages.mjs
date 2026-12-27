// Installed as tree.js. Reuse the original #331 cut, place, insert and hide
// routines and the actual AVL landing helpers. All page operations below are new.
import { coalescedPiece, lineBreaksBefore, orderAfter, placedPieces, slicePiece } from './avl.js'
import { PIECE_ORDER_STEP } from './orders.js'
import { bufferUnitAt, forEachBufferSpan } from './buffers.js'
import { isLowSurrogate, isHighSurrogate, mendsCutAtStart, mendsCutAtEnd } from './surrogates.js'

export const width = Number(process.env.WIDTH || 16)
export const fan = Number(process.env.FAN || 8)
export const binary = process.env.KIND === 'binary'
const objects = process.env.PACK === 'obj'
const typed = process.env.PACK === 'f64'
const fast = !!process.env.FAST
const reuse = !process.env.COPY
const stride = objects ? 1 : 6
const capacity = width * stride
function allocate() {
  if (typed) return new Float64Array(capacity)
  return []
}
function get(data, at) {
  if (objects) return data[at]
  const i = at * 6
  return {
    buffer: data[i],
    start: data[i + 1],
    length: Math.abs(data[i + 2]),
    order: data[i + 3],
    lineBreaks: data[i + 4],
    firstLineBreak: data[i + 5],
    visible: data[i + 2] > 0,
  }
}
function put(data, at, p) {
  if (objects) {
    data[at] = p
    return
  }
  const i = at * 6
  data[i] = p.buffer
  data[i + 1] = p.start
  data[i + 2] = p.visible ? p.length : -p.length
  data[i + 3] = p.order
  data[i + 4] = p.lineBreaks
  data[i + 5] = p.firstLineBreak
}
const keyAt = (data, i) => (objects ? data[i].order : data[i * 6 + 3])
const idAt = (data, i) => (objects ? data[i].buffer : data[i * 6])
const extent = (data, i) => (objects ? data[i].length : Math.abs(data[i * 6 + 2]))
export function sizeAt(data, i) {
  if (objects) return data[i].visible ? data[i].length : 0
  return Math.max(0, data[i * 6 + 2])
}
export const linesAt = (data, i) => (objects ? data[i].lineBreaks : data[i * 6 + 4])
const copyLeaf = (node) => node.data.slice()
function changeOrder(d, i, p, order) {
  if (objects) d[i] = { ...p, order }
  else d[i * 6 + 3] = order
}
export const pieceAt = get
function page(data, children, epoch) {
  return {
    data,
    children,
    epoch,
    height: 1,
    first: 0,
    last: 0,
    subtreePieces: 0,
    subtreeVisibleLength: 0,
    subtreeOriginalLength: 0,
    subtreeMinBuffer: 0,
    subtreeLineBreaks: 0,
  }
}
function own(node, epoch) {
  if (reuse && node.epoch === epoch) return node
  if (node.data) return { ...node, epoch, data: copyLeaf(node) }
  return { ...node, epoch, children: node.children.slice() }
}
function leaf(node, count) {
  const data = node.data
  let visible = 0,
    original = 0,
    lines = 0,
    minimum = Infinity
  for (let i = 0; i < count; i++) {
    const id = idAt(data, i)
    minimum = Math.min(minimum, id)
    if (id === 0) original += extent(data, i)
    const size = sizeAt(data, i)
    visible += size
    if (size) lines += linesAt(data, i)
  }
  node.first = keyAt(data, 0)
  node.last = keyAt(data, count - 1)
  node.subtreePieces = count
  node.subtreeMinBuffer = minimum
  node.subtreeVisibleLength = visible
  node.subtreeOriginalLength = original
  node.subtreeLineBreaks = lines
  return node
}
function branch(node) {
  const children = node.children
  let visible = 0,
    original = 0,
    lines = 0,
    pieces = 0,
    minimum = Infinity
  for (const child of children) {
    visible += child.subtreeVisibleLength
    original += child.subtreeOriginalLength
    lines += child.subtreeLineBreaks
    pieces += child.subtreePieces
    minimum = Math.min(minimum, child.subtreeMinBuffer)
  }
  node.first = children[0].first
  node.last = children[children.length - 1].last
  node.height = binary
    ? 1 + Math.max(children[0].height, children[1].height)
    : children[0].height + 1
  node.subtreePieces = pieces
  node.subtreeMinBuffer = minimum
  node.subtreeVisibleLength = visible
  node.subtreeOriginalLength = original
  node.subtreeLineBreaks = lines
  return node
}
function makeLeaf(values, from, to, epoch) {
  const data = allocate()
  for (let i = from; i < to; i++) put(data, i - from, values[i])
  return leaf(page(data, null, epoch), to - from)
}
function distribute(values, limit, make, epoch) {
  const n = Math.ceil(values.length / limit)
  const pages = []
  let from = 0
  for (let j = 1; j <= n; j++) {
    const to = Math.floor((values.length * j) / n)
    pages.push(make(values, from, to, epoch))
    from = to
  }
  return pages
}
const makeBranch = (children, from, to, epoch) =>
  branch(page(null, children.slice(from, to), epoch))
const pair = (a, b, e) => branch(page(null, [a, b], e))
function balance(a, b, e) {
  if (a.height > b.height + 1) {
    const [l, r] = a.children
    if (l.height >= r.height) return pair(l, pair(r, b, e), e)
    return pair(pair(l, r.children[0], e), pair(r.children[1], b, e), e)
  }
  if (b.height > a.height + 1) {
    const [l, r] = b.children
    if (r.height >= l.height) return pair(pair(a, l, e), r, e)
    return pair(pair(a, l.children[0], e), pair(l.children[1], r, e), e)
  }
  return pair(a, b, e)
}
function join(a, b, e) {
  if (a.height > b.height + 1) return balance(a.children[0], join(a.children[1], b, e), e)
  if (b.height > a.height + 1) return balance(join(a, b.children[0], e), b.children[1], e)
  return pair(a, b, e)
}
function rootOf(pages, epoch) {
  if (binary) return pages.reduce((a, b) => join(a, b, epoch))
  while (pages.length > 1) pages = distribute(pages, fan, makeBranch, epoch)
  return pages[0]
}
export const initial = (p) => (p ? makeLeaf([p], 0, 1, -1) : null)
function spliceLeaf(node, begin, end, added, epoch) {
  const count = node.subtreePieces + added.length - (end - begin)
  if (count > width) {
    const values = []
    for (let i = 0; i < begin; i++) values.push(get(node.data, i))
    for (const p of added) values.push(p)
    for (let i = end; i < node.subtreePieces; i++) values.push(get(node.data, i))
    return distribute(values, width, makeLeaf, epoch)
  }
  const next = own(node, epoch)
  const data = next.data
  const delta = (count - node.subtreePieces) * stride
  for (let i = node.subtreePieces * stride - 1; delta && i >= end * stride; i--)
    data[i + delta] = data[i]
  for (let j = 0; j < added.length; j++) put(data, begin + j, added[j])
  return [leaf(next, count)]
}
function extend(node, probe) {
  node.subtreeVisibleLength += probe.text.length
  node.subtreeLineBreaks += probe.lineBreaks
  return [node]
}
function leafEdit(node, from, to, lower, upper, edit) {
  const { data, subtreePieces: count } = node
  let i = 0
  while (i < count) {
    const size = sizeAt(data, i)
    if (edit.inserting ? from <= size : from < size && size > 0) break
    from -= size
    to -= size
    lower = keyAt(data, i++)
  }
  if (edit.inserting && from > 0 && from === sizeAt(data, i)) {
    const probe = edit.context.probe
    const joined = coalescedPiece(edit.buffers, get(data, i), probe)
    if (joined) {
      probe.outcome = 'coalesce'
      const next = own(node, edit.epoch)
      put(next.data, i, joined)
      return fast ? extend(next, probe) : [leaf(next, count)]
    }
  }
  const begin = i
  const added = []
  do {
    const p = get(data, i++)
    const after = i === count ? upper : keyAt(data, i)
    if (edit.inserting) return spliceLeaf(node, begin, i, insert(p, from, after, edit), edit.epoch)
    for (const value of hide(p, from, to, lower, after, edit)) added.push(value)
    lower = p.order
    const size = p.visible ? p.length : 0
    from -= size
    to -= size
  } while (to > 0 && i < count)
  return spliceLeaf(node, begin, i, added, edit.epoch)
}
function update(node, from, to, lower, upper, edit) {
  if (node.data) return leafEdit(node, from, to, lower, upper, edit)
  const e = edit.epoch
  const next = own(node, e)
  const children = next.children
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    const size = child.subtreeVisibleLength
    const overlaps = size > 0 && from < size && to > 0
    if (edit.inserting ? from > size : !overlaps) {
      lower = child.last
      from -= size
      to -= size
      continue
    }
    const pages = update(child, from, to, lower, children[i + 1]?.first ?? upper, edit)
    if (pages.length === 1) children[i] = pages[0]
    else children.splice(i, 1, ...pages)
    i += pages.length - 1
    if (edit.inserting || to <= size) break
    lower = children[i].last
    from -= size
    to -= size
  }
  if (fast && edit.inserting && edit.context.probe.outcome === 'coalesce')
    return extend(next, edit.context.probe)
  if (binary && (children.length !== 2 || Math.abs(children[0].height - children[1].height) > 1))
    return [rootOf(children, e)]
  if (!binary && children.length > fan) return distribute(children, fan, makeBranch, e)
  return [branch(next)]
}
export function insertAtVisibleOffset(root, from, buffers, context, epoch) {
  const edit = { buffers, context, epoch, pending: context, inserting: true }
  if (!root) return rootOf(distribute(place(edit, null, null), width, makeLeaf, epoch), epoch)
  if (
    context.probe.snap &&
    splitPair(root, buffers, from) &&
    !(mendsCutAtStart(context.probe.text) && mendsCutAtEnd(context.probe.text))
  )
    from--
  return rootOf(update(root, from, from, null, null, edit), epoch)
}
export function hideVisibleRange(root, from, to, buffers, context, epoch, pending) {
  const snap = context.snap
  if (snap?.start && splitPair(root, buffers, from) && !mendsCutAtStart(snap.text)) from--
  if (snap?.end && splitPair(root, buffers, to) && !mendsCutAtEnd(snap.text)) to++
  const edit = { buffers, context, epoch, pending, inserting: false }
  return rootOf(update(root, from, to, null, null, edit), epoch)
}

export function rank(node, key, inclusive) {
  let n = 0
  if (!node.children) return leafRank(node, key, inclusive)
  for (const child of node.children) {
    if (child.last > key || (!inclusive && child.last === key))
      return n + rank(child, key, inclusive)
    n += child.subtreePieces
  }
  return n
}
function leafRank(node, key, inclusive) {
  let n = 0
  while (n < node.subtreePieces) {
    const current = keyAt(node.data, n)
    if (current > key || (!inclusive && current === key)) break
    n++
  }
  return n
}
export function orderAt(node, at) {
  if (at < 0 || at >= node.subtreePieces) return null
  if (node.data) return keyAt(node.data, at)
  for (const child of node.children) {
    if (at < child.subtreePieces) return orderAt(child, at)
    at -= child.subtreePieces
  }
  throw Error('Bad rank')
}
export function rewrite(node, base, orders, epoch, relabel) {
  const next = own(node, epoch)
  if (next.data) {
    const end = Math.min(node.subtreePieces, orders.length - base)
    for (let i = Math.max(0, -base); i < end; i++) {
      const p = get(next.data, i)
      const order = orders[base + i]
      relabel(p, order)
      changeOrder(next.data, i, p, order)
    }
    return leaf(next, node.subtreePieces)
  }
  for (let i = 0; i < next.children.length && base < orders.length; i++) {
    const child = next.children[i]
    if (base + child.subtreePieces > 0)
      next.children[i] = rewrite(child, base, orders, epoch, relabel)
    base += child.subtreePieces
  }
  return branch(next)
}
export function normalizePieceOrders(node, next, epoch, relabel) {
  if (!node) return null
  const out = own(node, epoch)
  if (out.children) {
    for (let i = 0; i < out.children.length; i++)
      out.children[i] = normalizePieceOrders(out.children[i], next, epoch, relabel)
    return branch(out)
  }
  for (let i = 0; i < node.subtreePieces; i++) {
    const p = get(out.data, i)
    relabel(p, next.value)
    changeOrder(out.data, i, p, next.value)
    next.value += PIECE_ORDER_STEP
  }
  return leaf(out, node.subtreePieces)
}
export function* pieces(node) {
  if (!node) return
  if (node.children) {
    for (const child of node.children) yield* pieces(child)
    return
  }
  for (let i = 0; i < node.subtreePieces; i++) yield get(node.data, i)
}
export function flattenNodes(root, acc) {
  for (const piece of pieces(root)) acc.push({ piece })
  return acc
}
function locate(node, key, by, prefix = 0) {
  if (!node || (by !== 2 && key < 0)) return null
  if (node.data) return locateLeaf(node, key, by, prefix)
  for (const child of node.children) {
    const span = by === 1 ? child.subtreeOriginalLength : child.subtreeVisibleLength
    if (by === 2 ? key <= child.last : key < span) return locate(child, key, by, prefix)
    if (by !== 2) key -= span
    prefix += child.subtreeVisibleLength
  }
  return null
}
function locateLeaf({ data, subtreePieces }, key, by, prefix) {
  for (let i = 0; i < subtreePieces; i++) {
    const size = sizeAt(data, i)
    let span = size
    if (by === 1) span = idAt(data, i) === 0 ? extent(data, i) : 0
    if (by === 2 ? key === keyAt(data, i) : key < span)
      return { piece: get(data, i), visibleStart: prefix }
    if (by !== 2) key -= span
    prefix += size
  }
  return null
}
export const findOriginalPiece = (root, key) => locate(root, key, 1)
export const findPieceByOrder = (root, key) => locate(root, key, 2)
export function findVisiblePieceContainingOffset(root, at) {
  const loc = locate(root, at, 0)
  return loc && loc.visibleStart < at ? loc : null
}
export function findVisiblePieceStartingAt(root, at) {
  const loc = locate(root, at, 0)
  return loc?.visibleStart === at ? loc : null
}
export function findVisiblePieceEndingAt(root, at) {
  const loc = locate(root, at - 1, 0)
  return loc && loc.visibleStart + loc.piece.length === at ? loc : null
}
export function codeUnitAt(root, buffers, at) {
  const loc = locate(root, at, 0)
  if (!loc) return -1
  return bufferUnitAt(buffers, loc.piece.buffer, loc.piece.start + at - loc.visibleStart)
}
function splitPair(root, buffers, at) {
  return (
    isLowSurrogate(codeUnitAt(root, buffers, at)) &&
    isHighSurrogate(codeUnitAt(root, buffers, at - 1))
  )
}
export const splitsSurrogatePair = (s, at) =>
  s.buffers.containsSurrogates && splitPair(s.root, s.buffers, at)
function scan(node, key, id, dir, gap) {
  if (dir < 0 ? node.first >= key : node.last <= key) return
  if (node.subtreeMinBuffer > id) {
    gap.length += node.subtreeVisibleLength
    return
  }
  const { data, children } = node
  if (children) {
    let i = dir < 0 ? children.length - 1 : 0
    for (; !gap.done && children[i]; i += dir) scan(children[i], key, id, dir, gap)
    return
  }
  let i = dir < 0 ? node.subtreePieces - 1 : 0
  for (; i >= 0 && i < node.subtreePieces; i += dir) {
    if (dir < 0 ? keyAt(data, i) >= key : keyAt(data, i) <= key) continue
    if (idAt(data, i) <= id) {
      gap.done = true
      return
    }
    gap.length += sizeAt(data, i)
  }
}
function newer(node, key, id, dir) {
  const gap = { length: 0, done: false }
  scan(node, key, id, dir, gap)
  return gap.length
}
export const newerVisibleLengthBefore = (node, key, id) => newer(node, key, id, -1)
export const newerVisibleLengthAfter = (node, key, id) => newer(node, key, id, 1)
export function forEachTextInRange(node, buffers, from, to, visit) {
  if (!node || to <= 0 || from >= node.subtreeVisibleLength) return
  if (!node.children) return visitRows(node, buffers, from, to, visit)
  for (const child of node.children) {
    if (to <= 0) break
    if (from < child.subtreeVisibleLength) forEachTextInRange(child, buffers, from, to, visit)
    from -= child.subtreeVisibleLength
    to -= child.subtreeVisibleLength
  }
}
function visitRows(node, buffers, from, to, visit) {
  for (let i = 0; i < node.subtreePieces && to > 0; i++) {
    const size = sizeAt(node.data, i)
    if (size && from < size) {
      const p = get(node.data, i)
      forEachBufferSpan(
        buffers,
        p.buffer,
        p.start + Math.max(0, from),
        p.start + Math.min(to, size),
        visit,
      )
    }
    from -= size
    to -= size
  }
}
export function collectTextInRange(node, buffers, from, to, acc) {
  forEachTextInRange(node, buffers, from, to, (t, a, b) => acc.push(t.slice(a, b)))
}
