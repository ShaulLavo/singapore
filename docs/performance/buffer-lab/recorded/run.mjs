import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { cpus, release, loadavg } from 'node:os'
import assert from 'node:assert/strict'
import { expected, ref } from './inputs.mjs'
const [
  file,
  exe = 'node',
  rounds = '6',
  traceNames = Object.keys(expected).join(','),
  variants = 'avl,small,wide,repeat,ranked,numeric',
] = process.argv.slice(2)
const sorted = process.env.SORT_REPAIRS === '1'
const names = traceNames.split(',')
const layouts = variants.split(',')
assert(!existsSync(file))
const append = (row) => appendFileSync(file, JSON.stringify(row) + '\n')
function fingerprint() {
  const hash = createHash('sha256')
  const dirs = [
    '.gen',
    '.gen/avl',
    '.gen/avl-ranked',
    '.gen/page',
    '.gen/page-cold-bulk',
    'recorded',
  ]
  if (sorted) dirs.push(...dirs.slice(1, 5).map((d) => d + '-sorted'))
  for (const path of dirs) {
    for (const f of readdirSync(path)
      .filter((n) => n.endsWith('js'))
      .sort())
      hash.update(readFileSync(path + '/' + f))
  }
  return hash.digest('hex')
}
const build = fingerprint()
append({
  cpu: cpus()[0].model,
  os: release(),
  exe,
  version: execFileSync(exe, ['-v'], { encoding: 'utf8' }).trim(),
  ref,
  sorted,
  names,
  layouts,
  rounds: +rounds,
  build,
})
function measure(name, variant, trial) {
  const args = exe === 'node' ? ['--expose-gc'] : []
  const start = new Date().toISOString()
  const raw = execFileSync(exe, args.concat('recorded/worker.mjs', variant, name), {
    encoding: 'utf8',
  })
  return { trial, start, load: loadavg(), ...JSON.parse(raw) }
}
// In each six-run block each variant occupies each position once. Adjacent
// variants follow each other once per block (a balanced Latin square).
function order(trial) {
  const n = layouts.length
  if (n % 2) throw Error('Even layout count required')
  return layouts.map((_, i) => {
    const delta = i % 2 ? (i + 1) / 2 : -i / 2
    return layouts[(n + trial + delta) % n]
  })
}
function checkLabels(row, control) {
  assert.equal(row.digest, control.digest)
  assert.equal(row.relabels, control.relabels)
}
function block(name, trial) {
  const results = order(trial).map((layout) => measure(name, layout, trial))
  for (const row of results) {
    assert.equal(row.identities, results[0].identities)
    assert.equal(row.anchors, results[0].anchors)
    if (sorted || row.variant === 'repeat' || row.variant === 'ranked')
      checkLabels(
        row,
        results.find((r) => r.variant === 'avl'),
      )
    append(row)
  }
  console.log(name, trial, results.map((r) => r.variant + ' ' + r.cpu.toFixed(0)).join('  '))
}
for (let trial = 0; trial < Number(rounds); trial++) for (const name of names) block(name, trial)
assert.equal(build, fingerprint())
