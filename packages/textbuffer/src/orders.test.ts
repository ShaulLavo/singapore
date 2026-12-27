import { expect, test } from 'vitest'
import { validatePieceTreeInvariants } from './debug'
import {
  anchorBefore,
  applyBatchToPieceTable,
  createPieceTableSnapshot,
  resolveAnchor,
  resolveAnchorLinear,
} from './index'
import { allocateOrderBetween, allocateOrdersBetween } from './orders'

// At this magnitude adjacent doubles are farther apart than the minimum gap.
const base = 2 ** 24
const spacing = base * Number.EPSILON

test.each([base, base + spacing])(
  'rejects a midpoint rounded to either neighbour at %d',
  (lower) => {
    const upper = lower + spacing
    expect(allocateOrderBetween(lower, upper)).toBeNull()
    expect(allocateOrdersBetween(lower, upper, 1)).toBeNull()
  },
)

test('rejects duplicate interior orders but accepts distinct neighbours', () => {
  const upper = base + 2 * spacing
  expect(allocateOrdersBetween(base, upper, 2)).toBeNull()
  expect(allocateOrderBetween(base, upper)).toBe(base + spacing)
  expect(allocateOrdersBetween(base, upper, 1)).toEqual([base + spacing])
  expect(allocateOrdersBetween(base, upper + spacing, 2)).toEqual([base + spacing, upper])
})

test('rejects a fixed step that rounds back to its starting order', () => {
  expect(allocateOrderBetween(2 ** 63, null)).toBeNull()
  expect(allocateOrdersBetween(2 ** 63, null, 1)).toBeNull()
  expect(allocateOrdersBetween(null, 2 ** 64, 1)).toBeNull()
})

const insert = (from: number, text: string) => ({ from, to: from, text })

test('typing at two cursors near the end of a fragmented document keeps both anchors live', () => {
  const lines = 9000
  let snapshot = applyBatchToPieceTable(
    createPieceTableSnapshot('a\n'.repeat(lines)),
    Array.from({ length: lines }, (_, index) => insert(2 * index + 1, '+')),
  )
  // Type before the last two plus signs. Each batch halves both order gaps.
  let first = snapshot.length - 5
  let second = snapshot.length - 2
  for (let edit = 0; edit < 39; edit += 1) {
    snapshot = applyBatchToPieceTable(snapshot, [insert(first, 'x'), insert(second, 'x')])
    first += 1
    second += 2
  }

  const anchors = [first, second].map((offset) => anchorBefore(snapshot, offset))
  const resolved = anchors.map((anchor) => resolveAnchor(snapshot, anchor))
  expect(resolved).toEqual(anchors.map((anchor) => resolveAnchorLinear(snapshot, anchor)))
  expect(resolved).toEqual([
    { offset: 27034, liveness: 'live' },
    { offset: 27076, liveness: 'live' },
  ])
  expect(validatePieceTreeInvariants(snapshot).issues).toEqual([])
})
