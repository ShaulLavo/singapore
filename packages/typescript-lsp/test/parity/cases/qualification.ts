import { decodeSemanticTokens } from '@singapore-editor/lsp'
import { isRecord, type ParityCase, type ParitySession } from '../contract'
import { hasSemanticTokens, records } from '../validators'
import { ALIAS_CASES } from './aliases'
import { answer, change, close, Code, documentAt, errorCodes, Method } from './checks'
import { CORE_CASES } from './core'
import { MARKED_CASES } from './marked'
import { DISCOVERY_CASES, MEMBERSHIP_CASES } from './membership'
import { applyAction } from './navigation'
import { PACKAGE_CASES } from './packages'
import { PATH_CASES } from './paths'
import { CORE_PROJECT } from './project'
import { SIBLING_CASES } from './siblings'

function core(id: string): ParityCase {
  const row = CORE_CASES.find((candidate) => candidate.id === id)
  if (!row) throw new Error(`Missing core contract ${id}`)
  return row
}

const main = (session: ParitySession) => session.uri(CORE_PROJECT.mainPath)
const fixed = CORE_PROJECT.mainText.replace('circl)', 'circle)')
const repair = answer(
  'fresh report after repairing the unsaved name',
  Method.diagnostic,
  [Code.mismatch],
  async (s) => {
    await change(s, main(s), fixed, 3)
    return errorCodes(s, main(s))
  },
)

// Keep the complete list in qualification. The 7 server has no preferred
// spelling fix, deferred code actions or Extract for these examples.
const extract = 'extract-refactor'
const sixOnly = new Set([Method.action, 'codeAction/resolve', extract])
export const SMOKE_CASES = CORE_CASES.filter((row) => !sixOnly.has(row.id)).concat(
  repair,
  MARKED_CASES,
)

const spelling = answer(
  'applied preferred spelling fix',
  Method.action,
  [CORE_PROJECT.editedMainText.replace('circl)', 'circle)')],
  async (s) => {
    const actions = records(await core(Method.action).run(s))
    const preferred = actions.find((action) => action.isPreferred === true)
    return [applyAction(preferred?.edit, main(s), CORE_PROJECT.editedMainText)]
  },
)

const extraction = answer(
  'applied extraction uses its binding',
  Method.action,
  ['new Circle(2)'],
  async (s) => {
    const action = await core(extract).run(s)
    if (!isRecord(action)) throw new Error('No extract action')
    const after = applyAction(action.edit, main(s), CORE_PROJECT.editedMainText)
    const name = /const\s+circle\s*=\s*([\w$]+)/.exec(after)?.[1]
    const bindings = Array.from(after.matchAll(/(?:const|function|let)\s+([\w$]+)/g), (m) => m[1])
    if (!name || name === 'circle' || !bindings.includes(name))
      throw new Error(`Unused extraction in ${after}`)
    return after.match(/new Circle\(2\)/g) ?? []
  },
)

const tokens =
  'export class Dial {}\n/* 🪐 */ export const clock = new Dial()\nexport const again = clock\n'
const viewport = { start: { line: 1, character: 0 }, end: { line: 2, character: 0 } }
const starts = [0].concat(Array.from(tokens.matchAll(/\n/g), (m) => m.index + 1))

function expectedSpan(marker: string, type: string, name = marker) {
  const start = tokens.indexOf(marker)
  return `${name}:${type}@${start}-${start + name.length}`
}

const visible = [expectedSpan('clock', 'variable'), expectedSpan('Dial()', 'class', 'Dial')]
const all = [expectedSpan('Dial', 'class')].concat(visible, [
  expectedSpan('again', 'variable'),
  expectedSpan('clock\n', 'variable', 'clock'),
])

async function decoded(session: ParitySession, range?: typeof viewport) {
  const legend = session.capabilities?.semanticTokensProvider?.legend
  if (!legend) throw new Error('No negotiated token legend')
  const method = range ? Method.range : Method.full
  const result = await session.client.request(method, { ...documentAt(main(session)), range })
  if (!hasSemanticTokens(result) || !isRecord(result) || !Array.isArray(result.data)) {
    throw new Error(`Malformed semantic token response ${JSON.stringify(result)}`)
  }
  const { spans, drops } = decodeSemanticTokens(result.data, legend, {
    lineStarts: starts,
    textLength: tokens.length,
  })
  if (Object.values(drops).some(Boolean)) throw new Error(`Dropped tokens ${JSON.stringify(drops)}`)
  return spans.map(
    ({ start, end, tokenType }) => `${tokens.slice(start, end)}:${tokenType}@${start}-${end}`,
  )
}

const semanticCases = [
  answer('full UTF-16 identifier ranges and scopes', Method.full, all, async (s) => {
    await change(s, main(s), tokens, 4)
    return decoded(s)
  }),
  answer('viewport UTF-16 identifier ranges and scopes', Method.range, visible, async (s) => {
    try {
      return await decoded(s, viewport)
    } finally {
      await close(s, main(s))
      await close(s, s.uri(CORE_PROJECT.shapesPath))
    }
  }),
]

export const QUALIFICATION_CASES = CORE_CASES.concat(
  spelling,
  extraction,
  repair,
  semanticCases,
  SIBLING_CASES,
  MEMBERSHIP_CASES,
  DISCOVERY_CASES,
  PATH_CASES,
  PACKAGE_CASES,
  ALIAS_CASES,
  MARKED_CASES,
)
