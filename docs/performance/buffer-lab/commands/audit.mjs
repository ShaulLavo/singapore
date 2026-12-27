import { strict as assert } from 'node:assert'
import { gunzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
const data = (name) =>
  JSON.parse(gunzipSync(readFileSync(new URL(name + '.json.gz', import.meta.url))))
const cases = data('observations')
const traffic = data('traffic')
const total = (rows) => rows.reduce((a, b) => a + b, 0)
function checkGroup({ records, layouts, count }) {
  const groups = new Map()
  for (const row of records) {
    const key = row.engine + '/' + row.name + '/' + row.trial
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row.layout)
    assert(row.trial >= 0 && row.trial < count)
    for (const metric of Object.values(row.phases)) {
      assert(metric.p50 <= metric.p95 && metric.p95 <= metric.p99 && metric.p99 <= metric.max)
      assert(metric.calls > 0 && metric.cpu >= 0 && Number.isFinite(metric.cpu))
    }
  }
  for (const group of groups.values()) assert.deepEqual(group.sort(), layouts.toSorted())
  return records.length
}
function median(xs) {
  const sorted = xs.toSorted((a, b) => a - b)
  return (sorted[Math.floor(xs.length / 2)] + sorted[Math.floor((xs.length - 1) / 2)]) / 2
}
const counts = Object.values(cases).map(checkGroup)
assert.equal(total(counts), 2557)
assert.equal(Object.keys(traffic).length, 8)
const streams = Object.values(traffic).flatMap((v) => v.rows)
assert.equal(total(streams.map((v) => v.actions)), 3262)
assert.equal(total(streams.map((v) => total(Object.values(v.counts)))), 6468399)
console.log(
  'Command study:',
  total(counts),
  'trial records and',
  Object.keys(traffic).length,
  'stream inventories',
)
function show(file, name, phase) {
  const { layouts, records } = cases[file]
  const subset = records.filter((r) => r.name === name)
  for (const layout of layouts) {
    const trials = subset.filter((r) => r.layout === layout)
    const ms = (key) => (median(trials.map((r) => r.phases[phase][key])) / 1000).toFixed(3)
    console.log(
      name,
      phase,
      layout,
      ms('cpu'),
      ms('wall'),
      median(trials.map((r) => r.memory)).toFixed(2),
    )
  }
}
console.log('case phase layout CPU_ms wall_ms retained_MiB')
show('full-builder.jsonl', 'full-dense', 'replace')
show('live.jsonl', 'fresh', 'mixed')
show('live.jsonl', 'prior', 'mixed')
show('window.jsonl', 'multi', 'near')
show('window.jsonl', 'multi', 'far')
show('stress.jsonl.gz', 'ceiling', 'replace')
for (const phase of ['period-0', 'period-16', 'period-4', 'period-1'])
  show('pressure.jsonl.gz', 'extreme', phase)
