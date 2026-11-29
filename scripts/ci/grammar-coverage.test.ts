import { expect, test } from '../../packages/editor/node_modules/vitest/dist/index.js'
import { parseGrammarCoverage } from '../release-consumer/coverage-manifest'

const required = { language: 'ts', filename: 'view.tsx', parser: 'tsx', sample: '<div />' }
const allowed = { language: 'applescript', reason: 'Covered by the optional backend' }
const jsx = { language: 'jsx', parser: 'javascript', sample: '<div />', scopePack: 'jsx' }
const scopeProbe = { text: 'div', selector: 'source.js.jsx entity.name.tag' }

test('accepts a parser promise and an explicit loss', () => {
  expect(
    parseGrammarCoverage({ version: 1, required: [required], allowedMissing: [allowed] }),
  ).toEqual({ version: 1, required: [required], allowedMissing: [allowed] })
})

test('accepts a scope probe with an unambiguous sample span', () => {
  const entry = { ...jsx, scopeProbe }
  const coverage = parseGrammarCoverage({ version: 1, required: [entry], allowedMissing: [] })
  expect(coverage.required).toEqual([entry])
})

test.each([
  [null, 'must be an object'],
  [{ version: 2, required: [required], allowedMissing: [] }, 'version must be 1'],
  [{ version: 1, required: [], allowedMissing: [] }, 'requires at least one parser case'],
  [{ version: 1, required: [required] }, 'allowedMissing must be an array'],
  [
    { version: 1, required: [{ ...required, language: ' ts ' }], allowedMissing: [] },
    'must be trimmed',
  ],
  [
    { version: 1, required: [{ ...required, sample: '  ' }], allowedMissing: [] },
    '.sample must be a nonempty string',
  ],
  [
    { version: 1, required: [{ ...required, parser: false }], allowedMissing: [] },
    '.parser must be a nonempty string',
  ],
  [
    { version: 1, required: [{ ...required, typo: 'tsx' }], allowedMissing: [] },
    'Unknown grammar coverage field',
  ],
  [{ version: 1, required: [jsx], allowedMissing: [] }, 'scopeProbe must be an object'],
  [
    { version: 1, required: [{ ...required, scopeProbe }], allowedMissing: [] },
    'scopeProbe requires scopePack',
  ],
  [
    { version: 1, required: [{ ...jsx, sample: '<div></div>', scopeProbe }], allowedMissing: [] },
    'scopeProbe.text must occur once',
  ],
  [
    { version: 1, required: [required], allowedMissing: [{ language: 'x' }] },
    '.reason must be a nonempty string',
  ],
  [
    {
      version: 1,
      required: [required],
      allowedMissing: [{ ...allowed, language: 'TS', filename: 'VIEW.TSX' }],
    },
    'Duplicate grammar coverage case',
  ],
])('rejects invalid input %j', (input, message) => {
  expect(() => parseGrammarCoverage(input)).toThrow(message)
})
