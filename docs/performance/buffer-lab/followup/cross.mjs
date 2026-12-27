import assert from 'node:assert/strict'
import test from 'node:test'
import { engine } from '../adaptive.mjs'
import { fixture } from '../workloads.mjs'
const hybrid = await engine('avl-adaptive')
const avl = await engine('avl')
test('AVL and page siblings share a persistent lineage', () => {
  const data = fixture('queries', 7, true)
  const a = hybrid.create(data.initial)
  const anchor = hybrid.anchor(a, 7, 'right')
  const b = hybrid.apply(a, data.setup)
  const edits = [{ from: 4, to: 5, text: 'hello' }]
  const c = hybrid.apply(a, edits)
  const d = hybrid.apply(b, edits)
  const br = avl.apply(avl.create(data.initial), data.setup)
  const cr = avl.apply(avl.create(data.initial), edits)
  const dr = avl.apply(br, edits)
  assert.equal(hybrid.inspect(a).value, data.initial)
  assert(c.root.piece && b.root.children)
  for (const [s, ref] of [
    [b, br],
    [c, cr],
    [d, dr],
  ]) {
    assert.deepEqual(hybrid.inspect(s), avl.inspect(ref))
    assert.deepEqual(hybrid.resolve(s, anchor), avl.linear(ref, anchor))
    assert.deepEqual(hybrid.positions.offsetToPoint(s, 30), avl.positions.offsetToPoint(ref, 30))
  }
})
