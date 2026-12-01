import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript-api'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
export const CORE_INTERNALS_BASELINE_PATH = 'scripts/ci/core-internals-baseline.json'
const CORE_INTERNALS_ENTRY = 'packages/core/src/internals.ts'
const CORE_PUBLIC_ENTRY = 'packages/core/src/index.ts'

export type CoreInternalsBaseline = {
  readonly maxExports: number
}

export type CoreInternalsRatchetResult = {
  readonly internalsCount: number
  readonly maxExports: number
  readonly duplicates: readonly string[]
  readonly errors: readonly string[]
}

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const base = path.resolve(path.dirname(fromFile), specifier)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) return false
  return ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false
}

function collectDeclarationExports(stmt: ts.Statement, names: Set<string>): void {
  if (!hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) return
  if (hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)) {
    names.add('default')
    return
  }
  if (
    ts.isFunctionDeclaration(stmt) ||
    ts.isClassDeclaration(stmt) ||
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt) ||
    ts.isEnumDeclaration(stmt)
  ) {
    if (stmt.name) names.add(stmt.name.text)
    return
  }
  if (!ts.isVariableStatement(stmt)) return
  for (const decl of stmt.declarationList.declarations) {
    if (ts.isIdentifier(decl.name)) names.add(decl.name.text)
  }
}

export function collectModuleExportNames(
  entryFile: string,
  visited: Set<string> = new Set(),
): Set<string> {
  const absolute = path.resolve(entryFile)
  const names = new Set<string>()
  if (visited.has(absolute)) return names
  visited.add(absolute)

  const source = readFileSync(absolute, 'utf8')
  const sf = ts.createSourceFile(absolute, source, ts.ScriptTarget.Latest, true)

  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt)) {
      names.add('default')
      continue
    }
    if (!ts.isExportDeclaration(stmt)) {
      collectDeclarationExports(stmt, names)
      continue
    }
    if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const element of stmt.exportClause.elements) names.add(element.name.text)
      continue
    }
    if (stmt.exportClause && ts.isNamespaceExport(stmt.exportClause)) {
      names.add(stmt.exportClause.name.text)
      continue
    }
    if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const target = resolveLocalModule(absolute, stmt.moduleSpecifier.text)
    if (!target) continue
    for (const nested of collectModuleExportNames(target, visited)) {
      if (nested !== 'default') names.add(nested)
    }
  }

  return names
}

export function readCoreInternalsBaseline(contents: string): CoreInternalsBaseline {
  const parsed: unknown = JSON.parse(contents)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Core internals baseline must be a JSON object.')
  }
  const maxExports = (parsed as { maxExports?: unknown }).maxExports
  if (typeof maxExports !== 'number' || !Number.isInteger(maxExports) || maxExports < 0) {
    throw new Error('Core internals baseline maxExports must be a non-negative integer.')
  }
  return { maxExports }
}

export function checkBaselineGrowth(
  current: CoreInternalsBaseline,
  previous: CoreInternalsBaseline | null,
): string[] {
  if (!previous) return []
  if (current.maxExports <= previous.maxExports) return []
  return [
    `Core internals baseline maxExports grew from ${previous.maxExports} to ${current.maxExports}.`,
  ]
}

function readBaselineAtRef(
  root: string,
  ref: string,
  baselineRelPath: string,
): CoreInternalsBaseline | null {
  const tracked = execFileSync('git', ['ls-tree', '--name-only', ref, '--', baselineRelPath], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  if (!tracked) return null
  const content = execFileSync('git', ['show', `${ref}:${baselineRelPath}`], {
    cwd: root,
    encoding: 'utf8',
  })
  return readCoreInternalsBaseline(content)
}

function resolvePreviousBaseline(
  rootDir: string,
  baselineRelPath: string,
  options?: {
    readonly baseRef?: string
    readonly previousBaseline?: CoreInternalsBaseline | null
  },
): CoreInternalsBaseline | null {
  if (options?.previousBaseline !== undefined) return options.previousBaseline
  if (!options?.baseRef) return null
  return readBaselineAtRef(rootDir, options.baseRef, baselineRelPath)
}

export function checkCoreInternalsRatchet(options?: {
  readonly rootDir?: string
  readonly internalsEntry?: string
  readonly publicEntry?: string
  readonly baselinePath?: string
  readonly baseRef?: string
  readonly previousBaseline?: CoreInternalsBaseline | null
}): CoreInternalsRatchetResult {
  const rootDir = options?.rootDir ?? repoRoot
  const internalsEntry = path.resolve(rootDir, options?.internalsEntry ?? CORE_INTERNALS_ENTRY)
  const publicEntry = path.resolve(rootDir, options?.publicEntry ?? CORE_PUBLIC_ENTRY)
  const baselineRelPath = options?.baselinePath ?? CORE_INTERNALS_BASELINE_PATH
  const baselineAbsPath = path.resolve(rootDir, baselineRelPath)

  const baseline = readCoreInternalsBaseline(readFileSync(baselineAbsPath, 'utf8'))
  const internalsExports = collectModuleExportNames(internalsEntry)
  const publicExports = collectModuleExportNames(publicEntry)
  const duplicates = Array.from(internalsExports)
    .filter((name) => publicExports.has(name))
    .sort()

  const errors: string[] = []
  if (internalsExports.size > baseline.maxExports) {
    errors.push(
      `@singapore-editor/core/internals exports ${internalsExports.size} symbols, exceeding ratchet ceiling ${baseline.maxExports}.`,
    )
  }
  for (const name of duplicates) {
    errors.push(
      `@singapore-editor/core/internals duplicates public @singapore-editor/core export "${name}".`,
    )
  }

  const previous = resolvePreviousBaseline(rootDir, baselineRelPath, options)
  for (const growthError of checkBaselineGrowth(baseline, previous)) errors.push(growthError)

  return {
    internalsCount: internalsExports.size,
    maxExports: baseline.maxExports,
    duplicates,
    errors,
  }
}

if (import.meta.main) {
  const result = checkCoreInternalsRatchet({
    baseRef: process.env.CORE_INTERNALS_BASE || process.env.UNKNOT_BASE || undefined,
  })
  if (result.errors.length > 0) {
    console.error('Core internals ratchet failed:')
    for (const error of result.errors) console.error(`- ${error}`)
    process.exitCode = 1
  } else {
    console.log(
      `core/internals ratchet ok (${result.internalsCount}/${result.maxExports} exports, 0 duplicates with public index).`,
    )
  }
}
