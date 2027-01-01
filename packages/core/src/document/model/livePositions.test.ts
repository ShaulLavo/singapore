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

// Text that was opened whole has nothing newer beside it, so its anchors already
// answer what a position beside a deletion should do.
it('maps an offset to where an anchor in freshly opened text would resolve', () => {
  const fresh = createPieceTableSnapshot(TEXT)
  const failures: unknown[] = []
  let compared = 0
  for (const edits of batches()) {
    const after = applyBatchToPieceTable(fresh, edits)
    const map = createOffsetMapper(unitReplacements(edits))
    for (const { offset, bias } of POSITIONS) {
      const expected = resolveAnchor(after, anchorAt(fresh, offset, bias)).offset
      const actual = map(offset, bias)
      compared++
      if (actual !== expected) failures.push({ edits, bias, offset, actual, expected })
    }
  }
  expect(failures.slice(0, 5)).toEqual([])
  expect(compared).toBeGreaterThan(10_000)
})
