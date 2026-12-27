import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpus, release, loadavg } from 'node:os'
import { existsSync, appendFileSync } from 'node:fs'
const [output, rounds = '6'] = process.argv.slice(2)
assert(!existsSync(output))
const names = ['dense', 'aged', 'windows', 'rustcode']
const layouts = ['avl', 'avl-ranked', 'avl-slab', 'avl-scan', 'page-ranked', 'page-cold-bulk']
const append = (row) => appendFileSync(output, JSON.stringify(row) + '\n')
append({
  names,
  layouts,
  rounds: +rounds,
  version: process.version,
  os: release(),
  cpu: cpus()[0].model,
})
function run(name, layout, i) {
  const start = new Date().toISOString()
  const body = execFileSync(
    process.execPath,
    ['--expose-gc', 'scans/worker.mjs', layout, name, String(i)],
    { encoding: 'utf8' },
  )
  return { start, load: loadavg(), ...JSON.parse(body) }
}
function block(name, i) {
  const rows = [0, 1, 5, 2, 4, 3].map((j) => run(name, layouts[(i + j) % 6], i))
  for (const row of rows) {
    assert.equal(row.sum, rows[0].sum)
    assert.equal(row.pieces, rows[0].pieces)
    append(row)
  }
  console.log(name, i, rows.map((r) => r.layout + ' ' + r.cpu.toFixed(1)).join(' '))
}
for (let i = 0; i < Number(rounds); i++) for (const name of names) block(name, i)
