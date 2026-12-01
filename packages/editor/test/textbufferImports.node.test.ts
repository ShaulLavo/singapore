import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript-api'
import { describe, expect, test } from 'vitest'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const removedDirectory = path.join(root, 'packages/editor/src', 'pieceTable')
const wildcardPrefix = '@singapore-editor/textbuffer/' + 'internal/'

const siteRequire = createRequire(path.join(root, 'site', 'package.json'))
const astroRequire = createRequire(siteRequire.resolve('astro'))

type AstroCompiler = {
  readonly parse: (source: string) => { readonly ast: unknown }
}

type MdxNode = {
  readonly type?: string
  readonly value?: unknown
  readonly children?: readonly MdxNode[]
  readonly attributes?: readonly MdxNode[]
}

type MdxParser = {
  readonly parse: (source: string) => MdxNode
}

const astroCompiler = (await import(
  pathToFileURL(astroRequire.resolve('@astrojs/compiler-rs')).href
)) as AstroCompiler

const [{ unified }, { default: remarkParse }, { default: remarkMdx }] = (await Promise.all([
  import(pathToFileURL(siteRequire.resolve('unified')).href),
  import(pathToFileURL(siteRequire.resolve('remark-parse')).href),
  import(pathToFileURL(siteRequire.resolve('remark-mdx')).href),
])) as [
  { readonly unified: () => { use: (plugin: unknown) => unknown } },
  { readonly default: unknown },
  { readonly default: unknown },
]

const mdxParser = (unified().use(remarkParse) as { use: (plugin: unknown) => MdxParser }).use(
  remarkMdx,
)

function sourceFiles(directory: string, includeMarkup = false): string[] {
  const pattern = includeMarkup ? /\.(?:ts|tsx|js|mjs|cjs|astro|mdx)$/ : /\.(?:ts|tsx|js|mjs|cjs)$/
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'dist', '.turbo', 'coverage', '.astro'].includes(entry.name)) return []
    const filename = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(filename, includeMarkup)
    return pattern.test(entry.name) ? [filename] : []
  })
}

function candidateImports(source: string): ts.FileReference[] {
  // Escaped paths still need parsing; ordinary paths to this directory contain its name.
  if (!source.includes(path.basename(removedDirectory)) && !source.includes('\\')) return []
  return ts.preProcessFile(source, true, true).importedFiles
}

function staticStringValue(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null
  const record = node as Record<string, unknown>
  if (record.type === 'Literal' && typeof record.value === 'string') return record.value
  if (record.type !== 'TemplateLiteral') return null
  const expressions = record.expressions
  const quasis = record.quasis
  if (!Array.isArray(expressions) || expressions.length !== 0 || !Array.isArray(quasis)) return null
  const first = quasis[0] as { readonly value?: { readonly cooked?: unknown } } | undefined
  return typeof first?.value?.cooked === 'string' ? first.value.cooked : null
}

function specifierFromEstreeNode(record: Record<string, unknown>): string | null {
  const type = record.type
  if (
    type === 'ImportDeclaration' ||
    type === 'ExportNamedDeclaration' ||
    type === 'ExportAllDeclaration' ||
    type === 'ImportExpression'
  ) {
    return staticStringValue(record.source)
  }
  if (type === 'TSExternalModuleReference') return staticStringValue(record.expression)
  if (type === 'TSImportType') {
    const arg = record.argument as { readonly literal?: unknown } | undefined
    return staticStringValue(record.source) ?? staticStringValue(arg?.literal)
  }
  if (type !== 'CallExpression') return null
  const callee = record.callee as { readonly type?: string; readonly name?: string } | undefined
  if (callee?.type !== 'Identifier' || callee.name !== 'require') return null
  const args = record.arguments
  return Array.isArray(args) && args.length > 0 ? staticStringValue(args[0]) : null
}

function collectAstroSpecifiers(rootNode: unknown): string[] {
  const specifiers: string[] = []
  const stack: unknown[] = [rootNode]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || typeof current !== 'object') continue
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item)
      continue
    }
    const record = current as Record<string, unknown>
    if (record.type === 'AstroComment') continue
    const specifier = specifierFromEstreeNode(record)
    if (specifier) specifiers.push(specifier)
    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') stack.push(value)
    }
  }
  return specifiers
}

function stripMdxFrontmatter(source: string): string {
  const normalized = source.replace(/^\uFEFF/, '')
  const match = normalized.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/)
  return match ? normalized.slice(match[0].length) : normalized
}

const MDX_SCRIPT_NODE_TYPES = new Set([
  'mdxjsEsm',
  'mdxFlowExpression',
  'mdxTextExpression',
  'mdxJsxAttributeValueExpression',
  'mdxJsxExpressionAttribute',
])

function collectMdxScriptSnippets(rootNode: MdxNode): string[] {
  const snippets: string[] = []
  const stack: MdxNode[] = [rootNode]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (node.type && MDX_SCRIPT_NODE_TYPES.has(node.type) && typeof node.value === 'string') {
      snippets.push(node.value)
    }
    if (node.value && typeof node.value === 'object') stack.push(node.value as MdxNode)
    if (node.attributes) {
      for (const attribute of node.attributes) stack.push(attribute)
    }
    if (node.children) {
      for (const child of node.children) stack.push(child)
    }
  }
  return snippets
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
  if (extension === '.astro') {
    const { ast } = astroCompiler.parse(source)
    return collectAstroSpecifiers(ast).filter((specifier) => specifier.startsWith(wildcardPrefix))
  }
  if (extension === '.mdx') {
    const tree = mdxParser.parse(stripMdxFrontmatter(source))
    return collectMdxScriptSnippets(tree).flatMap(retiredImportsInScript)
  }
  return retiredImportsInScript(source)
}

function appendRetiredImports(violations: string[], filename: string): void {
  const source = readFileSync(filename, 'utf8')
  for (const specifier of retiredTextbufferImports(source, filename)) {
    violations.push(`${path.relative(root, filename)}: ${specifier}`)
  }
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

  test('detects retired textbuffer imports in Astro frontmatter, scripts, and expressions while ignoring HTML comments', () => {
    const astroSource = [
      '---',
      String.raw`import '@singapore-editor/textbuffer/\u0069nternal/buffers'`,
      `type Piece = import('${wildcardPrefix}piece-type').Piece`,
      '---',
      `<!-- <script>import '${wildcardPrefix}commented'</script> -->`,
      `<div>{await import('${wildcardPrefix}expr')}</div>`,
      '<script>',
      `  const mod = await import('${wildcardPrefix}pieceTable')`,
      '  void mod',
      '</script >',
    ].join('\n')
    expect(retiredTextbufferImports(astroSource, 'Page.astro').sort()).toEqual(
      [
        `${wildcardPrefix}buffers`,
        `${wildcardPrefix}expr`,
        `${wildcardPrefix}piece-type`,
        `${wildcardPrefix}pieceTable`,
      ].sort(),
    )
  })

  test('detects retired textbuffer imports in MDX modules while ignoring comments and nested fenced blocks', () => {
    const fence = '\x60\x60\x60'
    const mdxSource = [
      '---',
      'title: Example',
      '---',
      `import '${wildcardPrefix}buffers'`,
      'import {',
      '  a,',
      '',
      '  b,',
      `} from '${wildcardPrefix}pieceTable'`,
      '',
      "It's prose with an apostrophe.",
      '',
      '{/*',
      `import '${wildcardPrefix}mdx-comment'`,
      '*/}',
      '',
      '- list item',
      `  ${fence}ts`,
      `  import '${wildcardPrefix}list-fence'`,
      `  ${fence}`,
      '',
      `${fence}ts`,
      `import '${wildcardPrefix}fenced-example'`,
      fence,
      '',
      `<Demo loader={() => import('${wildcardPrefix}jsx-attr')} />`,
      `<div {...{ loader: () => import('${wildcardPrefix}jsx-spread') }} />`,
      '',
      String.raw`import '@singapore-editor/textbuffer/\u0069nternal/escaped'`,
    ].join('\n')
    expect(retiredTextbufferImports(mdxSource, 'page.mdx').sort()).toEqual(
      [
        `${wildcardPrefix}buffers`,
        `${wildcardPrefix}escaped`,
        `${wildcardPrefix}jsx-attr`,
        `${wildcardPrefix}jsx-spread`,
        `${wildcardPrefix}pieceTable`,
      ].sort(),
    )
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
    const files = ['packages', 'examples', 'scripts', 'site'].flatMap((directory) =>
      sourceFiles(path.join(root, directory), true),
    )
    const violations: string[] = []
    for (const filename of files) {
      if (filename === allowedSmokeFile) continue
      appendRetiredImports(violations, filename)
    }
    expect(violations).toEqual([])
  })
})
