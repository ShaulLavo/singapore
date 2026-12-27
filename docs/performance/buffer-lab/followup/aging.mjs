import { fixture as original } from './workloads.mjs'
import { randomSource, applyOracle } from './.input/fixtures.mjs'
export { identity } from './workloads.mjs'
export function fixture(name, seed, small) {
  if (!name.startsWith('age')) return original(name, seed, small)
  const data = original('queries', seed, small)
  const rnd = randomSource(seed)
  const operations = []
  const checkpoints = []
  const count = small ? 200 : 5000
  let expected = data.expected
  for (let i = 0; i < count; i++) {
    const from = rnd(expected.length)
    const edits = [{ from, to: from + 1, text: 'x' }]
    operations.push(edits)
    expected = applyOracle(expected, { kind: 'batch', edits })
    if (i % 25 === 0) checkpoints.push(expected)
  }
  return { ...data, expected, operations, checkpoints, sparse: name === 'age-history' }
}
