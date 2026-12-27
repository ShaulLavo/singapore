import { execFileSync } from 'node:child_process'
import { cpus, loadavg, release } from 'node:os'
import { appendFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'

const [output, rounds = '8', mode] = process.argv.slice(2)
assert(!existsSync(output))
const calibration = [
  '16-0',
  '64-0',
  '128-0',
  '512-0',
  '4096-0',
  '4096-32',
  '4096-128',
  '4096-512',
  '4096-1024',
  '4096-2048',
  '4096-4096',
]
const heldout = [
  '256-0-1',
  '256-10-1',
  '1024-40-1',
  '1024-40-2',
  '8192-0-1',
  '8192-333-1',
  '8192-333-2',
  '8192-1024-1',
  '8192-1024-2',
]
const source = [
  '256-0-3',
  '256-5-3',
  '1024-0-3',
  '1024-21-3',
  '4096-0-3',
  '4096-85-3',
  '8192-0-3',
  '8192-170-3',
]
const names = { holdout: heldout, source: source }[mode] ?? calibration
const layouts = ['avl', 'avl-ranked']
const append = (row) => appendFileSync(output, JSON.stringify(row) + '\n')
append({
  cpu: cpus()[0].model,
  version: process.versions.bun ?? process.version,
  runtime: process.versions.bun ? 'bun' : 'node',
  os: release(),
  rounds: +rounds,
  names,
  layouts,
})
function sample(layout, name, trial) {
  const start = new Date().toISOString()
  const flags = process.versions.bun ? [] : ['--expose-gc']
  const raw = execFileSync(
    process.execPath,
    flags.concat('crossover/worker.mjs', layout, name, String(trial)),
    { encoding: 'utf8' },
  )
  return { trial, start, load: loadavg(), ...JSON.parse(raw) }
}
function block(name, trial) {
  const order = trial % 2 ? layouts.toReversed() : layouts
  const [a, b] = order.map((layout) => sample(layout, name, trial))
  assert.equal(a.fingerprint, b.fingerprint)
  assert.equal(a.basePieces, b.basePieces)
  append(a)
  append(b)
}
for (let i = 0; i < Number(rounds); i++) {
  for (const name of names) block(name, i)
  console.log('finished pair', i)
}
