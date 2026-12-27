import type { Piece } from './pieceTableTypes'

export const PIECE_ORDER_STEP = 1024
export const PIECE_ORDER_MIN_GAP = 1e-9
// No order goes below this: values under it name stand-ins (standIns.ts), and
// staying within V8's small integers keeps an index slot unboxed. Inserts at
// the front walk down toward it and relabel once they would cross it.
export const PIECE_ORDER_FLOOR = -(2 ** 29)

const orderStep = (lower: number | null, upper: number | null, count: number): number | null => {
  if (lower === null || upper === null) return PIECE_ORDER_STEP
  const gap = upper - lower
  if (gap <= PIECE_ORDER_MIN_GAP * (count + 1)) return null
  return gap / (count + 1)
}

// At large orders even a step above the minimum gap can round back to a
// neighbour. Check the actual stored value before accepting it.
const fitsBetween = (order: number, lower: number, upper: number | null): boolean =>
  order >= PIECE_ORDER_FLOOR && order > lower && order < (upper ?? Infinity)

export const allocateOrdersBetween = (
  lower: number | null,
  upper: number | null,
  count: number,
): number[] | null => {
  if (count <= 0) return []
  const step = orderStep(lower, upper, count)
  if (step === null) return null

  // Keep a plain loop here. Array.from with a callback was the hottest frame
  // of the zero-copy edit profile.
  const orders: number[] = []
  let previous = lower ?? -Infinity
  for (let index = 1; index <= count; index += 1) {
    const order =
      lower === null && upper !== null
        ? upper - (count + 1 - index) * step
        : (lower ?? 0) + index * step
    if (!fitsBetween(order, previous, upper)) return null
    orders.push(order)
    previous = order
  }
  return orders
}

// The one-order case of allocateOrdersBetween without the array: a split
// needs exactly one order for its right half.
export const allocateOrderBetween = (lower: number, upper: number | null): number | null => {
  const step = orderStep(lower, upper, 1)
  if (step === null) return null
  const order = lower + step
  return fitsBetween(order, lower, upper) ? order : null
}

export const assignPieceOrders = (
  pieces: readonly Piece[],
  lower: number | null,
  upper: number | null,
): { pieces: Piece[]; normalizeOrders: boolean } => {
  const orders = allocateOrdersBetween(lower, upper, pieces.length)

  if (!orders) {
    return {
      pieces: pieces.map((piece, index) => ({
        ...piece,
        order: (lower ?? 0) + (index + 1) * PIECE_ORDER_MIN_GAP,
      })),
      normalizeOrders: true,
    }
  }

  return {
    pieces: pieces.map((piece, index) => ({ ...piece, order: orders[index]! })),
    normalizeOrders: false,
  }
}
