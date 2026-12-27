import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { input } from '../recorded/inputs.mjs'
import { engine } from '../.gen/engine.mjs'
import { fixture } from '../ranked/fixtures.mjs'
const [variant, name] = process.argv.slice(2)
const small = variant === 'small'
const layouts = {
  avl: 'avl',
  repeat: 'avl',
  ranked: 'avl-ranked',
  slab: 'avl-slab',
  small: 'page-maintained',
  wide: 'page-maintained',
}
Object.assign(process.env, {
  WIDTH: small ? '16' : '32',
  FAN: small ? '8' : '16',
  KIND: 'b',
  FAST: '1',
  PACK: 'obj',
})
const dir = layouts[variant]
const api = await engine(dir)
const { compactTombstones } = await import('../.gen/' + dir + '/compaction.js')
const { reclaimSnapshotStorage } = await import('../.gen/' + dir + '/reclamation.js')
const text = (s) => api.reads.readPieceTableTextRange(s, 0, s.length)
function workload() {
  if (name !== 'scattered') return { ...input(name), initial: '' }
  const f = fixture('scattered', 101, false)
  return { initial: f.initial, edits: [f.setup].concat(f.operations), endContent: f.expected }
}
const { initial, edits, endContent } = workload()
const capacity = 200
const costs = { edits: 0, compact: 0, reclaim: 0 }
function timed(key, task) {
  const t = process.cpuUsage()
  const value = task()
  const { user, system } = process.cpuUsage(t)
  costs[key] += (user + system) / 1000
  return value
}
function drain(job) {
  for (;;) {
    const done = job.next()
    if (done.done) return done.value
  }
}
function memory() {
  global.gc()
  global.gc()
  const usage = process.memoryUsage()
  return (usage.heapUsed + usage.arrayBuffers) / 1048576
}
function advance(current, history, from, to) {
  for (let i = from; i < to; i++) {
    history[i % capacity] = current
    current = api.apply(current, edits[i])
  }
  return current
}
function capture(s) {
  const refs = []
  for (const p of api.pieces(s.root)) {
    if (!p.length) continue
    refs.push({ kind: 'anchor', buffer: p.buffer, offset: p.start, bias: 'right' })
    refs.push({ kind: 'anchor', buffer: p.buffer, offset: p.start + p.length, bias: 'left' })
  }
  return refs
}
function digest(s, refs) {
  const hash = createHash('sha256')
  for (const a of refs) {
    const r = api.resolve(s, a)
    hash.update([r.offset, r.liveness].join(',') + ';')
  }
  return hash.digest('hex')
}
function pass(s, history) {
  const before = s.pieceCount
  const refs = capture(s)
  const original = digest(s, refs)
  const compact = timed('compact', () => drain(compactTombstones(s)))
  assert.equal(compact.unverified, 0)
  const reclaimed = timed('reclaim', () => drain(reclaimSnapshotStorage([s].concat(history))))
  assert.equal(digest(s, refs), original)
  return { before, after: s.pieceCount, compact, reclaimed, original }
}
function verify(s, history) {
  assert(text(s) === endContent)
  const start = edits.length - capacity
  let value = text(history[start % capacity])
  for (let i = start; i < edits.length; i++) {
    assert.equal(text(history[i % capacity]), value)
    for (const e of edits[i]) value = value.slice(0, e.from) + e.text + value.slice(e.to)
  }
  assert(value === endContent)
  let last = -Infinity
  for (const p of api.pieces(s.root)) {
    assert(p.order > last)
    last = p.order
    if (!p.buffer || p.length === 0) continue
    assert.equal(api.index.lookupReverseIndex(s.reverseIndex, p.buffer, p.start), p.order)
  }
}
function measure() {
  const history = []
  const start = memory()
  const base = api.create(initial)
  const cut = Math.floor(edits.length * 0.7)
  const part = timed('edits', () => advance(base, history, 0, cut))
  const first = pass(part, history)
  const s = timed('edits', () => advance(part, history, cut, edits.length))
  const prior = memory() - start
  const last = pass(s, history)
  const retained = memory() - start
  verify(s, history)
  return {
    name,
    variant,
    prior,
    retained,
    first,
    last,
    costs,
    cpu: costs.edits + costs.compact + costs.reclaim,
  }
}
console.log(JSON.stringify(measure()))
