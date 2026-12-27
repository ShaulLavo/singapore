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

// Give both engines their own copy of the same emitted package. Keep the
// edit driver, snapshots, index, buffers and anchor policy byte-identical.
for (const name of ['avl', 'packed']) {
  const dir = join(benchRoot, '.cache', 'bplus', name)
  rmSync(dir, { recursive: true, force: true })
  cpSync(join(packageRoot, 'dist'), dir, { recursive: true })
  const snapshot = join(dir, 'snapshot.js')
  const source = readFileSync(snapshot, 'utf8')
  const call = 'const normalizedRoot = normalizePieceOrders('
  assert.equal(source.split(call).length, 2)
  writeFileSync(
    snapshot,
    'export let relabels = 0;\n' + source.replace(call, 'relabels++; ' + call),
  )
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
