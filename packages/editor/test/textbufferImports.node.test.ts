import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript-api'
import { describe, expect, test } from 'vitest'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const removedDirectory = path.join(root, 'packages/editor/src', 'pieceTable')

function sourceFiles(directory: string, includeMarkup = false): string[] {
  const pattern = includeMarkup ? /\.(?:ts|tsx|js|mjs|cjs|astro|mdx)$/ : /\.(?:ts|tsx|js|mjs|cjs)$/
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'dist', '.turbo', 'coverage', '.astro'].includes(entry.name)) return []
    const filename = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(filename, includeMarkup)
    return pattern.test(entry.name) ? [filename] : []
  })
}

const wildcardPrefix = '@singapore-editor/textbuffer/' + 'internal/'

function candidateImports(source: string): ts.FileReference[] {
  // Escaped paths still need parsing; ordinary paths to this directory contain its name.
  if (!source.includes(path.basename(removedDirectory)) && !source.includes('\\')) return []
  return ts.preProcessFile(source, true, true).importedFiles
}

function astroCodeBlocks(source: string): string[] {
  const blocks: string[] = []
  const frontmatter = source.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
  if (frontmatter?.[1]) blocks.push(frontmatter[1])
  for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (match[1]) blocks.push(match[1])
  }
  return blocks
}

function stripMdxFrontmatter(lines: readonly string[]): readonly string[] {
  if (lines[0]?.replace(/^\uFEFF/, '').trim() !== '---') return lines
  const closing = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  return closing === -1 ? lines : lines.slice(closing + 1)
}

function mdxCodeBlocks(source: string): string[] {
  const lines = stripMdxFrontmatter(source.split(/\r?\n/))
  const blocks: string[] = []
  let fence: { char: string; length: number } | null = null
  let current: string[] = []

  const flush = () => {
    if (current.length === 0) return
    blocks.push(current.join('\n'))
    current = []
  }

  for (const line of lines) {
    if (fence) {
      const close = line.match(/^[ \t]{0,3}(\x60{3,}|~{3,})[ \t]*$/)?.[1]
      if (close && close[0] === fence.char && close.length >= fence.length) fence = null
      continue
    }
    const open = line.match(/^[ \t]{0,3}(\x60{3,}(?=[^\x60]*$)|~{3,})/)?.[1]
    if (open) {
      flush()
      fence = { char: open[0]!, length: open.length }
      continue
    }
    if (/^\s*(?:import|export)\b/.test(line) || line.includes('import(')) {
      flush()
      current.push(line)
      continue
    }
    if (line.trim() === '') {
      flush()
      continue
    }
    if (current.length > 0) current.push(line)
  }
  flush()
  return blocks
}

function retiredImportsInScript(source: string): string[] {
  if (!source.includes('textbuffer') && !source.includes('\\')) return []
  return ts
    .preProcessFile(source, true, true)
    .importedFiles.map((imported) => imported.fileName)
    .filter((specifier) => specifier.startsWith(wildcardPrefix))
}

function retiredTextbufferImports(source: string, filename = 'module.ts'): string[] {
  if (!source.includes('textbuffer') && !source.includes('\\')) return []
  const extension = path.extname(filename).toLowerCase()
  if (extension === '.astro') return astroCodeBlocks(source).flatMap(retiredImportsInScript)
  if (extension === '.mdx') return mdxCodeBlocks(source).flatMap(retiredImportsInScript)
  return retiredImportsInScript(source)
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

  test('detects retired textbuffer imports in Astro frontmatter, scripts, and MDX modules', () => {
    const astroSource = [
      '---',
      `import '${wildcardPrefix}buffers'`,
      '---',
      '<div />',
      '<script>',
      `  const mod = await import('${wildcardPrefix}pieceTable')`,
      '  void mod',
      '</script>',
    ].join('\n')
    expect(retiredTextbufferImports(astroSource, 'Page.astro')).toEqual([
      `${wildcardPrefix}buffers`,
      `${wildcardPrefix}pieceTable`,
    ])

    const mdxSource = [
      '---',
      'title: Example',
      '---',
      `import '${wildcardPrefix}buffers'`,
      'import {',
      '  x,',
      `} from '${wildcardPrefix}pieceTable'`,
      '',
      "It's prose with an apostrophe.",
      '',
      '```ts',
      `import '${wildcardPrefix}fenced-example'`,
      '```',
      '',
      String.raw`import '@singapore-editor/textbuffer/\u0069nternal/escaped'`,
    ].join('\n')
    expect(retiredTextbufferImports(mdxSource, 'page.mdx')).toEqual([
      `${wildcardPrefix}buffers`,
      `${wildcardPrefix}pieceTable`,
      `${wildcardPrefix}escaped`,
    ])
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
      for (const filename of sourceFiles(path.join(root, directory), true)) {
        if (filename === allowedSmokeFile) continue
        const source = readFileSync(filename, 'utf8')
        for (const specifier of retiredTextbufferImports(source, filename)) {
          violations.push(`${path.relative(root, filename)}: ${specifier}`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})
