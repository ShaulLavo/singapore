import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { cpus, loadavg, release } from 'node:os'
import { sha256 } from './.input/support.mjs'
import assert from 'node:assert/strict'

const [output, layouts, scenarios, count = '6', runtime = 'node'] = process.argv.slice(2)
if (existsSync(output)) throw Error('Use a fresh output file')
const variants = layouts.split(',')
const hash = sha256(
  ['.gen/avl', '.gen/page', '.gen/page-cold-bulk', '.gen/avl-bulk', '.gen', '.']
    .flatMap((dir) =>
      readdirSync(dir)
        .sort()
        .filter((n) => /\.m?js$/.test(n))
        .map((n) => readFileSync(dir + '/' + n, 'utf8')),
    )
    .join('\n'),
)
const version = execFileSync(runtime, ['-p', 'JSON.stringify(process.versions)'], {
  encoding: 'utf8',
})
const header = {
  hash,
  version: JSON.parse(version),
  cpu: cpus()[0].model,
  release: release(),
  layouts,
  scenarios,
  count,
  runtime,
}
const log = (entry) => appendFileSync(output, JSON.stringify(entry) + '\n')
log(header)
function sample(variant, name, trial) {
  const [kind, pack, width, fan, copy, fast] = variant.split(':')
  const base = kind.startsWith('avl') ? 'avl' : 'page'
  const layout = base + kind.slice(kind.split('-')[0].length)
  const seed = [7, 42, 101][trial % 3]
  const env = {
    ...process.env,
    KIND: kind.replace('-full', ''),
    WIDTH: width,
    FAN: fan,
    PACK: pack,
    COPY: copy || undefined,
    FAST: fast,
  }
  const args = runtime === 'node' ? ['--expose-gc'] : []
  const start = new Date().toISOString()
  const raw = execFileSync(
    runtime,
    args.concat('worker.mjs', layout, name, String(seed), 'standard'),
    { env, encoding: 'utf8' },
  )
  return { variant, trial, start, load: loadavg(), ...JSON.parse(raw) }
}
function block(name, trial) {
  const order = variants.length === 2 && trial % 2 ? variants.toReversed() : variants.slice()
  const rotation = variants.length > 2 ? trial % variants.length : 0
  const sequence = order.slice(rotation).concat(order.slice(0, rotation))
  const refs = new Map()
  const rows = []
  for (const variant of sequence) {
    const s = sample(variant, name, trial)
    const key = variant.includes('-full')
    const proof = [s.hash, s.structure, s.relabels]
    if (refs.has(key)) assert.deepEqual(proof, refs.get(key))
    refs.set(key, proof)
    rows.push(s)
  }
  for (const s of rows) log(s)
  console.log(
    name,
    trial,
    rows.map((s) => s.variant + ' ' + (s.cpuMs?.toFixed(1) ?? 'read')).join(' | '),
  )
}
for (const name of scenarios.split(',')) {
  for (let trial = 0; trial < Number(count); trial++) block(name, trial)
}
