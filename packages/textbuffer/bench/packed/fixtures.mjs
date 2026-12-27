import { applyOracle, randomSource } from '../fixtures.mjs'
import { sha256 } from '../support.mjs'

export const scenarios = [
  'typing',
  'typing-history',
  'random',
  'eight-cursors',
  'fixed-cursors',
  'replace-all',
  'fragmented',
  'fragmented-history',
]

function replacements(count) {
  return Array.from({ length: count }, (_, i) => ({ from: i * 2 + 1, to: i * 2 + 2, text: 'y' }))
}

function typing(name, small) {
  const fragmented = name.startsWith('fragmented')
  const rows = small ? 300 : 100000
  const initial = (fragmented ? '\nx' : 'abc def\n').repeat(rows)
  const setup = fragmented ? replacements(rows) : []
  const before = fragmented ? '\ny'.repeat(rows) : initial
  const middle = before.length / 2
  const count = small ? 300 : 20000
  const operations = Array.from({ length: count }, (_, i) => [
    { from: middle + i, to: middle + i, text: 'a' },
  ])
  const expected = before.slice(0, middle) + 'a'.repeat(count) + before.slice(middle)
  return { initial, setup, operations, expected, retain: name.endsWith('history') }
}

function randomEdits(random, length) {
  const from = random(length + 1)
  const size = random(12)
  const text = ['a', 'abc', '\n', '', 'xy'][random(5)]
  return [{ from, to: Math.min(from + size, length), text }]
}

function cursors(random, length, fixed, step) {
  const offsets = new Set()
  while (offsets.size < 8) {
    const index = offsets.size + 1
    offsets.add(fixed ? index * (128 + step) : random(length + 1))
  }
  return Array.from(offsets, (from) => ({ from, to: from, text: 'a' }))
}

function churn(name, seed, small) {
  const initial = 'abc def\n'.repeat(small ? 500 : 10000)
  const random = randomSource(seed)
  const counts = { random: 6000, 'eight-cursors': 1000, 'fixed-cursors': 240 }
  const operations = []
  let expected = initial
  const count = small ? 100 : counts[name]
  for (let i = 0; i < count; i++) {
    const edits =
      name === 'random'
        ? randomEdits(random, expected.length)
        : cursors(random, expected.length, name === 'fixed-cursors', i)
    operations.push(edits)
    expected = applyOracle(expected, { kind: 'batch', edits })
  }
  return { initial, setup: [], operations, expected, retain: false }
}

export function fixture(name, seed, small) {
  if (name === 'replace-all') {
    const count = small ? 500 : 400000
    return {
      initial: '\nx'.repeat(count),
      setup: [],
      operations: [replacements(count)],
      expected: '\ny'.repeat(count),
      retain: false,
    }
  }
  if (name.startsWith('fragmented') || name.startsWith('typing')) return typing(name, small)
  return churn(name, seed, small)
}

export function identity(input) {
  return sha256(JSON.stringify(input))
}
