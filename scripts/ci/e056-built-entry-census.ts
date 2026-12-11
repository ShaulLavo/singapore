import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript-api'

type ExportTarget = string | { types?: string; import?: string; default?: string; bun?: string }
type Manifest = {
  name: string
  exports: Readonly<Record<string, ExportTarget>>
  sideEffects?: boolean | readonly string[]
}
type PackedPackage = { folder: string; directory: string; manifest: Manifest }
type Ledger = readonly {
  repository: string
  entries: readonly { entry: string; uses: Readonly<Record<string, number>> }[]
}[]
type EntryUse = { entry: string; importers: string[]; references: string[] }
type ModuleEdge = { kind: 'static' | 'stylesheet' | 'dynamic' | 'url'; specifier: string | null }

const moduleKinds = new Set([
  'import',
  'type import',
  'side-effect import',
  're-export',
  'type re-export',
  'import type',
  'dynamic import',
  'require',
  'resolve',
  'CSS reference',
])

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2024.d.ts'],
  types: [],
  strict: true,
  skipLibCheck: false,
  noEmit: true,
  noUncheckedSideEffectImports: true,
}

function inspectDeclarations(root: string, entry: string) {
  const program = ts.createProgram([entry], options)
  const files = program.getSourceFiles()
  return {
    files: files
      .filter((file) => !program.isSourceFileDefaultLibrary(file))
      .map(({ fileName }) => relative(root, fileName))
      .toSorted(),
    libraries: files
      .filter((file) => program.isSourceFileDefaultLibrary(file))
      .map(({ fileName }) => basename(fileName))
      .toSorted(),
    diagnostics: ts.getPreEmitDiagnostics(program).map((diagnostic) => {
      const { file, start, code, messageText } = diagnostic
      const message = ts.flattenDiagnosticMessageText(messageText, ' ')
      const line = file?.getLineAndCharacterOfPosition(start ?? 0).line
      const location = file ? `${relative(root, file.fileName)}:${(line ?? 0) + 1}` : null
      return { code, location, message }
    }),
  }
}

function importInNode(file: string) {
  const code = file.endsWith('.json')
    ? 'await import(process.argv[1], { with: { type: "json" } })'
    : 'await import(process.argv[1])'
  const result = spawnSync('node', ['--input-type=module', '-e', code, pathToFileURL(file).href], {
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  return { exit: result.status, signal: result.signal, failure: result.stderr.trim() || null }
}

function readPackages(root: string): Map<string, PackedPackage> {
  const candidates = readdirSync(root, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory(),
  )
  const packages = candidates.flatMap(({ name: folder }) => {
    const directory = join(root, folder)
    const manifestPath = join(directory, 'package.json')
    if (!existsSync(manifestPath)) return []
    const manifest: Manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    return [{ folder, directory, manifest }]
  })
  return new Map(packages.map((pkg) => [pkg.manifest.name, pkg]))
}

function parseSpecifier(entry: string): { packageName: string; subpath: string } | undefined {
  const match = /^(@singapore-editor\/[\w-]+|singapore)(?:\/([\w.-]+(?:\/[\w.-]+)*))?$/u.exec(entry)
  if (!match) return
  return { packageName: match[1]!, subpath: match[2] ? `./${match[2]}` : '.' }
}

function matchWildcard(pattern: string, subpath: string): string | undefined {
  const [prefix, suffix] = pattern.split('*', 2)
  if (suffix === undefined || !subpath.startsWith(prefix!) || !subpath.endsWith(suffix)) return
  return subpath.slice(prefix!.length, subpath.length - suffix.length)
}

function substituteTarget(target: ExportTarget, wildcard: string): ExportTarget {
  if (typeof target === 'string') return target.replaceAll('*', wildcard)
  return {
    types: target.types?.replaceAll('*', wildcard),
    import: target.import?.replaceAll('*', wildcard),
    default: target.default?.replaceAll('*', wildcard),
    bun: target.bun?.replaceAll('*', wildcard),
  }
}

function findExport(pkg: PackedPackage, subpath: string): ExportTarget | undefined {
  const exports = pkg.manifest.exports
  const exact = exports[subpath]
  if (exact) return exact
  const patterns = Object.keys(exports)
    .filter((pattern) => pattern.includes('*'))
    .toSorted((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length)
  for (const pattern of patterns) {
    const match = matchWildcard(pattern, subpath)
    if (match !== undefined) return substituteTarget(exports[pattern]!, match)
  }
}

function nodeTarget(target: ExportTarget): string | undefined {
  return typeof target === 'string' ? target : (target.import ?? target.default)
}

function edge(node: ts.Node): ModuleEdge | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    const module = node.moduleSpecifier
    if (module && ts.isStringLiteralLike(module)) return { kind: 'static', specifier: module.text }
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    return { kind: 'dynamic', specifier: literalText(node.arguments[0]) }
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'URL'
  )
    return { kind: 'url', specifier: literalText(node.arguments?.[0]) }
}

function literalText(node: ts.Node | undefined): string | null {
  return node && ts.isStringLiteralLike(node) ? node.text : null
}

const edgeCache = new Map<string, readonly ModuleEdge[]>()
function sourceEdges(file: string): readonly ModuleEdge[] {
  const cached = edgeCache.get(file)
  if (cached) return cached
  const text = readFileSync(file, 'utf8')
  const edges = file.endsWith('.css') ? stylesheetEdges(text) : javascriptEdges(file, text)
  edgeCache.set(file, edges)
  return edges
}

function stylesheetEdges(text: string): ModuleEdge[] {
  const source = text.replace(/\/\*[\s\S]*?\*\//gu, '')
  return Array.from(source.matchAll(/@import\b([^;]*)/giu), ([, value]) => {
    const match =
      /^\s*(?:"([^"\\]*)"|'([^'\\]*)'|url\(\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s)'"\\]+))\s*\))/iu.exec(
        value!,
      )
    const specifier = match?.slice(1).find((part) => part !== undefined) ?? null
    return { kind: 'stylesheet', specifier }
  })
}

function javascriptEdges(file: string, text: string): ModuleEdge[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  const edges: ModuleEdge[] = []
  const visit = (node: ts.Node): void => {
    const found = edge(node)
    if (found) edges.push(found)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return edges
}

function resolveWorkspaceImport(
  file: string,
  specifier: string,
  packages: ReadonlyMap<string, PackedPackage>,
  stylesheet: boolean,
): string | undefined {
  if (specifier.startsWith('.')) return resolve(dirname(file), specifier)
  const parts = parseSpecifier(specifier)
  if (parts) {
    const pkg = packages.get(parts.packageName)
    const target = pkg && findExport(pkg, parts.subpath)
    const runtime = target && nodeTarget(target)
    if (pkg && runtime) return join(pkg.directory, runtime)
    return
  }
  if (stylesheet && !/^(?:[@/#]|[\w+.-]+:)/u.test(specifier))
    return resolve(dirname(file), specifier)
}

function declaredSideEffect(
  file: string,
  root: string,
  packages: readonly PackedPackage[],
): boolean {
  const folder = relative(root, file).split('/')[0]
  const pkg = packages.find((pkg) => pkg.folder === folder)
  const declared = pkg?.manifest.sideEffects
  if (!pkg || !declared) return false
  if (declared === true) return true
  const publishedPath = `./${relative(pkg.directory, file)}`
  return declared.some((pattern) => new Bun.Glob(pattern).match(publishedPath))
}

function inspectRuntime(root: string, entry: string, packages: ReadonlyMap<string, PackedPackage>) {
  const pending = [entry]
  const visited = new Set<string>()
  const css = new Set<string>()
  const internal = new Set<string>()
  const external = new Set<string>()
  const unresolved = new Set<string>()
  const deferred = new Set<string>()
  for (const file of pending) {
    if (visited.has(file)) continue
    visited.add(file)
    if (!existsSync(file)) {
      unresolved.add(relative(root, file))
      continue
    }
    const stylesheet = file.endsWith('.css')
    if (stylesheet) css.add(relative(root, file))
    if (!stylesheet && !/\.[cm]?js$/u.test(file)) continue
    for (const { kind, specifier } of sourceEdges(file)) {
      const reference = `${relative(root, file)} → ${specifier ?? '(computed)'}`
      if (kind === 'stylesheet' && !specifier) {
        unresolved.add(reference)
        continue
      }
      if ((kind !== 'static' && kind !== 'stylesheet') || !specifier) {
        deferred.add(`${kind}: ${reference}`)
        continue
      }
      const resolved = resolveWorkspaceImport(file, specifier, packages, kind === 'stylesheet')
      if (resolved) {
        pending.push(resolved)
        internal.add(`${reference} → ${relative(root, resolved)}`)
      } else if (
        parseSpecifier(specifier) ||
        (kind === 'stylesheet' && /^\/(?!\/)/u.test(specifier))
      )
        unresolved.add(reference)
      else external.add(reference)
    }
  }
  const packageList = Array.from(packages.values())
  return {
    files: Array.from(visited, (file) => relative(root, file)).toSorted(),
    stylesheets: Array.from(css).toSorted(),
    markedSideEffects: Array.from(visited)
      .filter((file) => declaredSideEffect(file, root, packageList))
      .map((file) => relative(root, file))
      .toSorted(),
    internal: Array.from(internal).toSorted(),
    external: Array.from(external).toSorted(),
    deferred: Array.from(deferred).toSorted(),
    unresolved: Array.from(unresolved).toSorted(),
  }
}

function inspectEntry(root: string, use: EntryUse, packages: ReadonlyMap<string, PackedPackage>) {
  const parts = parseSpecifier(use.entry)
  if (!parts || !use.importers.length) return { ...use, status: 'reference only' }
  const { packageName, subpath } = parts
  const pkg = packages.get(packageName)
  const target = pkg && findExport(pkg, subpath)
  if (!pkg || !target) return { ...use, status: 'absent from frozen exports' }
  const { directory } = pkg
  const declaration = typeof target === 'string' ? undefined : target.types
  const runtime = nodeTarget(target)
  return {
    ...use,
    package: packageName,
    subpath,
    status: runtime || declaration ? 'inspected' : 'no default target',
    declarations: declaration ? inspectDeclarations(root, join(directory, declaration)) : null,
    runtime: runtime ? inspectRuntime(root, join(directory, runtime), packages) : null,
    node: runtime ? importInNode(join(directory, runtime)) : null,
  }
}

function manualEntry(input: string, packages: readonly PackedPackage[]): EntryUse {
  const [directory, subpath = '.'] = input.split(':', 2)
  if (!directory || !/^[\w-]+$/u.test(directory)) throw new Error(`Invalid package: ${input}`)
  const pkg = packages.find((pkg) => pkg.folder === directory)
  if (!pkg || !findExport(pkg, subpath)) throw new Error(`Unknown export ${input}`)
  const entry = subpath === '.' ? pkg.manifest.name : pkg.manifest.name + subpath.slice(1)
  return { entry, importers: ['manual probe'], references: [] }
}

function ledgerEntries(path: string, manual: readonly EntryUse[]): EntryUse[] {
  const ledger: Ledger = JSON.parse(readFileSync(path, 'utf8'))
  const byEntry = new Map(manual.map((use) => [use.entry, use]))
  for (const { repository, entries } of ledger) {
    for (const { entry, uses } of entries) {
      const use = byEntry.get(entry) ?? { entry, importers: [], references: [] }
      const list = Object.keys(uses).some((kind) => moduleKinds.has(kind))
        ? use.importers
        : use.references
      list.push(repository)
      byEntry.set(entry, use)
    }
  }
  return Array.from(byEntry.keys())
    .toSorted()
    .map((entry) => byEntry.get(entry)!)
}

const root = process.argv[2]
const args = process.argv.slice(3)
if (!root || args.length === 0)
  throw new Error(
    'Usage: bun e056-built-entry-census.ts <built packages directory> [--ledger <census.json>] [<package[:subpath]> ...]',
  )
const packageRoot = resolve(root)
const packages = readPackages(packageRoot)
const allPackages = Array.from(packages.values())
const ledger = args[0] === '--ledger' ? args[1] : undefined
if (args[0] === '--ledger' && !ledger) throw new Error('Supply the census JSON path')
const manual = (ledger ? args.slice(2) : args).map((arg) => manualEntry(arg, allPackages))
const entries = ledger ? ledgerEntries(ledger, manual) : manual
console.log(
  JSON.stringify(
    entries.map((use) => inspectEntry(packageRoot, use, packages)),
    null,
    2,
  ),
)
