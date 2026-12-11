import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, relative, resolve, sep } from 'node:path'
import type { Plugin } from 'vite'

export type RuntimePackage = {
  name: string
  directory: string
  sourceDirectory: string
  buildDirectory: string
}

export function recordRuntime(
  root: string,
  ids: Set<string>,
  assets: Set<string>,
  chunks: Set<string>,
): Plugin {
  return {
    name: 'stress-runtime-graph',
    moduleParsed(info) {
      ids.add(info.id)
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') {
          chunks.add(output.fileName)
          continue
        }
        for (const source of output.originalFileNames) assets.add(resolve(root, source))
      }
    },
  }
}

const inside = (root: string, path: string) => path === root || path.startsWith(root + sep)
const ownedFile = (root: string, path: string) =>
  inside(root, path) && !relative(root, path).split(sep).includes('node_modules')
const codeExtensions = new Set(['.js', '.mjs', '.css', '.html', '.map'])

async function files(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => resolve(entry.parentPath, entry.name))
}

// Chained package maps can name a file at the wrong directory depth. Such a path is rebased onto the
// allowed root whose directory name it contains, and only a file that exists there counts.
async function existingSource(path: string, roots: readonly string[]) {
  if (await stat(path).catch(() => null)) return path
  for (const root of roots) {
    const marker = `${sep}${basename(root)}${sep}`
    const at = path.lastIndexOf(marker)
    if (at < 0) continue
    const rebased = resolve(root, path.slice(at + marker.length))
    if (await stat(rebased).catch(() => null)) return rebased
  }
  return path
}

const sha256 = async (path: string) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')

// Modules and copied assets must resolve to the bytes covered by their source receipts.
export async function verifyRuntimeGraph({
  ids,
  assetPaths = [],
  chunks = new Set(),
  outDir,
  instrumentRoot,
  packages,
  receiptRoots,
}: {
  ids: Iterable<string>
  assetPaths?: Iterable<string>
  chunks?: ReadonlySet<string>
  outDir: string
  instrumentRoot: string
  packages: readonly RuntimePackage[]
  receiptRoots: readonly string[]
}) {
  const instrument = await realpath(instrumentRoot)
  const roots = Array.from(new Set(await Promise.all(receiptRoots.map((root) => realpath(root)))))
  const packageRoots = await Promise.all(
    packages.map(async (pkg) => {
      const directory = await realpath(pkg.directory)
      const build = resolve(directory, relative(pkg.directory, pkg.buildDirectory))
      return {
        name: pkg.name,
        directory,
        sourceDirectory: resolve(directory, relative(pkg.directory, pkg.sourceDirectory)),
        buildDirectory: await realpath(build).catch(() => build),
      }
    }),
  )
  const packageRoot = (path: string) =>
    packageRoots.find(
      ({ directory, sourceDirectory, buildDirectory }) =>
        path === resolve(directory, 'package.json') ||
        ownedFile(sourceDirectory, path) ||
        ownedFile(buildDirectory, path),
    )
  const receiptRoot = (path: string) => roots.find((root) => ownedFile(root, path))
  const allowed = (path: string) =>
    ownedFile(instrument, path) ||
    packageRoot(path) !== undefined ||
    receiptRoot(path) !== undefined
  const escaped = new Set<string>()
  const usedRoots = new Set<string>()
  const usedPackages = new Map<string, RuntimePackage>()
  const packageFiles = packageRoots.flatMap(({ buildDirectory, sourceDirectory }) => [
    buildDirectory,
    sourceDirectory,
  ])
  const sourceRoots = [instrument].concat(
    packageRoots.map(({ directory }) => directory),
    roots,
  )
  let modules = 0
  // Read the hidden maps as well, including sources of prebuilt workers.
  const sources = new Set(ids)
  for (const map of (await files(outDir)).filter((path) => path.endsWith('.map'))) {
    const { sourceRoot = '', sources: mapped = [] }: { sourceRoot?: string; sources?: string[] } =
      JSON.parse(await readFile(map, 'utf8'))
    for (const source of mapped)
      sources.add(await existingSource(resolve(dirname(map), sourceRoot, source), sourceRoots))
  }
  for (const id of sources) {
    const path = id.split('?')[0]
    if (id.startsWith('\0') || !path.startsWith('/')) continue
    const real = await realpath(path).catch(() => path)
    modules++
    if (!allowed(real)) escaped.add(real)
    const pkg = packageRoot(real)
    if (pkg) usedPackages.set(pkg.name, pkg)
    const root = receiptRoot(real)
    if (root) usedRoots.add(root)
  }
  for (const path of assetPaths) {
    const real = await realpath(path).catch(() => path)
    if (!allowed(real)) escaped.add(real)
    const pkg = packageRoot(real)
    if (pkg) usedPackages.set(pkg.name, pkg)
  }
  const assets: { file: string; sha256: string; source: string | null }[] = []
  // A generated facade may have no map. Assets and copied scripts still need an exact source.
  const output = await files(outDir)
  const mapped = new Set(
    output.filter((path) => path.endsWith('.map')).map((path) => path.slice(0, -4)),
  )
  const emitted = output.filter(
    (path) =>
      !codeExtensions.has(extname(path)) ||
      (['.js', '.mjs'].includes(extname(path)) &&
        !mapped.has(path) &&
        !chunks.has(relative(outDir, path).split(sep).join('/'))),
  )
  if (emitted.length) {
    await traceAssets(emitted, packageFiles.concat(roots), allowed, outDir, assets, escaped)
  }
  const receiptPackagesUsed = await Promise.all(
    Array.from(
      usedRoots,
      async (root) => JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')).name,
    ),
  )
  return {
    modules,
    packagesUsed: Array.from(usedPackages.values()).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    ),
    receiptPackagesUsed: receiptPackagesUsed.toSorted(),
    assets,
    escaped: Array.from(escaped),
  }
}

async function traceAssets(
  emitted: readonly string[],
  roots: readonly string[],
  allowed: (path: string) => unknown,
  outDir: string,
  assets: { file: string; sha256: string; source: string | null }[],
  escaped: Set<string>,
) {
  const sizes = new Map<number, string[]>()
  const emittedSizes = new Map<string, number>()
  for (const path of emitted) {
    const { size } = await stat(path)
    sizes.set(size, [])
    emittedSizes.set(path, size)
  }
  for (const root of roots) {
    for (const path of await files(root)) {
      const real = await realpath(path)
      if (!allowed(real)) continue
      const size = (await stat(path)).size
      sizes.get(size)?.push(real)
    }
  }
  for (const path of emitted) {
    const hash = await sha256(path)
    const candidates = sizes.get(emittedSizes.get(path) ?? -1) ?? []
    let source = null
    for (const candidate of candidates) if ((await sha256(candidate)) === hash) source ??= candidate
    assets.push({ file: relative(outDir, path), sha256: hash, source })
    if (!source) escaped.add(`asset ${relative(outDir, path)}`)
  }
}
