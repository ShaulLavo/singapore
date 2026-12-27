import {
  createStringTextSnapshot,
  EditorTokenStore,
  styleForTreeSitterCapture,
  type TextReadSnapshot,
} from '@singapore-editor/core'
import { expect, test, vi } from 'vitest'
import { highlightLexical } from '../src/index'
import { resolveLanguages } from '../src/language'
import { javascript, typescript, tsx } from '../src/scan'
import { LexicalViewport } from '../src/viewport'
import { createVscodeLexicalTheme } from '../src/vscode'

function viewport() {
  return new LexicalViewport(
    {},
    resolveLanguages([typescript, javascript, tsx]),
    EditorTokenStore.fromPacked,
  )
}

function read(
  view: LexicalViewport<EditorTokenStore>,
  textSnapshot: TextReadSnapshot,
  startIndex = 0,
  endIndex = textSnapshot.length,
) {
  return view.highlight({
    languageId: 'typescript',
    textSnapshot,
    ranges: [{ startIndex, endIndex }],
  })!
}

test.each([1, 64, 128])(
  'reserves the requested %i blocks before scanning blank context',
  (blocks) => {
    const start = 2048
    const source = '\n'.repeat(start) + 'const x=1\n'.repeat(blocks * 8)
    const text = createStringTextSnapshot(source)
    const reads = vi.spyOn(text, 'readRange')
    const view = viewport()
    const tokens = read(view, text, start)
    expect(tokens.startAt(0)).toBe(start)
    expect(tokens.endAt(tokens.length - 1)).toBe(source.length - 1)
    expect(reads.mock.calls.length).toBeLessThanOrEqual(128)
    expect(read(view, text, start)).toBe(tokens)
  },
)

test.each([
  { description: 'blank rows', gap: '\n'.repeat(1500) },
  { description: 'wide rows', gap: '\n' + ' '.repeat(1900) + '\n' },
  { description: 'separate pieces of one line', gap: ' '.repeat(2050) },
])('context between sparse requests cannot starve later code across $description', ({ gap }) => {
  const line = 'const x=1'
  const prefix = '\n'.repeat(2048)
  const source = prefix + (line + gap).repeat(12)
  const textSnapshot = createStringTextSnapshot(source)
  const reads = vi.spyOn(textSnapshot, 'readRange')
  const ranges = Array.from({ length: 12 }, (_, i) => {
    const startIndex = prefix.length + i * (line.length + gap.length)
    return { startIndex, endIndex: startIndex + line.length }
  })
  const tokens = viewport().highlight({ textSnapshot, languageId: 'typescript', ranges })!
  const starts = new Set(tokens.toTokens().map((token) => token.start))
  for (const range of ranges) expect(starts.has(range.startIndex)).toBe(true)
  expect(reads.mock.calls.reduce((n, [start, end]) => n + end - start, 0)).toBeLessThanOrEqual(
    16384,
  )
  expect(reads.mock.calls.length).toBeLessThanOrEqual(128)
})

test('a distant horizontal window and a giant line have bounded reads', () => {
  const line = 'const value = 123; '
  const text = createStringTextSnapshot(line.repeat(100_000))
  const reads = vi.spyOn(text, 'readRange')
  const view = viewport()
  const start = 70_000 * line.length
  const result = read(view, text, start)
  expect(result.startAt(0)).toBe(start)
  expect(result.styleAt(0)).toEqual(styleForTreeSitterCapture('keyword.declaration'))
  const calls = reads.mock.calls
  expect(calls[0]![0]).toBeGreaterThanOrEqual(start - 2048)
  expect(calls.reduce((n, [a, b]) => n + b - a, 0)).toBeLessThanOrEqual(16384)
  expect(result.endAt(result.length - 1)).toBeLessThanOrEqual(start + 16384)
  reads.mockClear()
  expect(read(view, text, start)).toBe(result)
  expect(reads).not.toHaveBeenCalled()
})

test('disjoint gaps share one block scan without painting any intervening worker colors', () => {
  const source = '// ' + 'a'.repeat(96) + '\n'
  const textSnapshot = createStringTextSnapshot(source.repeat(24))
  const reads = vi.spyOn(textSnapshot, 'readRange')
  const theme = createVscodeLexicalTheme({
    tokenColors: [{ scope: 'comment', settings: { foreground: '#559933' } }],
  })
  const view = new LexicalViewport(
    { theme },
    resolveLanguages([typescript]),
    EditorTokenStore.fromPacked,
  )
  const ranges = Array.from({ length: 24 }, (_, i) => ({
    startIndex: i * 100,
    endIndex: i * 100 + 99,
  }))
  const tokens = view.highlight({ textSnapshot, languageId: 'typescript', ranges })!
  expect(tokens.toTokens()).toEqual(
    ranges.map(({ startIndex, endIndex }) => ({
      start: startIndex,
      end: endIndex,
      style: { color: '#559933' },
    })),
  )
  expect(reads.mock.calls).toEqual([[0, 2399]])
})

test('scanning disjoint gaps clips a crossing string and leaves the answered middle alone', () => {
  const source = 'const v = "first plain last"'
  const from = source.indexOf('plain')
  const view = viewport()
  const tokens = view.highlight({
    textSnapshot: createStringTextSnapshot(source),
    languageId: 'js',
    ranges: [
      { startIndex: 0, endIndex: from },
      { startIndex: from + 5, endIndex: source.length },
    ],
  })!
  expect(tokens.toTokens().slice(-2)).toEqual([
    { start: 10, end: from, style: styleForTreeSitterCapture('string') },
    { start: from + 5, end: source.length, style: styleForTreeSitterCapture('string') },
  ])
})

test('dense blocks grow the packed columns and clip both window edges', () => {
  const source = 'let s = "left edge";\n' + 'a+b*c-2;\n'.repeat(100) + 'let t = "right edge";'
  const start = source.indexOf('edge')
  const end = source.lastIndexOf('edge')
  const expected = highlightLexical(source)
    .toTokens()
    .filter((run) => run.start < end && run.end > start)
    .map((run) => ({ ...run, start: Math.max(start, run.start), end: Math.min(end, run.end) }))
  const text = createStringTextSnapshot(source)
  const view = viewport()
  read(view, text)
  expect(read(view, text, start, end).toTokens()).toEqual(expected)
})

test('an overlapping scroll carries comment state beyond the ordinary context budget', () => {
  const text = createStringTextSnapshot('/*\n' + 'const x = 1234;\n'.repeat(900) + '*/\nconst a=1')
  const view = viewport()
  read(view, text, 0, text.lineStart(300))
  const start = text.lineStart(270)
  const next = read(view, text, start, text.lineStart(500))
  expect(next.startAt(0)).toBe(start)
  expect(next.length).toBe(1)
  expect(next.styleAt(0)).toEqual(styleForTreeSitterCapture('comment'))
})

test('edits propagate through unchanged blocks until the outgoing state converges', () => {
  const line = 'const total = 23;\n'
  const suffix = line.repeat(29) + '*/\n' + line.repeat(18)
  const view = viewport()
  for (const head of ['//', '/*', '//']) {
    const source = head + '\n' + suffix
    const text = createStringTextSnapshot(source)
    expect(read(view, text).toTokens()).toEqual(highlightLexical(source).toTokens())
  }
})

test('block boundaries retain a nested template and JSX tag', () => {
  const source =
    'const el = <div\n' +
    '  data-x="text"\n'.repeat(12) +
    '>Hello {`one\n' +
    'two\n'.repeat(14) +
    '${row.name}`}</div>'
  const view = viewport()
  const tokens = view.highlight({
    textSnapshot: createStringTextSnapshot(source),
    languageId: 'tsx',
    ranges: [{ startIndex: 0, endIndex: source.length }],
  })
  expect(tokens?.toTokens()).toEqual(highlightLexical(source, { language: 'tsx' }).toTokens())
})

test('a fresh snapshot or dialect cannot inherit another document’s state', () => {
  const text = createStringTextSnapshot('let greeting = <p>hello</p>')
  const view = viewport()
  const ts = read(view, text)
  const asTsx = view.highlight({
    textSnapshot: text,
    languageId: 'tsx',
    ranges: [{ startIndex: 0, endIndex: text.length }],
  })
  expect(asTsx?.toTokens()).not.toEqual(ts.toTokens())
  expect(read(view, text).toTokens()).toEqual(ts.toTokens())
})

test('an overlapping scroll reads only the newly exposed blocks', () => {
  const text = createStringTextSnapshot('let answer = 42;\n'.repeat(500))
  const reads = vi.spyOn(text, 'readRange')
  const view = viewport()
  read(view, text, 0, text.lineStart(48))
  reads.mockClear()
  read(view, text, text.lineStart(8), text.lineStart(56))
  expect(reads.mock.calls).toEqual([[text.lineStart(48), text.lineStart(56)]])
})

test('many unclosed scopes do not accumulate in saved scan states', () => {
  const text = createStringTextSnapshot('{'.repeat(100) + '\n' + '('.repeat(1000) + '\n'.repeat(24))
  const view = viewport()
  read(view, text)
  const frame = view['frame'].get(text)!
  expect(frame.checkpoints.size).toBeGreaterThan(0)
  for (const state of frame.checkpoints.values())
    expect(state.stack.length).toBeLessThanOrEqual(128)
})
