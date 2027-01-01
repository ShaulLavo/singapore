import { bufferBranch, sharedBufferLimits } from './buffers'
import { getPieceVisibleLength, getSubtreeVisibleLength } from './node'
import type { PieceBufferId, PieceTableTreeSnapshot, PieceTreeNode } from './pieceTableTypes'

/** Units `from` to `to` of the earlier text became `length` units that it didn't have. */
export type UnitReplacement = {
  readonly from: number
  readonly to: number
  readonly length: number
}

type Run = {
  readonly buffer: PieceBufferId
  readonly start: number
  readonly length: number
  /** Where the run is in the document. */
  readonly at: number
}

type KeptRun = { readonly from: number; readonly to: number; readonly length: number }

/** A whole subtree, or only the piece of its top node. */
type Segment = { readonly node: PieceTreeNode; readonly whole: boolean }

/**
 * The separate replacements between two states of one document, whatever steps lie between them.
 *
 * It compares where each unit was inserted and not what it says, so it never pairs a letter with an
 * equal one elsewhere, and text that both states have is in no replacement. The result is null for
 * states of different documents, whose units can't be compared.
 */
export function diffPieceTableUnits(
  previous: PieceTableTreeSnapshot,
  next: PieceTableTreeSnapshot,
): readonly UnitReplacement[] | null {
  if (previous.buffers.identity !== next.buffers.identity) return null
  if (previous.root === next.root) return []

  const head = sharedLength(previous.root, next.root, false)
  const tail = sharedLength(previous.root, next.root, true)
  const from = visibleRuns(previous.root, head, previous.length - tail)
  const to = visibleRuns(next.root, head, next.length - tail)
  const limitOf = sharedBufferLimits(bufferBranch(previous.buffers), next.buffers)

  const replacements: UnitReplacement[] = []
  let removedFrom = head
  let insertedFrom = head
  const close = (removedTo: number, insertedTo: number) => {
    if (removedTo === removedFrom && insertedTo === insertedFrom) return
    replacements.push({ from: removedFrom, to: removedTo, length: insertedTo - insertedFrom })
  }
  for (const kept of keptRuns(from, to, limitOf)) {
    close(kept.from, kept.to)
    removedFrom = kept.from + kept.length
    insertedFrom = kept.to + kept.length
  }
  close(previous.length - tail, next.length - tail)
  return replacements
}

/** The visible length of the pieces that both trees share at their start, or at their end. */
function sharedLength(
  previous: PieceTreeNode | null,
  next: PieceTreeNode | null,
  fromEnd: boolean,
): number {
  const left: Segment[] = []
  const right: Segment[] = []
  pushTree(left, previous)
  pushTree(right, next)
  let length = 0
  while (left.length > 0 && right.length > 0) {
    const a = left.at(-1)!
    const b = right.at(-1)!
    if (isSameSegment(a, b)) {
      length += a.whole ? a.node.subtreeVisibleLength : a.node.piece.length
      left.pop()
      right.pop()
      continue
    }
    if (!a.whole && !b.whole) return length
    const opened = a.whole && (!b.whole || a.node.height >= b.node.height) ? left : right
    openTop(opened, fromEnd)
  }
  return length
}

// An edit copies the nodes above it, and a copy keeps its piece.
const isSameSegment = (a: Segment, b: Segment): boolean =>
  a.whole === b.whole && (a.node === b.node || (!a.whole && a.node.piece === b.node.piece))

function pushTree(stack: Segment[], node: PieceTreeNode | null): void {
  if (node && getSubtreeVisibleLength(node) > 0) stack.push({ node, whole: true })
}

function openTop(stack: Segment[], fromEnd: boolean): void {
  const { node } = stack.pop()!
  pushTree(stack, fromEnd ? node.left : node.right)
  if (getPieceVisibleLength(node.piece) > 0) stack.push({ node, whole: false })
  pushTree(stack, fromEnd ? node.right : node.left)
}

function visibleRuns(root: PieceTreeNode | null, from: number, to: number): readonly Run[] {
  const runs: Run[] = []
  const visit = (node: PieceTreeNode | null, at: number): void => {
    if (!node || at >= to || at + getSubtreeVisibleLength(node) <= from) return
    visit(node.left, at)
    const pieceAt = at + getSubtreeVisibleLength(node.left)
    const length = getPieceVisibleLength(node.piece)
    if (length > 0 && pieceAt < to && pieceAt + length > from)
      runs.push({ buffer: node.piece.buffer, start: node.piece.start, length, at: pieceAt })
    visit(node.right, pieceAt + length)
  }
  visit(root, 0)
  return runs
}

/** Units never change places, so the runs of one buffer come in the same order in both states. */
function* keptRuns(
  previous: readonly Run[],
  next: readonly Run[],
  limitOf: (buffer: PieceBufferId) => number,
): Generator<KeptRun> {
  const byBuffer = runsByBuffer(next)
  const positions = new Map<PieceBufferId, number>()
  for (const run of previous) {
    const candidates = byBuffer.get(run.buffer)
    if (!candidates) continue
    const end = Math.min(run.start + run.length, limitOf(run.buffer))
    let index = positions.get(run.buffer) ?? 0
    while (candidates[index] && candidates[index]!.start < end) {
      const kept = overlap(run, candidates[index]!, end)
      if (kept) yield kept
      // The next run of this buffer can continue in the same candidate.
      if (candidates[index]!.start + candidates[index]!.length > end) break
      index++
    }
    positions.set(run.buffer, index)
  }
}

function runsByBuffer(runs: readonly Run[]): ReadonlyMap<PieceBufferId, readonly Run[]> {
  const byBuffer = new Map<PieceBufferId, Run[]>()
  for (const run of runs) {
    const known = byBuffer.get(run.buffer)
    if (known) known.push(run)
    else byBuffer.set(run.buffer, [run])
  }
  return byBuffer
}

function overlap(previous: Run, next: Run, end: number): KeptRun | null {
  const start = Math.max(previous.start, next.start)
  const length = Math.min(end, next.start + next.length) - start
  if (length <= 0) return null
  return {
    from: previous.at + start - previous.start,
    to: next.at + start - next.start,
    length,
  }
}
