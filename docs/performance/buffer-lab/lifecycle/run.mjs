import { strict as assert } from 'node:assert'
import { appendFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { cpus, loadavg, release } from 'node:os'
const [output, rounds = '6', scenarios = 'rustcode,sveltecomponent,scattered'] =
  process.argv.slice(2)
assert(!existsSync(output))
const names = scenarios.split(',')
const append = (row) => appendFileSync(output, JSON.stringify(row) + '\n')
function measure(variant, name, trial) {
  const start = new Date().toISOString()
  const raw = execFileSync(
    process.execPath,
    ['--expose-gc', 'lifecycle/replay.mjs', variant, name],
    { encoding: 'utf8' },
  )
  return { trial, start, load: loadavg(), ...JSON.parse(raw) }
}
const layouts = ['avl', 'small', 'ranked', 'wide', 'repeat', 'slab']
append({
  layouts,
  names,
  rounds: +rounds,
  cpu: cpus()[0].model,
  os: release(),
  node: process.version,
})
function block(name, trial) {
  const order = [0, 1, 5, 2, 4, 3].map((i) => layouts[(i + trial) % 6])
  const rows = order.map((key) => measure(key, name, trial))
  for (const row of rows) {
    assert.deepEqual(row.first, rows[0].first)
    assert.deepEqual(row.last, rows[0].last)
    append(row)
  }
  console.log(name, trial, rows.map((r) => r.variant + ' ' + r.cpu.toFixed(1)).join('  '))
}
for (let i = 0; i < Number(rounds); i++) for (const name of names) block(name, i)
