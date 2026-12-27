import { Frame, Word } from './context'
import { codeLanguage, isUpper, match, skipSpace, type Input } from './code'
import * as Kind from './kinds'

const raw = /(?:br|cr|r)#{0,255}"/y
const lifetime = /'[_\p{ID_Start}][_\p{ID_Continue}]*/uy
const attribute = /#!?\[/y
const pattern = /\([^;\n]{0,96}\)\s*(?:=>|(?:if\s)|\|)/y
const macroDefinition = /macro_rules!\s+\w+\s*$/
const enumHead = /\benum\s+\w+[^;{}]*$/
const fnTrait = /^(?:Fn|FnMut|FnOnce)$/
const typeContext = /^(?:struct|trait|type|impl|enum|union|for|as|:|>|&|'|mut|dyn|where|\?|\+)$/
const fieldContext = /^(?:pub|\{|,|\))$/
const declaration = /(?:^|\s)fn\s+[\w]+(?:<[^(){};]*>)?\s*$/
const number =
  /(?:0x[\da-f_]+|0o[0-7_]+|0b[01_]+|\d[\d_]*(?:\.(?![.\w])|(?:\.\d[\d_]*)?)(?:[eE][-+]?[\d_]+)?)(?:[iu](?:8|16|32|64|128|size)|f(?:32|64))?/iy

function rustAttribute(input: Input, from: number) {
  const { text, state } = input
  let quoted = state.continued === 'attribute-string'
  let end = from
  // Brackets in an attribute's arguments can nest or belong to a string.
  while (end < text.length) {
    const ch = text[end++]
    if (quoted && ch === '\\') {
      end = Math.min(text.length, end + 1)
      continue
    }
    if (ch === '"') quoted = !quoted
    if (quoted) continue
    if (ch === '[') state.stack.push('attribute')
    if (ch !== ']') continue
    state.stack.pop()
    if (input.scope !== 'attribute') break
  }
  state.continued = ''
  if (input.scope === 'attribute') state.continued = quoted ? 'attribute-string' : 'attribute'
  return input.emit(end, Kind.attribute)
}

function rustSpecial(input: Input, ch: string): boolean {
  const { text, index: i } = input
  if (ch === "'") {
    const end = match(lifetime, text, i)
    if (!end || text[end] === "'") return false
    input.emit(i + 1, Kind.punctuation)
    return input.emit(end, Kind.property, "'")
  }
  if (ch === 'b' || ch === 'r' || ch === 'c') {
    const end = match(raw, text, i)
    if (end) return input.raw(end, '"' + text.slice(i + 1, end - 1).replace(/^r/, ''))
    if (ch !== 'r' && (input.next === '"' || input.next === "'"))
      return input.quoted(i + 2, input.next, Kind.string, input.next === '"')
  }
  if (ch === 'm' && text.startsWith('macro_rules!', i))
    return input.emit(i + 12, Kind.keyword, 'macro_rules!')
  if (ch === ':' && input.next === ':') return input.emit(i + 2, Kind.punctuation, '::')
  if (ch === '.' && input.next === '.') return input.emit(i + 2, Kind.plain, '..')
  if (ch === '&' && input.next === '&' && !typeContext.test(input.previous))
    return input.emit(i + 2, Kind.plain, '&&')
  if (
    ch === '#' &&
    !input.runs.scopes &&
    input.scope !== Frame.macro &&
    match(attribute, text, i)
  ) {
    return rustAttribute(input, i + 1)
  }
  // A macro owns the next token tree even when its delimiter starts a later block.
  if (
    ch === '!' &&
    input.next !== '=' &&
    /^\w/.test(input.previous) &&
    !/^(?:if|while|return|match|as|for|in)$/.test(input.previous)
  ) {
    const qualified = /::\w+\s*$/.test(text.slice(Math.max(0, i - 80), i))
    const plain = input.scope === Frame.macro || qualified
    return input.emit(i + 1, plain ? Kind.plain : Kind.callable, 'macro!')
  }
  if (ch === '<' && input.scope !== Frame.macro && /[A-Za-z_'&[(]/.test(input.next ?? '')) {
    input.state.stack.push('<')
    return input.emit(i + 1, Kind.punctuation, ch)
  }
  if (ch === '>' && input.scope === '<') {
    input.state.stack.pop()
    return input.emit(i + 1, Kind.punctuation, ch)
  }
  return false
}

function rustWord(input: Input, word: string, end: number) {
  const { previous, text, scope } = input
  const next = skipSpace(text, end)
  const ch = text[next]
  if (scope === Frame.macro) return isUpper(word) ? Kind.definition : Kind.plain
  if (previous === 'fn') return Kind.callable
  if (ch === '!' && text[next + 1] !== '=') return previous === '::' ? Kind.plain : Kind.callable
  if (isUpper(word)) return rustName(input, word, next)
  if (ch === '(' || text.startsWith('::<', next)) return Kind.callable
  if (previous === '.') return Kind.property
  if (ch !== ':' || text[next + 1] === ':') return Kind.plain
  if (scope === Frame.parameters) return Kind.parameter
  if (scope === '{' && fieldContext.test(previous)) return Kind.property
  return Kind.plain
}

function rustName({ text, previous, scope, index }: Input, word: string, next: number) {
  const ch = text[next]
  if (previous === Word.const || previous === Word.static || scope === Frame.enum)
    return Kind.definition
  if (
    previous === '::' &&
    ch !== '(' &&
    /(?:\bimpl|->|\bfor|\bas|[^:]:|&|<)\s*(?:\w+::)+$/.test(
      text.slice(Math.max(0, index - 100), index),
    )
  )
    return Kind.type
  if (previous === Word.struct || scope === Frame.tuple) return Kind.type
  if (ch === '(') {
    if (fnTrait.test(word)) return Kind.type
    if (previous === 'let' || match(pattern, text, next)) return Kind.definition
    return Kind.callable
  }
  if (word === 'None' || word === 'Some') return Kind.definition
  if (ch === ':' || ch === '<' || ch === '{' || scope === '<') return Kind.type
  if (typeContext.test(previous)) return Kind.type
  return Kind.definition
}

function rustScope({ previous, text, index, scope }: Input, ch: string) {
  if (previous === 'macro!' || scope === Frame.macro) return Frame.macro
  if (
    scope === Frame.attribute ||
    (ch === '[' && (previous === '#' || text.slice(index - 2, index) === '#!'))
  )
    return Frame.attribute
  const prefix = text.slice(Math.max(0, index - 120), index)
  if (ch === '{' && macroDefinition.test(prefix)) return Frame.macro
  if (ch === '{' && enumHead.test(prefix)) return Frame.enum
  if (ch === '(' && declaration.test(prefix)) return Frame.parameters
  if (
    (ch === '[' || ch === '(') &&
    (scope === Frame.enum || scope === Frame.tuple || typeContext.test(previous))
  )
    return Frame.tuple
  return ch
}

export const rust = codeLanguage({
  id: 'rust',
  aliases: 'rs',
  punctuation: '()[]{}:.,;*&',
  words: [
    [
      Kind.keyword,
      'as async await break const continue crate default dyn else enum extern fn for gen if impl in let loop match mod move mut pub raw ref return static struct super trait type union unsafe use where while yield',
    ],
    [Kind.type, 'bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize Self'],
    [Kind.constant, 'true false'],
    [Kind.builtin, 'self'],
  ],
  nestedComments: true,
  multilineStrings: true,
  numbers: number,
  numberKind: Kind.constant,
  special: rustSpecial,
  word: rustWord,
  resume: (input) => input.scope === 'attribute' && rustAttribute(input, 0),
  open: rustScope,
})
