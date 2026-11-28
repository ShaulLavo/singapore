import { createTreeSource, disposeTreeSources } from './factories/source'
import { createTreeDocument, disposeTreeDocuments } from './factories/document'
import { readAll } from '../../editor/test/factories/snapshotText'
import { afterEach } from 'vitest'
afterEach(() => {
  disposeTreeDocuments()
  disposeTreeSources()
})
import { expect, it } from 'vitest'
import { styleForTreeSitterCapture, type EditorSyntaxResult } from '@singapore-editor/core/syntax'
import {
  createDocumentSession,
  createEditorTextBuffer,
  createPieceTableSnapshot,
  createDocumentTextSnapshot,
  createStringTextSnapshot,
} from '@singapore-editor/core/document'
import { createEditorDocumentAnalysis } from '@singapore-editor/core/editor'
import { createTreeSitterSyntaxProvider, createTreeSitterWorkerOwner } from '../src/index'
import { TreeSitterLanguageRegistry } from '../src/treeSitter/registry'
import { TreeSitterWorkerClient } from '../src/treeSitter/workerClient'
import { TreeSitterSyntaxSession } from '../src/session'
import { markdownInlineReplacements } from '../../markdown/src/replacements'
import { NATIVE_FIXTURES } from '../../tree-sitter-languages/test/fixtures/native'
import { MDX_CATEGORIES, MDX_FIXTURE } from '../../tree-sitter-languages/test/fixtures/mdx'
import { SQL_CATEGORIES, SQL_FIXTURE } from '../../tree-sitter-languages/test/fixtures/sql'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '../../tree-sitter-languages/src/catalog.generated'

const browserTest = it.skipIf(typeof Worker === 'undefined')

const astro =
  '---\r\nconst title: string = "שלום 🪐"\r\n---\r\n<!-- greeting -->\n<Card title={title}>{title}</Card>\n<script>const n = 1</script>\n<style>h1 { color: red }</style>\n'

function registry(loads: string[]) {
  const registry = new TreeSitterLanguageRegistry()
  for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS) {
    registry.registerLanguage({
      ...contribution,
      async load() {
        loads.push(contribution.id)
        return contribution.load!()
      },
    })
  }
  return registry
}

browserTest.each([
  [
    'typescript',
    '/** @param {string} value */\r\nconst pattern = /[a-z]+/;\nconst value = "שלום 🪐";\n',
  ],
  ['html', '<script>const value = "🪐";</script>\r\n<style>p { color: red }</style>\n<p>שלום</p>'],
  ['astro', astro],
  ['markdown', '# שלום 🪐\r\n\n```typescript\nconst value: string = "🪐";\n```\n'],
] as const)(
  'keeps full and whole-range syntax equal for %s injections',
  async (languageId, text) => {
    const backend = new TreeSitterWorkerClient()
    const session = createTreeDocument({
      documentId: `normalization.${languageId}`,
      languageId,
      languageResolver: registry([]),
      backend,
      syntaxMode: 'full',
      text,
    })
    try {
      const full = await session.run()
      const ranged = await session.runtime.queryRange({ startIndex: 0, endIndex: text.length })
      expect(full.degraded).toBeNull()
      expect(ranged.degraded).toBeNull()
      expect(full.injections.length).toBeGreaterThan(0)
      expect(full.captures).toEqual(ranged.captures)
      expect(tokenValues(full)).toEqual(tokenValues(ranged))
      expect(full.injections).toEqual(ranged.injections)
      expect(full.folds).toEqual(ranged.folds)
      expect(full.errors).toEqual(ranged.errors)
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest.each([
  ['missing delimiter', 'const value = (1 + 2;\n', true],
  ['unexpected symbol', 'const value = @;\n', false],
] as const)(
  'keeps native %s diagnostics in full and range walks',
  async (name, text, isMissing) => {
    const backend = new TreeSitterWorkerClient()
    const session = createTreeDocument({
      documentId: `diagnostics-${name}.ts`,
      languageId: 'typescript',
      languageResolver: registry([]),
      backend,
      syntaxMode: 'full',
      text,
    })
    try {
      const full = await session.run()
      const ranged = await session.runtime.queryRange({ startIndex: 0, endIndex: text.length })
      expect(full.degraded).toBeNull()
      expect(full.errors.some((error) => error.isMissing === isMissing)).toBe(true)
      expect(full.errors).toEqual(ranged.errors)
      expect(full.brackets).toEqual(ranged.brackets)
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest(
  'loads only TypeScript on a cold open and preserves angle-bracket assertions',
  async () => {
    const backend = new TreeSitterWorkerClient()
    const loads: string[] = []
    const snapshot = createPieceTableSnapshot('const n = <number>value\n')
    const session = createTreeDocument({
      documentId: 'cold.ts',
      languageId: 'typescript',
      languageResolver: registry(loads),
      backend,
      text: readAll(createDocumentTextSnapshot(snapshot)),
    })
    try {
      const result = await session.run()
      expect(loads).toEqual(['typescript'])
      expect(result.errors).toEqual([])
      expect(result.captures.some((capture) => capture.captureName === 'type.builtin')).toBe(true)
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest.each(['full', 'range'] as const)(
  'loads documentation and regex grammars when TypeScript injects them in %s mode',
  async (syntaxMode) => {
    const backend = new TreeSitterWorkerClient()
    const loads: string[] = []
    const text = '/** @param {string} value */\nconst pattern = /[a-z]+/;\n'
    const session = createTreeDocument({
      documentId: 'injections.ts',
      languageId: 'typescript',
      languageResolver: registry(loads),
      backend,
      syntaxMode,
      text,
    })
    try {
      let result = await session.run()
      if (syntaxMode === 'range')
        result = await session.runtime.queryRange({ startIndex: 0, endIndex: text.length })
      expect(result.degraded).toBeNull()
      expect(new Set(loads)).toEqual(new Set(['typescript', 'jsdoc', 'regex']))
      expect(result.captures.some((capture) => capture.languageId === 'jsdoc')).toBe(true)
      expect(result.captures.some((capture) => capture.languageId === 'regex')).toBe(true)
      for (const [needle, captureName] of [
        ['@param', 'keyword'],
        ['a', 'constant.character'],
      ]) {
        const start = text.indexOf(needle!, needle === 'a' ? text.indexOf('/[') : 0)
        const token = tokenValues(result).find((value) => value.start <= start && value.end > start)
        expect(token?.style).toEqual(styleForTreeSitterCapture(captureName!))
      }
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest.each(['full', 'range'] as const)(
  'covers every documentation and regex injection beyond 256 layers in %s mode',
  async (syntaxMode) => {
    const backend = new TreeSitterWorkerClient()
    const languageResolver = registry([])
    const text = '/** @param {string} value */\nconst pattern = /[a-z]+/;\n'.repeat(150)
    const document = createDocumentSession(text)
    const options = { languageId: 'typescript', languageResolver, backend, syntaxMode }
    const session = createTreeDocument({ ...options, documentId: 'many-injections.ts', text })
    try {
      let result = await session.run()
      if (syntaxMode === 'range')
        result = await session.runtime.queryRange({ startIndex: 0, endIndex: text.length })
      expect(result.degraded).toBeNull()
      expect(result.injections).toHaveLength(300)
      const tokens = tokenValues(result)
      for (const [start, capture] of [
        [text.lastIndexOf('@param'), 'keyword'],
        [text.lastIndexOf('[a-z]') + 1, 'constant.character'],
      ] as const) {
        expect(tokens.find((token) => token.start <= start && token.end > start)?.style).toEqual(
          styleForTreeSitterCapture(capture),
        )
      }
      const change = document.applyEdits([{ from: 4, to: 10, text: '@returns' }])
      const updated = await session.edit(change.edits)
      const actual =
        syntaxMode === 'full'
          ? updated
          : await session.runtime.queryRange({ startIndex: 0, endIndex: change.snapshot.length })
      expect(actual.degraded).toBeNull()
      expect(actual.injections).toHaveLength(300)
      await assertFreshSyntax(options, change.snapshot, actual, change.snapshot.length)
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest(
  'reports incomplete syntax when injection nesting exceeds the depth limit',
  async () => {
    const backend = new TreeSitterWorkerClient()
    const languageResolver = new TreeSitterLanguageRegistry()
    const contribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((value) => value.id === 'html')!
    languageResolver.registerLanguage({
      ...contribution,
      async load() {
        return {
          ...(await contribution.load!()),
          injectionQuerySource:
            '((element (start_tag) (element) @injection.content (end_tag)) (#set! injection.language "html") (#set! injection.include-children))',
        }
      },
    })
    const session = createTreeDocument({
      documentId: 'nested.html',
      languageId: 'html',
      languageResolver,
      backend,
      syntaxMode: 'full',
      text: '<div>'.repeat(12) + 'text' + '</div>'.repeat(12),
    })
    try {
      const result = await session.run()
      expect(result.degraded?.kind).toBe('injection-failed')
      expect(result.degraded?.message).toContain('nesting exceeds')
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest.each(['full', 'range'] as const)(
  'loads an Astro fence and its nested languages in %s mode',
  async (syntaxMode) => {
    const backend = new TreeSitterWorkerClient()
    const loads: string[] = []
    const snapshot = createPieceTableSnapshot(
      '# **Heading**\n\n```astro\n' + astro + '```\n\nAfter the fence.\n',
    )
    const session = createTreeDocument({
      documentId: 'mixed.md',
      languageId: 'markdown',
      languageResolver: registry(loads),
      backend,
      syntaxMode,
      text: readAll(createDocumentTextSnapshot(snapshot)),
    })
    try {
      let result = await session.run()
      if (syntaxMode === 'range')
        result = await session.runtime.queryRange({ startIndex: 0, endIndex: snapshot.length })
      expect(result.degraded).toBeNull()
      expect(new Set(loads)).toEqual(new Set(['markdown', 'css', 'astro', 'typescript']))
      expect(loads.length).toBe(new Set(loads).size)
      expect(result.injections.some((injection) => injection.languageId === 'astro')).toBe(true)
      expect(
        result.injections.some(
          (injection) => injection.parentLanguageId === 'astro' && injection.languageId === 'css',
        ),
      ).toBe(true)
      expect(result.captures.some((capture) => capture.captureName === 'text.strong')).toBe(true)
      expect(
        result.captures.some(
          (capture) =>
            capture.languageId === 'typescript' && capture.captureName === 'keyword.declaration',
        ),
      ).toBe(true)
      expect(result.captures.some((capture) => capture.languageId === 'css')).toBe(true)
      const comment = result.captures.find(
        (capture) => capture.languageId === 'astro' && capture.captureName === 'comment',
      )!
      const tokens = 'toTokens' in result.tokens ? result.tokens.toTokens() : result.tokens
      const painted = tokens.find(
        (token) => token.start <= comment.startIndex && token.end > comment.startIndex,
      )
      expect(painted?.style).toEqual(styleForTreeSitterCapture('comment'))
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest(
  'matches fresh output through injection creation, Unicode replacement and delimiter removal',
  async () => {
    const backend = new TreeSitterWorkerClient()
    const languageResolver = registry([])
    let text = '```plain\n' + astro + '```\n'
    const document = createDocumentSession(text)
    let snapshot = document.getSnapshot()
    const session = createTreeDocument({
      documentId: 'edits.md',
      languageId: 'markdown',
      languageResolver,
      backend,
      text: readAll(createDocumentTextSnapshot(snapshot)),
    })
    try {
      await session.run()
      for (const [before, after] of [
        ['plain', 'astro'],
        ['title', 'heading'],
        ['🪐', '🌍🌏'],
        ['</style>', ''],
        ['```astro', '```python'],
        ['```python', '```astro'],
      ]) {
        const from = text.indexOf(before!)
        const edits = [{ from, to: from + before!.length, text: after! }]
        const change = document.applyEdits(edits)
        snapshot = change.snapshot
        text = text.slice(0, from) + after! + text.slice(from + before!.length)
        const incremental = await session.edit(change.edits)
        const fresh = createTreeDocument({
          documentId: 'fresh.md',
          languageId: 'markdown',
          languageResolver,
          backend,
          text: readAll(createDocumentTextSnapshot(snapshot)),
        })
        const expected = await fresh.run()
        expect(incremental.captures).toEqual(expected.captures)
        expect(tokenValues(incremental)).toEqual(tokenValues(expected))
        expect(incremental.injections).toEqual(expected.injections)
        expect(incremental.folds).toEqual(expected.folds)
        fresh.dispose()
      }
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest.each(NATIVE_FIXTURES)(
  'paints $id with only its dependency assets and matches fresh edits',
  async (fixture) => {
    const backend = new TreeSitterWorkerClient()
    const loads: string[] = []
    const languageResolver = registry(loads)
    const document = createDocumentSession(fixture.text)
    const session = createTreeDocument({
      documentId: fixture.id,
      languageId: fixture.id,
      languageResolver,
      backend,
      text: readAll(createDocumentTextSnapshot(document.getSnapshot())),
    })
    try {
      const result = await session.run()
      expect(result.degraded).toBeNull()
      expect(result.tokens.length).toBeGreaterThan(0)
      expect(result.captures.map((capture) => capture.captureName)).toEqual(
        expect.arrayContaining(fixture.captures),
      )
      const from = fixture.text.indexOf('🪐')
      const change = document.applyEdits([{ from, to: from + 2, text: '🌍 unicode' }])
      const incremental = await session.edit(change.edits)
      const fresh = createTreeDocument({
        documentId: `fresh-${fixture.id}`,
        languageId: fixture.id,
        languageResolver,
        backend,
        text: readAll(createDocumentTextSnapshot(change.snapshot)),
      })
      const expected = await fresh.run()
      expect(incremental.captures).toEqual(expected.captures)
      expect(tokenValues(incremental)).toEqual(tokenValues(expected))
      expect(incremental.folds).toEqual(expected.folds)
      expect(incremental.injections).toEqual(expected.injections)
      expect(loads.length).toBe(new Set(loads).size)
      const injected: Readonly<Record<string, readonly string[]>> = {
        astro: ['typescript'],
        svelte: ['typescript', 'css'],
        vue: ['typescript', 'css'],
      }
      expect(new Set(loads)).toEqual(new Set([fixture.id].concat(injected[fixture.id] ?? [])))
      fresh.dispose()
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest.each(['full', 'range'] as const)(
  'paints SQL fences lazily and matches fresh output after syntax edits in %s mode',
  async (syntaxMode) => {
    const backend = new TreeSitterWorkerClient()
    const loads: string[] = []
    const languageResolver = registry(loads)
    let text =
      '# SQL\r\n\r\n```sql\r\n' + SQL_FIXTURE.replaceAll('\n', '\r\n') + '```\r\nAfter.\r\n'
    const document = createDocumentSession(text)
    text = document.getTextSnapshot().materializeFullText()
    const options = { languageId: 'markdown', languageResolver, backend, syntaxMode }
    const session = createTreeDocument({
      ...options,
      documentId: 'sql.md',
      text: readAll(createDocumentTextSnapshot(document.getSnapshot())),
    })
    try {
      const initial = await session.run()
      const result =
        syntaxMode === 'full'
          ? initial
          : await session.runtime.queryRange({ startIndex: 0, endIndex: text.length })
      expect(result.degraded).toBeNull()
      expect(new Set(loads)).toEqual(new Set(['markdown', 'sql']))
      assertPaint(result, text, SQL_CATEGORIES)
      for (const [before, after] of [
        ['42', "'42'"],
        ['🪐', '🌍🌏'],
        ["'hello'", "'hello"],
        ["'hello", "'hello'"],
        ['JOIN', 'LEFT JOIN'],
        ['```sql', '```plain'],
        ['```plain', '```sql'],
        ['```sql', 'sql'],
      ]) {
        const from = text.indexOf(before!)
        expect(from).toBeGreaterThanOrEqual(0)
        const change = document.applyEdits([{ from, to: from + before!.length, text: after! }])
        text = text.slice(0, from) + after! + text.slice(from + before!.length)
        const updated = await session.edit(change.edits)
        const actual =
          syntaxMode === 'full'
            ? updated
            : await session.runtime.queryRange({ startIndex: 0, endIndex: text.length })
        await assertFreshSyntax(options, change.snapshot, actual, text.length)
      }
      expect(loads.length).toBe(new Set(loads).size)
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest.each([
  { syntaxMode: 'full', languageId: 'mdx' },
  { syntaxMode: 'range', languageId: 'mdx' },
  { syntaxMode: 'full', languageId: 'markdown' },
  { syntaxMode: 'range', languageId: 'markdown' },
] as const)(
  'paints MDX and nested SQL fences lazily and matches fresh output after syntax edits in $languageId / $syntaxMode mode',
  async ({ syntaxMode, languageId }) => {
    const backend = new TreeSitterWorkerClient()
    const loads: string[] = []
    const languageResolver = registry(loads)
    const source = languageId === 'mdx' ? MDX_FIXTURE : '~~~mdx\n' + MDX_FIXTURE + '~~~\n'
    let text = source.replaceAll('\n', '\r\n')
    const document = createDocumentSession(text)
    text = document.getTextSnapshot().materializeFullText()
    const options = { languageId, languageResolver, backend, syntaxMode }
    const session = createTreeDocument({
      ...options,
      documentId: 'mixed.mdx',
      text: readAll(createDocumentTextSnapshot(document.getSnapshot())),
    })
    try {
      const initial = await session.run()
      const result =
        syntaxMode === 'full'
          ? initial
          : await session.runtime.queryRange({ startIndex: 0, endIndex: text.length })
      expect(result.degraded).toBeNull()
      expect(new Set(loads)).toEqual(new Set([languageId, 'mdx', 'sql']))
      assertPaint(result, text, MDX_CATEGORIES)
      if (languageId === 'markdown') {
        expect(
          markdownInlineReplacements(createStringTextSnapshot(text), result.records!.data).every(
            (spec) =>
              spec.endIndex <= text.indexOf('\n') || spec.startIndex >= text.lastIndexOf('~~~'),
          ),
        ).toBe(true)
      }
      for (const [before, after] of [
        ['{title}', '{title.toUpperCase()}'],
        ['<Badge', '<Label'],
        ['{user.name}', 'user.name}'],
        ['user.name}', '{user.name}'],
        ['<Label', 'Label'],
        ['Label', '<Label'],
        ['42', "'42'"],
        ['🪐', '🌍🌏'],
        ["'hello'", "'hello"],
        ["'hello", "'hello'"],
        ['```sql', '```plain'],
        ['```plain', '```sql'],
        ['```sql', 'sql'],
      ]) {
        const from = text.indexOf(before!)
        expect(from).toBeGreaterThanOrEqual(0)
        const change = document.applyEdits([{ from, to: from + before!.length, text: after! }])
        text = text.slice(0, from) + after! + text.slice(from + before!.length)
        const updated = await session.edit(change.edits)
        const actual =
          syntaxMode === 'full'
            ? updated
            : await session.runtime.queryRange({ startIndex: 0, endIndex: text.length })
        await assertFreshSyntax(options, change.snapshot, actual, text.length)
      }
      expect(loads.length).toBe(new Set(loads).size)
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

function assertPaint(
  result: EditorSyntaxResult,
  text: string,
  categories: readonly (readonly [string, string])[],
) {
  const tokens = tokenValues(result)
  for (const [value, category] of categories) {
    const start = text.indexOf(value)
    const token = tokens.find((token) => token.start <= start && token.end >= start + value.length)
    expect(token?.style, value).toEqual(styleForTreeSitterCapture(category))
  }
}

async function assertFreshSyntax(
  options: Pick<
    ConstructorParameters<typeof TreeSitterSyntaxSession>[0],
    'languageId' | 'languageResolver' | 'backend' | 'syntaxMode'
  >,
  snapshot: ReturnType<typeof createPieceTableSnapshot>,
  actual: EditorSyntaxResult,
  length: number,
) {
  const fresh = createTreeDocument({
    ...options,
    documentId: 'fresh-syntax',
    text: readAll(createDocumentTextSnapshot(snapshot)),
  })
  try {
    const initial = await fresh.run()
    const expected =
      options.syntaxMode === 'full'
        ? initial
        : await fresh.runtime.queryRange({ startIndex: 0, endIndex: length })
    expect(actual.captures).toEqual(expected.captures)
    expect(tokenValues(actual)).toEqual(tokenValues(expected))
    expect(actual.injections).toEqual(expected.injections)
    expect(actual.folds).toEqual(expected.folds)
  } finally {
    fresh.dispose()
  }
}

browserTest('reports unsupported style preprocessors without treating them as CSS', async () => {
  const backend = new TreeSitterWorkerClient()
  const languageResolver = registry([])
  const descriptor = await languageResolver.resolveTreeSitterLanguage('astro')
  await backend.registerLanguages([descriptor!])
  try {
    const snapshot = createPieceTableSnapshot('<style lang="stylus">h1\n  color red\n</style>')
    const result = await backend.parse({
      documentId: 'style.astro',
      runtimeSessionId: 'preprocessor',
      languageId: 'astro',
      snapshotVersion: 1,
      source: (
        await createTreeSource(
          backend.sourceEndpoint,
          readAll(createDocumentTextSnapshot(snapshot)),
        ).prepare()
      ).reference,
    })
    expect(result?.missingLanguages).toContain('stylus')
    expect(result?.injections.some((injection) => injection.languageId === 'css')).toBe(false)
  } finally {
    await backend.dispose()
  }
})

browserTest.each([
  {
    documentId: 'style.astro',
    languageId: 'astro',
    text: '<style lang="scss">$color: #ff0000; .card { color: $color; }</style>\n',
  },
  {
    documentId: 'Style.svelte',
    languageId: 'svelte',
    text: '<style lang="scss">$color: #ff0000; .card { color: $color; }</style>\n',
  },
  {
    documentId: 'Style.vue',
    languageId: 'vue',
    text: '<style lang="scss">$color: #ff0000; .card { color: $color; }</style>\n',
  },
] as const)(
  'injects and highlights <style lang="scss"> in $languageId without falling back to CSS',
  async ({ documentId, languageId, text }) => {
    const backend = new TreeSitterWorkerClient()
    const loads: string[] = []
    const session = createTreeDocument({
      documentId,
      languageId,
      languageResolver: registry(loads),
      backend,
      syntaxMode: 'full',
      text,
    })
    try {
      const result = await session.run()
      expect(result.degraded).toBeNull()
      expect(result.errors).toEqual([])
      expect(loads).toContain('scss')
      expect(result.injections.some((injection) => injection.languageId === 'scss')).toBe(true)
      expect(result.injections.some((injection) => injection.languageId === 'css')).toBe(false)
      expect(
        result.captures.some(
          (capture) => capture.languageId === 'scss' && capture.captureName === 'variable',
        ),
      ).toBe(true)
      expect(
        result.captures.some(
          (capture) => capture.languageId === 'scss' && capture.captureName === 'property',
        ),
      ).toBe(true)
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest(
  'captures SCSS pseudo-elements, @for/@if/@while, flags, @extend, with-clauses, compact maps, URLs, custom properties, quiet comments, and module boundaries without errors',
  async () => {
    const backend = new TreeSitterWorkerClient()
    const text = [
      '@use "sass:math" as math;',
      '@use "theme" with ($accent: red,);',
      '@use "fonts" with ($font: Arial sans-serif);',
      '@forward "theme" with ($colors: (primary:1, secondary:#fff));',
      '@forward "theme" with ($accent: red !default);',
      '@forward "theme" hide $accent;',
      'theme.$accent: red;',
      '$colors: (primary:1, secondary:#fff);',
      '@if $x and $y { .a { opacity: 1; } }',
      '@if not $x { .b { opacity: 0; } }',
      '@while $n > 0 and not $done { $n: $n - 1; }',
      '@for $i from 1 to 3 { .col { width: math.div(8px, 2); } }',
      '@for $i from 1 through 3 { a::before { content: "ok"; } }',
      '.card-#{$name} {',
      '  --sizes: [sm md];',
      '  --tone: #{$name};',
      '  content: "#{$name}";',
      '  color: blue;',
      '}',
      '.card {',
      '  @extend %base !optional;',
      '  color: blue;',
      '}',
      '.panel {',
      '  @extend .one, .two !optional;',
      '  color: green;',
      '}',
      '.actions {',
      '  @include theme.reset();',
      '  @include theme.reset( );',
      '  @include theme.reset(',
      '    red,',
      '  );',
      '  --icon: sprite.png;',
      '  --namespace: a:b;',
      '  --width: math.div(8px, 2);',
      '  --accent: theme.$accent;',
      '  background: url(/assets/icon.svg);',
      '  mask-image: url(icon.svg#mask);',
      '  border-image: url(#{$asset}/icon.svg);',
      '  cursor: url(//cdn.example.com/icon.svg), auto;',
      '  content: url(data:image/svg+xml,%3Csvg%3E);',
      '  list-style-image: url(images/foo.svg);',
      '  background-image: url(image.min.svg);',
      '  --semi-space-url: url(/assets/icon.svg; );',
      '  --hex-escape-url: url(\\69 con.svg);',
      '  --data-space: url(data:image/png;base64,AAAA );',
      '  animation: url-spinner 1s;',
      '  --encoded: url-encode("abc");',
      '  --mixed-url: uRl(/a.svg);',
      '  --ns-url: assets.url(icon);',
      '  --dyn-url: url($path);',
      '  src: url($path + "/font.woff2");',
      '  color: red// a quiet comment',
      '  ;',
      '  border-color: color.adjust(red, $lightness: -10%);',
      '  outline-color: design-tokens.$accent;',
      '}',
      '',
    ].join('\n')
    const session = createTreeDocument({
      documentId: 'modern.scss',
      languageId: 'scss',
      languageResolver: registry([]),
      backend,
      syntaxMode: 'full',
      text,
    })
    try {
      const result = await session.run()
      expect(result.degraded).toBeNull()
      expect(result.errors).toEqual([])
      const capturesAt = (start: number, length: number) =>
        result.captures
          .filter((capture) => capture.startIndex === start && capture.endIndex === start + length)
          .map((capture) => capture.captureName)

      const aliasStart = text.indexOf('as math;') + 'as '.length
      expect(capturesAt(aliasStart, 'math'.length)).toContain('variable')

      const andStart = text.indexOf('$x and $y') + '$x '.length
      expect(capturesAt(andStart, 'and'.length)).toContain('operator')

      const notStart = text.indexOf('@if not $x') + '@if '.length
      expect(capturesAt(notStart, 'not'.length)).toContain('operator')

      const whileAndStart = text.indexOf('0 and not $done') + '0 '.length
      expect(capturesAt(whileAndStart, 'and'.length)).toContain('operator')
      expect(capturesAt(whileAndStart + 'and '.length, 'not'.length)).toContain('operator')

      const quietCommentStart = text.indexOf('// a quiet comment')
      expect(capturesAt(quietCommentStart, '// a quiet comment'.length)).toContain('comment')

      const iconPropStart = text.indexOf('--icon:')
      expect(capturesAt(iconPropStart, '--icon'.length)).toContain('variable')

      const nsPropStart = text.indexOf('--namespace: a:b;')
      expect(capturesAt(nsPropStart, '--namespace'.length)).toContain('variable')
      const nsValBStart = text.indexOf(':b;', nsPropStart) + 1
      expect(capturesAt(nsValBStart, 1)).not.toContain('attribute')

      const cpMathStart = text.indexOf('math.div', text.indexOf('--width:'))
      expect(capturesAt(cpMathStart, 'math'.length)).toContain('variable')
      expect(capturesAt(cpMathStart + 'math.'.length, 'div'.length)).toContain('function.builtin')

      const cpNsVarStart = text.indexOf('theme.$accent', text.indexOf('--accent:'))
      expect(capturesAt(cpNsVarStart, 'theme'.length)).toContain('variable')
      expect(capturesAt(cpNsVarStart + 'theme.'.length, '$accent'.length)).toContain('variable')

      const urlVarStart = text.indexOf('url($path)') + 'url('.length
      expect(capturesAt(urlVarStart, '$path'.length)).toContain('variable')

      const urlExprStart = text.indexOf('url($path + "/font.woff2")')
      expect(capturesAt(urlExprStart + 'url('.length, '$path'.length)).toContain('variable')
      expect(capturesAt(urlExprStart + 'url($path '.length, 1)).toContain('operator')
      expect(capturesAt(urlExprStart + 'url($path + '.length, '"/font.woff2"'.length)).toContain(
        'string',
      )

      const literalUrlStart = text.indexOf('url(/assets/icon.svg)') + 'url('.length
      expect(capturesAt(literalUrlStart, '/assets/icon.svg'.length)).toContain('string.special')

      const semiSpaceUrlStart = text.indexOf('url(/assets/icon.svg; )') + 'url('.length
      expect(capturesAt(semiSpaceUrlStart, '/assets/icon.svg;'.length)).toContain('string.special')

      const hexEscapeUrlStart = text.indexOf('url(\\69 con.svg)') + 'url('.length
      expect(capturesAt(hexEscapeUrlStart, '\\69 con.svg'.length)).toContain('string.special')

      const interpAssetStart = text.indexOf('url(#{$asset}/icon.svg)') + 'url(#{'.length
      expect(capturesAt(interpAssetStart, '$asset'.length)).toContain('variable')

      const interpRuleStart = text.indexOf('.card-#{$name}')
      expect(capturesAt(interpRuleStart + '.card-#{'.length, '$name'.length)).toContain('variable')
      expect(
        capturesAt(text.indexOf('#{$name};', interpRuleStart) + '#{'.length, '$name'.length),
      ).toContain('variable')
      expect(
        capturesAt(text.indexOf('"#{$name}"', interpRuleStart) + '"#{'.length, '$name'.length),
      ).toContain('variable')
      expect(capturesAt(text.indexOf('color: blue;', interpRuleStart), 'color'.length)).toContain(
        'property',
      )

      const dataSpaceUrlStart = text.indexOf('url(data:image/png;base64,AAAA )') + 'url('.length
      expect(capturesAt(dataSpaceUrlStart, 'data:image/png;base64,AAAA'.length)).toContain(
        'string.special',
      )

      const urlEncodeStart = text.indexOf('url-encode("abc")')
      expect(capturesAt(urlEncodeStart, 'url-encode'.length)).toContain('function.builtin')

      const mixedCaseUrlStart = text.indexOf('uRl(/a.svg)') + 'uRl('.length
      expect(capturesAt(mixedCaseUrlStart, '/a.svg'.length)).toContain('string.special')

      const nsUrlIconStart = text.indexOf('assets.url(icon)') + 'assets.url('.length
      expect(capturesAt(nsUrlIconStart, 'icon'.length)).not.toContain('string.special')

      const reassignStart = text.indexOf('theme.$accent: red;')
      expect(capturesAt(reassignStart, 'theme'.length)).toContain('variable')
      expect(capturesAt(reassignStart + 'theme'.length, 1)).toContain('punctuation.special')
      expect(capturesAt(reassignStart + 'theme.'.length, '$accent'.length)).toContain('variable')

      for (const mapStart of [
        text.indexOf('(primary:1, secondary:#fff)'),
        text.lastIndexOf('(primary:1, secondary:#fff)'),
      ]) {
        const oneStart = text.indexOf('1', mapStart)
        expect(capturesAt(oneStart, 1)).toContain('number')
        const hexStart = text.indexOf('#fff', mapStart)
        expect(capturesAt(hexStart, '#fff'.length)).toContain('constant')
      }

      const boundStart = text.indexOf('from 1 through') + 'from '.length
      expect(capturesAt(boundStart, 1)).toContain('number')
      expect(capturesAt(boundStart, 1)).not.toContain('keyword')

      const anchorStart = text.indexOf('a::before')
      expect(capturesAt(anchorStart, 1)).toContain('tag')
      expect(capturesAt(anchorStart, 1)).not.toContain('attribute')

      const pseudoStart = text.indexOf('before')
      expect(capturesAt(pseudoStart, 'before'.length)).toContain('attribute')

      const hiddenVarStart = text.indexOf('hide $accent') + 'hide '.length
      expect(capturesAt(hiddenVarStart, '$accent'.length)).toContain('variable')

      const cardColorStart = text.indexOf('color: blue;', text.indexOf('.card {'))
      expect(capturesAt(cardColorStart, 'color'.length)).toContain('property')

      const panelColorStart = text.indexOf('color: green;')
      expect(capturesAt(panelColorStart, 'color'.length)).toContain('property')

      const mathDivStart = text.indexOf('math.div')
      expect(capturesAt(mathDivStart, 'math'.length)).toContain('variable')
      expect(capturesAt(mathDivStart + 'math'.length, 1)).toContain('punctuation.special')
      expect(capturesAt(mathDivStart + 'math.'.length, 'div'.length)).toContain('function.builtin')

      const namespacedVarStart = text.indexOf('design-tokens.$accent')
      expect(capturesAt(namespacedVarStart, 'design-tokens'.length)).toContain('variable')
      expect(capturesAt(namespacedVarStart + 'design-tokens'.length, 1)).toContain(
        'punctuation.special',
      )
      expect(capturesAt(namespacedVarStart + 'design-tokens.'.length, '$accent'.length)).toContain(
        'variable',
      )
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

browserTest(
  'keeps SCSS error recovery inside the current rule when deleting a url() closing parenthesis',
  async () => {
    const backend = new TreeSitterWorkerClient()
    const initial = '.a{background:url(/a.svg);}.b{color:red;}.c{background:url(/c.svg);}\n'
    const document = createDocumentSession(initial)
    const session = createTreeDocument({
      documentId: 'url-recovery.scss',
      languageId: 'scss',
      languageResolver: registry([]),
      backend,
      syntaxMode: 'full',
      text: initial,
    })
    try {
      const clean = await session.run()
      expect(clean.degraded).toBeNull()
      expect(clean.errors).toEqual([])

      const closeParenIndex = initial.indexOf(')')
      const change = document.applyEdits([
        { from: closeParenIndex, to: closeParenIndex + 1, text: '' },
      ])
      const editedText = initial.slice(0, closeParenIndex) + initial.slice(closeParenIndex + 1)
      const updated = await session.edit(change.edits)
      expect(updated.degraded).toBeNull()
      expect(updated.errors.length).toBeGreaterThan(0)

      const capturesAt = (start: number, length: number) =>
        updated.captures
          .filter((capture) => capture.startIndex === start && capture.endIndex === start + length)
          .map((capture) => capture.captureName)

      const bRuleStart = editedText.indexOf('.b{')
      expect(capturesAt(bRuleStart + 1, 1)).toContain('attribute')
      expect(capturesAt(editedText.indexOf('color', bRuleStart), 'color'.length)).toContain(
        'property',
      )

      const cRuleStart = editedText.indexOf('.c{')
      expect(capturesAt(cRuleStart + 1, 1)).toContain('attribute')
      expect(
        capturesAt(editedText.indexOf('background', cRuleStart), 'background'.length),
      ).toContain('property')
      expect(capturesAt(editedText.indexOf('/c.svg', cRuleStart), '/c.svg'.length)).toContain(
        'string.special',
      )
    } finally {
      session.dispose()
      await backend.dispose()
    }
  },
)

function tokenValues(result: EditorSyntaxResult) {
  return 'toTokens' in result.tokens ? result.tokens.toTokens() : result.tokens
}

browserTest.each([
  {
    documentId: 'demo.mli',
    languageId: 'ocaml',
    expectedGrammar: 'ocaml-interface',
    text: 'val greet : string -> string\n',
  },
  {
    documentId: 'demo.fsi',
    languageId: 'fsharp',
    expectedGrammar: 'fsharp-signature',
    text: 'module Demo\nval greet: name: string -> string\n',
  },
  {
    documentId: 'alias.fsi',
    languageId: 'fs',
    expectedGrammar: 'fsharp-signature',
    text: 'module Demo\nval greet: name: string -> string\n',
  },
] as const)(
  'routes $documentId through $expectedGrammar on the built-in syntax provider',
  async ({ documentId, languageId, expectedGrammar, text }) => {
    const owner = createTreeSitterWorkerOwner()
    const loads: string[] = []
    const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
    for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS) {
      provider.registerLanguage({
        ...contribution,
        async load() {
          loads.push(contribution.id)
          return contribution.load!()
        },
      })
    }
    const buffer = createEditorTextBuffer(text)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId })
    const lease = analysis.borrowStructural({ provider, languageId, includeHighlights: true })!
    try {
      const result = await lease.refresh(buffer.getTextSnapshot())
      expect(result.degraded).toBeNull()
      expect(result.errors).toEqual([])
      expect(loads).toEqual([expectedGrammar])
      expect(result.captures.some((capture) => capture.captureName === 'keyword')).toBe(true)
    } finally {
      lease.dispose()
      analysis.dispose()
      owner.dispose()
    }
  },
)

browserTest(
  'routes .mli through a custom signature grammar registered via alias on the built-in syntax provider',
  async () => {
    const owner = createTreeSitterWorkerOwner()
    const loads: string[] = []
    const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
    const ocaml = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'ocaml')!
    const ocamlInterface = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find(
      (entry) => entry.id === 'ocaml-interface',
    )!
    provider.registerLanguage({
      ...ocaml,
      async load() {
        loads.push(ocaml.id)
        return ocaml.load!()
      },
    })
    provider.registerLanguage({
      ...ocamlInterface,
      id: 'custom-ocaml-interface',
      aliases: ['ocaml-interface'],
      async load() {
        loads.push('custom-ocaml-interface')
        return ocamlInterface.load!()
      },
    })
    const buffer = createEditorTextBuffer('val greet : string -> string\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'repro.mli' })
    const lease = analysis.borrowStructural({
      provider,
      languageId: 'ocaml',
      includeHighlights: true,
    })!
    try {
      const result = await lease.refresh(buffer.getTextSnapshot())
      expect(result.degraded).toBeNull()
      expect(result.errors).toEqual([])
      expect(loads).toEqual(['custom-ocaml-interface'])
    } finally {
      lease.dispose()
      analysis.dispose()
      owner.dispose()
    }
  },
)

browserTest.each([
  {
    name: 'unquoted lang=ts',
    text: '<script setup lang=ts>const n = 1</script>\n',
    expected: ['typescript'],
  },
  {
    name: 'data-note containing lang=ts',
    text: '<script data-note="mention lang=ts here">const n = 1</script>\n',
    expected: ['javascript'],
  },
  {
    name: 'valueless and uppercase LANG attributes',
    text: '<script lang>export default {}</script><script LANG=ts>export default {}</script><style LANG=scss>h1 { color: red }</style>\n',
    expected: ['javascript', 'javascript', 'css'],
  },
  {
    name: 'lowercase lang="scss" injects scss',
    text: '<style lang="scss">$color: #ff0000; .card { color: $color; }</style>\n',
    expected: ['scss'],
  },
  {
    name: 'template expressions and directives left uninjected without TypeScript errors',
    text: '<template><li v-for="item of items" v-slot:header="{ a = 1 }" #default="{ a = 1 }" @click="emit(&quot;done&quot;)" :value=42 v-pre :title="this is literal"><span>{{ this is literal }}</span></li></template><script lang="ts">const n = 1</script><style>h1 { color: red }</style>\n',
    expected: ['typescript', 'css'],
  },
  {
    name: 'nested script/style tags inside custom blocks left uninjected',
    text: '<docs><script>{"message":"hello"}</script><style>some text</style></docs><script lang="ts">const n = 1</script><style>h1 { color: red }</style>\n',
    expected: ['typescript', 'css'],
  },
] as const)('injects expected Vue languages for $name', async ({ text, expected }) => {
  const backend = new TreeSitterWorkerClient()
  const session = createTreeDocument({
    documentId: 'Component.vue',
    languageId: 'vue',
    languageResolver: registry([]),
    backend,
    syntaxMode: 'full',
    text,
  })
  try {
    const result = await session.run()
    expect(result.degraded).toBeNull()
    expect(result.errors).toEqual([])
    expect(result.injections.map((injection) => injection.languageId)).toEqual(expected)
  } finally {
    session.dispose()
    await backend.dispose()
  }
})
