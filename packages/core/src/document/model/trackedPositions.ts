import {
  anchorAt,
  resolveAnchor,
  type PieceTableAnchor,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import { anchorBias } from '../../text/selections'
import { DocumentSessionChangeKind } from './documentSessionChangeKind'
import { createAnchorFollower, type AnchorFollower, type FollowedChange } from './livePositions'
import { projectReconciliationEdits } from './reconciliation'

type FollowedPoint = {
  readonly anchor: PieceTableAnchor
  readonly deleted: boolean
}

/** How tracked positions follow one change. Null means that nothing of that kind moves. */
type TrackedFollower = {
  readonly rangeEnd: AnchorFollower | null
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
  const rangeEnd = createAnchorFollower(before, change)
  if (change.kind !== DocumentSessionChangeKind.reconcile) return { rangeEnd, point: null }

  // The edits applied to the old pieces tell a deleted point from one that survived.
  const projected = projectReconciliationEdits(before, change.edits)
  const point = (anchor: PieceTableAnchor): FollowedPoint => {
    const { offset, liveness } = resolveAnchor(projected, anchor)
    return {
      anchor: anchorAt(change.snapshot, offset, anchorBias(anchor)),
      deleted: liveness === 'deleted',
    }
  }
  return { rangeEnd, point }
}
