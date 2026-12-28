import ts from 'typescript-api'
import { sourcePathToFileName } from '../paths'
import { libraryFileName } from './libraries'
import { isRecord } from './protocol'

export type ProjectConfig = {
  readonly compilerOptions: ts.CompilerOptions
  readonly fileNames: string[]
}

export type WorkspacePackage = {
  readonly name: string
  readonly root: string
}

export type WorkspaceFiles = ReadonlyMap<string, string>

function defaultCompilerOptions(): ts.CompilerOptions {
  return {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    strict: true,
    noEmit: true,
    allowJs: true,
    checkJs: false,
    allowImportingTsExtensions: true,
    esModuleInterop: true,
    skipLibCheck: true,
    resolveJsonModule: true,
  }
}

/** A `lib` given as `ES2024` in initialization options reaches the program as `lib.es2024.d.ts`. */
export function resolvedCompilerOptions(
  projectConfig: ProjectConfig | null,
  override: ts.CompilerOptions,
): ts.CompilerOptions {
  const options = {
    ...defaultCompilerOptions(),
    ...projectConfig?.compilerOptions,
    ...override,
  }
  if (!options.lib) return options
  return { ...options, lib: options.lib.map(libraryFileName) }
}

/** The source files and package mirrors shared by all the programs. */
export function projectFileMap(workspaceFiles: WorkspaceFiles): Map<string, string> {
  const fsMap = new Map(workspaceFiles)
  for (const workspacePackage of workspacePackages(workspaceFiles)) {
    addWorkspacePackageMirror(fsMap, workspaceFiles, workspacePackage)
  }
  return fsMap
}

/** Where a workspace file also appears as `node_modules/<package>/…`, so a change reaches both. */
export function mirrorPaths(packages: readonly WorkspacePackage[], fileName: string): string[] {
  return packages.flatMap((workspacePackage) => {
    const rootPrefix = `${workspacePackage.root}/`
    if (!isPackageFile(fileName, workspacePackage.root, rootPrefix)) return []
    return [`/node_modules/${workspacePackage.name}/${fileName.slice(rootPrefix.length)}`]
  })
}

/** Files that decide options, roots or package mirrors: changing one rebuilds the project. */
export function isProjectShapeFile(fileName: string): boolean {
  const base = fileName.slice(fileName.lastIndexOf('/') + 1)
  return base === 'package.json' || /^[tj]sconfig(\..*)?\.json$/.test(base)
}

function addWorkspacePackageMirror(
  fsMap: Map<string, string>,
  workspaceFiles: WorkspaceFiles,
  workspacePackage: WorkspacePackage,
): void {
  const rootPrefix = `${workspacePackage.root}/`
  const nodeModuleRoot = `/node_modules/${workspacePackage.name}`

  for (const [fileName, text] of workspaceFiles) {
    if (!isPackageFile(fileName, workspacePackage.root, rootPrefix)) continue

    const relativePath = fileName.slice(rootPrefix.length)
    fsMap.set(`${nodeModuleRoot}/${relativePath}`, text)
  }
}

function isPackageFile(fileName: string, root: string, rootPrefix: string): boolean {
  return fileName === `${root}/package.json` || fileName.startsWith(rootPrefix)
}

/** A scan of every file and a parse of every package.json: compute once, not per changed file. */
export function workspacePackages(workspaceFiles: WorkspaceFiles): readonly WorkspacePackage[] {
  return Array.from(workspaceFiles.entries()).flatMap(([fileName, text]) =>
    workspacePackageFromFile(fileName, text),
  )
}

function workspacePackageFromFile(fileName: string, text: string): readonly WorkspacePackage[] {
  if (!fileName.endsWith('/package.json')) return []

  const name = packageJsonName(text)
  if (!name) return []

  return [{ name, root: directoryName(fileName) }]
}

function packageJsonName(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as unknown
    if (!isRecord(parsed)) return null
    return typeof parsed.name === 'string' ? parsed.name : null
  } catch {
    return null
  }
}

/** The workspace path a result names, where TypeScript reached it through a package mirror. */
export function workspaceFileNameForResult(
  workspaceFiles: WorkspaceFiles,
  packages: readonly WorkspacePackage[],
  fileName: string,
): string {
  const normalized = sourcePathToFileName(fileName)
  if (workspaceFiles.has(normalized)) return normalized
  return workspaceFileNameFromNodeModulesMirror(workspaceFiles, packages, normalized) ?? normalized
}

function workspaceFileNameFromNodeModulesMirror(
  workspaceFiles: WorkspaceFiles,
  packages: readonly WorkspacePackage[],
  fileName: string,
): string | null {
  if (!fileName.startsWith('/node_modules/')) return null

  for (const workspacePackage of packages) {
    const prefix = `/node_modules/${workspacePackage.name}/`
    if (!fileName.startsWith(prefix)) continue

    const candidate = `${workspacePackage.root}/${fileName.slice(prefix.length)}`
    if (workspaceFiles.has(candidate)) return candidate
  }

  return null
}

export function directoryName(fileName: string): string {
  const index = fileName.lastIndexOf('/')
  if (index <= 0) return '/'
  return fileName.slice(0, index)
}
