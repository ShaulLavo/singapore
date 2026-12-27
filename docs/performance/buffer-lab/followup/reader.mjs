import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
cpSync('.gen/avl', '.gen/avl-shared', { recursive: true })
const path = '.gen/avl-shared/tree.js'
const source = readFileSync(path, 'utf8')
const from = source.indexOf('export const collectTextInRange =')
const to = source.indexOf('export const forEachTextInRange =')
assert(from >= 0 && to > from)
const collect = `export const collectTextInRange = (node, buffers, start, end, acc, baseOffset = 0) => {
  forEachTextInRange(node, buffers, start, end, (text, a, b) => acc.push(text.slice(a,b)), baseOffset)
}
`
writeFileSync(path, source.slice(0, from) + collect + source.slice(to))
