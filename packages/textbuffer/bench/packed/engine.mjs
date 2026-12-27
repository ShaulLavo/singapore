import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

function* avlPieces(node) {
  if (!node) return
  yield* avlPieces(node.left)
  yield node.piece
  yield* avlPieces(node.right)
}

function inspect(version, pieces, index, buffers) {
  const hash = createHash('sha256')
  const text = []
  let last = -Infinity
  let count = 0
  let hidden = 0
  for (const piece of pieces(version.root)) {
    assert(piece.order > last, 'Orders collided on this fixture')
    if (piece.buffer !== 0) {
      assert.equal(
        index.lookupReverseIndex(version.reverseIndex, piece.buffer, piece.start),
        piece.order,
      )
    }
    last = piece.order
    count++
    hash.update(
      JSON.stringify([
        piece.buffer,
        piece.start,
        piece.length,
        piece.order,
        piece.lineBreaks,
        piece.firstLineBreak,
        piece.visible,
      ]),
    )
    if (!piece.visible) {
      hidden++
      continue
    }
    const chunk = buffers.getBufferText(version.buffers, piece.buffer)
    text.push(chunk.slice(piece.start, piece.start + piece.length))
  }
  const value = text.join('')
  assert.equal(count, version.pieceCount)
  assert.equal(value.length, version.length)
  assert.equal(value.split('\n').length - 1, version.root?.subtreeLineBreaks ?? 0)
  return { value, digest: hash.digest('hex'), count, hidden }
}

export async function engine(name) {
  const load = (module) => import(`../.cache/bplus/${name}/${module}.js`)
  const snapshot = await load('snapshot')
  const tree = await load('tree')
  const edits = await load('edits')
  const anchors = await load('anchors')
  const buffers = await load('buffers')
  const index = await load('reverseIndex')
  const pieces = name === 'avl' ? avlPieces : tree.pieces

  function create(text) {
    const original = snapshot.createPieceTableSnapshot(text)
    if (name === 'avl') return original
    return snapshot.createSnapshot(
      original.buffers,
      tree.initial(original.root?.piece),
      original.reverseIndex,
    )
  }

  return {
    create,
    inspect: (version) => inspect(version, pieces, index, buffers),
    pieces,
    tree,
    index,
    apply: edits.applyBatchToPieceTable,
    anchor: anchors.anchorAt,
    resolve: anchors.resolveAnchor,
    linear: anchors.resolveAnchorLinear,
    relabels: () => snapshot.relabels,
  }
}
