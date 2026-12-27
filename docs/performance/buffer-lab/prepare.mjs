const compiler = new Bun.Transpiler({ loader: 'ts', target: 'node' })
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
const read = (path) => readFileSync(path, 'utf8')
const input = (name) => read('.input/' + name)
const prior = (name) => input('prior-' + name + '.mjs')
function section(text, start, end) {
  const i = text.indexOf(start)
  const j = text.indexOf(end, i)
  if (i < 0 || j < 0) throw Error(start)
  return text.slice(i, j)
}
function replace(text, start, end, body) {
  return text.replace(section(text, start, end), body + '\n')
}
const common = {}
for (const file of readdirSync('.input').filter((s) => s.endsWith('.ts'))) {
  const source = input(file).replaceAll(/from '(\.\/\w+)'/g, "from '$1.js'")
  common[file.replace('.ts', '.js')] = compiler.transformSync(source)
}
common['snapshot.js'] =
  'export let relabels = 0;\n' +
  common['snapshot.js'].replace(
    'const normalizedRoot = repairPieceOrders(',
    'relabels++; const normalizedRoot = repairPieceOrders(',
  )
if (!common['snapshot.js'].includes('relabels++')) throw Error('Counter missing')
const full = `import { normalizePieceOrders } from './tree.js'
import { PIECE_ORDER_STEP } from './orders.js'
export function repairPieceOrders(root,changes,epoch,relabel) {
  return normalizePieceOrders(root,{value:PIECE_ORDER_STEP},epoch,relabel)
}`
function paged(files) {
  files['avl.js'] =
    files['tree.js'] +
    '\nexport { coalescedPiece, lineBreaksBefore, orderAfter, placedPieces, slicePiece }\n'
  files['tree.js'] =
    read('pages.mjs') + '\n' + section(prior('tree'), 'function cut(', 'function rewriteLeaf(')
  files['relabel.js'] = replace(
    files['relabel.js'],
    'const rank =',
    'const repairGap =',
    "import { rank, orderAt, rewrite } from './tree.js'",
  )
  files['positions.js'] = read('positions.mjs')
  files['reads.js'] = replace(
    files['reads.js'],
    'export const codeUnitAt =',
    'export const materializePieceTableFullText',
    "export { codeUnitAt, splitsSurrogatePair } from './tree.js'",
  )
}
for (const name of ['avl', 'page', 'avl-full', 'page-full']) {
  const dir = '.gen/' + name + '/'
  mkdirSync(dir, { recursive: true })
  const files = { ...common }
  if (name.startsWith('page')) paged(files)
  if (name.endsWith('-full')) files['relabel.js'] = full
  for (const [file, body] of Object.entries(files)) writeFileSync(dir + file, body)
}
writeFileSync(
  '.gen/engine.mjs',
  prior('engine')
    .replace('../.cache/bplus/', './')
    .replaceAll("name === 'avl'", "name.startsWith('avl')")
    .replace(
      'const pieces = name',
      "const reads = await load('reads'); const positions = await load('positions'); const pieces = name",
    )
    .replace('    create,', '    create, positions, reads, snapshot,'),
)
writeFileSync(
  '.gen/prior.mjs',
  prior('fixtures')
    .replace('../fixtures.mjs', '../.input/fixtures.mjs')
    .replace('../support.mjs', '../.input/support.mjs'),
)
// Keep the normal AVL control free of the optional batch dispatch.
for (const name of ['avl', 'page', 'page-cold']) {
  const dir = '.gen/' + name + '-bulk/'
  mkdirSync(dir, { recursive: true })
  const files = { ...common }
  if (name.startsWith('page')) paged(files)
  const body = section(prior('tree'), 'function cut(', 'function rewriteLeaf(')
  if (name === 'avl') files['tree.js'] += '\n' + body + read('bulk-avl.mjs')
  if (name.startsWith('page'))
    files['tree.js'] +=
      '\nexport const bulkRoot=(values,e)=>rootOf(distribute(values,width,makeLeaf,e),e)\n'
  files['tree.js'] += '\nexport {hide as splitOriginal}\n'
  if (name === 'page-cold')
    files['tree.js'] = replace(
      files['tree.js'],
      'const objects =',
      'export const pieceAt',
      read('cold.mjs'),
    ).replace('distribute(values,width,makeLeaf,e)', 'distribute(values,width,seal,e)')
  let bulk = read('bulk.mjs')
  if (name.startsWith('page'))
    bulk = bulk
      .replace('bulkRoot, splitOriginal', 'bulkRoot, splitOriginal, pieceAt')
      .replace('head.piece ?? head.dataPiece', 'pieceAt(head.data,0)')
  files['edits.js'] =
    bulk +
    '\n' +
    files['edits.js'].replace(
      'for (const edit of ordered)',
      'if (tryBulk(state,ordered,epoch)) return finishEdit(snapshot,state); for (const edit of ordered)',
    )
  for (const [file, body] of Object.entries(files)) writeFileSync(dir + file, body)
}
