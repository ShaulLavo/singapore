import { strict as assert } from 'node:assert'
import { load } from '../ranked/api.mjs'
import { fixture } from '../ranked/fixtures.mjs'
import { input } from '../recorded/inputs.mjs'
import { TextBlockReader } from '../.gen/windows/reader.mjs'
import { randomSource } from '../.input/fixtures.mjs'
const [layout, name, trial] = process.argv.slice(2)
const api = await load(layout)
const rnd = randomSource((Number(trial) + 1) * 11587)
function prepare() {
  if (name === 'rustcode') {
    const { edits, endContent } = input(name)
    let s = api.create('')
    for (const batch of edits) s = api.apply(s, batch)
    return { s, expected: endContent }
  }
  const f = fixture(name === 'aged' ? 'scattered' : 'ranges', Number(trial) + 42, false)
  let s = api.apply(api.create(f.initial), f.setup)
  for (const edits of f.operations ?? []) s = api.apply(s, edits)
  return { s, expected: f.expected }
}
const { s, expected } = prepare()
const source = {
  length: s.length,
  readRange: (a, b) => api.reads.readPieceTableTextRange(s, a, b),
}
const count = 5000
const at = Array.from({ length: count }, () => rnd(s.length - 128))
function loop(src, positions, times) {
  let sum = 0
  for (const [i, p] of positions.entries()) {
    const t = performance.now()
    const v = src(p, p + 128)
    sum += v.charCodeAt(0) + v.charCodeAt(127) + v.length
    times[i] = (performance.now() - t) * 1000
  }
  return sum
}
function measure() {
  const raw = source.readRange
  const times = new Float64Array(count)
  const warm = at.slice(0, 1200)
  loop(raw, warm, times)
  const initial = new TextBlockReader(source)
  loop(initial.slice.bind(initial), warm, times)
  global.gc()
  const cpu = process.cpuUsage()
  const t = performance.now()
  const reader = new TextBlockReader(source)
  const read = name === 'windows' ? reader.slice.bind(reader) : raw
  const sum = loop(read, at, times)
  const wall = performance.now() - t
  const usage = process.cpuUsage(cpu)
  for (const p of at) assert.equal(read(p, p + 128), expected.slice(p, p + 128))
  assert.equal(source.readRange(0, s.length), expected)
  times.sort()
  return {
    name,
    layout,
    trial: +trial,
    pieces: s.pieceCount,
    cpu: (usage.user + usage.system) / 1000,
    wall,
    sum,
    p99: times[Math.ceil(count * 0.99) - 1],
  }
}
console.log(JSON.stringify(measure()))
