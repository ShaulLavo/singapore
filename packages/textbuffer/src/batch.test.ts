import { afterEach, expect, test, vi } from 'vitest'
import * as nodes from './node'
import {
  anchorAfter,
  anchorBefore,
  applyBatchToPieceTable,
  charIdAt,
  createPieceTableSnapshot,
  insertIntoPieceTable,
  materializePieceTableFullText as text,
  offsetToPoint,
  resolveAnchor,
  retainPieceTableSnapshot,
  snapBatchEditRanges,
  type PieceTableEdit,
  type PieceTableSnapshot,
} from './index'
import { BUFFER_CHUNK_SIZE } from './buffers'
import { validatePieceTreeInvariants } from './inspection'
import { PIECE_ORDER_STEP } from './orders'
import { flattenNodes, flattenPieces } from './tree'

const source = 'ab\n'.repeat(256)
const edits = Array.from({ length: 256 }, (_, i) => ({ from: i * 3, to: i * 3 + 1, text: 'XY' }))
const deletions = edits.map((edit) => ({ ...edit, text: '' }))

afterEach(() => vi.restoreAllMocks())

function applyChecked(base: PieceTableSnapshot, batch: readonly PieceTableEdit[], builds: boolean) {
  const build = vi.spyOn(nodes, 'balancedRun').mockClear()
  const next = applyBatchToPieceTable(base, batch)
  expect(build).toHaveBeenCalledTimes(builds ? 1 : 0)
  return next
}

const ranked = (snapshot: PieceTableSnapshot) =>
  flattenPieces(snapshot.root, []).every((piece, i) => piece.order === (i + 1) * PIECE_ORDER_STEP)

const descriptors = (snapshot: PieceTableSnapshot) =>
  flattenPieces(snapshot.root, []).map(({ order: _order, ...piece }) => piece)

function compareWithIncremental(original: string, batch: PieceTableEdit[]) {
  const base = createPieceTableSnapshot(original)
  const sorted = snapBatchEditRanges(base, batch)
  const built = applyChecked(base, batch, true)
  const reference = sorted.reduceRight(
    (current, edit) => applyBatchToPieceTable(current, [edit]),
    createPieceTableSnapshot(original),
  )
  expect(ranked(built)).toBe(true)
  expect(built.root?.height).toBe(Math.ceil(Math.log2(built.pieceCount + 1)))
  expect(validatePieceTreeInvariants(built).issues).toEqual([])
  expect(text(built)).toBe(text(reference))
  expect(descriptors(built)).toEqual(descriptors(reference))
  expect(Array.from(built.buffers.chunks)).toEqual(Array.from(reference.buffers.chunks))
  expect(text(base)).toBe(original)
  for (const { from, to } of sorted) {
    for (const anchor of [
      anchorBefore(base, from),
      anchorAfter(base, from),
      anchorBefore(base, to),
      anchorAfter(base, to),
    ]) {
      expect(resolveAnchor(built, anchor)).toEqual(resolveAnchor(reference, anchor))
    }
  }
  return built
}

test('keeps original gaps, deleted newlines and multi-chunk insertions in physical order', () => {
  const row = '😀\n' + 'b'.repeat(70) + '\n'
  const long = '😀\n'.repeat(BUFFER_CHUNK_SIZE)
  const batch = Array.from({ length: 256 }, (_, i) => ({
    from: i * row.length + 1,
    to: i * row.length + 3,
    text: i % 2 ? '🦊\n' : '',
  }))
  batch[128]!.text = long
  const built = compareWithIncremental(row.repeat(256), batch.toReversed())
  const at = text(built).indexOf(long) + BUFFER_CHUNK_SIZE + 1
  const inserted = anchorAfter(built, at)
  expect(resolveAnchor(built, inserted)).toEqual({ offset: at, liveness: 'live' })
  const split = insertIntoPieceTable(built, at, 'hi')
  expect(resolveAnchor(split, inserted)).toEqual({ offset: at + 2, liveness: 'live' })
  expect(validatePieceTreeInvariants(split).issues).toEqual([])
  const prefix = text(built).slice(0, at)
  expect(offsetToPoint(built, at)).toEqual({
    row: prefix.split('\n').length - 1,
    column: at - prefix.lastIndexOf('\n') - 1,
  })
})

test('keeps an original tombstone per touching range even with no visible text left', () => {
  const all = edits.map(({ from }) => ({ from, to: from + 3, text: '' }))
  const hidden = compareWithIncremental(source, all)
  expect(hidden.length).toBe(0)
  expect(hidden.pieceCount).toBe(all.length)
  expect(text(insertIntoPieceTable(hidden, 0, 'new'))).toBe('new')
  const adjacent = all.map((edit, i) => ({ ...edit, text: i % 3 ? String(i) : '' }))
  compareWithIncremental(source, adjacent)
})

test('dispatches after validation and keeps small, inserted and previously edited inputs incremental', () => {
  const base = createPieceTableSnapshot(source)
  expect(() => applyBatchToPieceTable(base, edits.concat(edits[0]!))).toThrow(/overlap/)
  expect(text(applyChecked(base, edits.slice(1), false))).toBe('ab\n' + 'XYb\n'.repeat(255))
  const built = applyChecked(base, edits, true)
  expect(text(built)).toBe('XYb\n'.repeat(256))
  const insertions = edits.map((edit) => ({ ...edit, to: edit.from }))
  expect(text(applyChecked(base, insertions, false))).toBe('XYab\n'.repeat(256))
  const mixed = edits.concat({ from: source.length, to: source.length, text: '!' })
  expect(text(applyChecked(base, mixed, false))).toBe('XYb\n'.repeat(256) + '!')
  const pasted = insertIntoPieceTable(createPieceTableSnapshot(''), 0, source)
  expect(pasted.pieceCount).toBe(1)
  expect(text(applyChecked(pasted, edits, false))).toBe(text(built))
  const prior = insertIntoPieceTable(base, base.length, '!')
  const next = applyChecked(prior, edits, false)
  expect(text(next)).toBe('XYb\n'.repeat(256) + '!')
  expect(validatePieceTreeInvariants(next).issues).toEqual([])
  const branch = applyChecked(base, edits.toReversed(), true)
  expect(text(branch)).toBe(text(built))
  expect(text(base)).toBe(source)
  expect(descriptors(branch)).toEqual(descriptors(built))
})

test('counts ranges after surrogate repair merges overlapping cuts', () => {
  const base = createPieceTableSnapshot(source + '😀')
  const half = source.length + 1
  const batch = edits
    .slice(0, 254)
    .concat({ from: source.length, to: half, text: 'x' }, { from: half, to: half, text: 'y' })
  expect(batch).toHaveLength(256)
  expect(snapBatchEditRanges(base, batch)).toHaveLength(255)
  expect(text(applyChecked(base, batch, false))).toBe('XYb\n'.repeat(254) + 'ab\nab\nxy')
})

test('retains authored identities on large deletions and rejects unauthored insertions', () => {
  const base = createPieceTableSnapshot(source, { charIds: { bunch: 'seed', counter: 0 } })
  expect(() => applyBatchToPieceTable(base, edits)).toThrow(/authored/)
  const next = applyChecked(base, deletions, false)
  expect(charIdAt(next, 0)).toEqual({ bunch: 'seed', counter: 1 })
  expect(text(next)).toBe('b\n'.repeat(256))
})

test('consumes a transient root once and isolates retained roots across divergent batches', () => {
  const base = createPieceTableSnapshot(source, { transient: true })
  const built = applyChecked(base, edits, true)
  expect(() => applyBatchToPieceTable(base, edits)).toThrow(/already edited/)
  expect(flattenNodes(built.root, []).every((node) => node.epoch === built.epoch)).toBe(true)
  const left = anchorBefore(built, 1)
  const right = anchorAfter(built, 1)
  retainPieceTableSnapshot(built)
  const again = edits.map((_, i) => ({ from: i * 4, to: i * 4 + 2, text: 'Z' }))
  const changed = applyChecked(built, again, false)
  expect(resolveAnchor(changed, left)).toEqual({ offset: 0, liveness: 'deleted' })
  expect(resolveAnchor(changed, right)).toEqual({ offset: 1, liveness: 'deleted' })
  const sibling = insertIntoPieceTable(built, 1, '!')
  expect(text(sibling)).toBe('X!Yb\n' + 'XYb\n'.repeat(255))
  expect(text(changed)).toBe('Zb\n'.repeat(256))
  expect(text(built)).toBe('XYb\n'.repeat(256))
  for (const root of [built, changed, sibling])
    expect(validatePieceTreeInvariants(root).issues).toEqual([])
})

test('orders a previously snapped batch again when a caller moves a range', () => {
  const base = createPieceTableSnapshot('ab'.repeat(256))
  const input = Array.from({ length: 256 }, (_, i) => ({ from: i * 2, to: i * 2 + 1, text: 'x' }))
  const snapped = snapBatchEditRanges(base, input)
  Object.assign(input[0]!, { from: 3, to: 4 })
  const next = applyBatchToPieceTable(base, snapped)
  expect(text(next)).toBe('abxx' + 'xb'.repeat(254))
  expect(validatePieceTreeInvariants(next).issues).toEqual([])
  expect(text(base)).toBe('ab'.repeat(256))
})

test('rejects stale overlapping and out-of-bounds ranges before consuming a transient root', () => {
  const base = createPieceTableSnapshot(source, { transient: true })
  const input = edits.map((edit) => ({ ...edit }))
  const snapped = snapBatchEditRanges(base, input)
  input[0]!.to = input[1]!.to
  expect(() => applyBatchToPieceTable(base, snapped)).toThrow(/overlap/)
  input[0]!.to = 1
  input[255]!.to = base.length + 1
  expect(() => applyBatchToPieceTable(base, snapped)).toThrow(/invalid range/)
  input[255]!.to = base.length - 2
  expect(text(applyBatchToPieceTable(base, snapped))).toBe('XYb\n'.repeat(256))
})

test('repairs an aliased range moved inside a surrogate pair without changing sort order', () => {
  const base = createPieceTableSnapshot('🎨a'.repeat(256))
  const input = edits.map((edit) => ({ ...edit, to: edit.from + 2 }))
  const snapped = snapBatchEditRanges(base, input)
  input[0]!.from = 1
  const next = applyBatchToPieceTable(base, snapped)
  expect(text(next)).toBe('XYa'.repeat(256))
  expect(validatePieceTreeInvariants(next).issues).toEqual([])
})

const splitEmoji = [
  { from: 0, to: 1, text: '\ud83d' },
  { from: 1, to: 1, text: '\ude00x' },
  { from: 1, to: 1, text: '\ud83d' },
]
const following = Array.from({ length: 255 }, (_, i) => ({ from: 2 + i, to: 3 + i, text: 'b' }))

test('distinguishes a batch merged into one range from a lone input edit', () => {
  const base = createPieceTableSnapshot('😀')
  const batch = splitEmoji.slice(0, 2)
  const merged = snapBatchEditRanges(base, batch)
  expect(merged).toEqual([{ from: 0, to: 1, text: '😀x' }])
  expect(snapBatchEditRanges(base, merged)).toEqual(merged)
  expect(text(applyBatchToPieceTable(base, merged))).toBe(text(applyBatchToPieceTable(base, batch)))
  expect(snapBatchEditRanges(base, merged.slice())).toEqual([{ from: 0, to: 2, text: '😀x' }])
})

test('validates a changed lone edit before consuming a transient snapshot', () => {
  const base = createPieceTableSnapshot('😀', { transient: true })
  const input = { from: 1, to: 2, text: '\ude01' }
  const prepared = snapBatchEditRanges(base, [input])
  input.to = 3
  expect(() => applyBatchToPieceTable(base, prepared)).toThrow(/invalid range/)
  input.to = 2
  input.text = 'x'
  expect(text(applyBatchToPieceTable(base, prepared))).toBe('x')
})

test.each([0, 255])('preserves a prepared surrogate repair with %i following edits', (count) => {
  const base = createPieceTableSnapshot('😀' + 'a'.repeat(count))
  const input = splitEmoji.concat(following.slice(0, count))
  const expected = '😀x😀' + 'b'.repeat(count)
  const prepared = snapBatchEditRanges(base, input)
  expect(text(applyBatchToPieceTable(base, input))).toBe(expected)
  expect(text(applyBatchToPieceTable(base, prepared))).toBe(expected)
  expect(snapBatchEditRanges(base, prepared)).toEqual(prepared)
})

test('the one-pass builder uses the exact ranges prepared by a merge', () => {
  const base = createPieceTableSnapshot('😀' + 'a'.repeat(255))
  // Without the trailing insertion the first two edits merge into one range.
  const input = splitEmoji.slice(0, 2).concat(following)
  const prepared = snapBatchEditRanges(base, input)
  expect(prepared).toHaveLength(256)
  expect(prepared[0]).toEqual({ from: 0, to: 1, text: '😀x' })
  const direct = applyChecked(base, input, true)
  const built = applyChecked(base, prepared, true)
  expect(text(built)).toBe(text(direct))
  expect(descriptors(built)).toEqual(descriptors(direct))
  expect(validatePieceTreeInvariants(built).issues).toEqual([])
})

test('rechecks the replacement text even when the prepared offsets stay the same', () => {
  const base = createPieceTableSnapshot('😀'.repeat(256))
  const input = Array.from({ length: 256 }, (_, i) => ({
    from: 2 * i + 1,
    to: 2 * i + 2,
    text: '\ude01',
  }))
  const prepared = snapBatchEditRanges(base, input)
  expect(text(applyChecked(base, prepared, true))).toBe('😁'.repeat(256))
  input[0]!.text = 'x'
  const result = applyChecked(base, prepared, true)
  expect(text(result)).toBe('x' + '😁'.repeat(255))
  expect(validatePieceTreeInvariants(result).issues).toEqual([])
})
