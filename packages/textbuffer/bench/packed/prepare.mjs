import assert from 'node:assert/strict'
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { benchRoot, packageRoot } from '../support.mjs'

// The local repair algorithm walks AVL children. Keep the experiment's
// original full relabel policy in both isolated builds on newer checkouts.
function installFullRelabel(dir, source) {
  if (!source.includes('const normalizedRoot = repairPieceOrders(')) return
  writeFileSync(
    join(dir, 'relabel.js'),
    `import { normalizePieceOrders } from './tree.js'
import { PIECE_ORDER_STEP } from './orders.js'
export function repairPieceOrders(root, changes, epoch, relabel) {
  return normalizePieceOrders(root, { value: PIECE_ORDER_STEP }, epoch, relabel)
}
`,
  )
}

// Give both engines their own copy of the same emitted package. Keep the
// edit driver, snapshots, index, buffers and anchor policy byte-identical.
for (const name of ['avl', 'packed']) {
  const dir = join(benchRoot, '.cache', 'bplus', name)
  rmSync(dir, { recursive: true, force: true })
  cpSync(join(packageRoot, 'dist'), dir, { recursive: true })
  const snapshot = join(dir, 'snapshot.js')
  const source = readFileSync(snapshot, 'utf8')
  installFullRelabel(dir, source)
  const call = /const normalizedRoot = (?:normalizePieceOrders|repairPieceOrders)\(/g
  assert.equal(source.match(call)?.length, 1)
  const instrumented = source.replace(call, 'relabels++; $&')
  writeFileSync(snapshot, 'export let relabels = 0;\n' + instrumented)
  if (name === 'avl') continue

  const tree = join(dir, 'tree.js')
  const helpers = join(dir, 'avl.js')
  renameSync(tree, helpers)
  appendFileSync(
    helpers,
    '\nexport { coalescedPiece, lineBreaksBefore, orderAfter, placedPieces, slicePiece };\n',
  )
  copyFileSync(new URL('tree.mjs', import.meta.url), tree)
}
