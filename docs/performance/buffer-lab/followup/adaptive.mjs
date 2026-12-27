import { engine as base } from './.gen/engine.mjs'
export async function engine(name) {
  if (name !== 'avl-adaptive') return base(name)
  const avl = await base('avl')
  const pages = await base('page-shared')
  const isPaged = (s) => !!s.root && 'children' in s.root
  const choose = (s) => (isPaged(s) ? pages : avl)
  const call =
    (key) =>
    (s, ...args) =>
      choose(s)[key](s, ...args)
  function apply(s, edits) {
    if (isPaged(s)) return pages.apply(s, edits)
    if (edits.length < 128 || s.pieceCount !== 1 || s.root.piece.buffer !== 0)
      return avl.apply(s, edits)
    if (!s.root.piece.visible || edits.some((e) => e.from >= e.to)) return avl.apply(s, edits)
    const root = pages.tree.initial(s.root.piece)
    const converted = pages.snapshot.createSnapshot(s.buffers, root, s.reverseIndex, s.charIds)
    return pages.apply(converted, edits)
  }
  return {
    create: avl.create,
    apply,
    anchor: call('anchor'),
    resolve: call('resolve'),
    inspect: call('inspect'),
    relabels: () => avl.relabels() + pages.relabels(),
    positions: {
      offsetToPoint: (s, i) => choose(s).positions.offsetToPoint(s, i),
      pointToOffset: (s, p) => choose(s).positions.pointToOffset(s, p),
    },
    reads: {
      readPieceTableTextRange: (s, a, b) => choose(s).reads.readPieceTableTextRange(s, a, b),
    },
  }
}
