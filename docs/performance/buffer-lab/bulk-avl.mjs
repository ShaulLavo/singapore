export function bulkRoot(values, epoch, from = 0, to = values.length) {
  if (to <= from) return null
  const mid = Math.floor((from + to) / 2)
  const left = bulkRoot(values, epoch, from, mid)
  const right = bulkRoot(values, epoch, mid + 1, to)
  return createNode(values[mid], left, right, epoch)
}
