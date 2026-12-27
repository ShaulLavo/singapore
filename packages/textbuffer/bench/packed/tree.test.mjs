import assert from 'node:assert/strict'
import test from 'node:test'
import { applyOracle, randomSource } from '../fixtures.mjs'
import { engine } from './engine.mjs'

const avl = await engine('avl')
const packed = await engine('packed')

function checkPage(node, root = true) {
  const size = node.children?.length ?? node.subtreePieces
  assert(size <= packed.tree.width)
  if (!root) assert(size >= packed.tree.width / 2)
  const pieces = Array.from(packed.pieces(node))
  assert.equal(node.first, pieces[0].order)
  assert.equal(node.last, pieces.at(-1).order)
  assert.equal(node.subtreePieces, pieces.length)
  assert.equal(node.subtreeMinBuffer, Math.min(...pieces.map((piece) => piece.buffer)))
  const sum = (field, include) =>
    pieces.reduce((n, piece) => n + (include(piece) ? piece[field] : 0), 0)
  assert.equal(
    node.subtreeOriginalLength,
    sum('length', (piece) => piece.buffer === 0),
  )
  assert.equal(
    node.subtreeVisibleLength,
    sum('length', (piece) => piece.visible),
  )
  assert.equal(
    node.subtreeLineBreaks,
    sum('lineBreaks', (piece) => piece.visible),
  )
  if (!node.children) return 1
  const depths = node.children.map((child) => checkPage(child, false))
  assert.equal(new Set(depths).size, 1)
  return 1 + depths[0]
}

function start(text) {
  return { a: avl.create(text), b: packed.create(text), text }
}

function change({ a, b, text }, edits) {
  return {
    a: avl.apply(a, edits),
    b: packed.apply(b, edits),
    text: applyOracle(text, { kind: 'batch', edits }),
  }
}

function compare({ a, b, text }, anchors = []) {
  assert.equal(packed.inspect(b).value, text)
  assert.deepEqual(Array.from(packed.pieces(b.root)), Array.from(avl.pieces(a.root)))
  assert.deepEqual(
    packed.index.reverseIndexEntries(b.reverseIndex),
    avl.index.reverseIndexEntries(a.reverseIndex),
  )
  if (b.root) checkPage(b.root)
  for (const anchor of anchors) {
    const expected = avl.linear(a, anchor)
    assert.deepEqual(avl.resolve(a, anchor), expected)
    assert.deepEqual(packed.resolve(b, anchor), expected)
  }
}

function at({ a, b }, offset) {
  return ['left', 'right'].map((bias) => {
    const anchor = packed.anchor(b, offset, bias)
    assert.deepEqual(anchor, avl.anchor(a, offset, bias))
    return anchor
  })
}

test('deleted inserted anchors keep both gap edges across page splits, undo and branches', () => {
  const base = change(start('abcDEF'), [{ from: 3, to: 3, text: 'word' }])
  const anchors = at(base, 5).concat(at(base, 0), at(base, 10))
  const deleted = change(base, [{ from: 3, to: 7, text: 'new' }])
  compare(deleted, anchors)
  const edits = Array.from({ length: 600 }, () => ({ from: 4, to: 4, text: 'x' }))
  const many = change(deleted, edits)
  compare(many, anchors)
  assert(checkPage(many.b.root) > 2)
  const cut = change(many, [{ from: 1, to: 607, text: 'a\nb' }])
  compare(cut, anchors)
  compare(change(base, [{ from: 4, to: 5, text: '' }]), anchors)
  compare(base, anchors)
  compare(many, anchors)
})

test('empty source, multi-chunk paste, coalescing and a fully hidden tree', () => {
  const empty = start('')
  const anchors = at(empty, 0)
  const pasted = change(empty, [{ from: 0, to: 0, text: 'a\n'.repeat(180000) }])
  compare(pasted, anchors)
  const tail = pasted.text.length
  const joined = change(pasted, [{ from: tail, to: tail, text: '中\n' }])
  assert.equal(joined.b.pieceCount, pasted.b.pieceCount)
  const hidden = change(joined, [{ from: 0, to: tail + 2, text: '' }])
  compare(hidden, anchors)
  compare(change(hidden, [{ from: 0, to: 0, text: 'back' }]), anchors)
  compare(pasted, anchors)
})

function churn(seed) {
  const random = randomSource(seed)
  let version = start('ab cd\n'.repeat(300))
  const anchors = []
  const history = []
  for (let i = 0; i < 450; i++) {
    const from = random(version.text.length + 1)
    const to = Math.min(version.text.length, from + random(5))
    const text = ['', '中', '\n', 'abcdef', 'x\ny'][random(5)]
    if (i % 50 === 0) history.push(version)
    if (i % 29 === 0) anchors.push(...at(version, from))
    version = change(version, [{ from, to, text }])
    if (i % 31 === 0) compare(version, anchors)
  }
  compare(version, anchors)
  for (const old of history) compare(old)
}

test('random cuts, overlapping tombstone gaps, summaries and old roots', () => {
  for (const seed of [7, 42, 101]) churn(seed)
})

test('fixed cursors relabel on the same batches while sharing untouched pages', () => {
  let version = start('0123456789'.repeat(200))
  const anchors = at(version, 500)
  const before = packed.relabels()
  for (let step = 0; step < 100; step++) {
    const edits = Array.from({ length: 8 }, (_, i) => {
      const from = (i + 1) * (128 + step)
      return { from, to: from, text: 'z' }
    })
    const prior = avl.relabels() - packed.relabels()
    version = change(version, edits)
    assert.equal(avl.relabels() - packed.relabels(), prior)
    if (step % 10 === 0) compare(version, anchors)
  }
  assert(packed.relabels() > before)
  const next = change(version, [{ from: 0, to: 0, text: 'a' }])
  assert.equal(next.b.root.children.at(-1), version.b.root.children.at(-1))
  compare(next, anchors)
  compare(version, anchors)
})
