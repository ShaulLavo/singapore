import assert from 'node:assert/strict'
import { PerformanceObserver } from 'node:perf_hooks'
import { setImmediate } from 'node:timers/promises'
import { statistics } from '../support.mjs'
import { engine } from './engine.mjs'
import { fixture, identity } from './fixtures.mjs'

const [layout, name, seed, profile] = process.argv.slice(2)
const api = await engine(layout)

function collect() {
  global.gc()
  global.gc()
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
  return { ordinaryP99Us, relabelMs, p50Us: us(0.5), p99Us: us(0.99), maxUs: us(1) }
}

async function measure() {
  const small = profile === 'smoke'
  const input = fixture(name, Number(seed), small)
  const hash = identity(input)
  const events = []
  const observer = new PerformanceObserver((list) => events.push(...list.getEntries()))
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
      observer.observe({ entryTypes: ['gc'] })
    }
    const sample = run(measuring ? input : warmup, measuring ? history : [], times, normalized)
    if (measuring) result = sample
  }
  await setImmediate()
  await setImmediate()
  events.push(...observer.takeRecords())
  observer.disconnect()
  const { start, end, version, ...timing } = result
  const gc = events.filter((event) => event.startTime >= start && event.startTime < end)
  const live = collect()
  const forced = []
  for (let i = 0; i < 5; i++) {
    const t = performance.now()
    global.gc()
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
    heapBytes: live.heapUsed - baseline.heapUsed,
    arrayBytes: live.arrayBuffers - baseline.arrayBuffers,
    structure: validate(input, version, history),
  }
}

console.log(JSON.stringify(await measure()))
