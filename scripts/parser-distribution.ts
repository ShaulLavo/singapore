import { cp, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const MARKDOWN = 'tree-sitter-md'
const RUNTIME = 'web-tree-sitter'
const SCOPE = '@shaulavo/tree-sitter-scope-compat'

// Vite bundles the pinned parser and extensions in the worker. Keep their type references
// local too, so neither the installer nor TypeScript needs to fetch a Git dependency.
export async function includeParserFiles(name: string, directory: string): Promise<void> {
  const treeSitter = name === '@singapore-editor/tree-sitter'
  if (!treeSitter && name !== '@singapore-editor/markdown') return
  const dist = path.join(directory, 'dist')
  const installed = path.join(directory, 'node_modules')
  const vendor = path.join(dist, 'vendor')

  async function copy(pkg: string, file: string) {
    await cp(path.join(installed, pkg, file), path.join(vendor, pkg, file), { recursive: true })
  }

  for (const file of ['LICENSE', 'NOTICE.md', 'licenses']) await copy(MARKDOWN, file)
  if (!treeSitter) return
  for (const pkg of [RUNTIME, SCOPE]) await copy(pkg, 'LICENSE')
  for (const file of ['web-tree-sitter.d.ts', 'web-tree-sitter.d.cts', 'web-tree-sitter.d.cts.map'])
    await copy(RUNTIME, file)
  for (const [pkg, folder] of [
    [MARKDOWN, 'js'],
    [SCOPE, 'dist'],
  ] as const) {
    const files = await readdir(path.join(installed, pkg, folder))
    for (const file of files.filter((entry) => entry.endsWith('.d.ts')))
      await copy(pkg, path.join(folder, file))
  }

  const entries = new Map([
    [MARKDOWN, path.join(vendor, MARKDOWN, 'js/index.js')],
    [RUNTIME, path.join(vendor, RUNTIME, 'web-tree-sitter.js')],
    [SCOPE, path.join(vendor, SCOPE, 'dist/index.js')],
  ])
  for (const file of await readdir(dist, { recursive: true })) {
    if (!file.endsWith('.d.ts')) continue
    const target = path.join(dist, file)
    const before = await readFile(target, 'utf8')
    const after = before.replace(
      /(\bfrom\s+|\bimport\()(['"])([^'"]+)\2/g,
      (match, prefix, quote, id) => {
        const entry = entries.get(id)
        if (!entry) return match
        const relative = path.relative(path.dirname(target), entry).split(path.sep).join('/')
        return prefix + quote + (relative.startsWith('.') ? relative : './' + relative) + quote
      },
    )
    if (before !== after) await writeFile(target, after)
  }
}
