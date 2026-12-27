import { readFileSync } from 'node:fs'
import { holdout, typescript } from './holdout.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { load } from '../ranked/api.mjs'

const [layout, name, trial] = process.argv.slice(2)

const [count, prior, distribution] = name.split('-').map(Number)
const api = await load('avl-ranked')
const { applyBatchToPieceTable: regular } = await api.internal('control')
const { applyBatchToPieceTable: direct } = await api.internal('direct')
const { initial, expected, setup, edits } = choose()
function choose() {
  if (distribution === 3)
    return typescript(count, prior, trial, readFileSync('.input/source.txt', 'utf8'))
  if (distribution) return holdout(count, prior, trial, distribution === 2)
  return uniform()
}
function uniform() {
  const source = 'const value = item + 10 // total\n'
  const key = source.indexOf('value')
  const byte = source.indexOf('10')
  const replacement = 'nextValue'
  const after = source.replace('value', replacement)
  const initial = source.repeat(count)
  const indexes = new Set(
    Array.from({ length: prior }, (_, i) => (i * 2654435761 + Number(trial) * 59) % count),
  )
  assert.equal(indexes.size, prior)
  const setup = Array.from(indexes, (i) => ({
    from: i * source.length + byte,
    to: i * source.length + byte + 1,
    text: '2',
  }))
  const edits = Array.from({ length: count }, (_, i) => ({
    from: i * source.length + key,
    to: i * source.length + key + 5,
    text: replacement,
  }))
  const expected = Array.from({ length: count }, (_, i) =>
    indexes.has(i) ? after.replace('10', '20') : after,
  ).join('')
  return { initial, expected, setup, edits }
}
function job() {
  const start = api.create(initial)
  return setup.length ? regular(start, setup) : start
}
const apply = layout === 'avl' ? regular : direct
function fresh() {
  const current = job()
  const t = performance.now()
  const work = process.cpuUsage()
  const result = apply(current, edits)
  const cpu = process.cpuUsage(work)
  return { wall: performance.now() - t, cpu: (cpu.user + cpu.system) / 1000, current, result }
}
function memory() {
  if (process.versions.bun) {
    Bun.gc(true)
    Bun.gc(true)
    return 0
  }
  global.gc()
  global.gc()
  const m = process.memoryUsage()
  return (m.heapUsed + m.arrayBuffers) / 1048576
}

function measure() {
  // Repeat tiny calls on independent lineages. Do not reuse a changed append log.
  const repeats = Math.ceil(4096 / count)
  let cpu = 0,
    wall = 0
  for (let i = 1; i < repeats; i++) {
    const sample = fresh()
    cpu += sample.cpu
    wall += sample.wall
    assert.equal(sample.result.length, expected.length)
  }
  const current = job()
  const before = memory()
  const t = performance.now()
  const work = process.cpuUsage()
  const result = apply(current, edits)
  const used = process.cpuUsage(work)
  wall += performance.now() - t
  cpu += (used.user + used.system) / 1000
  const retained = memory() - before
  assert.equal(api.reads.readPieceTableTextRange(result, 0, result.length), expected)
  assert.equal(current.length, initial.length)
  const hash = createHash('sha256')
  let previous = -Infinity
  for (const p of api.pieces(result.root)) {
    assert(p.order > previous)
    previous = p.order
    if (p.buffer)
      assert.equal(api.index.lookupReverseIndex(result.reverseIndex, p.buffer, p.start), p.order)
    hash.update(
      [p.buffer, p.start, p.length, p.lineBreaks, p.firstLineBreak, +p.visible].join(',') + ';',
    )
  }
  return {
    name,
    layout,
    prior,
    count,
    repeats,
    cpu: cpu / repeats,
    wall: wall / repeats,
    retained: process.versions.bun ? null : retained,
    fingerprint: hash.digest('hex'),
    pieces: result.pieceCount,
    basePieces: current.pieceCount,
  }
}
const warm = Math.max(3, Math.ceil(2048 / count))
for (let i = 0; i < warm; i++) fresh()
console.log(JSON.stringify(measure()))
