// Compare two compiled packages. Isolate the first incremental call in each
// process, and measure its whole sequence separately from the call itself.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const row = 'const value = 1\n'
const cases = [
  ['fresh', 255],
  ['fresh', 256],
  ['fresh', 4096],
  ['fresh', 20000],
  ['delete', 4096],
  ['prior', 4096],
  ['repeat', 4096],
  ['other-file', 4096],
]

const ranges = (count, text) =>
  Array.from({ length: count }, (_, i) => ({
    from: i * row.length + 6,
    to: i * row.length + 11,
    text,
  }))

const cpuMs = (usage) => (usage.user + usage.system) / 1000

async function sample(dist, name, n) {
  const {
    createPieceTableSnapshot: create,
    applyBatchToPieceTable: apply,
    materializePieceTableFullText: read,
  } = await import(pathToFileURL(path.resolve(dist, 'index.js')).href)
  const base = create(row.repeat(n))
  const edits = ranges(n, name === 'delete' ? '' : 'other')
  const prior = [{ from: 0, to: 1, text: 'C' }]
  const other = name === 'other-file'
  const first = other ? create(row.repeat(512)) : base
  const setupCount = other ? 512 : n
  const initial = name === 'repeat' || other ? ranges(setupCount, 'entry') : null
  const edited = name === 'prior' || other
  const before = process.cpuUsage()
  const begin = performance.now()
  const built = initial ? apply(first, initial) : base
  const start = edited ? apply(base, prior) : built
  const mid = process.cpuUsage()
  const t = performance.now()
  const result = apply(start, edits)
  const end = performance.now()
  const cpu = cpuMs(process.cpuUsage(mid))
  const totalCpu = cpuMs(process.cpuUsage(before))
  const expected = row.replace('value', edits[0].text).repeat(n)
  assert.equal(read(result), edited ? 'C' + expected.slice(1) : expected)
  if (initial) assert.equal(read(built), row.replace('value', 'entry').repeat(setupCount))
  assert.equal(read(base), row.repeat(n))
  return { cpu, wall: end - t, totalCpu, totalWall: end - begin }
}

function runPair(roots, name, n, trial) {
  const pair = {}
  for (const root of trial % 2 ? roots.toReversed() : roots) {
    const args = [fileURLToPath(import.meta.url), '--sample', root, name, String(n)]
    pair[root] = JSON.parse(execFileSync(process.execPath, process.execArgv.concat(args)))
  }
  console.log(JSON.stringify({ trial, name, n, pair }))
}

const [baseline, candidate, count] = process.argv.slice(2)
if (baseline === '--sample') {
  const [, , , dist, name, n] = process.argv
  console.log(JSON.stringify(await sample(dist, name, Number(n))))
} else {
  assert(
    baseline && candidate,
    'Pass baseline and candidate dist directories, then optional pair count',
  )
  for (let trial = 0; trial < Number(count ?? 16); trial++) {
    for (const [name, n] of cases) runPair([baseline, candidate], name, n, trial)
  }
}
