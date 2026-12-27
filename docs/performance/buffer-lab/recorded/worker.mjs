import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { engine } from '../.gen/engine.mjs'
import { input } from './inputs.mjs'

const [variant, name] = process.argv.slice(2)
const layouts = {
  avl: ['avl'],
  repeat: ['avl'],
  ranked: ['avl-ranked'],
  small: ['page', 'obj', 16, 8],
  wide: ['page-cold-bulk', 'obj', 32, 16],
  numeric: ['page', 'num', 16, 8],
}
const [dir, pack, width, fan] = layouts[variant]
if (pack)
  Object.assign(process.env, {
    KIND: 'b',
    WIDTH: String(width),
    FAN: String(fan),
    PACK: pack,
    FAST: '1',
  })
delete process.env.COPY
const api = await engine(process.env.SORT_REPAIRS === '1' ? dir + '-sorted' : dir)
const data = input(name)
const capacity = 200
const jsc = !!process.versions.bun
function collect() {
  if (jsc) Bun.gc(true)
  else global.gc()
}
function memory() {
  collect()
  collect()
  const { heapUsed, arrayBuffers } = process.memoryUsage()
  return heapUsed + arrayBuffers
}
function run(limit, history, times) {
  let s = api.create('')
  for (let i = 0; i < limit; i++) {
    const t = performance.now()
    history[i % capacity] = s
    s = api.apply(s, data.edits[i])
    times[i] = (performance.now() - t) * 1000
  }
  return s
}
function textOf(s) {
  return api.reads.readPieceTableTextRange(s, 0, s.length)
}
function verifyHistory(history) {
  const first = data.transactions - capacity
  let expected = textOf(history[first % capacity])
  for (let i = first; i < data.transactions; i++) {
    assert.equal(textOf(history[i % capacity]), expected)
    for (const edit of data.edits[i])
      expected = expected.slice(0, edit.from) + edit.text + expected.slice(edit.to)
  }
  assert(expected === data.endContent)
}
function checkEndpoints(s, p, hash) {
  for (const bias of ['left', 'right']) {
    const offset = p.start + (bias === 'left' ? p.length : 0)
    const a = { kind: 'anchor', buffer: p.buffer, offset, bias }
    const r = api.resolve(s, a)
    assert.equal(r.liveness, p.visible ? 'live' : 'deleted')
    hash.update(r.offset + ',' + r.liveness + ';')
  }
}

function verify(s, history) {
  const { value, digest, hidden } = api.inspect(s)
  assert(value === data.endContent, 'Unexpected final content')
  verifyHistory(history)
  const hash = createHash('sha256')
  for (let i = 0; i < 12; i++) {
    const old = history[i * 13]
    const at = Math.floor(((i + 1) * old.length) / 13)
    const a = api.anchor(old, at, i % 2 ? 'left' : 'right')
    const resolved = api.resolve(s, a)
    assert.deepEqual(resolved, api.linear(s, a))
    hash.update(JSON.stringify([a, resolved]))
  }
  const identities = createHash('sha256')
  for (const p of api.pieces(s.root)) {
    identities.update(
      [p.buffer, p.start, p.length, p.lineBreaks, p.firstLineBreak, +p.visible].join(',') + ';',
    )
    checkEndpoints(s, p, hash)
  }
  return { digest, hidden, anchors: hash.digest('hex'), identities: identities.digest('hex') }
}
function measure() {
  const { transactions, patches, max, multi } = data
  const times = new Float64Array(transactions)
  const history = []
  for (let i = 0; i < 3; i++) run(2000, [], times)
  const before = memory()
  const startRelabel = api.relabels()
  const cpu = process.cpuUsage()
  const t = performance.now()
  const s = run(transactions, history, times)
  const wall = performance.now() - t
  const usage = process.cpuUsage(cpu)
  const peak = process.resourceUsage().maxRSS
  const after = memory()
  const proof = verify(s, history)
  times.sort()
  const q = (p) => times[Math.ceil(transactions * p) - 1]
  return {
    name,
    variant,
    transactions,
    patches,
    max,
    multi,
    wall,
    cpu: (usage.user + usage.system) / 1000,
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    p999: q(0.999),
    maxUs: times.at(-1),
    peakKiB: peak,
    retained: jsc ? null : (after - before) / 1048576,
    pieces: s.pieceCount,
    relabels: api.relabels() - startRelabel,
    ...proof,
  }
}
console.log(JSON.stringify(measure()))
