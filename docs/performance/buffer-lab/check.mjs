import assert from 'node:assert/strict'
import test from 'node:test'
import { engine } from './.gen/engine.mjs'
import {
  applyOracle,
  randomSource,
  indexLines,
  oraclePoint,
  safeBoundary,
} from './.input/fixtures.mjs'
import { fixture } from './.gen/prior.mjs'
const suffix = process.env.FULL ? '-full' : ''
const avl = await engine('avl' + suffix)
const page = await engine(process.env.BULK ? 'page-bulk' : 'page' + suffix)
const { width, fan, binary } = page.tree
const sum = (a, f) => a.reduce((n, x) => n + f(x), 0)
function audit(node, root = true) {
  if (!node) return
  const { children, data, subtreePieces: n } = node
  if (data) {
    assert(n <= width && (root || n >= width / 2))
    assert.equal(node.height, 1)
  }
  if (children) {
    assert(children.length >= 2 && children.length <= fan)
    assert(root || binary || children.length >= fan / 2)
    if (binary) assert.equal(children.length, 2)
    const heights = children.map((c) => c.height)
    assert(Math.max(...heights) - Math.min(...heights) <= Number(binary))
    assert.equal(node.height, Math.max(...heights) + 1)
    for (const child of children) audit(child, false)
  }
  const a = Array.from(page.pieces(node))
  assert.equal(n, a.length)
  assert.equal(node.first, a[0].order)
  assert.equal(node.last, a.at(-1).order)
  assert.equal(
    node.subtreeVisibleLength,
    sum(a, (p) => (p.visible ? p.length : 0)),
  )
  assert.equal(
    node.subtreeOriginalLength,
    sum(a, (p) => (p.buffer === 0 ? p.length : 0)),
  )
  assert.equal(
    node.subtreeLineBreaks,
    sum(a, (p) => (p.visible ? p.lineBreaks : 0)),
  )
  assert.equal(node.subtreeMinBuffer, Math.min(...a.map((p) => p.buffer)))
}
function checkPoints(s, expected) {
  const starts = indexLines(expected)
  const stride = Math.max(1, Math.floor(expected.length / 17))
  for (let i = expected.length; i >= 0; i -= stride) {
    const p = oraclePoint(starts, i)
    assert.deepEqual(page.positions.offsetToPoint(s, i), p)
    assert.equal(page.positions.pointToOffset(s, p), i)
    const end = Math.min(expected.length, i + 39)
    assert.equal(page.reads.readPieceTableTextRange(s, i, end), expected.slice(i, end))
    const lineEnd = starts[p.row + 1] ?? expected.length + 1
    assert.equal(
      page.reads.readPieceTableLine(s, p.row),
      expected.slice(starts[p.row], lineEnd - 1),
    )
  }
}
function verify({ a, b, text, anchors }) {
  audit(b.root)
  const inspected = avl.inspect(a)
  assert.equal(inspected.value, text)
  assert.deepEqual(page.inspect(b), inspected)
  checkPoints(b, text)
  for (const anchor of anchors) {
    const ref = avl.linear(a, anchor)
    assert.deepEqual(page.resolve(b, anchor), ref)
    assert.deepEqual(avl.resolve(a, anchor), ref)
  }
}
function fresh(text) {
  return { a: avl.create(text), b: page.create(text), anchors: [], text }
}
function apply(s, edits, expected) {
  const a = avl.apply(s.a, edits)
  const b = page.apply(s.b, edits)
  const text = expected ?? applyOracle(s.text, { kind: 'batch', edits })
  return { a, b, anchors: s.anchors, text }
}
function marked(s, at) {
  const anchors = s.anchors.slice(-14)
  for (const bias of ['left', 'right']) {
    const anchor = avl.anchor(s.a, at, bias)
    assert.deepEqual(page.anchor(s.b, at, bias), anchor)
    anchors.push(anchor)
  }
  return { ...s, anchors }
}
function fuzz(seed) {
  const rnd = randomSource(seed)
  let s = fresh('abc\n漢字😀\n'.repeat(20))
  const saved = [s]
  for (let step = 0; step < 500; step++) {
    if (step % 103 === 0) s = saved[rnd(saved.length)]
    const from = safeBoundary(s.text, rnd(s.text.length + 1))
    const to = safeBoundary(s.text, Math.min(s.text.length, from + rnd(6)))
    const text = ['😀', '\n', '中文', 'xy', '', '👋\nhello', 'xyzzy'][rnd(7)]
    s = apply(marked(s, from), [{ from, to, text }])
    if (step % 13 === 0) verify(s)
    if (step % 37 === 0) saved.push(s)
  }
  for (const old of saved.concat(s)) verify(old)
}
test('retained and branched snapshots, anchors, reads and indexes', () => {
  for (const seed of [7, 42, 101, 923]) fuzz(seed)
})
test('crowded gaps and same-offset batches', () => {
  for (const name of ['eight-cursors', 'fixed-cursors', 'replace-all', 'random']) {
    const f = fixture(name, 7, true)
    let s = fresh(f.initial)
    for (const edits of f.operations) s = apply(marked(s, edits[0].from), edits)
    assert.equal(s.text, f.expected)
    verify(s)
  }
  let s = fresh('abcdef')
  for (let i = 0; i < 400; i++)
    s = apply(marked(s, 2), [
      { from: 2, to: 2, text: 'a' },
      { from: 2, to: 2, text: 'b' },
    ])
  verify(s)
  assert(page.relabels() > 0)
  assert.equal(page.relabels(), avl.relabels())
})
test('surrogate repair, empty tree, paste, cross-leaf delete and old tombstones', () => {
  let s = apply(fresh('a😀b'), [{ from: 2, to: 2, text: 'c' }], 'ac😀b')
  verify(s)
  s = apply(marked(s, 3), [{ from: 3, to: 4, text: 'd' }], 'acdb')
  verify(s)
  const large = apply(fresh(''), [{ from: 0, to: 0, text: 'ab\n'.repeat(400000) }])
  verify(large)
  const dead = apply(marked(large, 100), [{ from: 0, to: large.text.length, text: '' }])
  verify(apply(dead, [{ from: 0, to: 0, text: 'again' }]))
  verify(large)
})
test('independent replacement gap and live bias', () => {
  const s = marked(fresh('abcd'), 2)
  const v = apply(s, [{ from: 1, to: 3, text: 'hello' }])
  assert.deepEqual(
    s.anchors.map((a) => page.resolve(v.b, a)),
    [
      { offset: 1, liveness: 'deleted' },
      { offset: 6, liveness: 'deleted' },
    ],
  )
  const w = apply(s, [{ from: 2, to: 2, text: 'hi' }])
  assert.deepEqual(
    s.anchors.map((a) => page.resolve(w.b, a)),
    [
      { offset: 2, liveness: 'live' },
      { offset: 4, liveness: 'live' },
    ],
  )
})
test('bulk build differential including adjacent ranges, omissions and wide inserts', async () => {
  const candidates = [
    await engine('avl-bulk'),
    await engine('page-bulk'),
    await engine('page-cold-bulk'),
  ]
  const initial = '123\n'.repeat(400)
  const edits = Array.from({ length: 300 }, (_, i) => ({
    from: 4 * i,
    to: 4 * i + 1 + (i % 4),
    text: ['', 'ab', '😀', 'hello\n'][i % 4],
  }))
  edits[25].text = 'x'.repeat(42000)
  const expected = avl.inspect(avl.apply(avl.create(initial), edits))
  assert.equal(expected.value, applyOracle(initial, { kind: 'batch', edits }))
  for (const api of candidates) {
    const before = api.create(initial)
    const s = api.apply(before, edits)
    assert.deepEqual(api.inspect(s), expected)
    assert.equal(api.inspect(before).value, initial)
  }
})
const insertion = (from, text) => ({ from, to: from, text })
test('precision regression from #329 and retained middle after two gap repairs', () => {
  const edits = Array.from({ length: 9000 }, (_, i) => insertion(2 * i + 1, '+'))
  let s = apply(fresh('a\n'.repeat(9000)), edits, 'a+\n'.repeat(9000))
  let first = s.text.length - 5
  let second = s.text.length - 2
  for (let i = 0; i < 39; i++) {
    s = apply(s, [insertion(first, 'x'), insertion(second, 'x')])
    first++
    second += 2
  }
  for (const at of [27034, 27076]) {
    const anchor = page.anchor(s.b, at, 'left')
    assert.deepEqual(page.resolve(s.b, anchor), { offset: at, liveness: 'live' })
    assert.deepEqual(avl.linear(s.a, anchor), page.resolve(s.b, anchor))
  }
  const retained = s
  const gaps = [100, 900].flatMap((at) => Array.from({ length: 90 }, () => insertion(at, 'x')))
  const next = apply(marked(retained, 601), gaps)
  verify(next)
  verify(retained)
  if (suffix) return
  const before = leaves(retained.b.root)
  const after = new Set(leaves(next.b.root))
  assert(before.filter((node) => after.has(node)).length > before.length / 2)
})
function leaves(root) {
  if (root.data) return [root]
  return root.children.flatMap(leaves)
}
test('delete inserted text and retype through many local repairs', () => {
  const live = marked(apply(fresh('ab'), [insertion(1, 'DELETED')]), 4)
  const dead = apply(live, [{ from: 1, to: 8, text: '' }])
  let s = dead
  for (let i = 0; i < 150; i++) s = apply(s, [insertion(1, 'x')])
  for (const old of [s, dead, live]) verify(old)
  for (const a of live.anchors) assert.equal(page.resolve(s.b, a).liveness, 'deleted')
})
test('sealed leaves, edits across page gaps and old roots after thawing', async () => {
  const cold = await engine('page-cold-bulk')
  const f = fixture('replace-all', 7, true)
  let a = avl.apply(avl.create(f.initial), f.operations[0])
  let b = cold.apply(cold.create(f.initial), f.operations[0])
  const saved = b
  const proof = cold.inspect(saved)
  assert(leaves(saved.root).every((node) => node.data instanceof DataView))
  const rnd = randomSource(1337)
  for (let i = 0; i < 350; i++) {
    const from = rnd(a.length)
    const edits = [{ from, to: Math.min(a.length, from + rnd(8)), text: 'xx\n' }]
    a = avl.apply(a, edits)
    b = cold.apply(b, edits)
    if (i % 25 === 0) assert.deepEqual(avl.inspect(a), cold.inspect(b))
  }
  assert.deepEqual(cold.inspect(saved), proof)
  assert.deepEqual(avl.inspect(a), cold.inspect(b))
  for (const bias of ['left', 'right']) {
    const anchor = cold.anchor(saved, 21, bias)
    assert.deepEqual(cold.resolve(b, anchor), avl.linear(a, anchor))
  }
})
