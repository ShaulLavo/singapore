import assert from 'node:assert/strict'
import { PerformanceObserver } from 'node:perf_hooks'
import { setImmediate } from 'node:timers/promises'
import { statistics } from './.input/support.mjs'
import { engine } from './.gen/engine.mjs'
import { fixture, identity } from './workloads.mjs'

const [layout, name, seed, profile] = process.argv.slice(2)
const api = await engine(layout)
const jsc = !!process.versions.bun
function force() {
  if (jsc) return Bun.gc(true)
  global.gc()
}

function collect() {
  force()
  force()
  return process.memoryUsage()
}

function run(input, history, times, normalized) {
  let version = api.create(input.initial)
  if (input.setup.length) version = api.apply(version, input.setup)
  const before = api.relabels()
  const startCpu = process.cpuUsage()
  const start = performance.now()
  for (let i = 0; i < input.operations.length; i++) {
    const prior = api.relabels()
    const t = performance.now()
    version = api.apply(version, input.operations[i])
    if (input.retain) history.push(version)
    times[i] = performance.now() - t
    normalized[i] = Number(api.relabels() !== prior)
  }
  const end = performance.now()
  const cpu = process.cpuUsage(startCpu)
  return {
    version,
    start,
    end,
    wallMs: end - start,
    cpuMs: (cpu.user + cpu.system) / 1000,
    relabels: api.relabels() - before,
  }
}

function validate(input, version, history) {
  const { value, ...structure } = api.inspect(version)
  assert(value === input.expected, 'Final text differs from the string oracle')
  if (input.retain) {
    assert.equal(history.length, input.operations.length)
    for (const i of [0, Math.floor(history.length / 2), history.length - 2]) {
      const remaining = history.length - i - 1
      const offset = input.initial.length / 2 + i + 1
      const expected = input.expected.slice(0, offset) + input.expected.slice(offset + remaining)
      assert(api.inspect(history[i]).value === expected, 'Old snapshot changed')
    }
  }
  return { ...structure, buffers: version.reverseIndex.count }
}

function quantiles(times, normalized) {
  const ordinary = times.filter((_, i) => !normalized[i])
  ordinary.sort()
  const relabelMs = times.reduce((total, t, i) => total + normalized[i] * t, 0)
  const ordinaryP99Us = ordinary.length
    ? ordinary[Math.ceil(ordinary.length * 0.99) - 1] * 1000
    : null
  const sorted = times.toSorted()
  const us = (q) => sorted[Math.ceil(q * times.length) - 1] * 1000
  return {
    ordinaryP99Us,
    relabelMs,
    p50Us: us(0.5),
    p95Us: us(0.95),
    p99Us: us(0.99),
    maxUs: us(1),
  }
}

async function measure() {
  const small = profile === 'smoke'
  const input = fixture(name, Number(seed), small)
  const hash = identity(input)
  const events = []
  const observer = jsc ? null : new PerformanceObserver((list) => events.push(...list.getEntries()))
  const warmup = fixture(name, Number(seed), true)
  const times = new Float64Array(input.operations.length)
  const normalized = new Uint8Array(times.length)
  const history = []
  let baseline
  let result
  const warmups = small ? 0 : 3
  for (let i = 0; i <= warmups; i++) {
    const measuring = i === warmups
    if (measuring) {
      baseline = collect()
      observer?.observe({ entryTypes: ['gc'] })
    }
    const sample = run(measuring ? input : warmup, measuring ? history : [], times, normalized)
    if (measuring) result = sample
  }
  await setImmediate()
  await setImmediate()
  if (observer) events.push(...observer.takeRecords())
  observer?.disconnect()
  const { start, end, version, ...timing } = result
  const gc = events.filter((event) => event.startTime >= start && event.startTime < end)
  const live = collect()
  const forced = []
  for (let i = 0; i < 5; i++) {
    const t = performance.now()
    force()
    forced.push(performance.now() - t)
  }
  // Keep the warm-up fixture live across both memory samples.
  const warmupCalls = warmup.operations.length
  return {
    layout,
    name,
    seed: Number(seed),
    hash,
    warmups,
    warmupCalls,
    calls: times.length,
    retained: history.length,
    ...timing,
    ...quantiles(times, normalized),
    gcCount: gc.length,
    gcMaxMs: Math.max(0, ...gc.map((event) => event.duration)),
    gcTotalMs: gc.reduce((sum, event) => sum + event.duration, 0),
    forcedMs: statistics(forced).median,
    externalBytes: live.external - baseline.external,
    rssDelta: live.rss - baseline.rss,
    height: version.root?.height,
    heapBytes: live.heapUsed - baseline.heapUsed,
    arrayBytes: live.arrayBuffers - baseline.arrayBuffers,
    structure: validate(input, version, history),
  }
}

function timedRead(fn, inputs) {
  const times = new Float64Array(inputs.length)
  for (let i = 0; i < 3000; i++) fn(inputs[i % inputs.length])
  force()
  const before = process.cpuUsage()
  const start = performance.now()
  let checksum = 0
  for (let i = 0; i < inputs.length; i++) {
    const t = performance.now()
    checksum += fn(inputs[i])
    times[i] = performance.now() - t
  }
  const wallMs = performance.now() - start
  const cpu = process.cpuUsage(before)
  return {
    checksum,
    wallMs,
    cpuMs: (cpu.user + cpu.system) / 1000,
    ...quantiles(times, new Uint8Array(times.length)),
  }
}
async function reads() {
  const input = fixture(name, Number(seed), false)
  const original = api.create(input.initial)
  const s = api.apply(original, input.setup)
  const offsets = Array.from({ length: 12000 }, (_, i) => (i * 8191 + Number(seed)) % s.length)
  const deleted = offsets.map((at) => api.anchor(original, at | 1, 'right'))
  const live = offsets.map((at) => api.anchor(s, at | 1, 'right'))
  const position = timedRead(
    (at) => api.positions.pointToOffset(s, api.positions.offsetToPoint(s, at)),
    offsets,
  )
  const range = timedRead(
    (at) => api.reads.readPieceTableTextRange(s, at, Math.min(s.length, at + 128)).charCodeAt(0),
    offsets,
  )
  const resolve = (a) => api.resolve(s, a).offset
  const liveAnchor = timedRead(resolve, live)
  const deadAnchor = timedRead(resolve, deleted)
  for (let i = 0; i < offsets.length; i++) {
    const at = offsets[i]
    assert.equal(api.positions.pointToOffset(s, api.positions.offsetToPoint(s, at)), at)
    assert.equal(
      api.reads.readPieceTableTextRange(s, at, Math.min(s.length, at + 128)),
      input.expected.slice(at, at + 128),
    )
    assert.deepEqual(api.resolve(s, live[i]), { offset: at | 1, liveness: 'live' })
    assert.deepEqual(api.resolve(s, deleted[i]), { offset: (at | 1) + 1, liveness: 'deleted' })
  }
  return {
    name,
    layout,
    seed,
    hash: identity(input),
    structure: validate(input, s, []),
    queries: { position, range, liveAnchor, deadAnchor },
    calls: offsets.length,
  }
}
console.log(JSON.stringify(name === 'queries' ? await reads() : await measure()))
