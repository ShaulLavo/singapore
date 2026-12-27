import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// A replacement can crowd both boundary gaps. Isolate the effect of which
// end of the range the two traversal algorithms visit first.
for (const dir of ['avl', 'avl-ranked', 'page', 'page-cold-bulk']) {
  const sorted = '.gen/' + dir + '-sorted'
  cpSync('.gen/' + dir, sorted, { recursive: true })
  const path = sorted + '/relabel.js'
  const source = readFileSync(path, 'utf8')
  const marker = 'for (const order of orders)'
  assert.equal(source.split(marker).length, 2)
  const loop = 'for (const order of Array.from(orders).sort((a,b) => a - b))'
  writeFileSync(path, source.replace(marker, loop))
}
