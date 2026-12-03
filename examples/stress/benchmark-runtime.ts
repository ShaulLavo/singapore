import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Route } from '@playwright/test'
import { build, type Plugin } from 'vite'
import { recordRuntime, verifyRuntimeGraph, type RuntimePackage } from './runtime-graph.ts'

type PackageAlias = { find: RegExp; replacement: string; reason?: string }
type FrozenSet = {
  directory: string
  aliases: readonly PackageAlias[]
  manifest: {
    packages: readonly { folder: string; name: string }[]
    external: { packages: readonly { root: string }[] }
  }
}

type BenchmarkRuntime =
  | {
      layout: 'combined' | 'split'
      kind: 'frozen'
      packages: readonly RuntimePackage[]
      aliases: readonly PackageAlias[]
      receiptRoots: readonly string[]
    }
  | {
      layout: 'split'
      kind: 'workspace'
      packages: readonly RuntimePackage[]
      aliases: readonly PackageAlias[]
      receiptRoots: readonly string[]
    }

function runtimePackage(
  directory: string,
  name: string,
  buildDirectory = resolve(directory, 'dist'),
) {
  return { directory, name, sourceDirectory: resolve(directory, 'src'), buildDirectory }
}

export function frozenBenchmarkRuntime(set: FrozenSet): BenchmarkRuntime {
  const packages = set.manifest.packages.map(({ folder, name }) =>
    runtimePackage(resolve(set.directory, folder), name),
  )
  return {
    kind: 'frozen',
    layout: packages.some(({ name }) => name === '@singapore-editor/dom') ? 'split' : 'combined',
    packages,
    aliases: set.aliases,
    receiptRoots: set.manifest.external.packages.map(({ root }) => root),
  }
}

export async function workspaceBenchmarkRuntime({
  directory,
  folders,
  receiptRoots,
  aliases = [],
  coreDirectory = resolve(directory, 'core'),
  coreDist = resolve(coreDirectory, 'dist'),
}: {
  directory: string
  folders: readonly string[]
  receiptRoots: readonly string[]
  aliases?: readonly PackageAlias[]
  coreDirectory?: string
  coreDist?: string
}): Promise<BenchmarkRuntime> {
  const packages = await Promise.all(
    folders.map(async (folder) => {
      const path = resolve(directory, folder)
      const manifest: unknown = JSON.parse(await readFile(resolve(path, 'package.json'), 'utf8'))
      if (
        !manifest ||
        typeof manifest !== 'object' ||
        !('name' in manifest) ||
        typeof manifest.name !== 'string'
      )
        throw new Error(`Invalid benchmark package manifest: ${path}`)
      if (manifest.name === '@singapore-editor/core')
        return runtimePackage(coreDirectory, manifest.name, coreDist)
      return runtimePackage(path, manifest.name)
    }),
  )
  const core = packages.find(({ name }) => name === '@singapore-editor/core')
  if (!core) throw new Error('The benchmark workspace requires @singapore-editor/core')
  return { kind: 'workspace', layout: 'split', packages, aliases, receiptRoots }
}

export async function benchmarkPackageFolders(directory: string) {
  return (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
}

const combinedEditor = `
import '@singapore-editor/core/style.css'
export {
  Editor,
  createEditorDocumentAnalysis,
  createEditorPreparedDocument,
  createEditorStructuralOperation,
} from '@singapore-editor/core/editor'
export { createEmptySyntaxResult } from '@singapore-editor/core/syntax'
export {
  createBracketMatchPlugin,
  createDocumentLinkPlugin,
  createMergeConflictPlugin,
  createOccurrenceHighlightPlugin,
} from '@singapore-editor/core'
export { createEditorBufferSession, createEditorTextBuffer, pointToOffset } from '@singapore-editor/core/document'
export { editorThemeFromVscodeTheme as importVscodeTheme } from '@singapore-editor/core/rendering'
export { createLanguageServerDocument } from '@singapore-editor/lsp-plugin'
export { createError } from '@singapore-editor/core/logging/evlog'
export function registerBenchmarkSyntax(context, operation) {
  return context.registerSyntaxProvider({ operation })
}
`

function benchmarkImports(runtime: BenchmarkRuntime, root: string): Plugin {
  const editor = resolve(root, 'src/benchmarkEditor.ts')
  const languageTools = resolve(root, 'src/benchmarkLanguageTools.ts')
  return {
    name: 'stress-benchmark-imports',
    enforce: 'pre',
    async load(id) {
      if (runtime.layout === 'combined' && id === editor) return combinedEditor
      if (runtime.kind !== 'frozen' || id !== languageTools) return null
      const core = runtime.aliases.find(({ find }) => find.test('@singapore-editor/core'))
      if (!core || core.reason) this.error('Missing frozen core entry for language tooling')

      const exports = await import(pathToFileURL(core.replacement).href)
      const themeImport =
        typeof exports.importVscodeTheme === 'function'
          ? 'importVscodeTheme'
          : 'editorThemeFromVscodeTheme'
      if (typeof exports[themeImport] !== 'function')
        this.error('Missing frozen VS Code theme converter')
      const hasLspEditor = runtime.aliases.some(
        ({ find, reason }) => !reason && find.test('@singapore-editor/lsp/editor'),
      )
      const lsp = hasLspEditor ? '@singapore-editor/lsp/editor' : '@singapore-editor/lsp-plugin'
      return `
export { ${themeImport} as importVscodeTheme } from '@singapore-editor/core'
export { createLanguageServerDocument } from '${lsp}'
`
    },
    async resolveId(id, importer, options) {
      if (!id.startsWith('@singapore-editor/')) return null
      const alias = runtime.aliases.find(({ find }) => find.test(id))
      if (!alias && runtime.kind === 'workspace') return null
      if (!alias) this.error(`Missing frozen export: ${id} (imported by ${importer ?? 'entry'})`)
      if (alias.reason) this.error(`Skipped frozen export: ${id}. ${alias.reason}`)
      const resolved = await this.resolve(id.replace(alias.find, alias.replacement), importer, {
        ...options,
        skipSelf: true,
      })
      if (!resolved) this.error(`Missing benchmark export: ${id}`)
      return resolved
    },
  }
}

export async function buildBenchmarkRuntime({
  root,
  outDir,
  runtime,
  receiptRoots,
  entry,
  profile,
}: {
  root: string
  outDir: string
  runtime: BenchmarkRuntime
  receiptRoots: readonly string[]
  entry?: string
  profile?: Plugin
}) {
  const modules = new Set<string>()
  const assetPaths = new Set<string>()
  const chunks = new Set<string>()
  const plugins = () => [
    benchmarkImports(runtime, root),
    recordRuntime(root, modules, assetPaths, chunks),
  ]
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: profile ? plugins().concat(profile) : plugins(),
    worker: { format: 'es', plugins },
    build: {
      outDir,
      emptyOutDir: true,
      minify: !profile,
      sourcemap: profile ? true : 'hidden',
      ...(entry ? { rollupOptions: { input: resolve(root, entry) } } : {}),
      assetsInlineLimit(file) {
        assetPaths.add(file)
        return undefined
      },
    },
  })
  const graph = await verifyRuntimeGraph({
    ids: modules,
    assetPaths,
    chunks,
    outDir,
    instrumentRoot: root,
    packages: runtime.packages,
    receiptRoots: runtime.receiptRoots.concat(receiptRoots),
  })
  if (graph.escaped.length)
    throw new Error(
      `Bundled runtime escapes selected packages and receipts: ${graph.escaped.slice(0, 5).join(', ')}`,
    )
  return graph
}

/**
 * A fresh scratch directory for one benchmark run, named `/work/tmp/<prefix>XXXXXX`.
 * NOT-PORTABLE: benchmark scratch lives on the /work volume.
 */
export async function createBenchmarkScratch(prefix: string): Promise<string> {
  const template = resolve('/work/tmp', prefix)
  await mkdir(dirname(template), { recursive: true })
  return mkdtemp(template)
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
}

/**
 * Answers a benchmark page's request from the build in `directory`: `/` is its `index.html`, a path
 * that leaves the directory is aborted, and a missing file is a 404 that names it.
 */
export async function serveBenchmarkAsset(route: Route, directory: string): Promise<void> {
  const pathname = decodeURIComponent(new URL(route.request().url()).pathname)
  const file = resolve(directory, '.' + (pathname === '/' ? '/index.html' : pathname))
  if (!file.startsWith(directory + sep)) return route.abort()

  let body: Buffer
  try {
    body = await readFile(file)
  } catch {
    return route.fulfill({ status: 404, body: `Missing benchmark asset: ${pathname}` })
  }
  return route.fulfill({
    body,
    contentType: CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
  })
}
