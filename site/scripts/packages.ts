import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const root = fileURLToPath(new URL('../../packages/', import.meta.url))
const site = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  dependencies?: Record<string, string>
}

export type PackageExports = Record<string, string | { types?: string }>

type PackageManifest = {
  name: string
  private?: boolean
  exports: PackageExports
}

export const packages = readdirSync(root)
  .map((directory) => {
    const manifest = JSON.parse(
      readFileSync(`${root}/${directory}/package.json`, 'utf8'),
    ) as PackageManifest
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
  })
  .filter((entry) => !entry.private && entry.name.startsWith('@singapore-editor/'))
  .sort((left, right) => left.name.localeCompare(right.name))

/**
 * The site reads every documented package's `dist/*.d.ts`, and turbo builds a package before
 * `singapore-editor-site#build` only when the site depends on it. A documented package without
 * that edge builds first only by luck of scheduling.
 */
export function assertSiteDependencies(
  names: readonly string[],
  dependencies: Readonly<Record<string, string>>,
): void {
  const missing = names.filter((name) => !Object.hasOwn(dependencies, name))
  if (missing.length === 0) return
  throw new Error(
    `site/package.json must depend on ${missing.join(', ')}: the site documents every public package from its built declarations, and turbo builds a package before singapore-editor-site#build only through a dependency edge.`,
  )
}

assertSiteDependencies(
  packages.map((entry) => entry.name),
  site.dependencies ?? {},
)
