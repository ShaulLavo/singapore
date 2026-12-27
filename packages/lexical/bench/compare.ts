import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { EditorTokenStore, type VscodeTheme } from '@singapore-editor/core'
import { highlightLexical } from '../src/index'
import { languageFor } from '../src/catalog'
import { LexicalViewport } from '../src/viewport'
import { samples } from '../test/fixtures/languages'
import { createVscodeLexicalTheme } from '../src/vscode'
import { compareForegrounds, compareStyles, createReference } from './reference'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const windowSize = 4096
type Sample = { file: string; text?: string }

function fixtures(directory: string, extension: RegExp): Sample[] {
  const start = join(root, directory)
  return readdirSync(start, { recursive: true, encoding: 'utf8' })
    .filter((path) => extension.test(path) && !/\b(?:generated|test)\./.test(path))
    .map((path) => join(start, path))
    .filter((path) => statSync(path).size <= 64_000)
    .toSorted()
    .map((file) => ({ file }))
}

function corpus(directory: string, file: string | URL = new URL('corpus.json', import.meta.url)) {
  const manifest: { samples: Record<string, string[]>; sha256: string } = JSON.parse(
    readFileSync(file, 'utf8'),
  )
  const groups = new Map<string, Sample[]>()
  const hash = createHash('sha256')
  for (const [language, paths] of Object.entries(manifest.samples)) {
    const entries = paths.map((name) => {
      const file = resolve(directory, name)
      const bytes = readFileSync(file)
      hash.update(bytes)
      return { file, text: bytes.toString('utf8') }
    })
    groups.set(language, entries)
  }
  if (hash.digest('hex') !== manifest.sha256)
    throw new Error('Benchmark input changed. Check the revisions in ' + String(file))
  return groups
}

function groupInputs() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      language: { type: 'string' },
      full: { type: 'boolean' },
      corpus: { type: 'string' },
      manifest: { type: 'string' },
      vscode: { type: 'string' },
    },
  })
  if (values.corpus) {
    if (positionals.length || values.language) throw new Error('--corpus selects all pinned inputs')
    return { groups: corpus(values.corpus, values.manifest), ...values }
  }
  if (values.manifest) throw new Error('--manifest needs a --corpus directory')
  const inputs = positionals.length
    ? positionals.map((path) => ({ file: resolve(path) }))
    : fixtures('packages/editor/src', /\.ts$/).concat(
        fixtures('examples/app/src', /\.tsx$/),
        fixtures('bench/compare', /\.m?js$/),
        samples,
      )
  const groups = new Map<string, Sample[]>()
  for (const sample of inputs) {
    const language = languageFor(values.language, sample.file)
    if (!language) throw new Error('Unrecognized lexical language for ' + sample.file)
    const dialect = language.packLanguageId ?? language.id
    const entries = groups.get(dialect) ?? []
    entries.push(sample)
    groups.set(dialect, entries)
  }
  return { groups, ...values }
}

function percent(units: number, different: number) {
  if (!units) return null
  return ((1 - different / units) * 100).toFixed(2) + '%'
}

function time(inputs: readonly string[], language: string) {
  const batches: number[] = []
  let tokens = 0
  for (let round = 0; round < 40; round++) {
    const start = performance.now()
    for (const text of inputs) tokens += highlightLexical(text, { language }).length
    if (round >= 10) batches.push((performance.now() - start) / inputs.length)
  }
  batches.sort((a, b) => a - b)
  return { medianUs: Math.round(1000 * batches[14]!), tokens: tokens / 40 }
}

const { groups, full, vscode } = groupInputs()

function comparison(definition?: VscodeTheme) {
  const reference = createReference(definition)
  const theme = definition && createVscodeLexicalTheme(definition)
  function compare(text: string, first: EditorTokenStore, final: EditorTokenStore) {
    if (!definition) return compareStyles(text, first, final)
    return { ...compareForegrounds(text, first, final, definition), codeUnits: 0, codeDifferent: 0 }
  }
  return { reference, theme, compare, definition }
}

function counts() {
  let units = 0
  let different = 0
  let exact = 0
  return {
    add(delta: { units: number; different: number }) {
      units += delta.units
      different += delta.different
      if (delta.units && !delta.different) exact++
    },
    report() {
      return { units, different, exact, agreement: percent(units, different) }
    },
  }
}

async function measure(
  inputs: readonly Sample[],
  language: string,
  test: ReturnType<typeof comparison>,
) {
  const { reference, theme, compare, definition } = test
  const windows: string[] = []
  const stats = { units: 0, different: 0, codeUnits: 0, codeDifferent: 0 }
  const viewport = counts()
  const complete = counts()
  for (const { file, text } of inputs) {
    const { snapshot, tokens } = await reference.parse(
      file,
      text ?? readFileSync(file, 'utf8'),
      language,
    )
    const end = full ? snapshot.length : Math.min(snapshot.length, windowSize)
    const source = snapshot.readRange(0, end)
    const options = { language, filename: file, theme }
    const delta = compare(source, highlightLexical(source, options), tokens)
    stats.units += delta.units
    stats.different += delta.different
    stats.codeUnits += delta.codeUnits
    stats.codeDifferent += delta.codeDifferent
    if (!full) {
      const view = new LexicalViewport({ theme }, languageFor, EditorTokenStore.fromPacked)
      const frame = view.highlight({
        languageId: language,
        filename: file,
        textSnapshot: snapshot,
        ranges: [{ startIndex: 0, endIndex: end }],
      })
      if (!frame) throw new Error('No viewport scanner for ' + language)
      viewport.add(compare(source, frame, tokens))
    }
    if (definition && !full) {
      const whole = snapshot.readRange(0, snapshot.length)
      complete.add(compare(whole, highlightLexical(whole, options), tokens))
    }
    if (!definition) windows.push(source)
  }
  const mounted = viewport.report()
  return {
    language,
    files: inputs.length,
    theme: definition?.name,
    units: stats.units,
    different: stats.different,
    agreement: percent(stats.units, stats.different),
    ...(!definition && {
      codeUnits: stats.codeUnits,
      codeDifferent: stats.codeDifferent,
      codeAgreement: percent(stats.codeUnits, stats.codeDifferent),
    }),
    viewportUnits: mounted.units,
    viewportDifferent: mounted.different,
    viewportAgreement: mounted.agreement,
    ...(definition && !full && { viewportExactFiles: mounted.exact, wholeFile: complete.report() }),
    ...(!definition && time(windows, language)),
  }
}

function definitions(file?: string): (VscodeTheme | undefined)[] {
  if (!file) return [undefined]
  const data = JSON.parse(readFileSync(file, 'utf8'))
  const list: VscodeTheme[] = Array.isArray(data) ? data : [data]
  if (!list.length || list.some((theme) => !theme?.tokenColors && !theme?.settings))
    throw new Error('Expected VS Code theme JSON or an array of themes')
  return list
}

console.log(full ? 'Complete normalized files' : 'First 4,096 UTF-16 units of each normalized file')
console.log(
  vscode
    ? 'VS Code foregrounds. Count non-space units colored away from editor.foreground by either pass.'
    : 'Built-in styles. Code agreement excludes reference comments and strings. Timings are warm lexical scans.',
)
for (const definition of definitions(vscode)) {
  const test = comparison(definition)
  try {
    for (const [language, inputs] of groups)
      console.log(JSON.stringify(await measure(inputs, language, test)))
  } finally {
    await test.reference.dispose()
  }
}
