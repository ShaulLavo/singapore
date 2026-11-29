import { highlightingGrammar } from '@singapore-editor/highlighting'
import { shikiHighlightingGrammar } from '@singapore-editor/shiki'
import { grammarCoverage, shikiIdentifiers } from './coverage-input'
import { qualifyGrammarCoverage } from './coverage'

const coverage = await qualifyGrammarCoverage(grammarCoverage)
console.log('verified Bun worker grammar coverage', JSON.stringify(coverage))

const treeSitterMisses = shikiIdentifiers.filter((id) => highlightingGrammar(id) === null)
const optionalShikiMisses = new Set(
  shikiIdentifiers.filter((id) => shikiHighlightingGrammar(id) === null),
)
const missingFromBoth = treeSitterMisses.filter((id) => optionalShikiMisses.has(id))
console.log(
  'Shiki cutover inventory',
  JSON.stringify({
    originalLabels: shikiIdentifiers.length,
    treeSitterLabels: shikiIdentifiers.length - treeSitterMisses.length,
    optionalShikiOnly: treeSitterMisses.length - missingFromBoth.length,
    optionalShikiMissing: optionalShikiMisses.size,
    missingFromBoth,
  }),
)
