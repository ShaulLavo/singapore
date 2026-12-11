// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const distEntry = path.join(packageRoot, 'dist', 'index.js')

const WORKER_ENTRY_FILE = /\.worker-[^/]+\.js$/
const STATIC_FROM_IMPORT = /(?:^|[;}\n])\s*import\b[^;'"`]*?\bfrom\s*(['"`])([^'"`]+)\1/g
const SIDE_EFFECT_IMPORT = /(?:^|[;}\n])\s*import\s*(['"`])([^'"`]+)\1/g
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g

function extractImportSpecifiers(code: string): readonly string[] {
  const specifiers: string[] = []
  for (const pattern of [STATIC_FROM_IMPORT, SIDE_EFFECT_IMPORT, DYNAMIC_IMPORT]) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[2]
      if (specifier) specifiers.push(specifier)
    }
  }
  return specifiers
}

function backImportsInCode(
  file: string,
  code: string,
  entrySet: ReadonlySet<string>,
): readonly string[] {
  return extractImportSpecifiers(code)
    .filter((specifier) => entrySet.has(path.posix.basename(specifier)))
    .map((specifier) => `${file} -> ${specifier}`)
}

async function collectWorkerEntryBackImports(assetsDir: string): Promise<{
  readonly workerEntries: readonly string[]
  readonly subChunks: readonly string[]
  readonly violations: readonly string[]
}> {
  const files = (await readdir(assetsDir)).filter((name) => name.endsWith('.js')).toSorted()
  const workerEntries = files.filter((name) => WORKER_ENTRY_FILE.test(name))
  const entrySet = new Set(workerEntries)
  const subChunks = files.filter((name) => !entrySet.has(name))
  const violations: string[] = []

  for (const file of subChunks) {
    const code = await readFile(path.join(assetsDir, file), 'utf8')
    violations.push(...backImportsInCode(file, code, entrySet))
  }
  return { workerEntries, subChunks, violations }
}

async function buildStockConsumerApp(tempDir: string): Promise<string> {
  await writeFile(
    path.join(tempDir, 'index.html'),
    '<!doctype html><script type="module" src="/entry.js"></script>\n',
  )
  await writeFile(
    path.join(tempDir, 'entry.js'),
    [
      `import { createTreeSitterWorkerOwner } from ${JSON.stringify(distEntry)}`,
      'globalThis.__owner = createTreeSitterWorkerOwner()',
    ].join('\n'),
  )
  await build({
    root: tempDir,
    configFile: false,
    logLevel: 'silent',
    worker: { format: 'es' },
  })
  return path.join(tempDir, 'dist', 'assets')
}

describe('Tree-sitter worker production bundle invariants', () => {
  it('emits zero worker sub-chunk back-imports to the worker entry in a stock Vite ES build', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'singapore-worker-invariant-'))
    try {
      const assetsDir = await buildStockConsumerApp(tempDir)
      const { workerEntries, subChunks, violations } =
        await collectWorkerEntryBackImports(assetsDir)

      expect(workerEntries.some((file) => file.startsWith('treeSitter.worker-'))).toBe(true)
      expect(subChunks.some((file) => file.includes('treeSitterWorkerMain-'))).toBe(true)
      expect(subChunks.some((file) => file.includes('scopeCompat-'))).toBe(true)
      expect(subChunks.some((file) => file.includes('markdown-'))).toBe(true)
      expect(violations).toEqual([])
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
