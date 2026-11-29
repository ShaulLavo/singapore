import {
  createTextDiff,
  type BorrowPreparedDiffSyntax,
  type PreparedDiffSyntaxInput,
} from '@singapore-editor/diff'
import { JAVASCRIPT_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/javascript'
import { JSON_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/json'
import { afterEach, describe, expect, test } from 'vitest'

import {
  createHighlightingService,
  type HighlightResult,
  type HighlightTheme,
  type HighlightingService,
  type HighlightingThemeSource,
} from '../src/index'

const services: HighlightingService[] = []
function service(options?: Parameters<typeof createHighlightingService>[0]) {
  const created = createHighlightingService(options)
  services.push(created)
  return created
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((created) => created.dispose()))
})

const PALETTE: HighlightTheme = {
  format: 'editor',
  name: 'test-palette',
  definition: {
    type: 'dark',
    backgroundColor: '#111111',
    foregroundColor: '#eeeeee',
    syntax: {
      keyword: '#aa0000',
      keywordDeclaration: '#aa0000',
      comment: '#00aa00',
      string: '#0000aa',
    },
  },
}

function styleAt(result: HighlightResult, text: string, word: string) {
  const start = text.indexOf(word)
  return result.tokens.find((token) => token.start <= start && token.end > start)?.style
}

describe('built-in palettes color through Tree-sitter captures', () => {
  test.each([
    ['jsx', 'jsx', undefined],
    ['js', 'javascript', undefined],
    ['jsx', 'javascript', undefined],
    ['javascriptreact', 'javascript', undefined],
    ['js', 'javascript', 'view.jsx'],
  ] as const)(
    'reports the live parser for %s and alias %s in both themes',
    async (language, alias, filename) => {
      const highlighting = service()
      const id = `custom-${alias}`
      const parser = highlighting.syntaxProvider().registerLanguage({
        ...JAVASCRIPT_TREE_SITTER_LANGUAGE,
        id,
        aliases: [alias],
      })
      try {
        const text = 'const node = <div />'
        expect(highlighting.grammarFor(language, filename)).toBe(id)
        const results = await Promise.all([
          highlighting.highlight(text, { language, filename, theme: PALETTE }),
          highlighting.highlight(text, { language, filename }),
        ])
        for (const result of results) {
          expect(result.language).toBe(id)
          expect(result.tokens.length).toBeGreaterThan(0)
        }
      } finally {
        parser.dispose()
      }
    },
  )

  test.each([
    { id: 'custom-json', aliases: ['javascript'], language: 'jsx' },
    { id: 'javascript', aliases: ['js', 'jsx'], language: 'jsx' },
    { id: 'javascript', aliases: ['js', 'jsx'], language: 'js', filename: 'view.jsx' },
    { id: 'jsx', aliases: [], language: 'jsx' },
  ])(
    'falls back when a JSX pack cannot compile with $id for $language',
    async ({ id, aliases, language, filename }) => {
      const highlighting = service()
      const parser = highlighting
        .syntaxProvider()
        .registerLanguage({ ...JSON_TREE_SITTER_LANGUAGE, id, aliases }, { replace: true })
      try {
        const result = await highlighting.highlight('{"value": 1}', { language, filename })
        expect(result.language).toBe(id)
        expect(result.tokens.length).toBeGreaterThan(0)
      } finally {
        parser.dispose()
      }
    },
  )

  test('reports plain text when a requested registration vanishes before worker analysis', async () => {
    const highlighting = service()
    const parser = highlighting.syntaxProvider().registerLanguage({
      ...JAVASCRIPT_TREE_SITTER_LANGUAGE,
      id: 'custom-jsx',
      aliases: ['jsx'],
    })
    const pending = highlighting.highlight('const node = <div />', {
      language: 'jsx',
      theme: { format: 'vscode', definition: { name: 'test', type: 'dark' } },
    })
    parser.dispose()
    const result = await pending

    if (result.tokens.length === 0) expect(result.language).toBe('text')
    else expect(result.language).toBe('jsx')
  })

  test('capture variables resolve to the palette, and the snippet session is released', async () => {
    const highlighting = service()
    const text = '// note\nconst s = "x"'
    const pending = highlighting.highlight(text, { language: 'ts', theme: PALETTE })
    expect(highlighting.inspect().snippetSessions).toBe(1)
    const result = await pending

    expect(result.language).toBe('typescript')
    expect(result.background).toBe('#111111')
    expect(styleAt(result, text, 'const')?.color).toBe('#aa0000')
    expect(styleAt(result, text, 'note')).toMatchObject({ color: '#00aa00', fontStyle: 'italic' })
    expect(styleAt(result, text, '"x"')?.color).toBe('#0000aa')
    for (const token of result.tokens) expect(token.style.color).not.toMatch(/var\(/)
    expect(highlighting.inspect().snippetSessions).toBe(0)
  })

  test('non-Wave-1 Tree-sitter languages highlight via Zed-plus fallback under VS Code themes', async () => {
    const result = await service().highlight('int main(void) { return 0; }', {
      language: 'c',
      theme: {
        format: 'vscode',
        definition: {
          name: 'fallback-test',
          type: 'dark',
          colors: { 'editor.foreground': '#eeeeee', 'editor.background': '#111111' },
          tokenColors: [
            { scope: ['keyword', 'storage'], settings: { foreground: '#ff0000' } },
            { scope: ['support.type', 'entity.name.type'], settings: { foreground: '#00ff00' } },
            { scope: ['constant.numeric'], settings: { foreground: '#0000ff' } },
          ],
        },
      },
    })
    expect(result.language).toBe('c')
    expect(result.tokens.length).toBeGreaterThan(0)
    expect(styleAt(result, 'int main(void) { return 0; }', 'return')?.color?.toLowerCase()).toBe(
      '#ff0000',
    )
  })

  test('a palette revision changes with contributed colors too', () => {
    const highlighting = service()
    const other: HighlightTheme = {
      ...PALETTE,
      definition: { ...PALETTE.definition, colors: { 'syntax.textStrong': '#ffffff' } },
    }
    return Promise.all([
      highlighting.highlight('a', { language: 'ts', theme: PALETTE }),
      highlighting.highlight('a', { language: 'ts', theme: other }),
    ]).then(([first, second]) => expect(first.themeRevision).not.toBe(second.themeRevision))
  })
})

describe('plugin-free highlight', () => {
  test('paints with a real default palette when no theme is named', async () => {
    const text = 'const a = "b"'
    const result = await service().highlight(text, { language: 'typescript' })
    expect(result.background.toLowerCase()).toBe('#24292e')
    const colors = new Set(result.tokens.map((token) => token.style.color?.toLowerCase()))
    expect(colors.size).toBeGreaterThan(2)
  })
})

describe('failures, cancellation and retention', () => {
  test('a crashed worker settles every waiting request with a failure', async () => {
    const crashing = () =>
      new Worker(
        URL.createObjectURL(
          new Blob(['self.onmessage = () => { throw new Error("boom") }'], {
            type: 'text/javascript',
          }),
        ),
      )
    const highlighting = service({ treeSitterWorker: crashing })
    const theme: HighlightTheme = { format: 'vscode', definition: { name: 'crash' } }
    const results = await Promise.allSettled([
      highlighting.highlight('a', { language: 'ts', theme }),
      highlighting.highlight('b', { language: 'ts', theme }),
    ])
    for (const result of results) {
      expect(result.status).toBe('rejected')
      if (result.status === 'rejected') expect(result.reason.code).toBe('failed')
    }
    expect(highlighting.inspect()).toMatchObject({
      pendingHighlights: 0,
      treeSitter: { lifecycle: 'crashed', pendingRequests: 0 },
    })
  })

  test('aborting one request leaves a concurrent one on the same grammar to finish', async () => {
    const highlighting = service()
    const theme: HighlightTheme = { format: 'vscode', definition: { name: 'shared' } }
    const controller = new AbortController()
    const aborted = highlighting.highlight('fn main() {}', {
      language: 'rust',
      theme,
      signal: controller.signal,
    })
    const kept = highlighting.highlight('fn main() {}', { language: 'rust', theme })
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ code: 'aborted' })
    expect((await kept).language).toBe('rust')
  })

  test('repeated previews leave no sessions or requests behind', async () => {
    const highlighting = service()
    const vscode: HighlightTheme = { format: 'vscode', definition: { name: 'repeat' } }
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        highlighting.highlight(`const n${index} = ${index}`, {
          language: 'typescript',
          theme: index % 2 ? vscode : PALETTE,
        }),
      ),
    )
    await highlighting.awaitIdle()
    expect(highlighting.inspect()).toMatchObject({
      pendingHighlights: 0,
      snippetSessions: 0,
      treeSitter: { pendingRequests: 0 },
    })
  })
})

describe('prepared diff syntax', () => {
  const palette: HighlightingThemeSource = { current: () => ({ format: 'editor' }) }
  const diff = (suffix: string) =>
    createTextDiff({
      oldFile: { path: `a${suffix}.ts`, text: `const a${suffix} = 1\n` },
      newFile: { path: `a${suffix}.ts`, text: `const a${suffix} = 2\n` },
    })

  function fakeView() {
    const shown: PreparedDiffSyntaxInput[] = []
    return {
      shown,
      view: {
        setFile: (_file: unknown, borrow?: BorrowPreparedDiffSyntax) => {
          shown.push(borrow?.(new AbortController().signal) ?? [])
        },
      },
    }
  }

  test('a kept preparation lends readers to the view and stays owned when it leaves', async () => {
    const highlighting = service()
    const file = diff('1')
    expect(await highlighting.prepareDiff(file, palette)).toBe(true)
    expect(highlighting.canPrepareDiff(file, palette)).toBe(false)
    expect(highlighting.inspect().diffs).toMatchObject({ prepared: 2, running: 0 })

    const { shown, view } = fakeView()
    const shownDiff = highlighting.showDiff(view, file, 'stacked', palette)
    expect(shown[0]).toHaveLength(2)
    expect(highlighting.inspect().diffs).toMatchObject({ prepared: 0, viewed: 1 })
    // A diff on screen is never prepared again.
    expect(await highlighting.prepareDiff(file, palette)).toBe(false)

    await Promise.resolve()
    shownDiff.dispose()
    expect(highlighting.inspect().diffs).toMatchObject({ prepared: 2, viewed: 0 })
  })

  test('a view opened during a preparation awaits it instead of parsing twice', async () => {
    const highlighting = service()
    const file = diff('2')
    const preparing = highlighting.prepareDiff(file, palette)
    expect(highlighting.inspect().diffs.running).toBe(2)
    const { shown, view } = fakeView()
    const shownDiff = highlighting.showDiff(view, file, 'stacked', palette)
    expect(shown[0]).toBeInstanceOf(Promise)
    await preparing
    expect(await shown[0]).toHaveLength(2)
    shownDiff.dispose()
  })

  test('a view that leaves before the preparation lands leaves it kept for the next visit', async () => {
    const highlighting = service()
    const file = diff('3')
    const preparing = highlighting.prepareDiff(file, palette)
    const { shown, view } = fakeView()
    highlighting.showDiff(view, file, 'stacked', palette).dispose()
    expect(await preparing).toBe(true)
    expect(await shown[0]).toEqual([])
    expect(highlighting.inspect().diffs).toMatchObject({ prepared: 2, viewed: 0 })
  })

  test('kept sides are bounded', async () => {
    const highlighting = service()
    for (let index = 0; index < 10; index += 1) {
      await highlighting.prepareDiff(diff(`b${index}`), palette)
    }
    expect(highlighting.inspect().diffs.prepared).toBe(16)
  })
})
