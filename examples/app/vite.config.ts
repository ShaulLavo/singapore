import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Alias } from 'vite'

type PackageExportTarget =
  | string
  | { readonly import?: string; readonly default?: string; readonly types?: string }

type PackageManifest = {
  readonly name: string
  readonly exports?: Readonly<Record<string, PackageExportTarget>>
}

const WORKSPACE_MANIFEST_URLS: readonly URL[] = [
  new URL('../../packages/collab/package.json', import.meta.url),
  new URL('../../packages/collaboration/package.json', import.meta.url),
  new URL('../../packages/core/package.json', import.meta.url),
  new URL('../../packages/diff/package.json', import.meta.url),
  new URL('../../packages/editor/package.json', import.meta.url),
  new URL('../../packages/find/package.json', import.meta.url),
  new URL('../../packages/gutters/package.json', import.meta.url),
  new URL('../../packages/highlighting/package.json', import.meta.url),
  new URL('../../packages/lsp/package.json', import.meta.url),
  new URL('../../packages/markdown/package.json', import.meta.url),
  new URL('../../packages/minimap/package.json', import.meta.url),
  new URL('../../packages/plugin-ui/package.json', import.meta.url),
  new URL('../../packages/react/package.json', import.meta.url),
  new URL('../../packages/scope-lines/package.json', import.meta.url),
  new URL('../../packages/singapore/package.json', import.meta.url),
  new URL('../../packages/spellcheck/package.json', import.meta.url),
  new URL('../../packages/textbuffer/package.json', import.meta.url),
  new URL('../../packages/tree-sitter/package.json', import.meta.url),
  new URL('../../packages/tree-sitter-languages/package.json', import.meta.url),
  new URL('../../packages/typescript-lsp/package.json', import.meta.url),
]

function exportTargetFile(target: PackageExportTarget): string | null {
  if (typeof target === 'string') return target
  return target.import ?? target.default ?? null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collectManifestAliases(manifestPath: string): Alias[] {
  const pkgDir = path.dirname(manifestPath)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as PackageManifest
  const aliases: Alias[] = []
  for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
    const targetFile = exportTargetFile(target)
    if (!targetFile) continue
    const specifier = subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`
    aliases.push({
      find: new RegExp(`^${escapeRegExp(specifier)}$`),
      replacement: path.resolve(pkgDir, targetFile),
    })
  }
  return aliases
}

function buildWorkspaceAliases(): Alias[] {
  return WORKSPACE_MANIFEST_URLS.flatMap((url) => collectManifestAliases(fileURLToPath(url)))
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [react()],
  resolve: {
    alias: buildWorkspaceAliases(),
  },
  optimizeDeps: {
    entries: ['index.html', 'collaboration.html', 'test/fixtures/source-browser.html'],
    include: [
      'react',
      'react-dom/client',
      'react/jsx-runtime',
      '@shaulavo/workbench',
      '@shaulavo/workbench/core',
      '@shaulavo/workbench/tree',
      '@shaulavo/workbench/editor/composer',
    ],
  },
  build: {
    modulePreload: {
      // WebKit logs unused-preload warnings for dynamic JS modulepreload links injected alongside
      // lazy import() calls; keep static HTML preloads and lazy CSS preloads intact.
      resolveDependencies: (_filename, deps, { hostType }) =>
        hostType === 'html' ? deps : deps.filter((dep) => dep.endsWith('.css')),
    },
    rollupOptions: {
      input: {
        app: fileURLToPath(new URL('./index.html', import.meta.url)),
        collaboration: fileURLToPath(new URL('./collaboration.html', import.meta.url)),
      },
    },
  },
  worker: {
    format: 'es',
  },
})
