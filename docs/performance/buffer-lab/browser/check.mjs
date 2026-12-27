import { strict as assert } from 'node:assert'
import test from 'node:test'
import { projectDecorationRangeThroughEdits as reference } from '../../../../packages/editor/dist/editor/view/decorationStore.js'
import { projector } from './projection.mjs'
import { randomSource } from '../.input/fixtures.mjs'
const edits = []
const ranges = []
for (let start = 0; start <= 4; start++) {
  for (let end = start; end <= 4; end++) {
    for (const text of ['', 'x', 'ab']) edits.push({ from: start, to: end, text })
    for (const [startBias, endBias] of [
      ['left', 'right'],
      ['right', 'left'],
      ['right', 'right'],
      ['left', 'left'],
    ])
      ranges.push({ start, end, startBias, endBias })
  }
}
function compare(batch, inputs) {
  const read = projector(batch, reference)
  for (const r of inputs) assert.deepEqual(read(r), reference(r, batch))
}
test('all pairs in a four-unit document, all ranges, both endpoint biases', () => {
  compare([], ranges)
  for (const a of edits) for (const b of edits) compare([a, b], ranges)
})
test('adjacent edits and coincident insertion chains', () => {
  for (const first of edits) {
    const chain = Array.from({ length: 10 }, (_, i) => ({
      from: first.to,
      to: first.to,
      text: 'x'.repeat(i),
    }))
    compare([first].concat(chain), ranges)
  }
})
test('large sorted and reverse batches with deletions and shared endpoints', () => {
  const rnd = randomSource(57241)
  for (let i = 0; i < 60; i++) {
    let start = 0
    const group = Array.from({ length: 100 }, () => {
      const from = start + rnd(3)
      start = from + rnd(4)
      return { from, to: start, text: 'x'.repeat(rnd(5)) }
    })
    const queries = Array.from({ length: 200 }, () => {
      const at = rnd(start + 1)
      return { ...ranges[rnd(ranges.length)], start: at, end: at + rnd(6) }
    })
    compare(group, queries)
    compare(group.reverse(), queries)
  }
})
