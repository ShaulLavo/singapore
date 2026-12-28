import {
  createStringTextSnapshot,
  EditorTokenStore,
  type VscodeTheme,
} from '@singapore-editor/core'
import { expect, test, vi } from 'vitest'
import { compareForegrounds } from '../bench/reference'
import { languageFor } from '../src/catalog'
import { highlightLexical } from '../src/index'
import { createLexicalHighlighter, highlight, rust, tsx, zig } from '../src/languages'
import { LexicalViewport } from '../src/viewport'
import { createVscodeLexicalTheme } from '../src/vscode'
import { mount } from './editorFixture'
import { startState } from '../src/language'
import { Runs } from '../src/runs'
import { ScopeWriter } from '../src/scopes/writer'
import { styles } from '../src/kinds'

const definition: VscodeTheme = {
  colors: { 'editor.foreground': '#abc' },
  tokenColors: [
    { scope: 'variable, entity.name.tag', settings: { foreground: '#102030' } },
    { scope: ['variable.other', 'variable.parameter'], settings: { foreground: '#304050' } },
    { scope: 'variable.other.property', settings: { foreground: '#506070' } },
    { scope: 'keyword', settings: { foreground: '#708090' } },
    { scope: 'keyword.operator', settings: { foreground: '#90a0b0' } },
    { scope: 'keyword.operator', settings: { foreground: '#a0b0c0' } },
    { scope: 'source.rust keyword.operator', settings: { foreground: '#c0d0e0' } },
    { scope: 'string', settings: { foreground: '#ffccdd', fontStyle: 'italic' } },
    {
      scope: 'string punctuation.definition.string',
      settings: { foreground: '#afbccc', fontStyle: '' },
    },
    { scope: 'constant.character.escape', settings: { foreground: '#001122' } },
    {
      scope: 'entity.name.function',
      settings: { foreground: '#ffeebb', fontStyle: 'bold underline strikethrough' },
    },
    { scope: 'comment', settings: { foreground: '#777777' } },
    { scope: 'punctuation', settings: { foreground: '#111111' } },
  ],
}
const theme = createVscodeLexicalTheme(definition)

test('shares generic rules across scanners and omits only unadorned foreground runs', () => {
  const colors = createVscodeLexicalTheme({
    fg: '#223344',
    tokenColors: [
      { scope: 'variable', settings: { foreground: '#223344' } },
      { scope: 'entity.name.function', settings: { foreground: '#223344', fontStyle: 'bold' } },
      { scope: 'entity.name.function.rust', settings: { foreground: '#ddeeff' } },
    ],
  })
  expect(colors.resolve(tsx).styles).toBe(colors.resolve(zig).styles)
  expect(colors.resolve(rust).styles).not.toBe(colors.resolve(zig).styles)
  expect(highlight('value', tsx, colors).length).toBe(0)
  expect(highlight('run(value)', tsx, colors).toTokens()).toEqual([
    { start: 0, end: 3, style: { color: '#223344', fontWeight: 700 } },
  ])
  expect(highlight('fn run() {}', rust, colors).styleAt(0).color).toBe('#ddeeff')
})

function styleAt(tokens: EditorTokenStore, index: number) {
  expect(index).toBeGreaterThanOrEqual(0)
  return tokens.toTokens().find((token) => token.start <= index && token.end > index)?.style
}

test('applies scope specificity, selector lists, overrides and inherited styles before packing', () => {
  const text = 'fn say() { let s = "café\\n"; }'
  const tokens = highlight(text, rust, theme)
  const at = (needle: string) => styleAt(tokens, text.indexOf(needle))
  expect(at('fn')?.color).toBe('#708090')
  expect(at('say')).toEqual({
    color: '#ffeebb',
    fontWeight: 700,
    textDecoration: 'underline line-through',
  })
  expect(at('=')?.color).toBe('#c0d0e0')
  expect(at('"')).toEqual({ color: '#afbccc' })
  expect(at('café')).toEqual({ color: '#ffccdd', fontStyle: 'italic' })
  expect(at('\\n')?.color).toBe('#001122')
  expect(at(';')?.color).toBe('#111111')
  expect(theme.resolve(rust)).toBe(theme.resolve(rust))
  expect(highlight(text, rust).styleAt(0).color).toContain('--editor-syntax-')
})

test('selectable and catalog entry points use identical rules for typed JSX and Zig fields', () => {
  const lexer = createLexicalHighlighter([tsx, zig])
  const text = 'export const view = <p>{item.label}</p>'
  const runs = lexer.highlight(text, { theme })
  expect(runs.toTokens()).toEqual(
    highlightLexical(text, { filename: 'Form.tsx', theme }).toTokens(),
  )
  expect(styleAt(runs, text.indexOf('p>'))?.color).toBe('#102030')
  expect(styleAt(runs, text.indexOf('='))?.color).toBe('#a0b0c0')
  expect(styleAt(runs, text.indexOf('label'))?.color).toBe('#506070')
  const field = 'const point = Point{ .width = 7 };'
  const named = lexer.highlight(field, { language: 'zig', theme })
  expect(styleAt(named, field.indexOf('width'))?.color).toBe('#506070')
  expect(lexer.highlight(field, { language: 'rust', theme }).length).toBe(0)
})

test('a theme change invalidates both cached blocks and the last frame without editing', () => {
  const textSnapshot = createStringTextSnapshot('fn run() {}')
  let current: VscodeTheme | undefined = definition
  const dynamic = createVscodeLexicalTheme({ current: () => current })
  const view = new LexicalViewport({ theme: dynamic }, languageFor, EditorTokenStore.fromPacked)
  const paint = () =>
    view.highlight({
      languageId: 'rust',
      textSnapshot,
      ranges: [{ startIndex: 0, endIndex: textSnapshot.length }],
    })!
  const first = paint()
  expect(paint()).toBe(first)
  current = { settings: [{ scope: 'entity.name.function', settings: { foreground: '#778899' } }] }
  expect(styleAt(paint(), 3)?.color).toBe('#778899')
  expect(styleAt(first, 3)?.color).toBe('#ffeebb')
  current = undefined
  expect(paint().toTokens()).toEqual(highlight('fn run() {}', rust).toTokens())
})

test('mounted views repaint on a theme signal and release the subscription when removed', () => {
  const listeners = new Set<() => void>()
  let active = definition
  const dynamic = createVscodeLexicalTheme({
    current: () => active,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  const plugin = createLexicalHighlighter([rust]).plugin({ theme: dynamic })
  const view = mount([plugin])
  view.editor.setText('fn run() {}')
  expect(styleAt(view.snapshot().tokens, 3)?.color).toBe('#ffeebb')
  expect(listeners.size).toBe(1)
  active = { tokenColors: [{ scope: 'entity.name.function', settings: { foreground: '#aaccee' } }] }
  for (const notify of listeners) notify()
  expect(styleAt(view.snapshot().tokens, 3)?.color).toBe('#aaccee')
  view.editor.update({ plugins: [] })
  expect(listeners.size).toBe(0)
})

test('a palette-only theme change refreshes a mounted frame even with the same scanner', () => {
  let current = styles.map(() => ({ color: '#227799' }))
  const listeners = new Set<() => void>()
  const plugin = createLexicalHighlighter([rust]).plugin({
    theme: {
      resolve: (language) => ({ ...language, styles: current }),
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  })
  const view = mount([plugin])
  view.editor.setText('fn run() {}')
  const first = view.snapshot().tokens
  expect(first.styleAt(0).color).toBe('#227799')
  current = styles.map(() => ({ color: '#ff55cc' }))
  for (const notify of listeners) notify()
  expect(view.snapshot().tokens.styleAt(0).color).toBe('#ff55cc')
  expect(first.styleAt(0).color).toBe('#227799')
})

test.each(['/*', '/**'])('preserves %s scope and delimiters through block boundaries', (open) => {
  const comments = createVscodeLexicalTheme({
    tokenColors: [
      { scope: 'comment.block', settings: { foreground: '#003300' } },
      { scope: 'comment.block.documentation', settings: { foreground: '#009900' } },
      { scope: 'comment.line', settings: { foreground: '#aa6600' } },
      { scope: 'punctuation.definition.comment', settings: { foreground: '#990033' } },
    ],
  })
  const text = open + '\n' + 'body\n'.repeat(60) + '*/\n// done'
  const textSnapshot = createStringTextSnapshot(text)
  const view = new LexicalViewport({ theme: comments }, languageFor, EditorTokenStore.fromPacked)
  const painted = view.highlight({
    languageId: 'typescript',
    textSnapshot,
    ranges: [{ startIndex: 0, endIndex: text.length }],
  })!
  const whole = highlightLexical(text, { language: 'typescript', theme: comments })
  expect(styleAt(painted, textSnapshot.lineStart(24))).toEqual(styleAt(whole, text.indexOf('body')))
  expect(painted.toTokens()).toEqual(whole.toTokens())
})

test('a themed viewport stays bounded on a long line and reuses an unchanged frame', () => {
  const textSnapshot = createStringTextSnapshot(
    'const view = <Menu value={item.key} />; '.repeat(20_000),
  )
  const read = vi.spyOn(textSnapshot, 'readRange')
  const view = new LexicalViewport({ theme }, languageFor, EditorTokenStore.fromPacked)
  const request = {
    languageId: 'tsx',
    textSnapshot,
    ranges: [{ startIndex: 330_000, endIndex: 470_000 }],
  }
  const first = view.highlight(request)!
  expect(first.length).toBeGreaterThan(10)
  expect(first.startAt(0)).toBeGreaterThanOrEqual(330_000)
  expect(read.mock.calls.reduce((n, [a, b]) => n + b - a, 0)).toBeLessThanOrEqual(16_384)
  read.mockClear()
  expect(view.highlight(request)).toBe(first)
  expect(read).not.toHaveBeenCalled()
})

test('Python classifies each dotted path once, with or without a call', () => {
  const calls = createVscodeLexicalTheme({
    tokenColors: [{ scope: 'meta.function-call', settings: { foreground: '#aabb00' } }],
  })
  const path = 'member.'.repeat(1024) + 'last'
  const source = path + '\n' + path + '()'
  const paths = vi.spyOn(ScopeWriter.prototype, 'startPath')
  try {
    const tokens = highlightLexical(source, { language: 'python', theme: calls })
    expect(styleAt(tokens, 0)).toBeUndefined()
    expect(styleAt(tokens, path.length + 1)?.color).toBe('#aabb00')
    expect(styleAt(tokens, source.lastIndexOf('last'))?.color).toBe('#aabb00')
    expect(paths).toHaveBeenCalledTimes(2)
  } finally {
    paths.mockRestore()
  }
})

test('a slash at the start of a resumed template stays inside the template', () => {
  const text = 'const value = `' + '\n'.repeat(24) + '/\\/'
  const view = new LexicalViewport({ theme }, languageFor, EditorTokenStore.fromPacked)
  const tokens = view.highlight({
    languageId: 'typescript',
    textSnapshot: createStringTextSnapshot(text),
    ranges: [{ startIndex: 0, endIndex: text.length }],
  })!
  expect(tokens.toTokens()).toEqual(highlightLexical(text, { theme }).toTokens())
  expect(styleAt(tokens, text.length - 1)?.color).toBe('#001122')
  expect(tokens.endAt(tokens.length - 1)).toBe(text.length)
})

test.each(['(', '['])('unfinished %s nesting does bounded work per delimiter', (mark) => {
  const state = startState()
  let slots = 0
  state.stack = new Proxy(state.stack, {
    get(target, property, receiver) {
      if (typeof property === 'string' && /^\d+$/.test(property)) slots++
      return Reflect.get(target, property, receiver)
    },
  })
  const text = mark.repeat(2048)
  theme.resolve(tsx).scan(text, state, new Runs(text.length))
  expect(state.stack.length).toBe(text.length)
  // Measure inspected stack slots, independent of the machine's clock speed.
  expect(slots).toBeLessThan(text.length * 12)
})

test('color agreement ignores plain and whitespace padding, and charges missing and extra paint', () => {
  const text = 'y x'.padEnd(400, 'z')
  const first = EditorTokenStore.fromTokens([
    { start: 0, end: 2, style: { color: '#cc7711' } },
    { start: 3, end: text.length, style: { color: '#AABBCC' } },
  ])
  const final = EditorTokenStore.fromTokens([{ start: 2, end: 3, style: { color: '#123456' } }])
  expect(compareForegrounds(text, first, final, definition)).toEqual({ units: 2, different: 2 })
  expect(compareForegrounds(text, final, first, definition)).toEqual({ units: 2, different: 2 })
})
