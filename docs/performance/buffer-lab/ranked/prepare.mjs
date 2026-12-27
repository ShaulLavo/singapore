import { cpSync, writeFileSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const avl = `export function* rows(node) {
  if (!node) return
  yield* rows(node.left)
  yield node.piece
  yield* rows(node.right)
}`
const pages = "export {pieces as rows} from './tree.js'"
const build = "export {bulkRoot as build} from './tree.js'"
const variants = [
  ['avl-ranked', 'avl-bulk', avl, build],
  ['avl-slab', 'avl-bulk', avl, read('ranked/slab.mjs')],
  ['page-ranked', 'page-cold-bulk', pages, build],
]
function read(path) {
  return readFileSync(path, 'utf8')
}
const marker = 'const ordered = applied.length === 1'
for (const [name, input, walk, builder] of variants) {
  const dir = '.gen/' + name + '/'
  cpSync('.gen/' + input, dir, { recursive: true })
  writeFileSync(dir + 'layout.js', walk + '\n' + builder)
  cpSync('ranked/batch.mjs', dir + 'batch.js')
  const source = read('.gen/avl/edits.js')
  assert.equal(source.split(marker).length, 2)
  const dispatch = 'if (eligible(snapshot, applied)) return buildBatch(snapshot, applied, epoch)'
  const header = "import { eligible, buildBatch } from './batch.js'"
  writeFileSync(
    dir + 'edits.js',
    header + '\n' + source.replace(marker, dispatch + '\n  ' + marker),
  )
}
