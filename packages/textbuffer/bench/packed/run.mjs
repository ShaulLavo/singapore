import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpus, release } from 'node:os'
import { fileURLToPath } from 'node:url'
import { fileHashes, packageRoot, sha256 } from '../support.mjs'
import { scenarios } from './fixtures.mjs'

const profile = process.argv[2] ?? 'standard'
assert(['smoke', 'standard'].includes(profile))
const seeds = profile === 'smoke' ? [7] : [7, 42, 101, 7, 42, 101]
const worker = fileURLToPath(new URL('worker.mjs', import.meta.url))
const flags = ['--expose-gc']
const fingerprint = () =>
  sha256(JSON.stringify(fileHashes(packageRoot + '/dist', (path) => path.endsWith('.js'))))
const build = fingerprint()
const samples = []

function pair(name, index) {
  const order = index % 2 ? ['packed', 'avl'] : ['avl', 'packed']
  const rows = order.map((layout) => {
    const args = flags.concat(worker, layout, name, String(seeds[index]), profile)
    const row = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }))
    console.error(name, layout, row.seed, row.wallMs.toFixed(1), 'ms', row.relabels, 'relabels')
    return row
  })
  const [first, second] = rows
  assert.equal(first.hash, second.hash)
  assert.equal(first.relabels, second.relabels)
  assert.deepEqual(first.structure, second.structure)
  samples.push(...rows)
}

for (const name of scenarios) {
  for (let index = 0; index < seeds.length; index++) pair(name, index)
}
assert.equal(fingerprint(), build)
console.log(
  JSON.stringify(
    {
      date: new Date(),
      cpu: cpus()[0].model,
      os: [process.platform, process.arch, release()],
      node: process.version,
      v8: process.versions.v8,
      flags,
      profile,
      build,
      samples,
    },
    null,
    2,
  ),
)
