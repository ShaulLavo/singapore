import {
  createEditorTextBuffer,
  createStringTextSnapshot,
  EditorTokenStore,
  styleForTreeSitterCapture,
} from '@singapore-editor/core'
import { expect, test } from 'vitest'
import { highlightLexical } from '../src/index'
import {
  createLexicalHighlighter,
  highlight,
  rust,
  python,
  cpp,
  go,
  typescript,
  tsx,
  lexicalSource,
} from '../src/languages'
import { languageFor } from '../src/catalog'
import { LexicalViewport } from '../src/viewport'
import { samples } from './fixtures/languages'
import { mount } from './editorFixture'

test.each(samples)(
  '$language detects $file and tolerates every edit prefix',
  ({ text, file, language }) => {
    const tokens = highlightLexical(text, { language })
    expect(tokens.length).toBeGreaterThan(0)
    expect(highlightLexical(text, { filename: file.toUpperCase() }).equals(tokens)).toBe(true)
    for (let i = 0; i <= text.length; i++)
      checkBounds(highlightLexical(text.slice(0, i), { language }), i)
  },
)

function checkBounds(tokens: EditorTokenStore, length: number) {
  let previous = 0
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens.startAt(i),
      b = tokens.endAt(i)
    if (a < previous || b <= a || b > length || !tokens.styleAt(i)?.color)
      throw new Error(`Invalid run [${a}, ${b}) after ${previous} of ${length}`)
    previous = b
  }
}

test('a selected set supports aliases and keeps other languages plain', () => {
  const lexer = createLexicalHighlighter([rust, python, cpp, go])
  const text = 'fn main() {}'
  expect(highlight(text, rust).equals(lexer.highlight(text))).toBe(true)
  expect(lexer.highlight(text).toTokens()).toEqual(
    highlightLexical(text, { language: 'rs' }).toTokens(),
  )
  expect(lexer.highlight(text, { language: 'ts' }).length).toBe(0)
  expect(lexer.highlight(text, { language: 'toString' }).length).toBe(0)
  const { editor, snapshot } = mount([lexer.plugin()])
  editor.setText(text)
  expect(snapshot().tokens.equals(lexer.highlight(text))).toBe(true)
  editor.setText('def greet(): pass', { languageId: 'py' })
  expect(snapshot().tokens.styleAt(0)).toEqual(styleForTreeSitterCapture('keyword'))
  editor.setText('let v = 7', { languageId: 'typescript' })
  expect(snapshot().tokens.length).toBe(0)
  expect(lexer.highlight('auto value = 2;', { language: 'c++' }).length).toBeGreaterThan(0)
  expect(lexer.highlight('package main', { language: 'golang' }).length).toBe(1)
})

test('URI suffixes, literal path punctuation and trimmed language labels select the worker dialect', () => {
  const uri = 'file:///work/view.TSX?rev=2'
  expect(languageFor(undefined, uri)).toBe(tsx)
  expect(languageFor(' ts ', 'file:///work/view.tsx#rev=2')).toBe(tsx)
  expect(languageFor(' TYPESCRIPT ', 'src/Widget#1.tsx')).toBe(tsx)
  expect(languageFor('TS', 'src/Widget?1.tsx')).toBe(tsx)
  expect(languageFor('ts', 'file:///work/view.ts?file=other.tsx')).toBe(typescript)
  expect(languageFor(undefined, 'file:///work/bun.lock#v2')?.id).toBe('jsonc')
  expect(languageFor(' tsx ', 'view.ts')).toBe(tsx)
})

test('explicit dialects and TSX filenames select only an installed grammar', () => {
  const code = 'const el = <p>test</p>'
  const onlyTs = createLexicalHighlighter([typescript])
  expect(onlyTs.highlight(code, { language: 'ts', filename: 'Card.tsx' }).length).toBe(0)
  const onlyTsx = createLexicalHighlighter([tsx])
  expect(onlyTsx.highlight(code, { language: 'ts', filename: 'Card.tsx' }).length).toBeGreaterThan(
    0,
  )
  const both = createLexicalHighlighter([typescript, tsx])
  expect(
    both
      .highlight(code, { language: 'ts', filename: 'Card.tsx' })
      .equals(highlightLexical(code, { language: 'typescriptreact' })),
  ).toBe(true)
})

test('a CRLF macro continues over physical lines without eating the next declaration', () => {
  const source = '#define TWICE(x) \\\r\n ((x) + \\\r\n (x)) // expand\r\nint value;'
  const tokens = highlightLexical(source, { filename: 'math.h' }).toTokens()
  const painted = tokens.map(({ start, end }) => source.slice(start, end))
  expect(painted).toEqual(['#define', 'TWICE', 'x', '// expand', 'int', 'value', ';'])
})

test('JSON skips separators and keeps escaped comment markers inside strings', () => {
  const source = '{"url":"file:\\"//local/*", "ok":true, "value":-1.5e+2}'
  const tokens = highlightLexical(source, { filename: 'data.json' }).toTokens()
  const painted = tokens.map(({ start, end }) => source.slice(start, end))
  expect(painted).toEqual(['"url"', '"file:\\"//local/*"', '"ok"', 'true', '"value"', '-1.5e+2'])
  expect(tokens[1]?.style).toEqual(styleForTreeSitterCapture('string'))
  expect(tokens.at(-1)?.style).toEqual(styleForTreeSitterCapture('number'))
  const lock = highlightLexical(source, { filename: 'dir\\bun.lock' })
  expect(lock.equals(highlightLexical(source, { language: 'jsonc' }))).toBe(true)
  expect(lock.styleAt(lock.length - 1)).toEqual(styleForTreeSitterCapture('constant'))
})

const multiline = [
  ['rust', '/* open /* nested', 'inner */ let visible = 3; */', 'fn after() {}'],
  ['rust', 'let text = r##"first', '"not closed"# still raw"##;', 'let after = 2;'],
  ['rust', 'let text = "first', 'still quoted";', 'let after = 2;'],
  ['rust', '#![allow(', 'missing_docs)]', 'fn after() {}'],
  ['rust', '#[doc = "open', '] in a string"]', 'fn after() {}'],
  ['rust', 'cases!', '{ first: (1, 2), second: (3, 4) }', 'fn after() {}'],
  ['python', '@decorator(', 'x="value")', 'def after(): pass'],
  ['python', 's = """first', 'second"""', 'print(s)'],
  ['python', 's = f"""first', '{obj.item}"""', 'print(s)'],
  ['c', '/* open', 'end */', 'int after;'],
  ['c', '#define NAME \\', 'body(10)', 'int after;'],
  ['cpp', 'auto text = R"tag(first', 'second)tag";', 'auto after = 3;'],
  ['csharp', 'var s = @"one', 'two ""three""";', 'int after = 1;'],
  ['go', 'value := `one', 'two`', 'println(value)'],
  ['java', 'String label = """', 'next""";', 'int after;'],
  ['css', '/* first', 'second */', '.after { color: #abc; }'],
  ['jsonc', '/* first', 'second */', '{"after":true}'],
] as const

test.each(multiline)('%s resumes a block beginning with %s', (language, opening, middle, after) => {
  const text = '\n'.repeat(7) + opening + '\n' + middle + '\n' + after
  const view = new LexicalViewport({}, languageFor, EditorTokenStore.fromPacked)
  const tokens = view.highlight({
    textSnapshot: createStringTextSnapshot(text),
    languageId: language,
    ranges: [{ startIndex: 0, endIndex: text.length }],
  })
  expect(tokens?.toTokens()).toEqual(highlightLexical(text, { language }).toTokens())
  expect(tokens?.endAt(tokens.length - 1)).toBeGreaterThan(text.indexOf(after))
  if (after.startsWith('fn ')) {
    const keyword = tokens?.toTokens().find((token) => token.start === text.indexOf(after))
    expect(keyword?.style).toEqual(styleForTreeSitterCapture('keyword'))
  }
})

test('the lexical source honors cancellation, clipping, and the editor palette', async () => {
  const source = lexicalSource(rust)()
  const snapshot = createEditorTextBuffer('fn first() {}\nfn second() {}').getTextSnapshot()
  const abort = new AbortController()
  const request = { snapshot, signal: abort.signal, ranges: [{ start: 14, end: 16 }] }
  const tokens = await source.highlight(request)
  expect(tokens).toHaveLength(1)
  expect(tokens[0]?.style.color).toMatch(/var\(--editor-syntax-keyword, #0000ff\)/)
  abort.abort()
  await expect(source.highlight(request)).resolves.toEqual([])
})
