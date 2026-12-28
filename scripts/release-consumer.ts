import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import shikiInventory from './fixtures/shiki-cutover-inventory.json'
import {
  parseGrammarCoverage,
  type GrammarCoverageManifest,
} from './release-consumer/coverage-manifest'

const root = path.resolve(import.meta.dirname, '..')

export async function releaseConsumerTools(): Promise<Record<string, string>> {
  const typescript = await installedVersion('node_modules/typescript/package.json')
  const vite = await installedVersion('node_modules/vite/package.json')
  const playwright = await installedVersion(
    'packages/tree-sitter/node_modules/@playwright/test/package.json',
  )
  const runtime: unknown = JSON.parse(
    await readFile(path.join(root, 'packages/tree-sitter/package.json'), 'utf8'),
  )
  if (!runtime || typeof runtime !== 'object' || !('devDependencies' in runtime))
    throw new Error('Missing parser dependencies')
  // The grammar fixture initializes a parser of its own, independently of the editor worker.
  const dependencies = runtime.devDependencies
  if (
    !dependencies ||
    typeof dependencies !== 'object' ||
    !('web-tree-sitter' in dependencies) ||
    typeof dependencies['web-tree-sitter'] !== 'string'
  )
    throw new Error('Missing parser runtime pin')
  return {
    vite,
    typescript,
    '@playwright/test': playwright,
    'web-tree-sitter': dependencies['web-tree-sitter'],
  }
}

export async function readGrammarCoverage(
  file = path.join(root, 'scripts/fixtures/grammar-coverage.json'),
): Promise<GrammarCoverageManifest> {
  return parseGrammarCoverage(JSON.parse(await readFile(file, 'utf8')))
}

export async function prepareBrowserConsumer(
  consumer: string,
  requestedCoverage?: GrammarCoverageManifest,
): Promise<void> {
  const grammarCoverage = requestedCoverage ?? (await readGrammarCoverage())
  const shikiIdentifiers = Array.from(
    new Set(shikiInventory.languages.flat().concat(shikiInventory.editorAliases)),
  )
  await writeFile(
    path.join(consumer, 'coverage-input.ts'),
    [
      "import type { GrammarCoverageManifest } from './coverage-manifest'",
      `export const grammarCoverage: GrammarCoverageManifest = ${JSON.stringify(grammarCoverage)}`,
      `export const shikiIdentifiers: readonly string[] = ${JSON.stringify(shikiIdentifiers)}`,
    ].join('\n'),
  )
  await cp(path.join(root, 'scripts/release-consumer'), consumer, { recursive: true })
  const fixtures = path.join(root, 'packages/tree-sitter-languages/test/fixtures')
  await cp(path.join(fixtures, 'native.ts'), path.join(consumer, 'native.ts'))
  await cp(path.join(fixtures, 'sql.ts'), path.join(consumer, 'sql.ts'))
  await prepareNoticeInventory(consumer)
  await writeFile(
    path.join(consumer, 'vite.config.mjs'),
    `export default { logLevel: 'warn', worker: { format: 'es' } }\n`,
  )
  await writeFile(
    path.join(consumer, 'index.html'),
    '<!doctype html><html><body><script type="module" src="/main.ts"></script></body></html>\n',
  )
}

export async function duplicateInstalledTreeSitter(consumer: string): Promise<void> {
  const scope = path.join(consumer, 'node_modules', '@singapore-editor')
  const original = path.join(scope, 'tree-sitter')
  const copy = path.join(scope, 'tree-sitter-copy')
  await mkdir(copy)
  await cp(path.join(original, 'package.json'), path.join(copy, 'package.json'))
  await cp(path.join(original, 'dist'), path.join(copy, 'dist'), { recursive: true })
}

async function prepareNoticeInventory(consumer: string): Promise<void> {
  const languagePackage = path.join(root, 'packages/tree-sitter-languages')
  const files = ['NOTICE'].concat(
    (await readdir(path.join(languagePackage, 'notices'))).map((name) => `notices/${name}`),
  )
  const inventory: Record<string, string> = {}
  for (const file of files.toSorted()) {
    const content = await readFile(path.join(languagePackage, file))
    inventory[file] = createHash('sha256').update(content).digest('hex')
  }
  await writeFile(path.join(consumer, 'notices.expected.json'), JSON.stringify(inventory))
}

async function installedVersion(relativePath: string): Promise<string> {
  const manifest: unknown = JSON.parse(await readFile(path.join(root, relativePath), 'utf8'))
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('version' in manifest) ||
    typeof manifest.version !== 'string'
  )
    throw new Error(`Missing installed tool version: ${relativePath}`)
  return manifest.version
}
