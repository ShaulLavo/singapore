import { Word } from './context'
import { codeLanguage, typeScope, fieldScope, match, skipSpace, type Input } from './code'
import * as Kind from './kinds'

const primitives =
  /^(?:u?int(?:8|16|32|64)?|uintptr|byte|rune|string|bool|any|error|float(?:32|64)|complex(?:64|128))$/
const number =
  /(?:0x[\da-f_]+(?:\.[\da-f_]*)?(?:p[+-]?[\d_]+)?|0b[01_]+|0o[0-7_]+|(?:[\d_]+(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?[\d_]+)?)i?/iy
const typed = /[a-zA-Z_*[<]/
const typeContext = /^(?:struct|map|type|chan|\*|\])$/
const valueContext =
  /^(?:if|for|switch|case|range|return|var|const|func|go|defer|else|select|break|continue|package|import|goto)$/
const beforeType = /(?:\b(?:var|type|const)\s+\w+|\b\w+|\]|\)|\*)[ \t]+$/
const importPrefix = /(?:^|\n)[ \t]*(?:import[ \t]+)?$/
const qualifier = /\.\w+([ \t]*\{)?/y
const generic = /\[[\w,. *\]]{1,64}\]\(/y

function typePosition(input: Input) {
  const { previous, scope, index, text } = input
  if (scope === typeScope && (previous === '(' || previous === '[' || previous === ',')) return true
  if (
    typeContext.test(previous) ||
    (previous === ')' &&
      text[index - 1] !== '\n' &&
      /\)[ \t]+$/.test(text.slice(Math.max(0, index - 24), index)))
  )
    return true
  if (scope === fieldScope) return previous !== ','
  if (valueContext.test(previous)) return false
  return beforeType.test(text.slice(Math.max(0, index - 60), index))
}

function importAlias({ text, index }: Input, end: number, next: number) {
  if (next === end || !importPrefix.test(text.slice(Math.max(0, index - 96), index))) return false
  // Go import names and their paths belong to the same physical line.
  for (let i = end; i < next; i++) {
    if (text[i] !== ' ' && text[i] !== '\t') return false
  }
  return true
}

function goWord(input: Input, word: string, end: number) {
  const { previous, text, scope } = input
  const next = skipSpace(text, end)
  const ch = text[next] ?? ''
  if (previous === 'package') return Kind.plain
  if (
    previous === Word.type ||
    (scope === typeScope && (text.startsWith('struct', next) || text.startsWith('interface', next)))
  )
    return Kind.type
  if (previous === 'func') return Kind.callable
  if (ch === '"' && importAlias(input, end, next)) return Kind.plain
  if (
    scope === fieldScope &&
    (ch === ',' || typed.test(ch)) &&
    !text.slice(end, next).includes('\n')
  )
    return Kind.property
  if (scope === 'interface' && ch === '(') return Kind.property
  if (ch === '(' || (ch === '[' && match(generic, text, end))) {
    if (previous === ']' || previous === '*') return Kind.type
    return Kind.callable
  }
  if (previous === '.') return Kind.property
  if (ch === '.' && match(qualifier, text, end)) {
    const to = qualifier.lastIndex
    if (text[to] !== '(' && ((text[to - 1] === '{' && text[to - 2] !== ' ') || typePosition(input)))
      return Kind.plain
  }
  if (primitives.test(word)) return Kind.type
  if (ch === '=' || ch === ':' || ch === '.') return Kind.variable
  if (typePosition(input) || text[end] === '{') return Kind.type
  return Kind.variable
}

function goSpecial(input: Input, ch: string) {
  const { index, text } = input
  if (ch === ':' && input.next === '=') return input.emit(index + 2, Kind.punctuation, ':=')
  if (ch === '.' && text.startsWith('...', index))
    return input.emit(index + 3, Kind.punctuation, '...')
  if (ch !== '.') return false
  const end = match(qualifier, text, index)
  if (!end || text[end] === '(') return false
  const before = text.slice(Math.max(0, index - 80), index)
  if (
    input.scope !== typeScope &&
    input.scope !== fieldScope &&
    (text[end - 1] !== '{' || text[end - 2] === ' ') &&
    !/(?:\b(?!(?:if|for|switch|return|range|var|const|case|go|defer)\b)\w+[ \t]+|[*\])])\w+$/.test(
      before,
    )
  )
    return false
  const nameEnd = match(/\w+/y, text, index + 1)
  input.emit(index + 1, Kind.plain)
  return input.emit(nameEnd, Kind.type, 'typeName')
}

export const go = codeLanguage({
  id: 'go',
  aliases: 'golang',
  words: [
    [
      Kind.keyword,
      'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var',
    ],
    [Kind.constant, 'true false nil iota'],
  ],
  punctuation: '-!*/&%^+<=>|~',
  backticks: true,
  numbers: number,
  word: goWord,
  open({ previous }, ch) {
    if (ch === '[' && previous === 'map') return typeScope
    if (ch === '(' && /^(?:type|new|make|\.|\))$/.test(previous)) return typeScope
    if (ch === '{' && previous === 'interface') return 'interface'
    if (ch === '{' && previous === Word.struct) return fieldScope
    return ch
  },
  special: goSpecial,
})
