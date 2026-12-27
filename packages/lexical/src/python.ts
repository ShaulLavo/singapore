import { Frame, Word } from './context'
import { codeLanguage, typeScope, isUpper, lineEnd, match, skipSpace, type Input } from './code'
import * as Kind from './kinds'

const prefix = /(?:[rubft]|br|rb|fr|rf|rt|tr)?(?:"""|'''|"|')/iy
const annotation = /(?:\b\w+[ \t]*:|->)[ \t]*$/
const caps = /^[A-Z][A-Z_]*$/
const numeric =
  /(?:0x[\da-f_]+|0o[0-7_]+|0b[01_]+|(?:[\d_]+(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?[\d_]+)?j?)/iy
const importPrefix = /\b(?:from|import)\s+[.\w, ]*$/
const decorationToken = /\b(?:True|False|None|[A-Z][A-Z_]*)\b|#.*|["'()[\]{}\n\r]/g
const decorationString = /"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'/y
const formatted = /\{\{|\}\}|[{}]|[a-zA-Z_]\w*/g

function pythonWord(input: Input, word: string, end: number) {
  const { text, previous, index } = input
  const next = text[skipSpace(text, end)]
  if (word === '__future__') return Kind.plain
  if (previous === Word.class && isUpper(word)) return Kind.definition
  if (previous === Word.def || (next === '(' && previous !== Word.class)) return Kind.callable
  if (isUpper(word) && caps.test(word)) return Kind.constant
  if (previous === '.' && !importPrefix.test(text.slice(Math.max(0, index - 96), index)))
    return Kind.property
  if (next !== '[' && next !== '.' && next !== '|' && pythonType(input)) return Kind.type
  return isUpper(word) ? Kind.definition : Kind.variable
}

function pythonType({ previous, scope, text, index }: Input) {
  if (previous === ':' || previous === '>')
    return annotation.test(text.slice(Math.max(0, index - 72), index))
  if (scope === typeScope && (previous === '[' || previous === ',')) return true
  return false
}

// A decorator is a single function capture even when its arguments span blocks.
function decorator(input: Input, depth: number) {
  const { text } = input
  decorationToken.lastIndex = input.index
  let end = text.length
  for (let part = decorationToken.exec(text); part; part = decorationToken.exec(text)) {
    if (isUpper(part[0])) {
      input.emit(part.index, Kind.callable)
      input.emit(decorationToken.lastIndex, Kind.constant)
      continue
    }
    if (part[0].length > 1) continue
    const at = part.index
    const ch = text[at]!
    if (ch === '"' || ch === "'") {
      // A failed match consumed the line, including any escaped quotes.
      decorationToken.lastIndex = match(decorationString, text, at) || lineEnd(text, at + 1)
      continue
    }
    if (ch === '\n' || ch === '\r') {
      if (depth > 0) continue
      end = at
      break
    }
    if ('([{'.includes(ch)) depth++
    if (')]}'.includes(ch)) depth--
  }
  input.state.continued = depth > 0 ? '@' + depth : ''
  return input.emit(end, Kind.callable, '@')
}

// The outer string outranks ordinary variables, but braces, calls and attributes
// inside a substitution have more specific captures.
function formatString(input: Input, from: number, quote: string) {
  const { text } = input
  let end = from
  let closed = false
  while (end < text.length) {
    if (text[end] === '\\') {
      end = Math.min(end + 2, text.length)
      continue
    }
    if (text.startsWith(quote, end)) {
      end += quote.length
      closed = true
      break
    }
    if (quote.length === 1 && (text[end] === '\n' || text[end] === '\r')) break
    end++
  }
  input.state.continued = closed || quote.length === 1 ? '' : 'f' + quote
  if (input.runs.scopes) return input.emit(end, Kind.string, 'value')
  const content = text.slice(from, end)
  formatted.lastIndex = 0
  let depth = 0
  for (let part = formatted.exec(content); part; part = formatted.exec(content)) {
    const word = part[0]
    if (word === '{{' || word === '}}') continue
    const start = from + part.index
    const id = formatPart(text, word, start, depth)
    if (word === '{') depth++
    if (word === '}') depth--
    if (id === Kind.string) continue
    input.emit(start, Kind.string)
    input.emit(start + word.length, id)
  }
  return input.emit(end, Kind.string, 'value')
}

function formatPart(text: string, word: string, start: number, depth: number) {
  if (word === '{' || word === '}') return Kind.punctuation
  if (!depth) return Kind.string
  if (text[start + word.length] === '(') return Kind.callable
  return text[start - 1] === '.' ? Kind.property : Kind.string
}

function pythonSpecial(input: Input, ch: string) {
  const { text, index: i } = input
  if (
    ch === '@' &&
    !input.runs.scopes &&
    !/\S/.test(
      text
        .slice(Math.max(0, i - 96), i)
        .split('\n')
        .pop()!,
    )
  )
    return decorator(input, 0)
  if ((ch === ':' || ch === '!') && input.next === '=')
    return input.emit(i + 2, Kind.punctuation, ch + '=')
  if (!'rubftRUBFT\'"'.includes(ch)) return false
  const end = match(prefix, text, i)
  if (!end) return false
  const quote = text[end - 1]!
  const triple = end - i >= 3 && text[end - 2] === quote
  if (/f/i.test(text.slice(i, end)))
    return formatString(input, end, triple ? quote.repeat(3) : quote)
  if (triple) return input.raw(end, quote.repeat(3))
  return input.quoted(end, quote)
}

function resume(input: Input) {
  const mark = input.state.continued
  if (mark.startsWith('@')) return decorator(input, Number(mark.slice(1)))
  if (mark.startsWith('f')) return formatString(input, 0, mark.slice(1))
  return false
}

function pythonScope({ scope, text, index, previous, runs }: Input, ch: string) {
  if (
    ch === '[' &&
    (scope === typeScope ||
      /(?:->|:)[ \t]*[\w.]+$/.test(text.slice(Math.max(0, index - 96), index)))
  )
    return typeScope
  if (ch !== '(' || !runs.scopes) return ch
  if (/\b(?:def|class)\s+\w+\s*$/.test(text.slice(Math.max(0, index - 96), index)))
    return Frame.parameters
  if (
    /^(?:if|assert|and|or|not|in|is|with|for|while|return|yield|except|elif|else|lambda|raise|import|as)$/.test(
      previous,
    )
  )
    return '('
  return /^[\w)\]]/.test(previous) ? Frame.arguments : '('
}

export const python = codeLanguage({
  id: 'python',
  aliases: 'py pyi',
  words: [
    [
      Kind.keyword,
      'as assert async await break class continue def del elif else except finally for from global if import lambda nonlocal pass raise return try while with yield match case',
    ],
    [Kind.constant, 'None True False'],
    [Kind.punctuation, 'and in is not or'],
  ],
  punctuation: '-=*/&%^+<>|~',
  hashComments: true,
  numbers: numeric,
  special: pythonSpecial,
  word: pythonWord,
  resume,
  open: pythonScope,
})
