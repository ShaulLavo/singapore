import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const median = (xs) => {
  const a = xs.toSorted((x, y) => x - y)
  return (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2
}
const label = (s) => s.layout ?? s.variant
const fields = [
  ['CPU', (s) => s.cpu],
  ['Wall', (s) => s.wall],
  ['p99', (s) => s.p99],
  ['MiB', (s) => s.retained],
  ['Peak', (s) => s.peakKiB / 1024],
  ['EditCPU', (s) => s.costs?.edits],
  ['CompactCPU', (s) => s.costs?.compact],
  ['ReclaimCPU', (s) => s.costs?.reclaim],
  ['QueryCPU', (s) => s.reads?.cpu],
]
const number = (n) => (Number.isFinite(n) ? n.toFixed(2) : '-')
function ratios(rows, ref, metric) {
  const pairs = rows.map((r, i) => metric(r) / metric(ref[i]))
  if (!pairs.every(Number.isFinite) || rows.some((s, i) => metric(s) <= 0 || metric(ref[i]) <= 0))
    return '-'
  const [mid, lo, hi] = [median(pairs), Math.min(...pairs), Math.max(...pairs)].map((r) =>
    Math.round(100 * (r - 1)),
  )
  return mid + '%[' + lo + ',' + hi + ']/' + pairs.filter((v) => v < 1).length
}
function compare(block, header) {
  const base = block.find((r) => label(r) === 'avl')
  assert(base)
  assert.deepEqual(block.map(label).sort(), header.layouts.toSorted())
  for (const r of block) {
    assert(r.cpu > 0)
    for (const key of [
      'fingerprint',
      'identities',
      'anchors',
      'first',
      'last',
      'pieces',
      'sum',
      'transactions',
      'patches',
      'seed',
    ])
      assert.deepEqual(r[key], base[key])
    if (header.sorted || label(r) === 'repeat' || label(r) === 'ranked')
      assert.equal(r.digest, base.digest)
    if (r.p99 && r.p95) assert(r.p99 >= r.p95 && r.p95 >= r.p50)
  }
}
function scenario(rows, header) {
  const { layouts, rounds } = header
  const groups = layouts.map((key) => rows.filter((r) => label(r) === key))
  assert.equal(rows.length, layouts.length * rounds)
  for (let trial = 0; trial < rounds; trial++)
    compare(
      rows.filter((r) => r.trial === trial),
      header,
    )
  for (const group of groups) {
    assert(group.every((r, i) => r.trial === i))
    const stats = fields.map(([, metric]) =>
      group.every((s) => Number.isFinite(metric(s))) ? number(median(group.map(metric))) : '-',
    )
    const relative = fields.slice(0, 4).map(([, metric]) => ratios(group, groups[0], metric))
    console.log(group[0].name, label(group[0]), stats.join(' '), relative.join(' '))
  }
}
function analyze(file) {
  const data = readFileSync(file)
  const text = file.endsWith('.gz') ? gunzipSync(data) : data
  const [header, ...rows] = text
    .toString()
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  const names = header.names ?? header.scenarios
  assert.equal(header.layouts[0], 'avl')
  assert.equal(rows.length, names.length * header.layouts.length * header.rounds)
  console.log(file, rows.length, 'observations', header.rounds, 'rounds')
  console.log(
    'case variant',
    fields.map(([k]) => k).join(' '),
    'paired CPU,wall,p99,MiB vs AVL (median%[min,max]/lower)',
  )
  for (const name of names)
    scenario(
      rows.filter((s) => s.name === name),
      header,
    )
  return rows.length
}
const dirs = ['ranked', 'recorded', 'lifecycle', 'crossover', 'scans', 'controls']
const archived = dirs.flatMap((d) =>
  readdirSync(d)
    .filter((f) => /\.jsonl(\.gz)?$/.test(f))
    .map((f) => d + '/' + f),
)
const args = process.argv.slice(2)
const counts = (args.length ? args : archived).map(analyze)
console.log(
  'Checked',
  counts.reduce((a, b) => a + b, 0),
  'process observations',
)
