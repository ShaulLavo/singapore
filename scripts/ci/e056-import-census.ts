import { execFileSync, spawnSync } from 'node:child_process'
import ts from 'typescript-api'
import { importedApiOwnership, type Ownership } from './e056-caller-ownership'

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

const packageOwnership: Readonly<Record<string, readonly Ownership[]>> = {
  collab: ['document'],
  collaboration: ['document', 'execution', 'rendering'],
  core: ['document', 'behavior', 'rendering', 'execution'],
  diff: ['behavior', 'rendering'],
  'example-app': ['application'],
  'file-animation': ['rendering'],
  find: ['behavior', 'rendering', 'execution'],
  gutters: ['rendering'],
  highlighting: ['execution', 'rendering'],
  lexical: ['execution'],
  lsp: ['execution'],
  'lsp-plugin': ['document', 'behavior', 'rendering', 'execution'],
  markdown: ['behavior', 'rendering'],
  minimap: ['rendering', 'execution'],
  paged: ['document', 'execution'],
  panes: ['behavior', 'rendering'],
  'plugin-ui': ['behavior', 'rendering'],
  react: ['application'],
  'scope-lines': ['rendering'],
  shiki: ['execution', 'rendering'],
  solid: ['application'],
  spellcheck: ['behavior', 'rendering', 'execution'],
  stress: ['tooling'],
  textbuffer: ['document'],
  'tree-sitter': ['execution', 'behavior'],
  'tree-sitter-languages': ['execution'],
  'typescript-lsp': ['execution'],
}

const subpathOwnership: Readonly<Record<string, readonly Ownership[]>> = {
  'collaboration/transports': ['execution'],
  'core/debug': ['tooling'],
  'core/document': ['document'],
  'core/editor': ['application', 'rendering', 'behavior'],
  'core/extensions': ['behavior', 'rendering', 'execution'],
  'core/internal/document-worker': ['execution', 'document'],
  'core/keymap': ['behavior'],
  'core/logging': ['tooling'],
  'core/logging/evlog': ['tooling'],
  'core/paint': ['rendering'],
  'core/rendering': ['rendering'],
  'core/runtime-session-id': ['execution'],
  'core/secondary-views': ['rendering'],
  'core/selection-copy-install': ['behavior'],
  'core/selection-copy-source': ['behavior'],
  'core/syntax': ['execution', 'rendering'],
  'core/testing': ['tooling'],
  'core/work-scheduler-scope-id': ['execution'],
  'lsp/positions': ['document'],
  'lsp-plugin/completion': ['behavior'],
  'lsp-plugin/diagnostics': ['execution'],
  'lsp-plugin/diagnostics-presenter': ['rendering'],
  'lsp-plugin/document-sync': ['document'],
  'lsp-plugin/document-sync-controller': ['document'],
  'lsp-plugin/paths': ['application'],
  'lsp-plugin/websocket': ['execution'],
  'lsp-plugin/workspace-edit': ['document'],
  'plugin-ui/offset-range': ['behavior'],
  'react/controller-private': ['application'],
  'shiki/default-worker-owner': ['execution'],
  'textbuffer/debug': ['tooling'],
  'textbuffer/diagnostics': ['tooling'],
  'tree-sitter-languages/metadata': ['tooling'],
  'tree-sitter-languages/package.json': ['tooling'],
  'tree-sitter/default-provider': ['execution'],
}

type LocatedName = {
  path: string
  line: number
  entry: string
}

type Use = LocatedName & { kind: string; members?: readonly string[] }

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
    if (text === 'Symbol.for') return 'registry key'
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

function namedMembers(bindings: ts.NamedImports | ts.NamedExports): string[] {
  return bindings.elements.map(({ propertyName, name }) => (propertyName ?? name).text)
}

function importedMembers(node: ts.StringLiteralLike): string[] | undefined {
  const owner = node.parent
  if (ts.isImportDeclaration(owner) && owner.moduleSpecifier === node) {
    const clause = owner.importClause
    if (!clause) return []
    const defaults = clause.name ? ['default'] : []
    const bindings = clause.namedBindings
    if (!bindings) return defaults
    return defaults.concat(ts.isNamedImports(bindings) ? namedMembers(bindings) : ['*'])
  }
  if (ts.isExportDeclaration(owner) && owner.moduleSpecifier === node) {
    const clause = owner.exportClause
    return clause && ts.isNamedExports(clause) ? namedMembers(clause) : ['*']
  }
  if (ts.isLiteralTypeNode(owner) && ts.isImportTypeNode(owner.parent)) {
    const name = owner.parent.qualifier
    if (name) return [name.getText()]
  }
}

function scanLiteral(node: ts.StringLiteralLike, path: string, line: number): Use[] {
  if (name.test(node.text)) {
    const members = importedMembers(node)
    return [{ path, line, entry: node.text, kind: importKind(node), members }]
  }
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

function targetOwnership(specifier: string): readonly Ownership[] {
  if (specifier.endsWith('.css')) return ['rendering']
  const entry = specifier.replace(/^@singapore-editor\//u, '')
  const packageName = entry.split('/')[0]!
  return subpathOwnership[entry] ?? packageOwnership[packageName] ?? ['unresolved']
}

function callerOwnership(use: Use): readonly Ownership[] {
  const toolingPath = /(?:^|\/)(?:bench|scripts|tests?|fixtures)(?:\/|$)|\.(?:config|test|spec)\./u
  if (use.path.startsWith('examples/stress/')) return ['tooling']
  if (toolingPath.test(use.path) || /\.(?:json|ya?ml)$/u.test(use.path)) return ['tooling']
  if (use.kind.endsWith('reference') && use.kind !== 'CSS reference') return ['unresolved']
  const entry = use.entry.replace(/^@singapore-editor\//u, '')
  return importedApiOwnership(entry, use.members, targetOwnership(use.entry))
}

function countsBy(uses: readonly Use[], group: (use: Use) => string) {
  const groups = Map.groupBy(uses, group)
  return Object.fromEntries(
    Array.from(groups.keys())
      .toSorted()
      .map((key) => [key, groups.get(key)!.length]),
  )
}

function summarize(uses: readonly Use[]) {
  const groups = Map.groupBy(uses, ({ entry }) => entry)
  return Array.from(groups.keys())
    .toSorted()
    .map((entry) => {
      const group = groups.get(entry)!
      return {
        entry,
        owners: targetOwnership(entry),
        files: new Set(group.map(({ path }) => path)).size,
        uses: countsBy(group, ({ kind }) => kind),
        callerOwnership: countsBy(group, (use) => callerOwnership(use).join(' / ')),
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
    ...(detail
      ? { locations: uses.map((use) => ({ ...use, ownership: callerOwnership(use) })) }
      : {}),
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
  const names = Array.from(byName.keys()).toSorted()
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
