import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const dest = '.gen/avl-scan/'
cpSync('.gen/avl-slab', dest, { recursive: true })
const raw = readFileSync(dest + 'tree.js', 'utf8')
const at = raw.indexOf('export const collectTextInRange =')
const next = raw.indexOf('const leftLen =', at)
assert(at > 0 && next > at)
const hook = 'if (node.slab && scanRows(node,buffers,start,end,acc,baseOffset)) return;'
const extra = readFileSync('scans/rows.mjs', 'utf8')
writeFileSync(dest + 'tree.js', raw.slice(0, next) + hook + '\n' + raw.slice(next) + '\n' + extra)
const compiler = new Bun.Transpiler({ loader: 'ts', target: 'node' })
mkdirSync('.gen/windows', { recursive: true })
writeFileSync(
  '.gen/windows/reader.mjs',
  compiler.transformSync(readFileSync('.input/windows.txt', 'utf8')),
)
