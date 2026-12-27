import { Frame, LanguageId } from './context'
import { ascii, letter, digits, identifierEnd, lineEnd, match, skipSpace } from './characters'
import * as Kind from './kinds'
import type { TokenSink } from './runs'
import { type Dialect, Previous, at, braceScope, rememberWord, wordKind } from './words'
import type { LexicalLanguage, ScanState } from './language'

function script(id: string, aliases: string, types: boolean, jsx: boolean): LexicalLanguage {
  const dialect = { types, jsx }
  return { id, aliases, scan: (source, state, runs) => scan(source, dialect, state, runs) }
}

export const javascript = /* @__PURE__ */ script(
  LanguageId.javascript,
  'js jsx cjs mjs javascriptreact node',
  false,
  true,
)
export const typescript = /* @__PURE__ */ script(LanguageId.typescript, 'ts cts mts', true, false)
export const tsx = /* @__PURE__ */ script(LanguageId.tsx, 'typescriptreact', true, true)

const numeric =
  /(?:0x[\da-f_]+|0o[0-7_]+|0b[01_]+|(?:[\d_]+(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?[\d_]+)?)n?/iy
const regexLiteral = /\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^[/\\\r\n])+\/[dgimsuvy]*/y
const expressionStart =
  /^(?:[([{,;:=!?&|+*%^~<>-]|return|throw|yield|case|typeof|void|default|await)$/
const childText = /[^<{]+/y
const tagStart = /<(?=[A-Za-z>])/y
const typeParameters = /<[A-Za-z_$][\w$., =[\]|]{0,96}>\s*\(/y

function tagWord(word: string, previous: string, language: Dialect): number {
  if (previous === '.') return Kind.property
  if (previous !== '<' && previous !== '</') return Kind.attribute
  if (/^[a-z]/.test(word)) return Kind.keyword
  return language.types ? Kind.type : Kind.definition
}

function quoted(text: string, i: number, state: ScanState, runs: TokenSink): number {
  const start = i
  const quote = state.continued || text[i++]!
  state.continued = quote
  while (i < text.length) {
    const ch = text[i++]!
    if (ch === '\\') {
      i = Math.min(text.length, i + (text.startsWith('\r\n', i) ? 2 : 1))
      continue
    }
    if (ch === quote) {
      state.continued = ''
      break
    }
    if (quote === '`' && ch === '$' && text[i] === '{') {
      runs.add(start, i - 1, Kind.string, 'template-literal')
      runs.add(i - 1, i + 1, Kind.punctuation)
      state.continued = ''
      state.stack.push('$')
      state.previous = '{'
      return i + 1
    }
    if (quote !== '`' && (ch === '\n' || ch === '\r')) {
      state.continued = ''
      i--
      break
    }
  }
  runs.add(start, i, Kind.string, quote === '`' ? 'template-literal' : undefined)
  state.previous = 'value'
  return i
}

function commentEnd(text: string, i: number, state: ScanState): number {
  const continued = state.continued !== ''
  if (!continued && text[i + 1] === '/') return lineEnd(text, i + 2)
  const end = text.indexOf('*/', continued ? i : i + 2)
  state.continued = end < 0 ? '*/' : ''
  return end < 0 ? text.length : end + 2
}

function jsxStart(text: string, i: number, scope: string, previous: string): boolean {
  if (scope !== '>' && previous && !expressionStart.test(previous)) return false
  return at(tagStart, text, i) && !at(typeParameters, text, i)
}

function punctuationEnd(
  text: string,
  i: number,
  state: ScanState,
  scope: string,
  jsx: boolean,
): number {
  const ch = text[i]!
  const next = text[i + 1]
  const previous = state.previous
  state.previous = ch
  if (ch === '.' && text.startsWith('...', i)) {
    state.previous = '...'
    return i + 3
  }
  if (ch === '=' && previous === Previous.typeName) state.previous = Previous.typeBody
  if (scope === '>' && ch === '<' && next === '/') {
    state.stack[state.stack.length - 1] = '/'
    state.previous = '</'
    return i + 2
  }
  if (ch === '/' && scope === '<' && next === '>') {
    state.stack.pop()
    return i + 2
  }
  if (ch === '>' && (scope === '<' || scope === '/')) {
    state.stack.pop()
    if (scope === '<') state.stack.push('>')
    return i + 1
  }
  if (jsx || ch === '[') state.stack.push(ch)
  if (ch === '(') state.stack.push(previous === Previous.functionName ? Frame.parameters : '(')
  if (ch === '{') state.stack.push(braceScope(previous, scope))
  if (ch === ')' || ch === ']' || ch === '}') {
    if (ch === '}' && scope === '$') state.continued = '`'
    state.stack.pop()
  }
  if (ch === '?' && (next === '?' || next === '.')) {
    state.previous = next
    return i + 2
  }
  return i + 1
}

function scanWord(
  text: string,
  start: number,
  state: ScanState,
  runs: TokenSink,
  language: Dialect,
  scope: string,
): number {
  const tag = scope === '<' || scope === '/'
  const end = identifierEnd(text, start, tag)
  if (end === start) return start + 1
  const word = text.slice(start, end)
  const id = tag
    ? tagWord(word, state.previous, language)
    : wordKind(text, word, end, state.previous, scope, language)
  runs.add(start, end, id === Kind.string && runs.scopes ? Kind.variable : id)
  state.previous = rememberWord(id, word, state.previous)
  return end
}

function scanSymbol(
  text: string,
  start: number,
  state: ScanState,
  runs: TokenSink,
  language: Dialect,
  scope: string,
): number {
  const ch = text[start]!
  const previous = state.previous
  const jsx = ch === '<' && language.jsx && jsxStart(text, start, scope, previous)
  const end = punctuationEnd(text, start, state, scope, jsx)
  if (runs.symbol) {
    runs.symbol(start, end, scope, previous)
    return end
  }
  if (ch === ':' || ch === '#' || state.previous === '...') return end
  if (ch === '?' && (end === start + 1 || (text[start + 1] === '.' && text[end] === '(')))
    return end
  runs.add(start, end, scope === '$' && ch !== '}' ? Kind.string : Kind.punctuation)
  return end
}

function regexStart(state: ScanState, scope: string): boolean {
  if (scope === '<' || scope === '/') return false
  return !state.previous || expressionStart.test(state.previous)
}

// The stack also holds template substitutions ($), JSX tags (< and /) and children (>).
function scan(text: string, language: Dialect, state: ScanState, runs: TokenSink): void {
  let i = 0
  let retryRegexAt = 0
  while (i < text.length) {
    const code = text.charCodeAt(i)
    if (code <= 32 && !state.continued) {
      i = skipSpace(text, i + 1)
      continue
    }
    const length = state.stack.length
    const scope = length ? state.stack[length - 1]! : ''
    const ch = text[i]!
    const next = text[i + 1]
    const start = i
    if (scope === '>' && at(childText, text, i)) {
      i = childText.lastIndex
      continue
    }
    if (
      state.continued === '*/' ||
      (!state.continued && ch === '/' && (next === '*' || next === '/'))
    ) {
      i = commentEnd(text, i, state)
      runs.add(start, i, Kind.comment)
      continue
    }
    if (state.continued || ch === '"' || ch === "'" || ch === '`') {
      i = quoted(text, i, state, runs)
      continue
    }
    const kind = ascii[code]
    if (kind === letter || code > 127) {
      i = scanWord(text, start, state, runs, language, scope)
      continue
    }
    if ((kind === digits || ch === '.') && at(numeric, text, i)) {
      i = numeric.lastIndex
      runs.add(start, i, Kind.number)
      state.previous = 'value'
      continue
    }
    const candidate = ch === '/' && i >= retryRegexAt && regexStart(state, scope)
    const close = candidate && match(regexLiteral, text, i)
    if (close) {
      i = close
      runs.add(start, i, Kind.string, 'regex')
      state.previous = 'value'
      continue
    }
    // A failed literal has already searched this line. In an unclosed
    // character class each subsequent slash could rescan the whole suffix.
    if (candidate) retryRegexAt = lineEnd(text, i + 1)
    i = scanSymbol(text, start, state, runs, language, scope)
  }
}
