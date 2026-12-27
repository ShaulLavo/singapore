import { test, expect } from 'vitest'
import { useBuilder } from './dispatch.mjs'
import { validatePieceTreeInvariants } from './inspection'
import {
  createPieceTableSnapshot,
  applyBatchToPieceTable,
  anchorAfter,
  resolveAnchor,
  readPieceTableTextRange,
} from './index'

const source = 'abc\n'.repeat(1024)
const edits = Array.from({ length: 1024 }, (_, i) => ({
  from: i * 4 + 1,
  to: i * 4 + 2,
  text: 'changed',
}))

test('builds directly on a fresh document and keeps both predecessor and edited branch readable', () => {
  const base = createPieceTableSnapshot(source)
  const anchor = anchorAfter(base, 1)
  expect(useBuilder(base, edits)).toBe(true)
  const next = applyBatchToPieceTable(base, edits)
  const sibling = applyBatchToPieceTable(base, [{ from: 0, to: 0, text: 'before' }])
  expect(next.root?.height).toBe(12)
  expect(validatePieceTreeInvariants(next).issues).toEqual([])
  expect(readPieceTableTextRange(next, 0, next.length)).toBe('achangedc\n'.repeat(1024))
  expect(resolveAnchor(next, anchor)).toEqual({ offset: 8, liveness: 'deleted' })
  expect(resolveAnchor(base, anchor)).toEqual({ offset: 1, liveness: 'live' })
  expect(readPieceTableTextRange(sibling, 0, sibling.length)).toBe('before' + source)
})

test('bypasses small, sparse, insertion and authored-identity changes', () => {
  const base = createPieceTableSnapshot(source)
  expect(useBuilder(base, edits.slice(0, 255))).toBe(false)
  expect(useBuilder(base, edits.slice(0, 256))).toBe(true)
  expect(useBuilder(base, edits.concat({ from: 4096, to: 4096, text: 'x' }))).toBe(false)
  expect(
    useBuilder(createPieceTableSnapshot(source, { charIds: { bunch: 'a', counter: 0 } }), edits),
  ).toBe(false)
  const fragmented = applyBatchToPieceTable(base, edits)
  expect(useBuilder(fragmented, edits)).toBe(false)
})

test('edited documents keep the incremental path across the rejected ratio cutoff', () => {
  const setup = (n) =>
    applyBatchToPieceTable(
      createPieceTableSnapshot(source),
      Array.from({ length: n }, (_, i) => ({ from: 8 * i + 1, to: 8 * i + 2, text: '!' })),
    )
  const at = setup(5)
  const beyond = setup(6)
  const batch = edits.slice(0, 256)
  expect(at.pieceCount).toBe(16)
  expect(useBuilder(at, batch)).toBe(false)
  expect(useBuilder(beyond, batch)).toBe(false)
  for (const s of [at, beyond]) {
    const prior = readPieceTableTextRange(s, 0, s.length)
    const ref = anchorAfter(s, 1)
    const next = applyBatchToPieceTable(s, batch)
    expect(resolveAnchor(next, ref).liveness).toBe('deleted')
    expect(readPieceTableTextRange(next, 0, next.length)).toBe(
      'achangedc\n'.repeat(256) + source.slice(1024),
    )
    expect(readPieceTableTextRange(s, 0, s.length)).toBe(prior)
    expect(validatePieceTreeInvariants(next).issues).toEqual([])
  }
})

test('a single inserted or deleted Piece is ineligible', () => {
  const inserted = applyBatchToPieceTable(createPieceTableSnapshot(''), [
    { from: 0, to: 0, text: source },
  ])
  expect(inserted.pieceCount).toBe(1)
  expect(useBuilder(inserted, edits)).toBe(false)
  const hidden = applyBatchToPieceTable(createPieceTableSnapshot(source), [
    { from: 0, to: source.length, text: '' },
  ])
  expect(hidden.pieceCount).toBe(1)
  expect(useBuilder(hidden, edits)).toBe(false)
})
