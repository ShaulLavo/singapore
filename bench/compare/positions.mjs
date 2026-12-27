// Standalone Node diagnostic. The browser timing harness does no position replay.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { pathToFileURL } from 'node:url'
import { fixture } from './fixture.mjs'
import { order } from './protocol.mjs'

const mib = 100
const seed = 42
const repetitions = 6
const engines = ['merged', 'candidate', 'codemirror']
const sha256 = (input) => createHash('sha256').update(input).digest('hex')

function positions(length) {
  let state = seed
  return Array.from({ length: 5000 }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 4294967296) * length)
  })
}

function createReader(api, text) {
  if (api.Text) {
    const doc = api.Text.of(text.split('\n'))
    return {
      point(offset) {
        const line = doc.lineAt(offset)
        return { row: line.number - 1, column: offset - line.from }
      },
      offset: ({ row, column }) => doc.line(row + 1).from + column,
      indexBytes: null,
    }
  }
  const tree = api.createPieceTableSnapshot(text)
  const index = tree.buffers.lineIndexes.get(tree.buffers.original)
  return {
    point: (offset) => api.offsetToPoint(tree, offset),
    offset: (point) => api.pointToOffset(tree, point),
    indexBytes: index.pages?.byteLength ?? index.offsets.byteLength,
  }
}

function sample(api, text, offsets) {
  globalThis.gc()
  const reader = createReader(api, text)
  const points = new Uint32Array(offsets.length * 2)
  const roundTrips = new Uint32Array(offsets.length)
  const lines = new Uint32Array(100000)
  const start = performance.now()
  for (let i = 0; i < offsets.length; i++) {
    const point = reader.point(offsets[i])
    points[i * 2] = point.row
    points[i * 2 + 1] = point.column
    roundTrips[i] = reader.offset(point)
  }
  const middle = performance.now()
  for (let i = 0; i < lines.length; i++) lines[i] = reader.offset({ row: 10000 + i, column: 0 })
  const finish = performance.now()
  assert.deepEqual(Array.from(roundTrips), offsets)
  const answers = sha256(Buffer.concat([Buffer.from(points.buffer), Buffer.from(lines.buffer)]))
  return {
    randomMs: middle - start,
    sequentialMs: finish - middle,
    indexBytes: reader.indexBytes,
    answers,
  }
}

function replay(api, corpus) {
  const text = fixture(mib, corpus)
  const offsets = positions(text.length)
  const inputSha256 = sha256(text)
  const samples = []
  for (let i = 0; i < repetitions; i++) {
    const rotation = order(i, engines)
    const sequence = i < 3 ? rotation : rotation.toReversed()
    for (const engine of sequence)
      samples.push({ engine, repetition: i, ...sample(api[engine], text, offsets) })
  }
  assert.equal(new Set(samples.map((s) => s.answers)).size, 1)
  return { corpus, inputSha256, samples }
}

const files = process.argv.slice(2)
assert.ok(
  globalThis.gc && files.length === engines.length,
  'Run node --expose-gc positions.mjs merged.mjs candidate.mjs codemirror.mjs',
)
const api = {}
const builds = {}
for (const [index, name] of engines.entries()) {
  const file = files[index]
  builds[name] = sha256(await readFile(file))
  api[name] = await import(pathToFileURL(file))
}
const runs = ['mixed', 'repeated'].map((corpus) => replay(api, corpus))
console.log(
  JSON.stringify(
    {
      timestamp: new Date().toISOString(),
      cpu: cpus()[0].model,
      node: process.version,
      mib,
      seed,
      repetitions,
      builds,
      runs,
    },
    null,
    2,
  ),
)
