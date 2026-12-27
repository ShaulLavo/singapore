import { codeLanguage, match, skipSpace, type Input } from './code'
import * as Kind from './kinds'

const name = /-?[_a-zA-Z\u0080-\uffff-][\w\u0080-\uffff-]*/y
const value = /[+-]?(?:\d*\.?\d+)(?:e[+-]?\d+)?/iy
const color = /#[\da-f]{3,8}\b/iy
const operator = /^(?:and|or|only|not)$/

function cssName(input: Input, end: number) {
  const { scope, previous, text, index } = input
  const word = text.slice(index, end)
  const next = text[skipSpace(text, end)]
  if (scope === '[') return previous === '=' ? Kind.string : Kind.attribute
  if (previous === ':') return Kind.attribute
  if (previous === '.' || previous === '#') return Kind.property
  // A nested selector like p:hover opens another rule before the next semicolon.
  if (scope === '{' && next === ':' && !/^[^;{}]*\{/.test(text.slice(end, end + 96)))
    return Kind.property
  if (scope === '(' && next === ':') return Kind.property
  if (next === '(') return Kind.callable
  if (operator.test(word)) return Kind.punctuation
  if (scope === 'value' || scope === '(') return word.startsWith('--') ? Kind.variable : Kind.plain
  if (word === 'screen' || word === 'print') return Kind.plain
  return Kind.keyword
}

function cssNumber(input: Input, end: number) {
  input.emit(end, Kind.number, 'number')
  const unit = input.text[end] === '%' ? end + 1 : match(name, input.text, end)
  if (unit) input.emit(unit, Kind.type, 'unit')
  return true
}

function cssToken(input: Input, ch: string) {
  const { index: i, text, scope, state } = input
  if (ch === ':' && scope === '{' && input.previous === 'property') {
    state.stack.push('value')
    return input.emit(i + 1, Kind.punctuation, 'value')
  }
  if ((ch === ';' || ch === '}') && scope === 'value') state.stack.pop()
  const hex = ch === '#' && scope === 'value' && match(color, text, i)
  if (hex) return input.emit(hex, Kind.string, 'color')
  const numeric = match(value, text, i)
  if (numeric) return cssNumber(input, numeric)
  if (ch === '@' || ch === '!') {
    const end = match(name, text, i + 1)
    if (end) return input.emit(end, Kind.keyword, 'at')
  }
  const end = match(name, text, i)
  if (!end) return false
  const id = cssName(input, end)
  if (id === Kind.attribute) return input.emit(end, id, 'pseudo')
  return input.emit(
    end,
    id,
    id === Kind.property && input.previous !== '.' && input.previous !== '#' ? 'property' : 'name',
  )
}

export const css = codeLanguage({
  id: 'css',
  slashLineComments: false,
  aliases: 'css',
  punctuation: '#,.;:(){}~>+-*/=^|$',
  words: [],
  open: (input, ch) => (ch === '(' && input.previous === 'pseudo' ? 'selector' : ch),
  special: cssToken,
})
