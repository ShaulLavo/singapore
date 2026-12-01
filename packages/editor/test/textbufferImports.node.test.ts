import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript-api'
import { describe, expect, test } from 'vitest'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const removedDirectory = path.join(root, 'packages/editor/src', 'pieceTable')

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'dist', '.turbo', 'coverage', '.astro'].includes(entry.name)) return []
    const filename = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(filename)
    return /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [filename] : []
  })
}

const wildcardPrefix = '@singapore-editor/textbuffer/' + 'internal/'

function candidateImports(source: string): ts.FileReference[] {
  // Escaped paths still need parsing; ordinary paths to this directory contain its name.
  if (!source.includes(path.basename(removedDirectory)) && !source.includes('\\')) return []
  return ts.preProcessFile(source, true, true).importedFiles
}

function retiredTextbufferImports(source: string): string[] {
  if (!source.includes('textbuffer') && !source.includes('\\')) return []
  return ts
    .preProcessFile(source, true, true)
    .importedFiles.map((imported) => imported.fileName)
    .filter((specifier) => specifier.startsWith(wildcardPrefix))
}

describe('direct textbuffer imports', () => {
  test('keeps escaped relative imports in the inventory', () => {
    const source = String.raw`import { x } from '../src/\u0070ieceTable'`
    expect(candidateImports(source).map((imported) => imported.fileName)).toEqual([
      '../src/pieceTable',
    ])
  })

  test('detects escaped retired textbuffer subpath imports and ignores comments', () => {
    const escaped = String.raw`import '@singapore-editor/textbuffer/\u0069nternal/buffers'`
    expect(retiredTextbufferImports(escaped)).toEqual([`${wildcardPrefix}buffers`])
    const commentOnly = `// formerly imported from '${wildcardPrefix}buffers'\nexport const ok = 1\n`
    expect(retiredTextbufferImports(commentOnly)).toEqual([])
  })

  test('does not restore an editor-local piece-table facade', () => {
    expect(existsSync(removedDirectory)).toBe(false)
  })

  function appendRemovedImports(violations: string[], filename: string, source: string) {
    for (const imported of candidateImports(source)) {
      if (!imported.fileName.startsWith('.')) continue
      const resolved = path.resolve(path.dirname(filename), imported.fileName)
      if (resolved === removedDirectory || resolved.startsWith(removedDirectory + path.sep)) {
        violations.push(path.relative(root, filename) + ': ' + imported.fileName)
      }
    }
  }

  test('has no source, test, or benchmark imports through the removed directory', () => {
    const violations: string[] = []
    for (const directory of ['packages', 'examples', 'scripts']) {
      for (const filename of sourceFiles(path.join(root, directory))) {
        const source = readFileSync(filename, 'utf8')
        appendRemovedImports(violations, filename, source)
      }
    }
    expect(violations).toEqual([])
  })

  test('does not export a textbuffer ./internal/* wildcard or import subpaths through it', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(root, 'packages/textbuffer/package.json'), 'utf8'),
    ) as { readonly exports: Record<string, unknown> }
    const wildcardExports = Object.keys(manifest.exports).filter((key) =>
      key.startsWith('./internal/'),
    )
    expect(wildcardExports).toEqual([])

    const allowedSmokeFile = path.join(root, 'packages/textbuffer/test/package-smoke.mjs')
    const violations: string[] = []
    for (const directory of ['packages', 'examples', 'scripts', 'site']) {
      for (const filename of sourceFiles(path.join(root, directory))) {
        if (filename === allowedSmokeFile) continue
        const source = readFileSync(filename, 'utf8')
        for (const specifier of retiredTextbufferImports(source)) {
          violations.push(`${path.relative(root, filename)}: ${specifier}`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})
