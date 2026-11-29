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

type Use = {
  path: string
  line: number
  entry: string
  kind: string
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

function matchingPaths(cwd: string, revision: string): string[] {
  const result = spawnSync(
    'git',
    [
      'grep',
      '-Ilz',
      '-e',
      '@singapore-editor/',
      '-e',
      'singapore/',
      '-e',
      "'singapore'",
      '-e',
      '"singapore"',
      revision,
      '--',
    ].concat(paths),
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

function inventory(repository: string, cwd: string, ref: string, detail: boolean) {
  const revision = git(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
  const uses = matchingPaths(cwd, revision).flatMap((path) =>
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

const detail = process.argv.includes('--locations')
const args = process.argv.slice(2).filter((arg) => arg !== '--locations')
if (args.length === 0 || args.length % 3 !== 0)
  throw new Error('Usage: bun e056-import-census.ts [--locations] <name> <directory> <ref> [...]')
const repositories = Array.from({ length: args.length / 3 }, (_, index) =>
  inventory(args[index * 3]!, args[index * 3 + 1]!, args[index * 3 + 2]!, detail),
)
console.log(JSON.stringify(repositories, null, 2))
