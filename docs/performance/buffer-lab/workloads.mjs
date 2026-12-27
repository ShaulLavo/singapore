import { readFileSync } from 'node:fs'
import { fixture as prior } from './.gen/prior.mjs'
import { applyOracle, randomSource, safeBoundary } from './.input/fixtures.mjs'
export { identity } from './.gen/prior.mjs'
function source(seed, small) {
  const initial = readFileSync('.input/source.txt', 'utf8')
  let expected = initial
  const random = randomSource(seed)
  const operations = []
  const tokens = ['x', 'z', '(', ')', '  ', '\n', '// TODO', '界', '😀', '', '', '\n  return ']
  let cursor = 0
  for (let i = 0; i < (small ? 200 : 7000); i++) {
    if (i % 23 === 0) cursor = safeBoundary(expected, random(expected.length + 1))
    const text = tokens[random(tokens.length)]
    const distance = text ? 0 : random(6) + 1
    const from = safeBoundary(expected, Math.max(0, cursor - distance))
    const edits = [{ from, to: cursor, text }]
    operations.push(edits)
    expected = applyOracle(expected, { kind: 'batch', edits })
    cursor = from + text.length
  }
  return { initial, operations, expected, setup: [], retain: false }
}
export function fixture(name, seed, small) {
  if (name === 'source') return source(seed, small)
  if (name === 'hot') {
    const n = small ? 100 : 3000
    const initial = 'abcd\n'.repeat(5000)
    const operations = Array.from({ length: n }, () => [{ from: 4, to: 4, text: 'h' }])
    return {
      initial,
      setup: [],
      operations,
      expected: 'abcd' + 'h'.repeat(n) + initial.slice(4),
      retain: false,
    }
  }
  if (name === 'medium' || name === 'queries') {
    const n = small ? 400 : 20000
    const edits = Array.from({ length: n }, (_, i) => ({
      from: 2 * i + 1,
      to: 2 * i + 2,
      text: 'y',
    }))
    const reading = name === 'queries'
    return {
      initial: '\nx'.repeat(n),
      expected: '\ny'.repeat(n),
      retain: false,
      setup: reading ? edits : [],
      operations: reading ? [] : [edits],
    }
  }
  return prior(name, seed, small)
}
