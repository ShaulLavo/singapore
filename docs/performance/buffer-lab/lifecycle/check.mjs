import test from 'node:test'
import assert from 'node:assert/strict'
import { load } from '../ranked/api.mjs'
import { randomSource, applyOracle } from '../.input/fixtures.mjs'

async function harness(layout) {
  const api = await load(layout)
  const { compactPieceTableTombstones, compactTombstones } = await api.internal('compaction')
  const { reclaimSnapshotStorage } = await api.internal('reclamation')
  return {
    ...api,
    compact: compactPieceTableTombstones,
    job: compactTombstones,
    reclaim: reclaimSnapshotStorage,
  }
}
const avl = await harness('avl')
const pages = await harness('page-maintained')
const textOf = (api, s) => api.reads.readPieceTableTextRange(s, 0, s.length)
const oracle = (text, edits) => applyOracle(text, { kind: 'batch', edits })
function drain(job) {
  for (;;) {
    const result = job.next()
    if (result.done) return result.value
  }
}
function inspect(a, p, refs, expected) {
  assert.equal(textOf(avl, a), expected)
  assert.equal(textOf(pages, p), expected)
  const flatten = ({ order, ...piece }) => piece
  assert.deepEqual(
    Array.from(avl.pieces(a.root), flatten),
    Array.from(pages.pieces(p.root), flatten),
  )
  let last = -Infinity
  for (const piece of pages.pieces(p.root)) {
    assert(piece.order > last)
    last = piece.order
    if (!piece.buffer || piece.length === 0) continue
    assert.equal(
      pages.index.lookupReverseIndex(p.reverseIndex, piece.buffer, piece.start),
      piece.order,
    )
  }
  for (const ref of refs) assert.deepEqual(pages.resolve(p, ref), avl.resolve(a, ref))
}
function pass(a, p, refs, expected) {
  const before = refs.map((r) => avl.resolve(a, r))
  const stats = avl.compact(a)
  assert.deepEqual(pages.compact(p), stats)
  assert.equal(stats.unverified, 0)
  inspect(a, p, refs, expected)
  assert.deepEqual(
    refs.map((r) => pages.resolve(p, r)),
    before,
  )
  return stats.tombstones
}
const replacement = (from, to, text) => [{ from, to, text }]
function populate(seed) {
  const random = randomSource(seed)
  let text = '0123456789\n'.repeat(400)
  let a = avl.create(text)
  let p = pages.create(text)
  let removed = 0
  const refs = []
  const saved = []
  for (let i = 0; i < 1800; i++) {
    const from = random(text.length - 8)
    const edits = replacement(from, from + random(7), ['', 'a', 'bb', '\nz', 'last'][random(5)])
    if (i % 23 === 0) refs.push(avl.anchor(a, from, 'right'), avl.anchor(a, from + 1, 'left'))
    text = oracle(text, edits)
    a = avl.apply(a, edits)
    p = pages.apply(p, edits)
    if (i % 300 === 0) saved.push({ a, p, text })
    if (i % 333 === 70) removed += pass(a, p, refs, text)
  }
  assert(removed > 0)
  pass(a, p, refs, text)
  assert.deepEqual(
    drain(pages.reclaim([p].concat(saved.map((s) => s.p)))),
    drain(avl.reclaim([a].concat(saved.map((s) => s.a)))),
  )
  inspect(a, p, refs, text)
  for (const s of saved) {
    const edits = replacement(1, 3, 'hi')
    inspect(avl.apply(s.a, edits), pages.apply(s.p, edits), [], oracle(s.text, edits))
  }
}
for (const seed of [101, 7, 42, 1009])
  test('spans, anchors, compaction and reclaimed branches ' + seed, () => populate(seed))

test('new changes after compaction reindex stand-ins, including a rank rebuild', () => {
  const source = 'abc\n'.repeat(400)
  let a = avl.create(source)
  let p = pages.create(source)
  const saved = []
  for (let i = 0; i < 220; i++) {
    const edits = replacement(1, 2, 'X')
    a = avl.apply(a, edits)
    p = pages.apply(p, edits)
    saved.push(avl.anchor(a, 1, 'right'))
  }
  pass(a, p, saved, 'aXc\n' + source.slice(4))
  assert(Array.from(pages.pieces(p.root)).some((x) => !x.length))
  const edits = Array.from({ length: 400 }, (_, i) => ({
    from: 4 * i + 1,
    to: 4 * i + 2,
    text: '!',
  }))
  a = avl.apply(a, edits)
  p = pages.apply(p, edits)
  inspect(a, p, saved, 'a!c\n'.repeat(400))
  pass(a, p, saved, 'a!c\n'.repeat(400))
})

test('racing compaction publishes only once and preserves the prior root', () => {
  const source = 'abc'.repeat(200)
  const old = pages.create(source)
  let p = old
  for (let i = 0; i < 55; i++) p = pages.apply(p, replacement(0, 1, 'Z'))
  const pending = pages.job(p)
  assert(!pending.next().done)
  assert(pages.compact(p).tombstones > 0)
  const published = p.root
  assert.equal(drain(pending).runs, 0)
  assert.equal(p.root, published)
  assert.equal(textOf(pages, old), source)
})
