// Run against a complete capture directory. Keep the trial-level measurements,
// even for excluded pilots, without repeating every walker call in Git.
import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = resolve(process.argv[2])
const { dataset } = await import(pathToFileURL(root + '/statistics.mjs'))
const read = (file) => readFileSync(root + '/' + file)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const write = (name, value) =>
  writeFileSync(name, gzipSync(JSON.stringify(value), { level: 9 }), { flag: 'wx' })
const traffic = JSON.parse(read('samples/traffic.json'))
for (const [name, info] of Object.entries(traffic))
  assert.equal(sha(read('traces/' + name + '-capture.json.gz')), info.hash)
const files = readdirSync(root + '/samples')
  .filter((n) => /\.jsonl(\.gz)?$/.test(n))
  .sort()
const results = {}
for (const name of files) {
  const file = 'samples/' + name
  const { meta, records } = dataset(root + '/' + file)
  const { layouts, variants, count, version, cpu, release } = meta
  const signature = sha(read(file))
  results[name] = { layouts: layouts ?? variants, count, version, cpu, release, signature, records }
}
write('observations.json.gz', results)
write('traffic.json.gz', traffic)
