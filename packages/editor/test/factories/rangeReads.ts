/**
 * Every advance a row reads comes back through a Range, so counting those calls counts exactly the
 * work a column costs — which is the thing under test here, not the number that comes out.
 */
export function countRangeReads(run: () => void): number {
  const rects = Range.prototype.getClientRects
  const bounding = Range.prototype.getBoundingClientRect
  let reads = 0
  Range.prototype.getClientRects = function getClientRects(this: Range) {
    reads += 1
    return rects.call(this)
  }
  Range.prototype.getBoundingClientRect = function getBoundingClientRect(this: Range) {
    reads += 1
    return bounding.call(this)
  }
  try {
    run()
  } finally {
    Range.prototype.getClientRects = rects
    Range.prototype.getBoundingClientRect = bounding
  }

  return reads
}
