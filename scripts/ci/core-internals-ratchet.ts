import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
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

function loadCompilerOptions(entryFile: string, rootDir: string): ts.CompilerOptions {
  const candidates = [
    path.resolve(path.dirname(entryFile), '..', 'tsconfig.json'),
    path.resolve(path.dirname(entryFile), 'tsconfig.json'),
    path.resolve(rootDir, 'tsconfig.json'),
  ]
  for (const configPath of candidates) {
    if (!existsSync(configPath)) continue
    const read = ts.readConfigFile(configPath, ts.sys.readFile)
    if (read.error) continue
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath))
    return {
      ...parsed.options,
      noEmit: true,
      skipLibCheck: true,
    }
  }
  return {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    noEmit: true,
    skipLibCheck: true,
  }
}

function formatDiagnostic(diagnostic: ts.Diagnostic, rootDir: string): string {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')
  if (!diagnostic.file || diagnostic.start === undefined) {
    return `TS${diagnostic.code}: ${message}`
  }
  const location = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
  const rel = path.relative(rootDir, diagnostic.file.fileName).replaceAll(path.sep, '/')
  return `${rel}:${location.line + 1}:${location.character + 1} TS${diagnostic.code}: ${message}`
}

function checkExportDeclaration(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  stmt: ts.ExportDeclaration,
  rootDir: string,
  visited: ReadonlySet<string>,
  queue: string[],
  recordError: (message: string) => void,
): void {
  if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) return
  const specifier = stmt.moduleSpecifier.text
  const rel = path.relative(rootDir, sourceFile.fileName).replaceAll(path.sep, '/')
  const targetSymbol = checker.getSymbolAtLocation(stmt.moduleSpecifier)
  if (!targetSymbol) {
    recordError(`${rel}: Unable to resolve re-export target "${specifier}".`)
    return
  }

  for (const decl of targetSymbol.declarations ?? []) {
    if (!ts.isSourceFile(decl)) continue
    const nextFile = path.resolve(decl.fileName)
    if (!visited.has(nextFile)) queue.push(nextFile)
  }

  if (!stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) return
  for (const element of stmt.exportClause.elements) {
    if (checker.getExportSpecifierLocalTargetSymbol(element)) continue
    const importedName = (element.propertyName ?? element.name).text
    recordError(`${rel}: Module "${specifier}" has no exported member "${importedName}".`)
  }
}

function collectExportGraphDiagnostics(
  program: ts.Program,
  checker: ts.TypeChecker,
  entryFiles: readonly string[],
  rootDir: string,
): string[] {
  const queue = entryFiles.map((file) => path.resolve(file))
  const visited = new Set<string>()
  const errors: string[] = []
  const seenErrors = new Set<string>()

  const recordError = (message: string): void => {
    if (seenErrors.has(message)) return
    seenErrors.add(message)
    errors.push(message)
  }

  for (let index = 0; index < queue.length; index++) {
    const filePath = queue[index]!
    if (visited.has(filePath)) continue
    visited.add(filePath)

    const sourceFile = program.getSourceFile(filePath)
    if (!sourceFile) {
      recordError(`Unable to load TypeScript source file: ${filePath}`)
      continue
    }

    const syntactic: readonly ts.Diagnostic[] = program.getSyntacticDiagnostics(sourceFile)
    const diagnostics = syntactic.concat(program.getSemanticDiagnostics(sourceFile))
    for (const diagnostic of diagnostics) {
      if (diagnostic.category !== ts.DiagnosticCategory.Error) continue
      recordError(formatDiagnostic(diagnostic, rootDir))
    }

    for (const stmt of sourceFile.statements) {
      if (!ts.isExportDeclaration(stmt)) continue
      checkExportDeclaration(checker, sourceFile, stmt, rootDir, visited, queue, recordError)
    }
  }

  return errors
}

export function collectResolvedExportsForEntries(
  entries: readonly string[],
  rootDir: string = repoRoot,
): {
  readonly exportsByEntry: readonly Set<string>[]
  readonly resolutionErrors: readonly string[]
} {
  const resolved = entries.map((entry) => path.resolve(entry))
  const options = loadCompilerOptions(resolved[0]!, rootDir)
  const program = ts.createProgram({ rootNames: resolved, options })
  const checker = program.getTypeChecker()
  const resolutionErrors = collectExportGraphDiagnostics(program, checker, resolved, rootDir)

  const exportsByEntry = resolved.map((filePath) => {
    const sourceFile = program.getSourceFile(filePath)
    if (!sourceFile) return new Set<string>()
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
    if (!moduleSymbol) return new Set<string>()
    return new Set(checker.getExportsOfModule(moduleSymbol).map((symbol) => symbol.getName()))
  })

  return { exportsByEntry, resolutionErrors }
}

export function collectModuleExportNames(
  entryFile: string,
  rootDir: string = repoRoot,
): Set<string> {
  const { exportsByEntry, resolutionErrors } = collectResolvedExportsForEntries(
    [entryFile],
    rootDir,
  )
  if (resolutionErrors.length > 0) {
    throw new Error(`Export resolution failed:\n${resolutionErrors.join('\n')}`)
  }
  return exportsByEntry[0]!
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
  const { exportsByEntry, resolutionErrors } = collectResolvedExportsForEntries(
    [internalsEntry, publicEntry],
    rootDir,
  )
  const [internalsExports, publicExports] = exportsByEntry
  const duplicates = Array.from(internalsExports!)
    .filter((name) => publicExports!.has(name))
    .toSorted()

  const errors: string[] = Array.from(resolutionErrors)
  if (internalsExports!.size > baseline.maxExports) {
    errors.push(
      `@singapore-editor/core/internals exports ${internalsExports!.size} symbols, exceeding ratchet ceiling ${baseline.maxExports}.`,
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
    internalsCount: internalsExports!.size,
    maxExports: baseline.maxExports,
    duplicates,
    errors,
  }
}

/** An empty variable counts as unset. */
function envValue(name: string): string | undefined {
  const value = process.env[name]
  return value === '' ? undefined : value
}

if (import.meta.main) {
  const result = checkCoreInternalsRatchet({
    rootDir: envValue('CORE_INTERNALS_ROOT'),
    baseRef: envValue('CORE_INTERNALS_BASE'),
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
