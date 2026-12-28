import { isRecord } from './worker/protocol'

export type WorkspacePackage = {
  readonly mount: string
  readonly root: string
}

export type WorkspaceFiles = ReadonlyMap<string, string>

/** Where a workspace file also appears as `node_modules/<package>/…`, so a change reaches both. */
export function mirrorPaths(packages: readonly WorkspacePackage[], fileName: string): string[] {
  return packages.flatMap((workspacePackage) => {
    const rootPrefix = `${workspacePackage.root}/`
    if (!isPackageFile(fileName, workspacePackage.root, rootPrefix)) return []
    return [workspacePackage.mount + fileName.slice(rootPrefix.length)]
  })
}

function isPackageFile(fileName: string, root: string, rootPrefix: string): boolean {
  return fileName === `${root}/package.json` || fileName.startsWith(rootPrefix)
}

/** A scan of every file and a parse of every package.json: compute once, not per changed file. */
export function workspacePackages(
  files: WorkspaceFiles,
  targetOf: (fileName: string) => string | undefined,
) {
  const packages: WorkspacePackage[] = []
  const inputs = new Set<string>()
  for (const [fileName, text] of files) {
    if (!fileName.endsWith('/package.json')) continue
    const source = targetOf(fileName) ?? fileName
    inputs.add(fileName)
    inputs.add(source)
    // Read the same bytes as the compiler. A missing source exposes the link's own text.
    const name = packageJsonName(files.get(source) ?? text)
    if (name) packages.push({ mount: `/node_modules/${name}/`, root: directoryName(fileName) })
  }
  return { packages, inputs }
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

export function directoryName(fileName: string): string {
  const index = fileName.lastIndexOf('/')
  if (index <= 0) return '/'
  return fileName.slice(0, index)
}
