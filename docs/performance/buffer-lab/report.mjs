import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
const median = (items) => {
  const a = items.toSorted((a, b) => a - b)
  const m = Math.floor(a.length / 2)
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}
const retained = (s) => (s.heapBytes + s.arrayBytes) / 1048576
const metrics = {
  cpu: (s) => s.cpuMs,
  wall: (s) => s.wallMs,
  p50: (s) => s.p50Us,
  p95: (s) => s.p95Us,
  p99: (s) => s.p99Us,
  MiB: retained,
  heap: (s) => s.heapBytes / 1048576,
  external: (s) => s.externalBytes / 1048576,
  gc: (s) => s.gcTotalMs,
  worstGC: (s) => s.gcMaxMs,
  forced: (s) => s.forcedMs,
  relabels: (s) => s.relabels,
  repairMs: (s) => s.relabelMs,
}
function compare(rows, base, f) {
  const ratios = rows.map((s, i) => f(s) / f(base[i]))
  if (!ratios.every(Number.isFinite)) return '-'
  const percent = (n) => Math.round(100 * n - 100)
  const n = ratios.filter((x) => x < 1).length
  return (
    percent(median(ratios)) +
    '%[' +
    percent(Math.min(...ratios)) +
    ',' +
    percent(Math.max(...ratios)) +
    ']/' +
    n
  )
}
function display(name, variants, rows) {
  const groups = variants.map((key) => rows.filter((s) => s.variant === key))
  const base = groups[0]
  for (const group of groups) {
    const values = Object.values(metrics).map((f) => median(group.map(f)))
    const stats = values.map((v) => (Number.isFinite(v) ? v.toFixed(2) : '-'))
    const pairs = [metrics.cpu, metrics.p99, retained].map((f) => compare(group, base, f))
    console.log([name, group[0].variant].concat(stats, pairs).join(' '))
  }
}
function checkPair(rows, trial) {
  const pairs = rows.filter((s) => s.trial === trial)
  const refs = new Map()
  for (const s of pairs) {
    const key = s.layout.endsWith('-full')
    const proof = [
      s.hash,
      s.structure,
      s.relabels,
      s.calls,
      s.queries && Object.values(s.queries).map((q) => q.checksum),
    ]
    if (refs.has(key)) assert.deepEqual(proof, refs.get(key))
    refs.set(key, proof)
  }
}
function report(file) {
  const data = readFileSync(file)
  const [header, ...all] = (file.endsWith('.gz') ? gunzipSync(data) : data)
    .toString()
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const variants = header.layouts.split(',')
  console.log(file, header.runtime, header.count, all.length)
  console.log(
    'case layout',
    Object.keys(metrics).join(' '),
    'paired CPU,p99,MiB vs first (median%[min,max]/lower)',
  )
  for (const name of header.scenarios.split(',')) {
    const rows = all.filter((s) => s.name === name)
    assert.equal(rows.length, Number(header.count) * variants.length)
    for (let i = 0; i < Number(header.count); i++) checkPair(rows, i)
    if (name !== 'queries') display(name, variants, rows)
    for (const key of Object.keys(rows[0].queries ?? {}))
      display(
        key,
        variants,
        rows.map((s) => ({ variant: s.variant, ...s.queries[key] })),
      )
  }
}
const files = process.argv.slice(2)
const inputs = files.length
  ? files
  : readdirSync('samples')
      .filter((f) => f.endsWith('.jsonl.gz'))
      .map((f) => 'samples/' + f)
for (const file of inputs) report(file)
