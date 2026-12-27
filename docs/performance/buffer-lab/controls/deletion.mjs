import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createRequire } from 'node:module'
import { load } from '../ranked/api.mjs'

const require = createRequire(
  new URL('../../../../packages/textbuffer/package.json', import.meta.url),
)
const { ChangeSet, MapMode } = require('@codemirror/state')
const together = [{ from: 0, to: 2, text: '' }]
const separately = [
  { from: 1, to: 2, text: '' },
  { from: 0, to: 1, text: '' },
]
const insert = { from: 0, to: 0, text: 'X' }
const deleted = (offset) => ({ offset, liveness: 'deleted' })
function history(api, steps, compact) {
  const start = api.create('abc')
  const a = api.anchor(start, 2, 'left')
  let s = start
  for (const e of steps) s = api.apply(s, [e])
  if (compact) compact(s)
  assert.deepEqual(api.resolve(s, a), deleted(0))
  const after = api.apply(s, [insert])
  assert.equal(api.reads.readPieceTableTextRange(after, 0, after.length), 'Xc')
  assert.deepEqual(api.resolve(start, a), { offset: 2, liveness: 'live' })
  assert.deepEqual(api.resolve(after, a), api.linear(after, a))
  return api.resolve(after, a)
}

for (const layout of ['avl', 'avl-ranked', 'page-maintained']) {
  test(
    layout + ' distinguishes histories with the same visible text, offset, liveness and bias',
    async () => {
      const api = await load(layout)
      const { compactPieceTableTombstones } = await api.internal('compaction')
      for (const compact of [null, compactPieceTableTombstones]) {
        assert.deepEqual(history(api, together, compact), deleted(0))
        assert.deepEqual(history(api, separately, compact), deleted(1))
      }
    },
  )
}
function mapped(steps) {
  let length = 3,
    offset = 2,
    live = true
  for (const { from, to, text } of steps.concat(insert)) {
    const change = ChangeSet.of({ from, to, insert: text }, length)
    live = live && change.mapPos(offset, -1, MapMode.TrackBefore) !== null
    offset = change.mapPos(offset, -1)
    length = change.newLength
  }
  return { offset, liveness: live ? 'live' : 'deleted' }
}
test('ordinary offset mapping with a sticky deleted flag loses the distinction', () => {
  assert.deepEqual(mapped(together), deleted(0))
  assert.deepEqual(mapped(separately), deleted(0))
})
