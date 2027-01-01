import { expect, test } from 'vitest'
import {
  applyBatchToPieceTable,
  createPieceTableSnapshot,
  type PieceTableEdit,
  type PieceTableSnapshot,
} from './index'
import { diffPieceTableUnits } from './unitDiff'

/** A state together with a name for every unit in it, kept apart from the piece table. */
type State = { readonly snapshot: PieceTableSnapshot; readonly units: readonly number[] }

const LETTERS = 'aab'

function createRandom(seed: number): (limit: number) => number {
  let state = seed
  return (limit) => {
    state = (state * 48_271) % 2_147_483_647
    return state % limit
  }
}

function edited({ snapshot, units }: State, edits: readonly PieceTableEdit[], name: () => number) {
  const next = units.slice()
  for (const { from, to, text } of edits.toReversed())
    next.splice(from, to - from, ...Array.from(text, name))
  return { snapshot: applyBatchToPieceTable(snapshot, edits), units: next }
}

function randomEdits(length: number, random: (limit: number) => number): readonly PieceTableEdit[] {
  const edits: PieceTableEdit[] = []
  let at = random(length + 1)
  while (at <= length && edits.length < 3) {
    const to = Math.min(length, at + random(4))
    const text = LETTERS.repeat(2).slice(0, random(6))
    if (to > at || text) edits.push({ from: at, to, text })
    at = to + 1 + random(5)
  }
  return edits
}

function expectedReplacements(before: readonly number[], after: readonly number[]) {
  const surviving = new Set(after)
  const kept = before.filter((unit) => surviving.has(unit))
  const replacements: { from: number; to: number; length: number }[] = []
  let from = 0
  let insertedFrom = 0
  for (const unit of kept.concat(Number.NaN)) {
    const to = Number.isNaN(unit) ? before.length : before.indexOf(unit)
    const insertedTo = Number.isNaN(unit) ? after.length : after.indexOf(unit)
    if (to > from || insertedTo > insertedFrom)
      replacements.push({ from, to, length: insertedTo - insertedFrom })
    from = to + 1
    insertedFrom = insertedTo + 1
  }
  return replacements
}

test.each([1, 2, 3, 4, 5, 6])('tells kept text from equal text on any branch, seed %i', (seed) => {
  const random = createRandom(seed * 7919)
  let named = 0
  const name = () => named++
  const text = LETTERS.repeat(random(4))
  const states: State[] = [
    { snapshot: createPieceTableSnapshot(text), units: Array.from(text, name) },
  ]
  for (let step = 0; step < 60; step++) {
    // An older state starts another branch, which reuses buffer ids.
    const base = random(3) === 0 ? states[random(states.length)]! : states.at(-1)!
    states.push(edited(base, randomEdits(base.units.length, random), name))
  }
  for (const before of states) {
    for (const after of states)
      expect(diffPieceTableUnits(before.snapshot, after.snapshot)).toEqual(
        expectedReplacements(before.units, after.units),
      )
  }
})

test('has no answer for states of two documents', () => {
  expect(
    diffPieceTableUnits(createPieceTableSnapshot('ab'), createPieceTableSnapshot('ab')),
  ).toBeNull()
})
