import assert from 'node:assert/strict'
import test from 'node:test'
import { indexLines, oraclePoint, randomSource } from '../.input/fixtures.mjs'
import { load } from './api.mjs'

const control = await load('avl')
const candidates = ['avl-ranked', 'avl-slab', 'page-ranked']
const edit = (from, to, text) => ({ from, to, text })
const read = (api, s) => api.reads.readPieceTableTextRange(s, 0, s.length)
const identity = ({ order, ...rest }) => rest
const anchors = (api, s, step) => {
  const result = []
  for (let at = 0; at <= s.length; at += step)
    result.push(api.anchor(s, at, 'left'), api.anchor(s, at, 'right'))
  return result
}

function verify(api, current, ref, retained, text) {
  assert.equal(read(api, current), text)
  assert.equal(read(control, ref), text)
  const descriptors = api.inspect(current)
  assert.deepEqual(
    Array.from(api.pieces(current.root), identity),
    Array.from(control.pieces(ref.root), identity),
  )
  assert.equal(descriptors.count, ref.pieceCount)
  for (const a of retained) assert.deepEqual(api.resolve(current, a), control.resolve(ref, a))
  const starts = indexLines(text)
  for (let at = 0; at < text.length; at += 97) {
    const p = oraclePoint(starts, at)
    assert.deepEqual(api.positions.offsetToPoint(current, at), p)
    assert.equal(api.positions.pointToOffset(current, p), at)
  }
}

function oracle(text, edits) {
  const output = []
  let cursor = 0
  for (const e of edits.toSorted((a, b) => a.from - b.from)) {
    output.push(text.slice(cursor, e.from), e.text)
    cursor = e.to
  }
  output.push(text.slice(cursor))
  return output.join('')
}

function scattered(n, seed) {
  const random = randomSource(seed)
  let from = 0
  const spans = []
  while (from < n) {
    const end = Math.min(from + random(9) + 1, n)
    spans.push(edit(from, end, ['', 't', 'hi', 'λ\n', 'abcde'][random(5)]))
    from = end + random(5)
  }
  return spans.reverse()
}

function differential(api, seed) {
  let text = 'ab\nabcdefghi'.repeat(800)
  let s = api.create(text)
  let ref = control.create(text)
  const old = []
  const retained = []
  for (const edits of [
    scattered(text.length, seed).slice(0, 150),
    scattered(7400, seed + 1),
    scattered(3000, seed + 2),
  ]) {
    old.push({ s, text })
    retained.push(...anchors(api, s, 53))
    text = oracle(text, edits)
    s = api.apply(s, edits)
    ref = control.apply(ref, edits)
    verify(api, s, ref, retained, text)
  }
  for (const branch of old) {
    assert.equal(read(api, branch.s), branch.text)
    const change = scattered(branch.text.length, seed + 10)
    const sibling = api.apply(branch.s, change)
    assert.equal(read(api, sibling), oracle(branch.text, change))
    assert.equal(read(api, s), text)
  }
}

const ranges = (count, width, text) =>
  Array.from({ length: count }, (_, i) => edit(width * i + 1, width * i + 2, text))
function UnicodeAndGaps(api) {
  const source = 'a😀b\n'.repeat(960)
  const input = ranges(960, 5, 'x')
  input[900].text = 'y\n'.repeat(19500)
  const expected = oracle(
    source,
    input.map((e) => edit(e.from, e.to + 1, e.text)),
  )
  const base = api.create(source)
  const original = control.create(source)
  const refs = anchors(api, base, 67)
  let current = api.apply(base, input)
  let ref = control.apply(original, input)
  verify(api, current, ref, refs, expected)
  const saved = current
  let text = expected
  for (let i = 0; i < 150; i++) {
    const batch = [edit(12, 12, 'w'), edit(103, 103, 'z')]
    current = api.apply(current, batch)
    ref = control.apply(ref, batch)
    text = oracle(text, batch)
  }
  verify(api, current, ref, refs, text)
  assert.equal(read(api, saved), expected)
}

async function compact(api) {
  const { compactPieceTableTombstones } = await api.internal('compaction')
  const { reclaimPieceTableText } = await api.internal('reclamation')
  const { validatePieceTreeInvariants } = await api.internal('inspection')
  const { createPieceTableWalker } = await api.internal('walker')
  const { diffPieceTableSnapshots } = await api.internal('diff')
  const before = api.create('a\nbcd'.repeat(512))
  let s = api.apply(before, ranges(512, 5, 'TT'))
  assert.deepEqual(validatePieceTreeInvariants(s).issues, [])
  const old = s
  const held = anchors(api, s, 23)
  for (let i = 0; i < 85; i++) s = api.apply(s, [edit(1, 3, 'xy')])
  const results = held.map((a) => api.resolve(s, a))
  const stats = compactPieceTableTombstones(s)
  assert(stats.tombstones > 0)
  assert.equal(stats.unverified, 0)
  assert(Array.from(api.pieces(s.root)).some((p) => p.length === 0))
  assert.deepEqual(
    held.map((a) => api.resolve(s, a)),
    results,
  )
  const changed = api.apply(s, ranges(512, 6, 'Q'))
  assert.deepEqual(validatePieceTreeInvariants(changed).issues, [])
  for (const a of held) assert.deepEqual(api.resolve(changed, a), api.linear(changed, a))
  const current = reclaimPieceTableText(changed)
  const walker = createPieceTableWalker(current)
  let walked = ''
  while (!walker.exhausted()) walked += String.fromCharCode(walker.next())
  assert.equal(walked, 'aQybcd' + 'aQTbcd'.repeat(511))
  const change = diffPieceTableSnapshots(old, current)
  assert.equal(oracle(read(api, old), [change]), walked)
  assert.equal(read(api, old), 'aTTbcd'.repeat(512))
  assert.deepEqual(validatePieceTreeInvariants(current).issues, [])
}

async function transient(api) {
  const { createPieceTableSnapshot, retainPieceTableSnapshot } = api.snapshot
  const { validatePieceTreeInvariants } = await api.internal('inspection')
  const base = createPieceTableSnapshot('a0'.repeat(600), { transient: true })
  const t = api.apply(base, ranges(600, 2, 'X'))
  assert.throws(() => api.apply(base, [edit(0, 1, 'x')]), /already edited/)
  const retained = retainPieceTableSnapshot(t)
  let changed = retained
  for (let i = 0; i < 160; i++) changed = api.apply(changed, [edit(0, 1, 'z')])
  assert.equal(read(api, retained), 'aX'.repeat(600))
  assert.equal(read(api, changed), 'zX' + 'aX'.repeat(599))
  assert.deepEqual(validatePieceTreeInvariants(changed).issues, [])
  const chars = createPieceTableSnapshot('a0'.repeat(600), {
    charIds: { bunch: 'base', counter: 0 },
  })
  const deleted = api.apply(chars, ranges(600, 2, ''))
  const { locateCharId } = await api.internal('charIds')
  assert.equal(locateCharId(deleted, { bunch: 'base', counter: 1 }).piece.visible, false)
  assert.deepEqual(validatePieceTreeInvariants(deleted).issues, [])
}

for (const name of candidates) {
  const api = await load(name)
  for (const seed of [7, 42, 101, 977])
    test(name + ' differential ' + seed, () => differential(api, seed))
  test(name + ' Unicode, chunk splits, local repair', () => UnicodeAndGaps(api))
  if (name.startsWith('page')) continue
  test(name + ' compaction, stand-ins, reclamation, walker, diff', () => compact(api))
  test(name + ' transient consumption, retained branches and character ID fallback', () =>
    transient(api),
  )
}
