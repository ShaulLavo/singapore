type Source = {
  readonly language: string
  readonly filename?: string
}

export type RequiredGrammar = Source & {
  readonly parser: string
  readonly sample: string
} & (
    | { readonly scopePack?: undefined; readonly scopeProbe?: undefined }
    | { readonly scopePack: string; readonly scopeProbe: ScopeProbe }
  )

type ScopeProbe = { readonly text: string; readonly selector: string }

type AllowedMissingGrammar = Source & {
  readonly reason: string
}

export type GrammarCoverageManifest = {
  readonly version: 1
  readonly required: readonly RequiredGrammar[]
  readonly allowedMissing: readonly AllowedMissingGrammar[]
}

export function parseGrammarCoverage(value: unknown): GrammarCoverageManifest {
  const manifest = object(value, ['version', 'required', 'allowedMissing'], 'manifest')
  if (manifest.version !== 1) throw new Error('Grammar coverage manifest version must be 1')
  if (!Array.isArray(manifest.required) || manifest.required.length === 0)
    throw new Error('Grammar coverage requires at least one parser case')
  if (!Array.isArray(manifest.allowedMissing))
    throw new Error('Grammar coverage allowedMissing must be an array')
  const required = manifest.required.map(parseRequired)
  const allowedMissing = manifest.allowedMissing.map(parseAllowedMissing)
  const sources = new Set<string>()
  const requiredSources: readonly Source[] = required
  for (const source of requiredSources.concat(allowedMissing)) {
    const key = JSON.stringify([source.language.toLowerCase(), source.filename?.toLowerCase()])
    if (sources.has(key))
      throw new Error(`Duplicate grammar coverage case: ${describeSource(source)}`)
    sources.add(key)
  }
  return { version: 1, required, allowedMissing }
}

export function describeSource(source: Source): string {
  return source.filename ? `${source.language} (${source.filename})` : source.language
}

function parseRequired(value: unknown, index: number): RequiredGrammar {
  const path = `required[${index}]`
  const row = object(
    value,
    ['language', 'filename', 'parser', 'scopePack', 'scopeProbe', 'sample'],
    path,
  )
  const source = {
    ...parseSource(row, path),
    parser: grammarId(row.parser, `${path}.parser`),
    sample: nonempty(row.sample, `${path}.sample`),
  }
  if (row.scopePack === undefined) {
    if (row.scopeProbe !== undefined)
      throw new Error(`Grammar coverage ${path}.scopeProbe requires scopePack`)
    return source
  }
  return {
    ...source,
    scopePack: grammarId(row.scopePack, `${path}.scopePack`),
    scopeProbe: parseScopeProbe(row.scopeProbe, source.sample, `${path}.scopeProbe`),
  }
}

function parseScopeProbe(value: unknown, sample: string, path: string): ScopeProbe {
  const probe = object(value, ['text', 'selector'], path)
  const text = nonempty(probe.text, `${path}.text`)
  const start = sample.indexOf(text)
  if (start < 0 || start !== sample.lastIndexOf(text))
    throw new Error(`Grammar coverage ${path}.text must occur once in the sample`)
  return { text, selector: label(probe.selector, `${path}.selector`) }
}

function parseAllowedMissing(value: unknown, index: number): AllowedMissingGrammar {
  const path = `allowedMissing[${index}]`
  const row = object(value, ['language', 'filename', 'reason'], path)
  return {
    ...parseSource(row, path),
    reason: label(row.reason, `${path}.reason`),
  }
}

function parseSource(row: Record<string, unknown>, path: string): Source {
  return {
    language: label(row.language, `${path}.language`),
    filename: row.filename === undefined ? undefined : label(row.filename, `${path}.filename`),
  }
}

function object(value: unknown, keys: readonly string[], path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`Grammar coverage ${path} must be an object`)
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`Unknown grammar coverage field: ${path}.${key}`)
  }
  return Object.fromEntries(Object.entries(value))
}

function nonempty(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`Grammar coverage ${path} must be a nonempty string`)
  return value
}

function label(value: unknown, path: string): string {
  const result = nonempty(value, path)
  if (result !== result.trim() || /[\p{Cc}]/u.test(result))
    throw new Error(`Grammar coverage ${path} must be trimmed and contain no control characters`)
  return result
}

function grammarId(value: unknown, path: string): string {
  const result = nonempty(value, path)
  if (!/^[a-z0-9][a-z0-9-]*$/.test(result))
    throw new Error(`Grammar coverage ${path} must be a canonical grammar id`)
  return result
}
