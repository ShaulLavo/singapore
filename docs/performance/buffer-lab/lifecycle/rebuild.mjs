// After at least one merge the prototype rebuilds pages, with the same
// cooperative boundary every 1024 rows as the input traversal.
function* compactRows(rows, plans, result) {
  let i = 0
  for (const plan of plans) {
    while (i < plan.run.start) yield rows[i++]
    yield* plan.pieces
    i = plan.run.end + 1
    result.runs++
    result.tombstones += i - plan.run.start - plan.pieces.length
  }
  while (i < rows.length) yield rows[i++]
}

function* compactLevel(values, limit, make, epoch) {
  const count = Math.ceil(values.length / limit)
  const blocks = []
  let start = 0
  for (let i = 1; i <= count; i++) {
    const end = Math.floor((values.length * i) / count)
    blocks.push(make(values, start, end, epoch))
    if ((i * limit) % 1024 === 0) yield
    start = end
  }
  return blocks
}
export function* compactPages(rows, plans, epoch, result) {
  const output = []
  for (const piece of compactRows(rows, plans, result)) {
    output.push(piece)
    if (output.length % 1024 === 0) yield
  }
  let blocks = yield* compactLevel(output, width, seal, epoch)
  while (blocks.length > 1) blocks = yield* compactLevel(blocks, fan, makeBranch, epoch)
  return blocks[0]
}
