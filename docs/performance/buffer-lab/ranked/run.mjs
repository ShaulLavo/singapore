import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { cpus, loadavg, release } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const [output, names, variants, rounds, exe = 'node'] = process.argv.slice(2)
assert(!existsSync(output), 'Use a fresh output file')
const layouts = variants.split(',')
const scenarios = names.split(',')
const log = (row) => appendFileSync(output, JSON.stringify(row) + '\n')
const hash = createHash('sha256')
for (const path of ['ranked', '.gen'].concat(layouts.map((l) => '.gen/' + l + '/'))) {
  for (const file of readdirSync(path)
    .filter((f) => f.endsWith('js'))
    .sort())
    hash.update(readFileSync(path + '/' + file))
}
log({
  cpu: cpus()[0].model,
  os: release(),
  exe,
  version: execFileSync(exe, ['-v'], { encoding: 'utf8' }).trim(),
  scenarios,
  layouts,
  rounds: +rounds,
  build: hash.digest('hex'),
})
function measure(layout, name, trial) {
  const seed = [7, 42, 101, 9821, 17, 2081][trial % 6]
  const args = exe === 'node' ? ['--expose-gc'] : []
  const start = new Date().toISOString()
  const row = execFileSync(exe, args.concat('ranked/worker.mjs', layout, name, String(seed)), {
    encoding: 'utf8',
  })
  return { name, trial, seed, layout, start, load: loadavg(), ...JSON.parse(row) }
}
// Balance the position in the block. Reverse the sweep after a full rotation.
function block(name, trial) {
  const n = layouts.length
  const k = trial % n
  const order = layouts.slice(k).concat(layouts.slice(0, k))
  if (Math.floor(trial / n) % 2) order.reverse()
  const results = order.map((layout) => measure(layout, name, trial))
  for (const r of results) {
    assert.equal(r.fingerprint, results[0].fingerprint)
    assert.equal(r.sum, results[0].sum)
    log(r)
  }
  console.log(name, trial, results.map((r) => r.layout + ' ' + r.cpu.toFixed(1) + 'ms').join(' | '))
}
for (const name of scenarios)
  for (let trial = 0; trial < Number(rounds); trial++) block(name, trial)
