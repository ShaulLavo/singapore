import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'

const packageRoot = fileURLToPath(new URL('../../packages/', import.meta.url))

export type PackageExports = Record<string, string | { types?: string }>

type PackageManifest = {
  name: string
  private?: boolean
  exports: PackageExports
}

export type DocumentedPackage = {
  directory: string
  name: string
  private?: boolean
  exports: PackageExports
  entryPoints: string[]
}

function readManifest(root: string, directory: string): PackageManifest {
  return JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8')) as PackageManifest
}

function documentedPackage(
  root: string,
  directory: string,
  manifest: PackageManifest,
): DocumentedPackage {
  const entryPoints = Object.entries(manifest.exports)
    .filter(
      ([name, target]) =>
        !name.includes('internal') &&
        !name.includes('*') &&
        typeof target !== 'string' &&
        target.types,
    )
    .map(([, target]) => resolve(root, directory, (target as { types: string }).types))
  return {
    directory,
    name: manifest.name,
    private: manifest.private,
    exports: manifest.exports,
    entryPoints,
  }
}

function siteDependencies(): Record<string, string> {
  const site = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  return site.dependencies ?? {}
}

/**
 * The site reads every documented package's `dist/*.d.ts`, and turbo builds a package before
 * `singapore-editor-site#build` only when the site depends on its workspace copy. A documented
 * package without that edge, or one that resolves from a registry, builds first only by luck.
 */
export function assertSiteDependencies(
  names: readonly string[],
  dependencies: Readonly<Record<string, string>>,
): void {
  const missing = names.filter(
    (name) => !Object.hasOwn(dependencies, name) || !dependencies[name].startsWith('workspace:'),
  )
  if (missing.length === 0) return
  throw new Error(
    `site/package.json must depend on ${missing.join(', ')} as "workspace:*": the site documents every public package from its built declarations, and turbo builds a package before singapore-editor-site#build only through a workspace dependency edge.`,
  )
}

/** Public editor packages in name order. Directories without a manifest and stray files are skipped. */
export function loadPackages(
  root: string = packageRoot,
  dependencies: Readonly<Record<string, string>> = siteDependencies(),
): DocumentedPackage[] {
  const packages = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, 'package.json')))
    .map((entry) => ({ directory: entry.name, manifest: readManifest(root, entry.name) }))
    // Private and foreign manifests may have no exports, so skip them before reading exports.
    .filter(({ manifest }) => !manifest.private && manifest.name.startsWith('@singapore-editor/'))
    .map(({ directory, manifest }) => documentedPackage(root, directory, manifest))
    .toSorted((left, right) => left.name.localeCompare(right.name))
  assertSiteDependencies(
    packages.map((entry) => entry.name),
    dependencies,
  )
  return packages
}
