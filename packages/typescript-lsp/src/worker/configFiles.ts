import ts from 'typescript-api'
import { isTypeScriptLspSourceFileName, sourcePathToFileName } from '../paths'
import { directoryName, type WorkspaceFiles } from '../workspacePackages'
import type { ProjectConfig } from './project'

const TypeScriptConfig = 'tsconfig.json'
const JavaScriptConfig = 'jsconfig.json'
const Dependency = '/node_modules/'
const Root = '/'
const NoAncestor = -1
type Entries = { files: string[]; directories: string[] }

// The pinned compiler exports its own filesystem matcher at runtime but leaves
// it out of typescript.d.ts. Keep the boundary here, next to the virtual tree.
type MatchFiles = (
  path: string,
  extensions: readonly string[],
  excludes: readonly string[] | undefined,
  includes: readonly string[],
  caseSensitive: boolean,
  currentDirectory: string,
  depth: number | undefined,
  entries: (directory: string) => Entries,
  realpath: (path: string) => string,
) => string[]

const { matchFiles } = ts as typeof ts & { matchFiles: MatchFiles }

function directoryReader(paths: ReadonlySet<string>): ts.ParseConfigHost['readDirectory'] {
  const tree = new Map<string, Entries>()
  function directory(path: string): Entries {
    const found = tree.get(path)
    if (found) return found
    const created: Entries = { files: [], directories: [] }
    tree.set(path, created)
    if (path !== Root) directory(directoryName(path)).directories.push(baseName(path))
    return created
  }
  for (const path of paths) directory(directoryName(path)).files.push(baseName(path))
  return (root, extensions, excludes, includes, depth) =>
    matchFiles(
      root,
      extensions,
      excludes,
      includes,
      true,
      Root,
      depth,
      (path) => tree.get(path) ?? { files: [], directories: [] },
      (path) => path,
    )
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function configFile(path: string): boolean {
  const name = baseName(path)
  return (name === TypeScriptConfig || name === JavaScriptConfig) && !path.includes(Dependency)
}

function proximity(file: string, config: string): number {
  const root = directoryName(config)
  if (root === Root || file.startsWith(root + '/')) return root.length
  return NoAncestor
}

export type ProjectLayout = {
  readonly configs: Map<string | null, ProjectConfig>
  readonly owners: Map<string, string | null>
  readonly inputs: Set<string>
}

export function projectLayout(
  files: WorkspaceFiles,
  open: ReadonlySet<string>,
  overrides: ts.CompilerOptions,
  canonical: (file: string) => string,
  report: (diagnostic: ts.Diagnostic) => void,
): ProjectLayout {
  const paths = new Set(files.keys())
  for (const path of open) paths.add(path)
  const names = Array.from(files.keys()).filter(configFile)
  names.sort((a, b) => baseName(b).localeCompare(baseName(a)) || a.localeCompare(b))
  const inputs = new Set<string>()
  function read(path: string) {
    const key = sourcePathToFileName(path)
    inputs.add(key)
    return files.get(key)
  }
  const host: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: true,
    fileExists: (path) => read(path) !== undefined,
    readFile: read,
    readDirectory: names.length ? directoryReader(paths) : () => [],
  }
  const configs = new Map<string | null, ProjectConfig>()
  const owners = new Map<string, string | null>()
  for (const name of names) {
    const parsed = ts.readConfigFile(name, read)
    if (parsed.error) {
      report(parsed.error)
      continue
    }
    const config = ts.parseJsonConfigFileContent(
      parsed.config,
      host,
      directoryName(name),
      overrides,
      name,
    )
    for (const error of config.errors) report(error)
    const roots = config.fileNames.filter(isTypeScriptLspSourceFileName).map(canonical)
    configs.set(name, { compilerOptions: config.options, fileNames: Array.from(new Set(roots)) })
    for (const path of roots) {
      const owner = owners.get(path)
      if (!owner || proximity(path, name) > proximity(path, owner)) owners.set(path, name)
    }
  }

  const inferred = new Set<string>()
  for (const path of paths) {
    if (!isTypeScriptLspSourceFileName(path)) continue
    const file = canonical(path)
    if (owners.has(file)) continue
    if (
      !open.has(file) &&
      names.some((name) => configs.has(name) && proximity(path, name) !== NoAncestor)
    )
      continue
    inferred.add(file)
    owners.set(file, null)
  }
  if (inferred.size) configs.set(null, { compilerOptions: {}, fileNames: Array.from(inferred) })
  return { configs, owners, inputs }
}
