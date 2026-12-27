import { describe, expect, test, vi } from 'vitest'
import { styleForTreeSitterCapture, type EditorTokenStore } from '@singapore-editor/core'
import { highlightLexical, type LexicalOptions } from '../src/index'
import * as characters from '../src/characters'
import { Input } from '../src/code'

function check(source: string, options?: LexicalOptions) {
  const tokens = highlightLexical(source, options)
  return (word: string, capture: string | null) => {
    const start = source.indexOf(word)
    expect(start).toBeGreaterThanOrEqual(0)
    const expected = capture ? styleForTreeSitterCapture(capture) : null
    for (let i = start; i < start + word.length; i++) {
      const match = tokens.toTokens().find((t) => t.start <= i && t.end > i)
      expect(match?.style ?? null, word).toEqual(expected)
    }
  }
}

function checkRuns(tokens: EditorTokenStore, length: number) {
  let end = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens.tokenAt(i)
    expect(token.start).toBeGreaterThanOrEqual(end)
    expect(token.end).toBeGreaterThan(token.start)
    expect(token.end).toBeLessThanOrEqual(length)
    expect(token.style.color).toBeTruthy()
    end = token.end
  }
}

test('uses the editor capture palette for bare text and preserves source offsets', () => {
  const probe = check('/* 🎉 */\r\nexport const привет = console.log(0xAB_CD, "你好") // τέλος')
  probe('/* 🎉 */', 'comment')
  probe('export', 'keyword.import')
  probe('const', 'keyword.declaration')
  probe('привет', 'variable')
  probe('console', 'variable.builtin')
  probe('log', 'function.method')
  probe('0xAB_CD', 'number')
  probe('"你好"', 'string')
  probe('// τέλος', 'comment')
})

test('distinguishes imported types, declarations, parameters and member calls', () => {
  const probe = check(
    'import type { User } from "./x"; interface Entry { label: string }\nfunction greet(user: Entry) { return user.label.toString() }',
  )
  probe('type', 'keyword.import')
  probe('User', 'type')
  probe('interface', 'keyword.type')
  probe('Entry', 'type.definition')
  probe('label', 'property')
  probe('string', 'type.builtin')
  probe('greet', 'function')
  probe('user', 'variable.parameter')
  probe('return', 'keyword.control')
  probe('toString', 'function.method')
})

test('scans substitutions, nested templates and escapes without absorbing following code', () => {
  const probe = check(
    'let a = `before ${obj.key + `inner ${123}`} after`; const b = "escaped \\" ok"',
  )
  probe('before', 'string')
  probe('${', 'punctuation.special')
  probe('key', 'property')
  probe('inner', 'string')
  probe('123', 'number')
  probe('after', 'string')
  probe('const', 'keyword.declaration')
  probe('ok', 'string')
})

test.each([
  ['javascript', '/['.repeat(8192)],
  ['python', '@f("' + '\\"'.repeat(8000)],
  ['python', "@f('" + "\\'".repeat(8000)],
] as const)('attempts an unfinished %s literal only once per line', (language, text) => {
  const attempts = vi.spyOn(characters, 'match')
  try {
    highlightLexical(text, { language })
    expect(attempts).toHaveBeenCalledTimes(1)
  } finally {
    attempts.mockRestore()
  }
})

test('resumes matching regular expressions on the next line after an unfinished class', () => {
  const probe = check('const broken = /[x\nconst next = /[a/b]+/gi', { language: 'javascript' })
  probe('/[a/b]+/gi', 'string.special')
})

test.each(['c', 'cpp'])(
  'unfinished %s includes advance to the end of the line once',
  (language) => {
    const incomplete = '#include<'.repeat(1800)
    const text = incomplete + '\n#include <stdio.h>\nint answer;'
    const emits = vi.spyOn(Input.prototype, 'emit')
    try {
      const probe = check(text, { language })
      expect(emits.mock.calls.length).toBeLessThan(20)
      probe('<stdio.h>', 'string')
      probe('int', 'type.builtin')
    } finally {
      emits.mockRestore()
    }
  },
)

test.each(['#include<vector>', '#include <vector>', '# include<path/name.h>'])(
  'C++ recognizes %s as a header before looking for template arguments',
  (directive) => {
    const probe = check(directive + '\nstd::vector<int> items;', { language: 'cpp' })
    probe(directive.slice(directive.indexOf('<')), 'string')
    probe('int', 'type.builtin')
  },
)

test('Go import detection never inspects blank lines after an identifier', () => {
  const text = 'x := value' + '\n'.repeat(8000) + '"'
  const slice = vi.fn((start: number, end: number) => text.slice(start, end))
  const tracked = Object.assign(Object(text), { slice })
  highlightLexical(tracked, { language: 'go' })
  expect(slice).toHaveBeenCalled()
  for (const [start, end] of slice.mock.calls) expect(end - start).toBeLessThanOrEqual(96)
  check('alias\n"other"', { language: 'go' })('alias', 'variable')
  check('import alias "example.com/demo"', { language: 'go' })('alias', null)
})

test('CSS keeps declarations after URLs and still recognizes block comments', () => {
  const source = '.a{background:url(https://example.com/a.png);color:red}.b{display:none}/* ok */'
  const probe = check(source, { language: 'css' })
  probe('color', 'property')
  probe('display', 'property')
  probe('/* ok */', 'comment')
})

test('tells common regex literals apart from division, comments and strings', () => {
  const probe = check('const re = /[a/b]+\\/\\d/gi; let result = a / b / 2; /* alert(\ntrue) */')
  probe('/[a/b]+\\/\\d/gi', 'string.special')
  check('a / b / 2')('/', 'operator')
  probe('result', 'variable')
  probe('2', 'number')
  probe('alert', 'comment')
  probe('true', 'comment')
})

test('handles nested JSX and plain text between elements', () => {
  const probe = check(
    'const ui = <Widget data-id="x"><div>plain text{obj.title}</div><Icon /></Widget>',
    { language: 'ts', filename: 'index.tsx' },
  )
  probe('Widget', 'type')
  probe('data-id', 'attribute')
  probe('"x"', 'string')
  probe('div', 'tag')
  probe('plain text', null)
  probe('title', 'property')
  probe('Icon', 'type')
})

test('recognizes aliases, respects the JS dialect, and leaves other languages plain', () => {
  check('let x = new Factory()', { language: 'javascript' })('Factory', 'constructor')
  check('const x = <p>hi</p>', { language: 'javascriptreact' })('p', 'tag')
  check('const x = <p>hi</p>', { language: 'typescriptreact' })('hi', null)
  check('const x = 1', { filename: 'api.mts' })('const', 'keyword.declaration')
  expect(highlightLexical('const v = 1', { language: 'plaintext' }).length).toBe(0)
  expect(highlightLexical('', { language: 'ts' }).length).toBe(0)
})

describe('incomplete syntax', () => {
  const source =
    '/*x*/const π = \u0060outer ${({x: \u0060y${1}\u0060})}\u0060; let view = <C title="x">{π}</C>'
  test('every edit prefix makes progress and returns ordered in-bounds runs', () => {
    for (let i = 0; i <= source.length; i++)
      checkRuns(highlightLexical(source.slice(0, i), { language: 'tsx' }), i)
  })
  test('grows the packed buffers even for dense and malformed input', () => {
    const dense = 'a+1,'.repeat(7000)
    const tokens = highlightLexical(dense)
    expect(tokens.length).toBe(dense.length)
    expect(tokens.endAt(tokens.length - 1)).toBe(dense.length)
    checkRuns(highlightLexical('\uD800\uDC01{\uD800'), 4)
  })
})
