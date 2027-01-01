import { expect, it } from 'vitest'
import {
  AnchorBias,
  anchorAt,
  applyBatchToPieceTable,
  createPieceTableSnapshot,
  resolveAnchor,
} from '@singapore-editor/textbuffer'
import type { TextEdit } from '../../tokens'
import { createOffsetMapper, unitReplacements } from './livePositions'

const TEXT = 'abcdef'

/** Every ordered batch of up to three edits that do not overlap. */
function* batches(from = 0, count = 3): Generator<readonly TextEdit[]> {
  yield []
  if (count === 0) return
  for (const edit of editsFrom(from, 'X'.repeat(count))) {
    for (const rest of batches(edit.to, count - 1)) yield [edit].concat(rest)
  }
}

function* editsFrom(first: number, text: string): Generator<TextEdit> {
  for (let from = first; from <= TEXT.length; from++) {
    yield { from, to: from, text }
    for (let to = from + 1; to <= TEXT.length; to++) {
      yield { from, to, text }
      yield { from, to, text: '' }
    }
  }
}

// An anchor at either edge of the document can only hold the unit inside it.
const POSITIONS = Array.from(TEXT, (_, unit) => [
  { offset: unit + 1, bias: AnchorBias.left },
  { offset: unit, bias: AnchorBias.right },
]).flat()

type Position = (typeof POSITIONS)[number]

/** An offset inside replaced text goes to the edge on its bias side. */
function edgeOf(edits: readonly TextEdit[], { offset, bias }: Position): Position {
  const replaced = edits.find((edit) => edit.from < offset && offset < edit.to)
  if (!replaced) return { offset, bias }
  return { offset: bias === AnchorBias.left ? replaced.from : replaced.to, bias }
}

/** Applies only what the batch does before the offset. Right bias lets an insertion at it go first. */
function endOfTextBefore(edits: readonly TextEdit[], { offset, bias }: Position): number {
  const before = edits.filter(
    (edit) => edit.to <= offset && (edit.from < offset || bias === AnchorBias.right),
  )
  return applyBatchToPieceTable(createPieceTableSnapshot(TEXT.slice(0, offset)), before).length
}

// Text that was opened whole has nothing newer beside it, so its anchors already answer what a
// position that is held by a deleted unit of its own range should do. Any other offset stays behind
// the text that was before it, so two offsets never change their order.
it.each([
  { range: 'no range', inward: undefined },
  { range: 'the range behind it', inward: AnchorBias.right },
  { range: 'the range before it', inward: AnchorBias.left },
])('maps an offset that belongs to $range', ({ inward }) => {
  const fresh = createPieceTableSnapshot(TEXT)
  const failures: unknown[] = []
  let compared = 0
  for (const edits of batches()) {
    const after = applyBatchToPieceTable(fresh, edits)
    const map = createOffsetMapper(unitReplacements(edits))
    for (const position of POSITIONS) {
      const { offset, bias } = position
      const expected =
        bias === inward
          ? resolveAnchor(after, anchorAt(fresh, offset, bias)).offset
          : endOfTextBefore(edits, edgeOf(edits, position))
      const actual = map(offset, bias, inward)
      compared++
      if (actual !== expected) failures.push({ edits, bias, offset, actual, expected })
    }
  }
  expect(failures.slice(0, 5)).toEqual([])
  expect(compared).toBeGreaterThan(10_000)
})
