import {
  AnchorBias,
  anchorAt,
  resolveAnchor,
  type PieceTableAnchor,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import {
  anchoredUnit,
  bufferBranch,
  diffPieceTableUnits,
  sharedBufferLimits,
  type BufferBranch,
  type UnitReplacement,
} from '@singapore-editor/textbuffer/internals'
import { anchorBias, type AnchorSelection, type SelectionSet } from '../../text/selections'
import type { TextEdit } from '../../tokens'
import { DocumentSessionChangeKind } from './documentSessionChangeKind'

/** The part of a document change that positions follow. */
export type FollowedChange = {
  readonly kind: DocumentSessionChangeKind
  readonly edits: readonly TextEdit[]
  readonly snapshot: PieceTableSnapshot
}

/**
 * `inward` is the bias that points into the offset's own range. With that bias the offset holds a
 * unit of the range, as at the end of a coloured word. A caret or a selection never does.
 */
type OffsetMapper = (offset: number, bias: AnchorBias, inward?: AnchorBias) => number

type PreparedBatch = {
  readonly edits: readonly UnitReplacement[]
  /** How far the edits before each one move the text, then the total. */
  readonly shifts: readonly number[]
}

/**
 * Where an offset in the text before one batch lands in the text after it.
 *
 * An offset inside replaced text goes before the new text with left bias and after it with right
 * bias. At the edge of replaced text it stays at that edge, but a range that loses the unit it is
 * held by shrinks past the new text.
 */
export function createOffsetMapper(edits: readonly UnitReplacement[]): OffsetMapper {
  const batch = prepareBatch(edits)
  return (offset, bias, inward) => mapOffset(batch, offset, bias, inward)
}

const mapOffset = (
  batch: PreparedBatch,
  offset: number,
  bias: AnchorBias,
  inward?: AnchorBias,
): number =>
  bias === AnchorBias.left ? mapLeft(batch, offset, inward) : mapRight(batch, offset, inward)

export const unitReplacements = (edits: readonly TextEdit[]): readonly UnitReplacement[] =>
  edits.map(({ from, to, text }) => ({ from, to, length: text.length }))

function prepareBatch(edits: readonly UnitReplacement[]): PreparedBatch {
  const sorted = edits.toSorted((left, right) => left.from - right.from || left.to - right.to)
  const shifts = [0]
  let shift = 0
  for (const edit of sorted) {
    shift += edit.length - (edit.to - edit.from)
    shifts.push(shift)
  }
  return { edits: sorted, shifts }
}

/** Left bias holds the unit before the offset. */
function mapLeft({ edits, shifts }: PreparedBatch, offset: number, inward?: AnchorBias): number {
  const index = firstEditReaching(edits, offset)
  const edit = edits[index]
  if (!edit || edit.from >= offset) return offset + shifts[index]!

  let mapped = edit.from + shifts[index]!
  if (edit.to === offset && inward !== AnchorBias.left) return mapped + edit.length
  for (let at = index - 1; edits[at]?.from === edit.from; at -= 1) mapped -= edits[at]!.length
  return mapped
}

/** Right bias holds the unit after the offset. */
function mapRight({ edits, shifts }: PreparedBatch, offset: number, inward?: AnchorBias): number {
  const index = firstEditReaching(edits, offset + 1)
  const edit = edits[index]
  if (!edit || edit.from > offset) return offset + shifts[index]!

  let mapped = edit.from + shifts[index]!
  if (edit.from === offset && inward !== AnchorBias.right) return mapped
  mapped += edit.length
  for (let at = index + 1; edits[at]?.from === edit.to; at += 1) {
    const replacesNext = removesText(edits[at]!)
    // An offset between the two stays there, and one before it can't pass it.
    if (replacesNext && inward !== AnchorBias.right) break
    mapped += edits[at]!.length
    // A second deletion starts its own gap.
    if (replacesNext) break
  }
  return mapped
}

/**
 * For one edit between two documents. It can span text that never changed, so an offset in it keeps
 * its distance from the start of the edit, as far as the new text goes.
 */
function keepDistance({ edits, shifts }: PreparedBatch, offset: number): number {
  const index = firstEditReaching(edits, offset)
  const edit = edits[index]
  if (!edit || edit.from > offset) return offset + shifts[index]!
  return edit.from + shifts[index]! + Math.min(offset - edit.from, edit.length)
}

/** Whether an offset can move there without passing text that stays. */
function isInGap({ edits, shifts }: PreparedBatch, offset: number, moved: number): boolean {
  const index = firstEditReaching(edits, offset)
  const edit = edits[index]
  if (!edit || edit.from > offset) return moved === offset + shifts[index]!
  const from = edit.from + shifts[index]!
  return moved >= from && moved <= from + edit.length
}

function firstEditReaching(edits: readonly UnitReplacement[], offset: number): number {
  let low = 0
  let high = edits.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (edits[middle]!.to < offset) low = middle + 1
    else high = middle
  }
  return low
}

export const removesText = ({ from, to }: Pick<TextEdit, 'from' | 'to'>): boolean => to > from

export type AnchorFollower = (anchor: PieceTableAnchor, inward?: AnchorBias) => PieceTableAnchor

/** The text an anchor's buffer ids belong to. Outside it they can name other text. */
type AnchorSpace = {
  readonly document: object
  readonly branch: BufferBranch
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
 * the change and anchored again. History can bring the unit back beside it, and then its old anchor
 * returns.
 * The result is null when no anchor can move, as with a plain insertion.
 *
 * History can also reach text that gave the same buffer ids to other insertions: a branch left by
 * undo, or the text before a reconcile. There an anchor is mapped even though its ids resolve.
 */
export function createAnchorFollower(
  before: PieceTableSnapshot,
  change: FollowedChange,
): AnchorFollower | null {
  const { kind, edits, snapshot: after } = change
  if (before === after) return null
  const extendsText = kind === DocumentSessionChangeKind.edit
  if (extendsText && !edits.some(removesText)) return null

  // Most changes leave every live position on its unit, and then nothing is compared.
  let prepared: PreparedBatch | undefined
  const batch = () => (prepared ??= prepareBatch(followedReplacements(before, change)))
  const map = comparesUnits(before, change) ? mapOffset : keepDistance
  const from = anchorSpace(before)
  const isSameUnit = createUnitCheck(after)

  const survives = (anchor: PieceTableAnchor, space: AnchorSpace): boolean =>
    // An edit only adds ids, so every id from before it still means the same.
    (extendsText || isSameUnit(anchor, space)) &&
    resolveAnchor(after, onBiasSide(anchor)).liveness === 'live'

  // Text beside the position can have come back first. Then its old unit is no longer beside it.
  const returnsBeside = (offset: number, earlier: ReplacedAnchor): boolean =>
    survives(earlier.anchor, earlier.space) &&
    isInGap(batch(), offset, resolveAnchor(after, earlier.anchor).offset)

  const restored = (anchor: PieceTableAnchor, replaced: readonly ReplacedAnchor[]) => {
    if (extendsText || replaced.length === 0) return undefined
    const { offset } = resolveAnchor(before, anchor)
    return replaced.find((earlier) => returnsBeside(offset, earlier))?.anchor
  }

  return (anchor, inward) => {
    const replaced = replacedAnchors.get(anchor) ?? []
    const earlier = restored(anchor, replaced)
    if (earlier) return earlier
    if (survives(anchor, from)) return anchor

    const bias = anchorBias(anchor)
    const offset = map(batch(), resolveAnchor(before, anchor).offset, bias, inward)
    const next = livePositionAt(after, offset, bias)
    replacedAnchors.set(next, remember(replaced, { anchor, space: from }))
    return next
  }
}

/**
 * A history move can publish one edit for several changes, and that edit spans text that never
 * changed. Positions follow the separate changes, which the two states still tell apart.
 *
 * Changes that touch are one run to that comparison. Edits that fill a run know the borders in it.
 */
function followedReplacements(
  before: PieceTableSnapshot,
  { kind, edits, snapshot }: FollowedChange,
): readonly UnitReplacement[] {
  const published = unitReplacements(edits)
  const runs = movesHistory(kind) ? diffPieceTableUnits(before, snapshot) : null
  if (!runs) return published
  let next = 0
  return runs.flatMap((run) => {
    const first = next
    while (next < published.length && published[next]!.from <= run.to) next += 1
    const parts = published.slice(first, next)
    return fillRun(parts, run) ? parts : [run]
  })
}

function fillRun(parts: readonly UnitReplacement[], run: UnitReplacement): boolean {
  if (parts[0]?.from !== run.from || parts.at(-1)!.to !== run.to) return false
  let removed = 0
  let inserted = 0
  for (const { from, to, length } of parts) {
    removed += to - from
    inserted += length
  }
  return removed === run.to - run.from && inserted === run.length
}

/** Only history reaches another document without the exact edits. A reconcile is given them. */
const comparesUnits = (before: PieceTableSnapshot, { kind, snapshot }: FollowedChange): boolean =>
  !movesHistory(kind) || before.buffers.identity === snapshot.buffers.identity

const movesHistory = (kind: DocumentSessionChangeKind): boolean =>
  kind === DocumentSessionChangeKind.undo ||
  kind === DocumentSessionChangeKind.redo ||
  kind === DocumentSessionChangeKind.checkout

// The unit on the bias side alone decides the offset. An anchor made at an end of the document can
// also be live through the text on its other side, and that says nothing about this unit.
function onBiasSide(anchor: PieceTableAnchor): PieceTableAnchor {
  if (anchor.kind !== 'anchor' || anchor.held === undefined) return anchor
  return { ...anchor, held: undefined }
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

/** Whether the unit an anchor holds has the same buffer id and offset in this text. */
function createUnitCheck({
  buffers,
}: PieceTableSnapshot): (anchor: PieceTableAnchor, space: AnchorSpace) => boolean {
  const limits = new Map<BufferBranch, ReturnType<typeof sharedBufferLimits>>()
  const limitsOf = (branch: BufferBranch) => {
    const known = limits.get(branch) ?? sharedBufferLimits(branch, buffers)
    limits.set(branch, known)
    return known
  }
  return (anchor, { document, branch }) => {
    if (anchor.kind !== 'anchor') return true
    if (document !== buffers.identity) return false
    return anchoredUnit(anchor.offset, anchor.bias) < limitsOf(branch)(anchor.buffer)
  }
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
