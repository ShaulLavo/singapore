import {
  AnchorBias,
  anchorAt,
  resolveAnchor,
  type PieceBufferId,
  type PieceTableAnchor,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import { bufferBranch } from '@singapore-editor/textbuffer/internals'
import { anchorBias, type AnchorSelection, type SelectionSet } from '../../text/selections'
import type { TextEdit } from '../../tokens'
import { DocumentSessionChangeKind } from './documentSessionChangeKind'

/** The part of a document change that positions follow. */
export type FollowedChange = {
  readonly kind: DocumentSessionChangeKind
  readonly edits: readonly TextEdit[]
  readonly snapshot: PieceTableSnapshot
}

type PreparedBatch = {
  readonly edits: readonly TextEdit[]
  /** How far the edits before each one move the text, then the total. */
  readonly shifts: readonly number[]
}

/**
 * Where an offset in the text before one batch lands in the text after it.
 *
 * It answers as an anchor does in text that was opened whole. Beside a deletion, left bias stays
 * before what the batch inserted there and right bias goes after it. An anchor also skips newer
 * text that was already beside the deletion. The batch doesn't mention that text, so it stays put.
 */
export function createOffsetMapper(
  edits: readonly TextEdit[],
): (offset: number, bias: AnchorBias) => number {
  const batch = prepareBatch(edits)
  return (offset, bias) =>
    bias === AnchorBias.left ? mapLeft(batch, offset) : mapRight(batch, offset)
}

function prepareBatch(edits: readonly TextEdit[]): PreparedBatch {
  const sorted = edits.toSorted((left, right) => left.from - right.from || left.to - right.to)
  const shifts = [0]
  let shift = 0
  for (const edit of sorted) {
    shift += edit.text.length - (edit.to - edit.from)
    shifts.push(shift)
  }
  return { edits: sorted, shifts }
}

/** Left bias holds the unit before the offset. */
function mapLeft({ edits, shifts }: PreparedBatch, offset: number): number {
  const index = firstEditReaching(edits, offset)
  const edit = edits[index]
  if (!edit || edit.from >= offset) return offset + shifts[index]!

  let mapped = edit.from + shifts[index]!
  for (let at = index - 1; edits[at]?.from === edit.from; at -= 1) mapped -= edits[at]!.text.length
  return mapped
}

/** Right bias holds the unit after the offset. */
function mapRight({ edits, shifts }: PreparedBatch, offset: number): number {
  const index = firstEditReaching(edits, offset + 1)
  const edit = edits[index]
  if (!edit || edit.from > offset) return offset + shifts[index]!

  let mapped = edit.from + shifts[index]! + edit.text.length
  for (let at = index + 1; edits[at]?.from === edit.to; at += 1) {
    mapped += edits[at]!.text.length
    // A second deletion starts its own gap.
    if (removesText(edits[at]!)) break
  }
  return mapped
}

function firstEditReaching(edits: readonly TextEdit[], offset: number): number {
  let low = 0
  let high = edits.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (edits[middle]!.to < offset) low = middle + 1
    else high = middle
  }
  return low
}

const removesText = (edit: TextEdit): boolean => edit.to > edit.from

export type AnchorFollower = (anchor: PieceTableAnchor) => PieceTableAnchor

/** The text an anchor's buffer ids belong to. Outside it they can name other text. */
type AnchorSpace = {
  readonly document: object
  readonly branch: object
}

type ReplacedAnchor = {
  readonly anchor: PieceTableAnchor
  readonly space: AnchorSpace
}

// A position beside text that is trimmed again and again would otherwise remember every trim.
const REMEMBERED_LIMIT = 64

// The anchors each stand-in replaced, oldest first, so undo can put a position back beside its text.
const replacedAnchors = new WeakMap<PieceTableAnchor, readonly ReplacedAnchor[]>()

/** Keeps the oldest at the limit, because undoing everything returns there. */
function remember(
  replaced: readonly ReplacedAnchor[],
  latest: ReplacedAnchor,
): readonly ReplacedAnchor[] {
  const kept = replaced.length < REMEMBERED_LIMIT ? replaced : replaced.toSpliced(1, 1)
  return kept.concat(latest)
}

const anchorSpace = ({ buffers }: PieceTableSnapshot): AnchorSpace => ({
  document: buffers.identity,
  branch: bufferBranch(buffers),
})

/**
 * Follows live positions through one text change.
 *
 * An anchor whose unit survives comes back as it was. One whose unit was deleted is mapped through
 * the batch and anchored again. History can bring the unit back, and then its old anchor returns.
 * The result is null when no anchor can move, as with a plain insertion.
 *
 * History can also reach text that gave the same buffer ids to other insertions: a branch left by
 * undo, or the text before a reconcile. There an anchor is mapped even though its ids resolve.
 */
export function createAnchorFollower(
  before: PieceTableSnapshot,
  { kind, edits, snapshot: after }: FollowedChange,
): AnchorFollower | null {
  if (before === after) return null
  const extendsText = kind === DocumentSessionChangeKind.edit
  if (extendsText && !edits.some(removesText)) return null

  const mapOffset = createOffsetMapper(edits)
  const from = anchorSpace(before)
  // An edit only adds ids, so every id from before it still means the same.
  const to = extendsText ? from : anchorSpace(after)

  const survives = (anchor: PieceTableAnchor, space: AnchorSpace): boolean =>
    isSameUnit(anchor, space, to, after.buffers.original) &&
    resolveAnchor(after, onBiasSide(anchor)).liveness === 'live'

  return (anchor) => {
    const replaced = replacedAnchors.get(anchor) ?? []
    const restored = extendsText
      ? undefined
      : replaced.find((earlier) => survives(earlier.anchor, earlier.space))
    if (restored) return restored.anchor
    if (survives(anchor, from)) return anchor

    const bias = anchorBias(anchor)
    const offset = mapOffset(resolveAnchor(before, anchor).offset, bias)
    const next = livePositionAt(after, offset, bias)
    replacedAnchors.set(next, remember(replaced, { anchor, space: from }))
    return next
  }
}

// The unit on the bias side alone decides the offset. An anchor made at an end of the document can
// also be live through the text on its other side, and that says nothing about this unit.
function onBiasSide(anchor: PieceTableAnchor): PieceTableAnchor {
  if (anchor.kind !== 'anchor') return anchor
  const { kind, buffer, offset, bias } = anchor
  return { kind, buffer, offset, bias }
}

// At an end of the document there may be no unit on the anchor's own side. A real anchor would then
// hold the unit on the other side, or a deleted one.
function livePositionAt(
  snapshot: PieceTableSnapshot,
  offset: number,
  bias: AnchorBias,
): PieceTableAnchor {
  if (bias === AnchorBias.left && offset === 0) return { kind: 'min' }
  if (bias === AnchorBias.right && offset === snapshot.length) return { kind: 'max' }
  return anchorAt(snapshot, offset, bias)
}

function isSameUnit(
  anchor: PieceTableAnchor,
  from: AnchorSpace,
  to: AnchorSpace,
  original: PieceBufferId,
): boolean {
  if (anchor.kind !== 'anchor') return true
  if (from.document !== to.document) return false
  return from.branch === to.branch || anchor.buffer === original
}

export function followSelections(
  set: SelectionSet<PieceTableAnchor>,
  follow: AnchorFollower,
): SelectionSet<PieceTableAnchor> {
  let moved = false
  const selections = set.selections.map((selection) => {
    const next = followSelection(selection, follow)
    moved ||= next !== selection
    return next
  })
  if (!moved) return set
  return { selections, lastAddedIndex: set.lastAddedIndex, normalized: false }
}

function followSelection(selection: AnchorSelection, follow: AnchorFollower): AnchorSelection {
  const start = follow(selection.start)
  // Normalization tells a caret from an empty range by its one shared anchor.
  const end = selection.end === selection.start ? start : follow(selection.end)
  if (start === selection.start && end === selection.end) return selection
  return { ...selection, start, end }
}
