import { afterAll, expect, test } from 'vitest'
import { importVscodeTheme, type VscodeTheme } from '@singapore-editor/core'
import { createTreeSitterLanguagePlugin } from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'
import { compareForegrounds, createReference } from '../bench/reference'
import { createLexicalPlugin, highlightLexical } from '../src/index'
import { createVscodeLexicalTheme } from '../src/vscode'
import { mount } from './editorFixture'

const groups = [
  'comment, punctuation.definition.comment',
  'string',
  'punctuation',
  'variable.other',
  'variable.language',
  'variable.other.property, entity.other.attribute-name',
  'storage.type, storage.modifier',
  'keyword',
  'keyword.operator',
  'entity.name.type, support.type',
  'entity.name.tag, support.class.component',
  'entity.name.function, support.function, meta.function-call',
  'constant.numeric',
  'constant.language, constant.character',
]
const definition: VscodeTheme = {
  name: 'distinct-foregrounds',
  type: 'dark',
  colors: { 'editor.foreground': '#dedede', 'editor.background': '#101010' },
  tokenColors: groups.map((scope, index) => ({
    scope,
    settings: { foreground: '#' + (0x123456 + index * 0x100011).toString(16) },
  })),
}
const theme = createVscodeLexicalTheme(definition)
const reference = createReference(definition)
afterAll(() => reference.dispose())

async function compareJsxDialect(selector: string) {
  const custom: VscodeTheme = {
    name: 'jsx-scopes',
    colors: definition.colors,
    tokenColors: [{ scope: selector, settings: { foreground: '#00cc77' } }],
  }
  const text = 'const v = <div />'
  const theme = createVscodeLexicalTheme(custom)
  const worker = createReference(custom)
  try {
    const { tokens } = await worker.parse('view.jsx', text, 'jsx')
    for (const options of [
      { language: 'jsx' },
      { language: 'javascriptreact' },
      { filename: 'view.JSX' },
      { language: ' JS ', filename: 'file:///work/view.JSX#rev=2' },
    ]) {
      const lexical = highlightLexical(text, { ...options, theme })
      const delta = compareForegrounds(text, lexical, tokens, custom)
      expect(delta.units).toBeGreaterThan(0)
      expect(delta.different).toBe(0)
    }
  } finally {
    await worker.dispose()
  }
}

test.each(['source.js.jsx entity.name.tag', 'entity.name.tag.js.jsx'])(
  'matches the worker for %s with JSX labels and filenames',
  compareJsxDialect,
)

test('C# and JSONC use the same language roots and suffixes as the worker', async () => {
  const custom: VscodeTheme = {
    name: 'language-scopes',
    colors: definition.colors,
    tokenColors: [
      { scope: 'source.cs comment', settings: { foreground: '#ab1234' } },
      { scope: 'source.json.comments comment', settings: { foreground: '#ffcc00' } },
      { scope: 'variable.other.readwrite.cs', settings: { foreground: '#123456' } },
      { scope: 'constant.numeric.decimal.json', settings: { foreground: '#aa00bb' } },
    ],
  }
  const worker = createReference(custom)
  const theme = createVscodeLexicalTheme(custom)
  const programs = [
    { language: 'csharp', text: '// hello\nint answer = 42;' },
    { language: 'jsonc', text: '// hello\n{"answer":42}' },
  ]
  try {
    for (const { language, text } of programs) {
      const { tokens } = await worker.parse(language, text, language)
      const first = highlightLexical(text, { language, theme })
      const delta = compareForegrounds(text, first, tokens, custom)
      expect(delta.units, language).toBeGreaterThan(7)
      expect(delta.different, language).toBe(0)
    }
  } finally {
    await worker.dispose()
  }
})

const programs = [
  {
    language: 'rust',
    text: `#[derive(Clone)]
struct Row<'a> { label: &'a str }
impl<'a> Row<'a> {
    fn labels(&self) -> Vec<&str> { vec![self.label, "other"] }
}`,
  },
  {
    language: 'zig',
    text: `const Pair = struct {
    left: u32,
    right: u32,
    pub fn add(self: Pair) u32 { return self.left + self.right; }
};
const pair = Pair{ .left = 10, .right = 32 };`,
  },
  {
    language: 'tsx',
    text: `import { useState } from 'react'
export function Counter() {
  const [n, setN] = useState<number>(0)
  return <button onClick={() => setN(n + 1)}>{n}</button>
}`,
  },
]

test.each(programs)(
  'uses actual worker foregrounds for $language in snippets and on a plain editor',
  async ({ language, text }) => {
    const { tokens } = await reference.parse('sample-' + language, text, language)
    const snippet = highlightLexical(text, { language, theme })
    const view = mount([createLexicalPlugin({ language, theme })], {
      theme: importVscodeTheme(definition),
    })
    view.editor.setText(text)
    for (const first of [snippet, view.snapshot().tokens]) {
      const result = compareForegrounds(text, first, tokens, definition)
      expect(result.units).toBeGreaterThan(60)
      expect(result.different).toBe(0)
    }
  },
)

test('theme-aware preview yields to the parser even when the foregrounds agree', async () => {
  const sample = programs[0]!
  const parser = createTreeSitterLanguagePlugin(
    TREE_SITTER_LANGUAGE_CONTRIBUTIONS.filter((entry) => entry.id === sample.language),
    {
      theme: {
        current: () => ({ format: 'vscode', theme: definition.name! }),
        resolveTheme: async () => definition,
      },
    },
  )
  const view = mount([createLexicalPlugin({ theme, mode: 'preview' }), parser], {
    theme: importVscodeTheme(definition),
  })
  view.editor.setText(sample.text, { languageId: sample.language })
  expect(view.editor.getState().initialHighlightStatus).toBe('loading')
  const preview = view.snapshot().tokens
  await expect.poll(() => view.editor.getState().initialHighlightStatus).toBe('painted')
  const final = view.snapshot().tokens
  expect(preview).not.toBe(final)
  expect(compareForegrounds(sample.text, preview, final, definition).different).toBe(0)
})
