import { execFileSync } from 'node:child_process'
import { cpus, loadavg, release } from 'node:os'
import { appendFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { ref, expected } from '../recorded/inputs.mjs'

const [output, rounds = '6'] = process.argv.slice(2)
assert(!existsSync(output))
const layouts = ['avl', 'vscode', 'wide', 'repeat', 'transient', 'codemirror']
const names = Object.keys(expected)
const append = (r) => appendFileSync(output, JSON.stringify(r) + '\n')
append({
  names,
  layouts,
  ref,
  cpu: cpus()[0].model,
  os: release(),
  version: process.version,
  rounds: +rounds,
})
function sample(variant, name, trial) {
  const start = new Date().toISOString()
  const raw = execFileSync(
    process.execPath,
    ['--expose-gc', 'controls/worker.mjs', variant, name, String(trial)],
    { encoding: 'utf8' },
  )
  return { trial, start, load: loadavg(), ...JSON.parse(raw) }
}
function block(name, trial) {
  const rows = [0, 1, 5, 2, 4, 3].map((j) => sample(layouts[(trial + j) % 6], name, trial))
  for (const row of rows) {
    assert.equal(row.sum, rows[0].sum)
    append(row)
  }
  console.log(name, trial, rows.map((r) => r.variant + ' ' + r.cpu.toFixed(0)).join(' '))
}
for (let i = 0; i < Number(rounds); i++) for (const name of names) block(name, i)
