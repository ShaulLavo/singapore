/**
 * One stretch where two aligned sequences do not correspond: `originalStart` to `originalEnd` of the
 * original became `modifiedStart` to `modifiedEnd` of the modified sequence.
 */
export type AlignedRegion = {
  originalStart: number
  originalEnd: number
  modifiedStart: number
  modifiedEnd: number
}

/**
 * Aligns two element sequences and returns the regions that do not correspond, in order, or null
 * when they lie further apart than `maxSteps` allows.
 *
 * The alignment is the shortest path that drops original elements and takes modified ones, matching
 * equal ones for free; each step's furthest reach per diagonal is recorded so the path can be walked
 * back once the end is reached.
 */
export function alignSequences(
  original: Int32Array,
  modified: Int32Array,
  maxSteps: number,
): AlignedRegion[] | null {
  const originalCount = original.length
  const modifiedCount = modified.length
  const stepLimit = Math.min(originalCount + modifiedCount, maxSteps)
  // A diagonal is reachable only after as many steps as it is far from the origin, so the band of
  // live endpoints never widens past the step limit.
  const band = stepLimit + 1
  const endpoints = new Int32Array(2 * band + 1)
  const trace: Int32Array[] = []

  for (let step = 0; step <= stepLimit; step += 1) {
    trace.push(endpoints.slice(band - step, band + step + 1))

    for (let diagonal = -step; diagonal <= step; diagonal += 2) {
      const afterInsert = endpoints[band + diagonal + 1] ?? 0
      const afterDelete = endpoints[band + diagonal - 1] ?? 0
      const inserts = diagonal === -step || (diagonal !== step && afterDelete < afterInsert)
      let x = inserts ? afterInsert : afterDelete + 1
      let y = x - diagonal
      while (x < originalCount && y < modifiedCount && original[x] === modified[y]) {
        x += 1
        y += 1
      }
      endpoints[band + diagonal] = x

      if (x >= originalCount && y >= modifiedCount) {
        return regionsFromTrace(trace, originalCount, modifiedCount)
      }
    }
  }

  return null
}

/**
 * Walks the recorded alignment back from the end, collecting every step that was not a match.
 *
 * Consecutive non-matching steps belong to one region: they are separated only once a run of equal
 * elements has been walked back over, which moves both cursors away from the region being built.
 */
function regionsFromTrace(
  trace: readonly Int32Array[],
  originalCount: number,
  modifiedCount: number,
): AlignedRegion[] {
  const regions: AlignedRegion[] = []
  let open: AlignedRegion | null = null
  let x = originalCount
  let y = modifiedCount

  for (let step = trace.length - 1; step > 0; step -= 1) {
    const endpoints = trace[step]
    if (!endpoints) break

    const diagonal = x - y
    const afterInsert = endpoints[diagonal + 1 + step] ?? 0
    const afterDelete = endpoints[diagonal - 1 + step] ?? 0
    const inserts = diagonal === -step || (diagonal !== step && afterDelete < afterInsert)
    const previousDiagonal = inserts ? diagonal + 1 : diagonal - 1
    const previousX = inserts ? afterInsert : afterDelete
    const previousY = previousX - previousDiagonal

    while (x > previousX && y > previousY) {
      x -= 1
      y -= 1
    }

    if (open && open.originalStart === x && open.modifiedStart === y) {
      open.originalStart = previousX
      open.modifiedStart = previousY
    } else {
      open = {
        originalStart: previousX,
        originalEnd: x,
        modifiedStart: previousY,
        modifiedEnd: y,
      }
      regions.push(open)
    }

    x = previousX
    y = previousY
  }

  regions.reverse()
  return regions
}
