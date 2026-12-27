// Index the sorted batch once for all the off-screen matches. Keep the
// existing projector as the reference for overlapping source coordinates.
export function projector(edits, reference) {
  const sorted = edits.toSorted((a, b) => a.from - b.from || a.to - b.to)
  const left = new Float64Array(sorted.length)
  const right = new Float64Array(sorted.length)
  let delta = 0
  for (const [i, edit] of sorted.entries()) {
    if (i > 0 && edit.from < sorted[i - 1].to) return (range) => reference(range, edits)
    left[i] = edit.from + delta
    right[i] = left[i] + edit.text.length
    delta += edit.text.length - (edit.to - edit.from)
  }
  // A right-biased endpoint moved to a replacement's end is on the next
  // edit's start if the two touch. It follows every such edit in turn.
  for (let i = sorted.length - 2; i >= 0; i--)
    if (sorted[i].to === sorted[i + 1].from) right[i] = right[i + 1]
  function offset(at, bias) {
    let low = 0,
      high = sorted.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (sorted[mid].to < at) low = mid + 1
      else high = mid
    }
    if (low === sorted.length) return at + delta
    const first = sorted[low]
    if (at < first.from) return left[low] + at - first.from
    return bias === 'left' ? left[low] : right[low]
  }
  return (range) => {
    const start = offset(range.start, range.startBias)
    const end = Math.max(start, offset(range.end, range.endBias))
    if (start === end && range.start !== range.end) return null
    return { ...range, start, end }
  }
}
