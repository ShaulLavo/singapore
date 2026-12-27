import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { load } from './api.mjs'
import { fixture } from './fixtures.mjs'

const [layout, name, seed] = process.argv.slice(2)
const api = await load(layout)
const jsc = !!process.versions.bun
const force = () => (jsc ? Bun.gc(true) : global.gc())
function collect() {
  force()
  force()
  return process.memoryUsage()
}
function prepare(f) {
  const base = api.create(f.initial)
  return f.setup.length ? api.apply(base, f.setup) : base
}
function act(f, version, times, history) {
  if (f.batch) return api.apply(version, f.batch)
  if (f.offsets) return ranges(f.offsets, version, times)
  for (let i = 0; i < f.operations.length; i++) {
    const t = performance.now()
    version = api.apply(version, f.operations[i])
    if (i % 25 === 0) history.push(version)
    times[i] = (performance.now() - t) * 1000
  }
  return version
}
let sum = 0
function ranges(offsets, version, times) {
  for (const [i, at] of offsets.entries()) {
    const t = performance.now()
    const v = api.reads.readPieceTableTextRange(version, at, at + 128)
    sum += v.charCodeAt(0) + v.length
    times[i] = (performance.now() - t) * 1000
  }
  return version
}
function validate(f, version, base, history) {
  const value = api.reads.readPieceTableTextRange(version, 0, version.length)
  assert(value === f.expected)
  assert.equal(version.root.subtreeLineBreaks, value.split('\n').length - 1)
  const hash = createHash('sha256')
  let prev = -Infinity
  let pieces = 0
  for (const p of api.pieces(version.root)) {
    assert(p.order > prev)
    prev = p.order
    if (p.buffer)
      assert.equal(api.index.lookupReverseIndex(version.reverseIndex, p.buffer, p.start), p.order)
    // Rebuilding can change the numeric gaps, never the relative order.
    hash.update(
      [p.buffer, p.start, p.length, p.lineBreaks, p.firstLineBreak, +p.visible].join(',') + ';',
    )
    pieces++
  }
  assert.equal(pieces, version.pieceCount)
  if (f.offsets)
    for (const i of f.offsets)
      assert.equal(api.reads.readPieceTableTextRange(version, i, i + 128), value.slice(i, i + 128))
  if (f.operations) checkHistory(f, base, history)
  return hash.digest('hex')
}
function checkHistory(f, base, history) {
  const value = api.reads.readPieceTableTextRange(base, 0, base.length).split('')
  assert.equal(history.length, 200)
  for (const [i, [op]] of f.operations.entries()) {
    value[op.from] = op.text
    if (i % 25 !== 0) continue
    assert.equal(
      api.reads.readPieceTableTextRange(history[i / 25], 0, value.length),
      value.join(''),
    )
  }
}

function measure(f) {
  const calls = f.batch ? 1 : (f.operations ?? f.offsets).length
  const times = new Float64Array(calls)
  const history = []
  const pre = collect()
  const base = prepare(f)
  if (f.offsets) ranges(f.offsets.slice(0, 1000), base, times)
  const ready = collect()
  const peakBefore = process.resourceUsage().maxRSS
  const initial = api.relabels()
  const cpu = process.cpuUsage()
  const t = performance.now()
  const current = act(f, base, times, history)
  const wall = performance.now() - t
  const used = process.cpuUsage(cpu)
  const peakKiB = process.resourceUsage().maxRSS
  const after = collect()
  const fingerprint = validate(f, current, base, history)
  const basis = api.reads.readPieceTableTextRange(base, 0, base.length)
  times.sort()
  const retained = (after.heapUsed + after.arrayBuffers - pre.heapUsed - pre.arrayBuffers) / 1048576
  return {
    wall,
    cpu: (used.user + used.system) / 1000,
    calls,
    p99: calls > 1 ? times[Math.ceil(calls * 0.99) - 1] : null,
    baseSize: basis.length,
    basePieces: base.pieceCount,
    retained: jsc ? null : retained,
    baseMiB: jsc
      ? null
      : (ready.heapUsed + ready.arrayBuffers - pre.heapUsed - pre.arrayBuffers) / 1048576,
    peakBefore,
    peakKiB,
    pieces: current.pieceCount,
    relabels: api.relabels() - initial,
    fingerprint,
    sum,
  }
}
function warmup() {
  const f = fixture(name, Number(seed), true)
  act(f, prepare(f), [], [])
}
for (let i = 0; i < 3; i++) warmup()
const input = fixture(name, Number(seed), false)
console.log(JSON.stringify(measure(input)))
