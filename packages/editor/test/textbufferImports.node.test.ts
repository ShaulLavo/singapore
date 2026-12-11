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

const scriptExtensions = /\.(?:ts|tsx|js|mjs|cjs)$/
const sourceExtensions = /\.(?:ts|tsx|js|mjs|cjs|astro|mdx)$/

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'dist', '.turbo', 'coverage', '.astro'].includes(entry.name)) return []
    const filename = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(filename)
    return sourceExtensions.test(entry.name) ? [filename] : []
  })
}

// Escaped paths still need parsing; ordinary paths to either retired location name it.
function mayImportRetiredPath(source: string): boolean {
  return (
    source.includes('\\') ||
    source.includes('textbuffer') ||
    source.includes(path.basename(removedDirectory))
  )
}

function scriptImports(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map((imported) => imported.fileName)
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

function moduleSpecifiers(source: string, filename = 'module.ts'): string[] {
  if (!mayImportRetiredPath(source)) return []
  const extension = path.extname(filename).toLowerCase()
  if (extension === '.astro') return collectAstroSpecifiers(astroCompiler.parse(source).ast)
  if (extension === '.mdx') {
    const tree = mdxParser.parse(stripMdxFrontmatter(source))
    return collectMdxScriptSnippets(tree).flatMap(scriptImports)
  }
  return scriptImports(source)
}

function retiredTextbufferImports(source: string, filename?: string): string[] {
  return moduleSpecifiers(source, filename).filter((specifier) =>
    specifier.startsWith(wildcardPrefix),
  )
}

type ScannedSource = {
  readonly filename: string
  readonly specifiers: readonly string[]
}

let scannedSources: readonly ScannedSource[] | undefined

// Both repository checks share one walk that reads and parses every file once.
function repositorySources(): readonly ScannedSource[] {
  scannedSources ??= ['packages', 'examples', 'scripts', 'site']
    .flatMap((directory) => sourceFiles(path.join(root, directory)))
    .map((filename) => ({
      filename,
      specifiers: moduleSpecifiers(readFileSync(filename, 'utf8'), filename),
    }))
  return scannedSources
}

function importsRemovedDirectory({ filename, specifiers }: ScannedSource): string[] {
  return specifiers.filter((specifier) => {
    if (!specifier.startsWith('.')) return false
    const resolved = path.resolve(path.dirname(filename), specifier)
    return resolved === removedDirectory || resolved.startsWith(removedDirectory + path.sep)
  })
}

// The repository checks parse about two thousand files. The cap only catches a hang: on a loaded
// host the scan alone outlasts Vitest's 5 s default.
const REPOSITORY_SCAN_HANG_CAP_MS = 120_000

describe('direct textbuffer imports', () => {
  test('keeps escaped relative imports in the inventory', () => {
    const source = String.raw`import { x } from '../src/\u0070ieceTable'`
    expect(moduleSpecifiers(source)).toEqual(['../src/pieceTable'])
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
    expect(retiredTextbufferImports(astroSource, 'Page.astro').toSorted()).toEqual(
      [
        `${wildcardPrefix}buffers`,
        `${wildcardPrefix}expr`,
        `${wildcardPrefix}piece-type`,
        `${wildcardPrefix}pieceTable`,
      ].toSorted(),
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
    expect(retiredTextbufferImports(mdxSource, 'page.mdx').toSorted()).toEqual(
      [
        `${wildcardPrefix}buffers`,
        `${wildcardPrefix}escaped`,
        `${wildcardPrefix}jsx-attr`,
        `${wildcardPrefix}jsx-spread`,
        `${wildcardPrefix}pieceTable`,
      ].toSorted(),
    )
  })

  test('does not restore an editor-local piece-table facade', () => {
    expect(existsSync(removedDirectory)).toBe(false)
  })

  test(
    'has no source, test, or benchmark imports through the removed directory',
    () => {
      const scripts = repositorySources().filter(
        ({ filename }) =>
          scriptExtensions.test(filename) &&
          !filename.startsWith(path.join(root, 'site') + path.sep),
      )
      const violations = scripts.flatMap((source) =>
        importsRemovedDirectory(source).map(
          (specifier) => `${path.relative(root, source.filename)}: ${specifier}`,
        ),
      )
      expect(violations).toEqual([])
    },
    REPOSITORY_SCAN_HANG_CAP_MS,
  )

  test(
    'does not export a textbuffer ./internal/* wildcard or import subpaths through it',
    () => {
      const manifest = JSON.parse(
        readFileSync(path.join(root, 'packages/textbuffer/package.json'), 'utf8'),
      ) as { readonly exports: Record<string, unknown> }
      const wildcardExports = Object.keys(manifest.exports).filter((key) =>
        key.startsWith('./internal/'),
      )
      expect(wildcardExports).toEqual([])

      const allowedSmokeFile = path.join(root, 'packages/textbuffer/test/package-smoke.mjs')
      const violations = repositorySources()
        .filter(({ filename }) => filename !== allowedSmokeFile)
        .flatMap(({ filename, specifiers }) =>
          specifiers
            .filter((specifier) => specifier.startsWith(wildcardPrefix))
            .map((specifier) => `${path.relative(root, filename)}: ${specifier}`),
        )
      expect(violations).toEqual([])
    },
    REPOSITORY_SCAN_HANG_CAP_MS,
  )
})
