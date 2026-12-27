import { randomSource } from '../.input/fixtures.mjs'
const edit = (from, text) => ({ from, to: from + 1, text })
const uniform = (n, width, text) => Array.from({ length: n }, (_, i) => edit(width * i + 1, text))

export function fixture(name, seed, small) {
  const random = randomSource(seed)
  const n = small ? 350 : 20000
  const build = uniform(n, 2, 'y')
  const dense = { initial: '\nx'.repeat(n), setup: [], batch: build, expected: '\ny'.repeat(n) }
  if (name === 'dense' || small) return dense
  if (name === 'large')
    return {
      initial: '\nx'.repeat(400000),
      setup: [],
      batch: uniform(400000, 2, 'y'),
      expected: '\ny'.repeat(400000),
    }
  if (name === 'sparse')
    return {
      initial: '\nx'.repeat(4194304),
      setup: [],
      batch: uniform(512, 16384, 'y'),
      expected: ('\ny' + '\nx'.repeat(8191)).repeat(512),
    }
  if (name === 'second')
    return { ...dense, setup: build, batch: uniform(n, 2, 'z'), expected: '\nz'.repeat(n) }
  if (name === 'edited') {
    const setup = Array.from({ length: n / 20 }, (_, i) => edit(i * 40, 'a'))
    return { ...dense, setup, expected: ('ay' + '\ny'.repeat(19)).repeat(n / 20) }
  }
  if (name === 'ranges')
    return {
      ...dense,
      setup: build,
      batch: null,
      offsets: Array.from({ length: 12000 }, () => random(n * 2 - 128)),
    }
  if (name === 'scattered') {
    const operations = Array.from({ length: 5000 }, () => [edit(random(n * 2), 'q')])
    const value = dense.expected.split('')
    for (const [op] of operations) value[op.from] = 'q'
    return { ...dense, setup: build, batch: null, operations, expected: value.join('') }
  }
  throw Error(name)
}
