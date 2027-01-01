import {
  AnchorBias,
  anchorAt,
  resolveAnchor,
  type PieceTableAnchor,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import { anchorBias } from '../../text/selections'
import { DocumentSessionChangeKind } from './documentSessionChangeKind'
import {
  createAnchorFollower,
  removesText,
  type AnchorFollower,
  type FollowedChange,
} from './livePositions'
import { projectReconciliationEdits } from './reconciliation'

type TrackedRange = { start: PieceTableAnchor; end: PieceTableAnchor }

/** The ranges one caller tracks together. */
type TrackedRangeSet = {
  readonly ranges: readonly TrackedRange[]
  /** Neither the starts nor the ends ever step back, so the ranges at an offset can be bisected. */
  ordered: boolean
}

type FollowedPoint = {
  readonly anchor: PieceTableAnchor
  readonly deleted: boolean
}

/** How tracked positions follow one change. Null means that nothing of that kind moves. */
type TrackedFollower = {
  readonly moveRanges: ((set: TrackedRangeSet) => void) | null
  readonly point: ((anchor: PieceTableAnchor) => FollowedPoint) | null
}

/**
 * A range stays on its text, so its ends move off a deletion. A point stays on deleted text, because
 * its deletion is the answer. It only moves when a reconcile replaces the pieces it was anchored to.
 */
export function createTrackedFollower(
  before: PieceTableSnapshot,
  change: FollowedChange,
): TrackedFollower {
  const follow = createAnchorFollower(before, change)
  const moveRanges = follow && createRangeMover(before, change, follow)
  if (change.kind !== DocumentSessionChangeKind.reconcile) return { moveRanges, point: null }

  // The edits applied to the old pieces tell a deleted point from one that survived.
  const projected = projectReconciliationEdits(before, change.edits)
  const point = (anchor: PieceTableAnchor): FollowedPoint => {
    const { offset, liveness } = resolveAnchor(projected, anchor)
    return {
      anchor: anchorAt(change.snapshot, offset, anchorBias(anchor)),
      deleted: liveness === 'deleted',
    }
  }
  return { moveRanges, point }
}

// A search for one deletion looks at about this many ranges, so many deletions visit them all.
const RANGES_PER_SEARCH = 16

/** Every edit pays for this, so an edit only looks at the ranges its deletions touch. */
function createRangeMover(
  before: PieceTableSnapshot,
  { kind, edits, snapshot: after }: FollowedChange,
  follow: AnchorFollower,
): (set: TrackedRangeSet) => void {
  if (kind !== DocumentSessionChangeKind.edit)
    return (set) => {
      // History can put one range back into restored text and leave its neighbour outside.
      if (moveAll(set.ranges, follow)) set.ordered = isOrdered(after, set.ranges)
    }

  const removals = edits.filter(removesText)
  removals.sort((left, right) => left.from - right.from)
  return ({ ranges, ordered }) => {
    if (!ordered || removals.length * RANGES_PER_SEARCH > ranges.length) {
      moveAll(ranges, follow)
      return
    }
    let index = 0
    for (const { from, to } of removals) {
      index = firstRangeReaching(before, ranges, from, index)
      // One move takes a range through the whole batch, so no later removal looks at it again.
      while (index < ranges.length && firstEnd(before, ranges[index]!) <= to) {
        moveRange(ranges[index]!, follow)
        index += 1
      }
    }
  }
}

function moveAll(ranges: readonly TrackedRange[], follow: AnchorFollower): boolean {
  let moved = false
  for (const range of ranges) moved = moveRange(range, follow) || moved
  return moved
}

function moveRange(range: TrackedRange, follow: AnchorFollower): boolean {
  const { start, end } = range
  range.start = follow(start, AnchorBias.right)
  range.end = follow(end, AnchorBias.left)
  return range.start !== start || range.end !== end
}

// The start of a coloured word is behind its end once the whole word was replaced.
const firstEnd = (snapshot: PieceTableSnapshot, { start, end }: TrackedRange): number =>
  Math.min(resolveAnchor(snapshot, start).offset, resolveAnchor(snapshot, end).offset)

const lastEnd = (snapshot: PieceTableSnapshot, { start, end }: TrackedRange): number =>
  Math.max(resolveAnchor(snapshot, start).offset, resolveAnchor(snapshot, end).offset)

function firstRangeReaching(
  snapshot: PieceTableSnapshot,
  ranges: readonly TrackedRange[],
  offset: number,
  from: number,
): number {
  let low = from
  let high = ranges.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (lastEnd(snapshot, ranges[middle]!) < offset) low = middle + 1
    else high = middle
  }
  return low
}

function isOrdered(snapshot: PieceTableSnapshot, ranges: readonly TrackedRange[]): boolean {
  let previousStart = 0
  let previousEnd = 0
  return ranges.every((range) => {
    const start = resolveAnchor(snapshot, range.start).offset
    const end = resolveAnchor(snapshot, range.end).offset
    const follows = start >= previousStart && end >= previousEnd
    previousStart = start
    previousEnd = end
    return follows
  })
}
