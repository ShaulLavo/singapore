import { Word } from './context'
import { codeLanguage, fieldScope, isUpper, lineEnd, match, skipSpace, type Input } from './code'
import * as Kind from './kinds'

const keywords =
  'break case const continue default do else enum extern for if inline return sizeof static struct switch typedef union volatile while'
const types = 'char double float int long short signed unsigned void _Bool bool size_t ssize_t'
const cppKeywords =
  'catch class co_await co_return co_yield constexpr constinit consteval delete explicit final friend mutable namespace noexcept new override private protected public template throw try typename using concept requires virtual'
const directive = /#[ \t]*[a-zA-Z_]\w*/y
const generic = /<[^(){};\n]{1,96}>\s*\(/y
const number =
  /(?:0x[\da-f']+(?:\.[\da-f']*)?(?:p[+-]?\d+)?|0b[01']+|(?:\d[\d']*(?:\.[\d']*)?|\.\d+)(?:e[+-]?\d+)?)[ulfd]*/iy
const structHead = /\b(?:struct|union|class)\b[^;{}()]*$/
const capitals = /^[A-Z][A-Z0-9_]*$/
const typeSuffix = /(?:_t|_s|_type)$/
const rawString = /R"[\w-]{0,16}\(/y
const macroName = /[a-zA-Z_]\w*/y
const macroParams = /[a-zA-Z_]\w*/g
const opaqueOperators = /(?:<<=?|>>=?|<=|>=|&=|\|=|%=|\^=|\/=|\*=)/y
const beforeType = /^(?:struct|class|enum|union|typename|new|using)$/
const macroTail = /\/\/|\/\*/
const afterType = /[ \t]*(?:[a-zA-Z_]|(?:[*&]{1,2})[ \t]*(?:[a-zA-Z_)>,]|$))/y
const argumentsOfDefinition = /\([^(){};]{1,200}\)\s*\{/y
const cast = /\)[ \t]*(?:[a-zA-Z_0-9(]|["'])/y
const expression = /^(?:return|case|[=+*/%!&|^-])$/

function macroBody(input: Input, start: number) {
  const { text } = input
  let end = lineEnd(text, start)
  input.state.continued = ''
  while (end < text.length && text[end - 1] === '\\') {
    start = end + (text.startsWith('\r\n', end) ? 2 : 1)
    end = lineEnd(text, start)
    if (start === text.length) input.state.continued = '#define'
  }
  // The query leaves replacement text plain, apart from a trailing comment.
  const tail = text.slice(start, end).trimEnd()
  const comment = macroTail.exec(tail)
  if (!comment || (comment[0] === '/*' && !tail.endsWith('*/')))
    return input.emit(end, Kind.plain, ';')
  input.emit(start + comment.index, Kind.plain)
  return input.emit(end, Kind.comment, ';')
}

function preprocessor(input: Input) {
  const { text, index } = input
  const end = match(directive, text, index)
  if (!end) return false
  const name = text.slice(index, end).replace(/\s/g, '')
  input.emit(end, Kind.keyword, name)
  if (name !== '#define') return true
  let start = end
  while (text[start] === ' ' || text[start] === '\t') start++
  const to = match(macroName, text, start)
  if (!to) return true
  const callable = text[to] === '('
  const macro = text.slice(start, to)
  let kind = callable ? Kind.callable : Kind.variable
  if (capitals.test(macro)) kind = Kind.constant
  input.emit(start, Kind.plain)
  input.emit(to, kind)
  if (!callable) return macroBody(input, to)
  const stop = lineEnd(text, to)
  const close = text.slice(to, stop).indexOf(')') + to
  if (close < to) return macroBody(input, to)
  macroParams.lastIndex = to + 1
  for (
    let param = macroParams.exec(text);
    param && param.index < close;
    param = macroParams.exec(text)
  ) {
    input.emit(param.index, Kind.plain)
    input.emit(macroParams.lastIndex, Kind.variable)
  }
  return macroBody(input, close + 1)
}

function cSpecial(input: Input, ch: string) {
  if (!'#<>|-=*&^%/.!LuU'.includes(ch)) return false
  const { text, index: i } = input
  if (ch === '#') return preprocessor(input)
  if (ch === '<' && input.previous === '#include') {
    // An unfinished header extends to the line end. Consume it once even
    // if its text contains more apparent directives.
    let end = i + 1
    while (end < text.length && !'>\r\n'.includes(text[end]!)) end++
    if (text[end] === '>') end++
    return input.emit(end, Kind.string, 'value')
  }
  if (ch === '-' && input.next === '>') return input.emit(i + 2, Kind.punctuation, '->')
  if (ch === '|' && input.next === '|') return input.emit(i + 2, Kind.punctuation, '||')
  if (ch === '.' && text.startsWith('...', i)) return input.emit(i + 3, Kind.plain, '...')
  if ('LuU'.includes(ch) && input.next === '"') return input.quoted(i + 2, '"')
  if (ch === 'u' && text.startsWith('u8"', i)) return input.quoted(i + 3, '"')
  if (ch === '!' && input.next === '=') return input.emit(i + 2, Kind.punctuation, '!=')
  if (!'<>|&%*^/'.includes(ch)) return false
  const end = match(opaqueOperators, text, i)
  if (end) return input.emit(end, Kind.plain, ch)
  return false
}

function cppRole(input: Input, word: string, end: number, next: number) {
  const { previous, text, scope } = input
  if (text.startsWith('::', next) || previous === 'namespace')
    return isUpper(word) ? Kind.type : Kind.plain
  if (previous === '::') {
    const path = text.slice(Math.max(0, input.index - 80), input.index)
    if (text[next] === '(' && /::\w+::$/.test(path)) return Kind.variable
    if (text[next] === '{' && /(?:->|public|protected|private)\s+(?:\w+::)+$/.test(path))
      return Kind.type
  }
  if (word === 'operator' || word === 'decltype' || word === 'static_assert' || word === 'alignof')
    return Kind.plain
  if (
    text[end] === '<' &&
    !text.startsWith('<<', end) &&
    input.scope !== 'template' &&
    previous !== Word.new
  )
    return match(generic, text, next) ? Kind.callable : Kind.type
  if (text[next] === '(' && (previous === 'constexpr' || previous === 'explicit'))
    return Kind.callable
  // A name between a type and a literal initializer is a variable declaration.
  if (
    text[next] === '(' &&
    /["'\d]/.test(text[next + 1] ?? '') &&
    (previous === '>' || previous === 'string' || isUpper(previous))
  )
    return Kind.variable
  if (scope === 'declaration' || scope === 'template') return Kind.type
  if (
    text[next] === '(' &&
    scope === fieldScope &&
    /[,:]\s*$/.test(text.slice(Math.max(0, input.index - 6), input.index))
  )
    return Kind.property
  if (
    text[next] !== '(' &&
    previous === '->' &&
    /\)\s*(?:const\s*)?->\s*$/.test(text.slice(Math.max(0, input.index - 64), input.index))
  )
    return Kind.type
  if ((text[end] === '&' || text[end] === '*') && !expression.test(previous)) return Kind.type
  if (previous === 'using' && text[next] === '=') return Kind.type
  return undefined
}

function cWord(input: Input, word: string, end: number, next = skipSpace(input.text, end)) {
  const { text, previous, scope } = input
  const ch = text[next]
  if (beforeType.test(previous)) return Kind.type
  if (previous === '.' || previous === '->') return ch === '(' ? Kind.callable : Kind.property
  if (previous === 'goto') return Kind.property
  if (previous === '}' && ch === ';') return Kind.type
  if (ch !== '(' && typeSuffix.test(word)) return Kind.type
  if (match(afterType, text, end) && !expression.test(previous) && !text.startsWith('&&', next))
    return Kind.type
  if (capitals.test(word)) return Kind.constant
  if (ch === '(') return previous === '~' ? Kind.variable : Kind.callable
  if (scope === fieldScope) return Kind.property
  if (
    ch === ';' &&
    /\btypedef\b[^;{}]*$/.test(text.slice(Math.max(0, input.index - 80), input.index))
  )
    return Kind.type
  if (previous === '(' && match(cast, text, next)) return Kind.type
  return Kind.variable
}

function cScope({ text, index }: Input, ch: string) {
  if (ch === '{' && /\benum\s+(?:class|struct)\b/.test(text.slice(Math.max(0, index - 48), index)))
    return 'enum'
  if (ch === '{' && structHead.test(text.slice(Math.max(0, index - 96), index))) return fieldScope
  return ch
}

function cppSpecial(input: Input, ch: string) {
  const { text, index, state } = input
  if (ch === 'R') {
    const end = match(rawString, text, index)
    if (end) return input.raw(end, ')' + text.slice(index + 2, end - 1) + '"')
  }
  if (ch === ':' && input.next === ':') return input.emit(index + 2, Kind.plain, '::')
  if (ch === '<' && input.previous === '#include') return cSpecial(input, ch)
  if (
    ch === '<' &&
    (input.previous === 'template' || /[\w>]/.test(text[index - 1] ?? '')) &&
    !'<='.includes(input.next ?? ' ') &&
    text.slice(index + 1, index + 160).includes('>')
  ) {
    state.stack.push('template')
    return input.emit(index + 1, Kind.punctuation, ch)
  }
  if (ch === '>' && input.scope === 'template') {
    state.stack.pop()
    return input.emit(index + 1, Kind.punctuation, ch)
  }
  return cSpecial(input, ch)
}

const shared = {
  punctuation: '-+=*&<>.;',
  charKind: Kind.number,
  numbers: number,
  resume: (input: Input) => input.state.continued === '#define' && macroBody(input, 0),
}

export const c = /* @__PURE__ */ codeLanguage({
  ...shared,
  id: 'c',
  aliases: 'h',
  words: [
    [Kind.keyword, keywords],
    [Kind.type, types],
    [Kind.constant, 'NULL'],
    [Kind.plain, 'true false defined goto'],
  ],
  word: cWord,
  special: cSpecial,
  open: cScope,
})

export const cpp = /* @__PURE__ */ codeLanguage({
  ...shared,
  id: 'cpp',
  aliases: 'c++ cc cxx hpp hh hxx',
  words: [
    [Kind.keyword, keywords + ' ' + cppKeywords],
    [Kind.type, types + ' auto wchar_t char16_t char32_t'],
    [Kind.constant, 'NULL nullptr'],
    [Kind.builtin, 'this'],
    [Kind.plain, 'true false defined goto'],
  ],
  word(input, word, end) {
    const next = skipSpace(input.text, end)
    return cppRole(input, word, end, next) ?? cWord(input, word, end, next)
  },
  special: cppSpecial,
  open(input, ch) {
    if (
      ch === '(' &&
      capitals.test(input.previous) &&
      match(argumentsOfDefinition, input.text, input.index)
    )
      return 'declaration'
    return cScope(input, ch)
  },
})
