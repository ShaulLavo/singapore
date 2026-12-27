import { getSubtreePieces, own } from './node'
import {
  allocateOrdersBetween,
  PIECE_ORDER_FLOOR,
  PIECE_ORDER_MIN_GAP,
  PIECE_ORDER_STEP,
} from './orders'
import type { Piece, PieceTreeNode } from './pieceTableTypes'
import { normalizePieceOrders } from './tree'

type Relabel = (piece: Piece, order: number) => void

// Physical ranks include tombstones and stand-ins. The two bounds enclose
// every piece sharing a provisional order, regardless of the tree's shape.
const rank = (node: PieceTreeNode | null, order: number, inclusive: boolean): number => {
  let count = 0
  while (node) {
    const current = node.piece.order
    if (current < order || (inclusive && current === order)) {
      count += getSubtreePieces(node.left) + 1
      node = node.right
      continue
    }
    node = node.left
  }
  return count
}

const orderAt = (node: PieceTreeNode | null, at: number): number | null => {
  while (node) {
    const left = getSubtreePieces(node.left)
    if (at === left) return node.piece.order
    if (at < left) {
      node = node.left
      continue
    }
    at -= left + 1
    node = node.right
  }
  return null
}

// No shape or summary depends on order. Copy only the window and its paths
// to the root, reusing nodes already owned by this edit.
const rewrite = (
  node: PieceTreeNode,
  base: number,
  orders: readonly number[],
  epoch: number,
  relabel: Relabel,
): PieceTreeNode => {
  const next = own(node, epoch)
  // base is the subtree's first rank relative to the start of the window.
  const at = base + getSubtreePieces(node.left)
  if (node.left && at > 0) next.left = rewrite(node.left, base, orders, epoch, relabel)
  if (at >= 0 && at < orders.length) {
    const order = orders[at]!
    relabel(node.piece, order)
    next.piece = { ...node.piece, order }
  }
  if (node.right && at + 1 < orders.length)
    next.right = rewrite(node.right, at + 1, orders, epoch, relabel)
  return next
}

const repairGap = (
  root: PieceTreeNode,
  order: number,
  epoch: number,
  relabel: Relabel,
): PieceTreeNode => {
  const first = rank(root, order, false)
  const end = rank(root, order, true)
  if (end - first < 2) return root

  // Double until the window contains the entire tie and has spare space
  // for further typing. Only try the allocator between untouched neighbours.
  for (let radius = 8; ; radius *= 2) {
    const from = Math.max(0, first - radius)
    const to = Math.min(root.subtreePieces, first + radius)
    if (to < end) continue
    if (from === 0 && to === root.subtreePieces)
      return normalizePieceOrders(root, { value: PIECE_ORDER_STEP }, epoch, relabel)!
    const lower = orderAt(root, from - 1)
    const upper = orderAt(root, to)
    // Reserve twelve more midpoint inserts per gap where precision allows.
    const reserve = (to - from + 1) * PIECE_ORDER_MIN_GAP * 2 ** 12
    if (upper !== null && upper - (lower ?? PIECE_ORDER_FLOOR) <= reserve) continue
    let orders = allocateOrdersBetween(lower, upper, to - from)
    // At the floor even a wider prefix may lack room for full-size steps.
    if (!orders && lower === null)
      orders = allocateOrdersBetween(PIECE_ORDER_FLOOR, upper, to - from)
    if (orders) return rewrite(root, -from, orders, epoch, relabel)
  }
}

export const repairPieceOrders = (
  root: PieceTreeNode | null,
  changes: readonly Piece[],
  epoch: number,
  relabel: Relabel,
): PieceTreeNode | null => {
  // Explicit normalization without an edit still spaces the whole tree.
  if (!root || changes.length === 0)
    return normalizePieceOrders(root, { value: PIECE_ORDER_STEP }, epoch, relabel)

  // Every tie contains a new key. Check each distinct order against the
  // current root, as an earlier window can resolve several gaps at once.
  const orders = new Set<number>()
  for (const piece of changes) orders.add(piece.order)
  let next = root
  for (const order of orders) next = repairGap(next, order, epoch, relabel)
  return next
}
