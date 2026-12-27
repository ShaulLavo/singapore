import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

// Keep the production layout planner, anchor-group validation, cooperative
// generator, index updates and publication checks. Adapt only its two AVL
// walks and its replacement of runs to the paged representation.
function splice(source, start, end, replacement) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from)
  assert(from >= 0 && to > from)
  return source.slice(0, from) + replacement + '\n' + source.slice(to)
}
const target = '.gen/page-maintained/'
cpSync('.gen/page-ranked', target, { recursive: true })
const read = (name) => readFileSync(target + name + '.js', 'utf8')
const write = (name, value) => writeFileSync(target + name + '.js', value)
const source = read('compaction')
const ordered = `import { pieces, compactPages } from "./tree.js";
function* piecesInOrder(root) {
  const result = []
  for (const p of pieces(root)) {
    result.push(p)
    if (result.length % 1024 === 0) yield
  }
  return result
}`
const mapped = splice(source, 'function* piecesInOrder(', 'const WORK_PER_STEP', ordered)
const compact = splice(mapped, 'const splitBelow =', 'let compactionEpoch', '')
const update = `const next = yield* compactPages(layout.pieces, plans, epoch, result)`
write(
  'compaction',
  splice(compact, 'let next = root;', 'const reverseIndex = yield* redirectReverseIndex', update),
)
write('tree', read('tree') + '\n' + readFileSync('lifecycle/rebuild.mjs', 'utf8'))

const mark = `import { pieces } from "./tree.js"
function* markLiveRanges(sources,live) {
  const visited = new Set()
  let steps = 0
  for(const { snapshot,buffers } of sources){
    if(snapshot.charIds)throw Error("Character IDs are outside this comparison")
    const stack=snapshot.root ? [snapshot.root] : []
    while(stack.length) {
      const node=stack.pop()
      if(visited.has(node)||!node.subtreeVisibleLength)continue
      visited.add(node)
      if (node.children)stack.push(...node.children)
      else markPage(node,buffers,live)
      steps += node.data ? node.subtreePieces : 1
      if(steps>=256){ steps=0; yield }
    }
    yield
  }
}
function markPage(node,buffers,live) {
  for (const piece of pieces(node)) markPieceRange(buffers,{piece},live)
}`
write(
  'reclamation',
  splice(read('reclamation'), 'function* markLiveRanges(', 'function* markPayloadRange(', mark),
)
