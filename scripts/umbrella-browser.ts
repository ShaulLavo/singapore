import { copyFile, readdir, readFile, writeFile } from 'node:fs/promises'
import path, { join } from 'node:path'
import { build } from 'vite'

const fixtures = join(import.meta.dirname, 'fixtures', 'umbrella')
const WORKER_ENTRY_FILE = /\.worker-[^/]+\.js$/
const STATIC_FROM_IMPORT = /(?:^|[;}\n])\s*import\b[^;'"`]*?\bfrom\s*(['"`])([^'"`]+)\1/g
const SIDE_EFFECT_IMPORT = /(?:^|[;}\n])\s*import\s*(['"`])([^'"`]+)\1/g
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g

export async function buildPackedUmbrellaBrowser(
  root: string,
  framework: 'react' | 'solid',
): Promise<void> {
  await copyFile(join(fixtures, 'entry.mjs'), join(root, 'entry.mjs'))
  await copyFile(join(fixtures, `${framework}.mjs`), join(root, 'framework.mjs'))
  await writeFile(
    join(root, 'index.html'),
    [
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>Singapore fixture</title>',
      '<style>main{max-width:600px}main:not([data-composer])>div{height:220px}</style>',
      '<main></main><script type="module" src="/entry.mjs"></script>',
    ].join('\n'),
  )
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    worker: { format: 'es' },
  })
  await assertNoWorkerEntryBackImports(join(root, 'dist', 'assets'))
}

async function assertNoWorkerEntryBackImports(assetsDir: string): Promise<void> {
  const files = (await readdir(assetsDir)).filter((name) => name.endsWith('.js'))
  const workerEntries = new Set(files.filter((name) => WORKER_ENTRY_FILE.test(name)))
  if (workerEntries.size === 0) return

  const violations: string[] = []
  for (const file of files) {
    if (workerEntries.has(file)) continue
    const code = await readFile(join(assetsDir, file), 'utf8')
    for (const specifier of moduleImportSpecifiers(code)) {
      const target = path.posix.basename(specifier)
      if (workerEntries.has(target)) violations.push(`${file} -> ${specifier}`)
    }
  }
  if (violations.length === 0) return
  throw new Error(
    `Worker sub-chunks must not import a worker entry chunk:\n${violations.join('\n')}`,
  )
}

function moduleImportSpecifiers(code: string): readonly string[] {
  const specifiers: string[] = []
  for (const pattern of [STATIC_FROM_IMPORT, SIDE_EFFECT_IMPORT, DYNAMIC_IMPORT]) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[2]
      if (specifier) specifiers.push(specifier)
    }
  }
  return specifiers
}

export async function copyUmbrellaBrowserDriver(to: string): Promise<string> {
  const driver = join(to, 'umbrella-browser.mjs')
  await copyFile(join(fixtures, 'browser.mjs'), driver)
  return driver
}
