import { execFileSync, spawnSync } from 'node:child_process'
import ts from 'typescript-api'

const paths = [
  '*.ts',
  '*.tsx',
  '*.mts',
  '*.cts',
  '*.js',
  '*.jsx',
  '*.mjs',
  '*.cjs',
  '*.astro',
  '*.svelte',
  '*.vue',
  '*.css',
  '*.html',
  '*.json',
  '*.yml',
  '*.yaml',
]
const name = /^(?:@singapore-editor\/[\w-]+|singapore)(?:\/[\w.*-]+)*$/u
const prefix = /^(?:@singapore-editor\/|singapore\/)/u
const quotedNames = /(["'])(@singapore-editor\/[\w./*-]+|singapore(?:\/[\w./*-]+)?)\1/gu
const hostName =
  /(?<![\w-])(?:data-(?:editor|singapore)-|--(?:editor|singapore)-|editor-)[\w-]+|(?<=\bdataset\.)(?:editor|singapore)[A-Z]\w*/gu
const importPatterns = ['@singapore-editor/', 'singapore/', "'singapore'", '"singapore"']
const hostPatterns = ['(editor-|data-singapore-|--singapore-|dataset\\.(editor|singapore))']

type LocatedName = {
  path: string
  line: number
  entry: string
}

type Use = LocatedName & { kind: string }

type Repository = {
  repository: string
  cwd: string
  revision: string
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

function matchingPaths(
  { cwd, revision }: Repository,
  patterns: readonly string[],
  pathspecs: readonly string[],
): string[] {
  const result = spawnSync(
    'git',
    ['grep', '-IlzE'].concat(
      patterns.flatMap((pattern) => ['-e', pattern]),
      [revision, '--'],
      pathspecs,
    ),
    { cwd, encoding: 'utf8' },
  )
  if (result.status === 1) return []
  if (result.status !== 0) throw new Error(result.stderr, { cause: result.error })
  return result.stdout
    .split('\0')
    .filter(Boolean)
    .map((path) => path.slice(revision.length + 1))
}

function onlyTypes(bindings: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[]): boolean {
  return bindings.length > 0 && bindings.every((binding) => binding.isTypeOnly)
}

function staticImportKind(clause: ts.ImportClause | undefined): string {
  if (!clause) return 'side-effect import'
  if (clause.isTypeOnly) return 'type import'
  const bindings = clause.namedBindings
  if (!clause.name && bindings && ts.isNamedImports(bindings) && onlyTypes(bindings.elements))
    return 'type import'
  return 'import'
}

function staticExportKind(declaration: ts.ExportDeclaration): string {
  if (declaration.isTypeOnly) return 'type re-export'
  const bindings = declaration.exportClause
  if (bindings && ts.isNamedExports(bindings) && onlyTypes(bindings.elements))
    return 'type re-export'
  return 're-export'
}

function importKind(node: ts.StringLiteralLike): string {
  const parent = node.parent
  if (ts.isImportDeclaration(parent) && parent.moduleSpecifier === node)
    return staticImportKind(parent.importClause)
  if (ts.isExportDeclaration(parent) && parent.moduleSpecifier === node)
    return staticExportKind(parent)
  if (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) return 'import type'
  if (ts.isExternalModuleReference(parent)) return 'require'
  if (ts.isCallExpression(parent) && parent.arguments[0] === node) {
    const callee = parent.expression
    if (callee.kind === ts.SyntaxKind.ImportKeyword) return 'dynamic import'
    const text = callee.getText()
    if (text === 'require') return 'require'
    if (text === 'require.resolve' || text === 'import.meta.resolve') return 'resolve'
  }
  return 'reference'
}

function embeddedReferences(path: string, source: string, startLine: number, kind: string): Use[] {
  return Array.from(source.matchAll(quotedNames), (match) => ({
    path,
    line: startLine + source.slice(0, match.index).split('\n').length - 1,
    entry: match[2]!,
    kind,
  }))
}

function scanLiteral(node: ts.StringLiteralLike, path: string, line: number): Use[] {
  if (name.test(node.text)) return [{ path, line, entry: node.text, kind: importKind(node) }]
  return embeddedReferences(path, node.text, line, 'embedded reference')
}

function scanCode(path: string, source: string): Use[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const uses: Use[] = []
  const walk = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1
      uses.push(...scanLiteral(node, path, line))
    }
    if (ts.isTemplateExpression(node) && prefix.test(node.head.text)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1
      uses.push({ path, line, entry: node.getText(), kind: 'computed reference' })
    }
    ts.forEachChild(node, walk)
  }
  walk(file)
  return uses
}

function scan(path: string, source: string): Use[] {
  if (/\.(?:[cm]?ts|[cm]?js|[tj]sx)$/u.test(path)) return scanCode(path, source)
  const kind = path.endsWith('.css') ? 'CSS reference' : 'config or markup reference'
  return embeddedReferences(path, source, 1, kind)
}

function summarize(uses: readonly Use[]) {
  const groups = Map.groupBy(uses, ({ entry }) => entry)
  return Array.from(groups.keys())
    .sort()
    .map((entry) => {
      const group = groups.get(entry)!
      const kinds = Map.groupBy(group, ({ kind }) => kind)
      return {
        entry,
        files: new Set(group.map(({ path }) => path)).size,
        uses: Object.fromEntries(
          Array.from(kinds.keys())
            .sort()
            .map((kind) => [kind, kinds.get(kind)!.length]),
        ),
      }
    })
}

function inventory(repo: Repository, detail: boolean) {
  const { cwd, repository, revision } = repo
  const uses = matchingPaths(repo, importPatterns, paths).flatMap((path) =>
    scan(path, git(cwd, ['show', `${revision}:${path}`])),
  )
  return {
    repository,
    revision,
    files: new Set(uses.map(({ path }) => path)).size,
    entries: summarize(uses),
    ...(detail ? { locations: uses } : {}),
  }
}

function normalizeHostName(entry: string): string {
  if (entry.includes('-')) return entry
  return `data-${entry.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`
}

function scanHost(repo: Repository, path: string): LocatedName[] {
  const source = git(repo.cwd, ['show', `${repo.revision}:${path}`])
  return source.split('\n').flatMap((text, index) => {
    const entries = new Set(
      Array.from(text.matchAll(hostName), ([entry]) => normalizeHostName(entry)),
    )
    return Array.from(entries, (entry) => ({ path, line: index + 1, entry }))
  })
}

function hostSources(producer: Repository) {
  const source = matchingPaths(producer, hostPatterns, [':(glob)packages/*/src/**'])
    .filter((path) => !/\.(?:test|spec)\.[^/]+$/u.test(path))
    .flatMap((path) => scanHost(producer, path))
  return Map.groupBy(source, ({ entry }) => entry)
}

function location({ path, line }: LocatedName): string {
  return `${path}:${line}`
}

function hostInventory(repo: Repository, sources: ReadonlyMap<string, readonly LocatedName[]>) {
  const uses = matchingPaths(repo, hostPatterns, paths).flatMap((path) => scanHost(repo, path))
  const byName = Map.groupBy(uses, ({ entry }) => entry)
  const names = Array.from(byName.keys()).sort()
  const matched = names.flatMap((entry) => {
    const producers = sources.get(entry)
    if (!producers) return []
    return [
      { entry, consumer: byName.get(entry)!.map(location), singapore: producers.map(location) },
    ]
  })
  const unmatched = names.flatMap((entry) => {
    if (sources.has(entry)) return []
    const uses = byName.get(entry)!
    return [
      { entry, files: new Set(uses.map(({ path }) => path)).size, example: location(uses[0]!) },
    ]
  })
  return { repository: repo.repository, revision: repo.revision, matched, unmatched }
}

function hostCensus(repositories: readonly Repository[]) {
  const producer = repositories.find(({ repository }) => repository === 'singapore')
  if (!producer) throw new Error('Supply the Singapore producer for --host')
  const sources = hostSources(producer)
  const consumers = repositories.filter((repo) => repo !== producer)
  return {
    producer: { repository: producer.repository, revision: producer.revision },
    consumers: consumers.map((repo) => hostInventory(repo, sources)),
  }
}

const host = process.argv.includes('--host')
const detail = process.argv.includes('--locations')
const args = process.argv.slice(2).filter((arg) => arg !== '--locations' && arg !== '--host')
if (args.length === 0 || args.length % 3 !== 0)
  throw new Error(
    'Usage: bun e056-import-census.ts [--locations | --host] <name> <directory> <ref> [...]',
  )
const repositories = Array.from({ length: args.length / 3 }, (_, index): Repository => {
  const repository = args[index * 3]!
  const cwd = args[index * 3 + 1]!
  const ref = args[index * 3 + 2]!
  const revision = git(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
  return { repository, cwd, revision }
})
const report = host ? hostCensus(repositories) : repositories.map((repo) => inventory(repo, detail))
console.log(JSON.stringify(report, null, 2))
