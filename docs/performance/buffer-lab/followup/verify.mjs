import { readdirSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'

let total = 0
function verifyBlock(header, rows, trial) {
  const expected = header.layouts.split(',')
  if (expected.length === 2 && trial % 2 === 1) expected.reverse()
  const block = rows.filter((s) => s.trial === trial)
  const variants = block.map((s) => s.variant)
  assert.deepEqual(variants.toSorted(), expected.toSorted())
  if (variants.length === 2) assert.deepEqual(variants, expected)
  for (const row of block) {
    assert.equal(Number(row.seed), [7, 42, 101][trial % 3])
    assert.equal(row.structure.count, block[0].structure.count)
    assert.equal(row.structure.buffers, block[0].structure.buffers)
    assert.equal(row.structure.hidden, block[0].structure.hidden)
    assert.equal(row.hash, block[0].hash)
    if (row.calls === 1 || row.queries) continue
    assert(row.p99Us >= row.p95Us && row.p95Us >= row.p50Us)
  }
  total += block.length
}
function verifyFile(file) {
  const data = readFileSync('samples/' + file)
  if (file.endsWith('.json.gz')) {
    const profile = JSON.parse(gunzipSync(data))
    assert(profile.samples.length > 0 && profile.nodes.length > 0)
    return
  }
  if (!file.endsWith('.jsonl.gz')) return
  const [header, ...rows] = gunzipSync(data)
    .toString()
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.equal(header.cpu, 'Intel(R) Core(TM) i7-14700K')
  assert.equal(
    rows.length,
    header.scenarios.split(',').length * header.layouts.split(',').length * Number(header.count),
  )
  for (const name of header.scenarios.split(',')) {
    const selection = rows.filter((s) => s.name === name)
    for (let i = 0; i < Number(header.count); i++) verifyBlock(header, selection, i)
  }
}
for (const file of readdirSync('samples')) verifyFile(file)
console.log(total + ' process observations checked')
