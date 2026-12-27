import { Frame, Word } from '../context'
import * as Kind from '../kinds'
import { match } from '../characters'
import { typeScope } from '../code'
import { body } from './literals'
import type { Role } from './palette'
import type { ScopeWriter } from './writer'

const exception =
  /^(?:BaseException|Exception|[A-Z]\w*Error|StopIteration|KeyboardInterrupt|SystemExit)$/
const types =
  /^(?:int|str|float|bool|bytes|bytearray|list|dict|set|frozenset|tuple|object|type|complex|slice|range|memoryview)$/
const builtin =
  /^(?:abs|aiter|all|anext|any|ascii|bin|breakpoint|callable|chr|classmethod|compile|delattr|dir|divmod|enumerate|eval|exec|filter|format|getattr|globals|hasattr|hash|help|hex|id|input|isinstance|issubclass|iter|len|locals|map|max|min|next|oct|open|ord|pow|print|property|repr|reversed|round|setattr|sorted|staticmethod|sum|super|vars|zip|__import__)$/
const members = /(?:\.\w+)+/y
const callStart = /\s*\(/y
const format = /\{\{|\}\}|\{([^{}\r\n]*)\}/g
const part = /\w+|[.,:()[\]]/g
const quote = /^([rubft]{0,2})("""|'''|"|')/i

function pythonSymbol(t: ScopeWriter): Role {
  const { text, start, end, ch, scope } = t
  if (t.word === 'in') return 'keyword'
  if (ch === '@') return 'decorator'
  if (ch === '(' && scope === Frame.arguments) t.enterCall()
  if (/^(?:not|and|or|is)$/.test(t.word)) return 'logical'
  if (ch === '(' || ch === ')') return scope === '(' ? ambient(t) : 'parameters'
  if ((ch === '-' && text[end] === '>') || (ch === '>' && text[start - 1] === '-'))
    return 'resultArrow'
  if (ch === '=' && text[end] !== '=' && !/^[!=<>]$/.test(t.previous)) return 'assignment'
  if ('<>!='.includes(ch)) return 'comparison'
  if (t.kind === Kind.punctuation || ch === '!') return 'operator'
  if (
    ch === '.' &&
    /\b(?:from|import)[ \t]+[.\w]*$/.test(text.slice(Math.max(0, start - 90), start))
  )
    return 'plain'
  if ('.,:@{}[]'.includes(ch)) return 'punctuation'
  return ambient(t)
}

function ambient(t: ScopeWriter): Role {
  return t.inCall ? 'call' : 'plain'
}

// Cache both outcomes. Testing every suffix of a long dotted name for a
// trailing call would rescan most of the line for each identifier.
function methodReceiver(t: ScopeWriter): boolean {
  if (t.path) return t.path === 'call'
  const end = match(members, t.text, t.end)
  if (!end) return false
  const called = match(callStart, t.text, end) !== 0
  t.startPath(end, called ? 'call' : 'plain')
  return called
}

function pythonName(t: ScopeWriter): Role {
  const { previous, scope, word, kind, next } = t
  if (previous === Word.class) return 'className'
  if (previous === Word.def) return 'fn'
  if (previous === '@' && next !== '.') return 'decoratorName'
  if (scope === Frame.parameters && (word === Word.self || word === 'cls')) return 'selfParameter'
  if (scope === Frame.parameters && (previous === '(' || previous === ',' || previous === '*'))
    return 'parameter'
  if (word === Word.self || word === 'cls') return 'self'
  if (word === '__future__') return 'supportProperty'
  if (exception.test(word)) return 'primitive'
  if (/^[A-Z][A-Z_0-9]*$/.test(word)) return 'caps'
  if (kind === Kind.constant || kind === Kind.number) return t.fallback
  if (kind === Kind.callable && previous !== '.' && (types.test(word) || builtin.test(word)))
    return 'supportFunction'
  if (kind === Kind.callable) return 'genericCall'
  if (next === '.' && methodReceiver(t)) return 'call'
  if (next === '=' && scope === Frame.arguments && t.text[t.end + 1] !== '=') return 'parameter'
  if (types.test(word) && next !== '[' && (kind === Kind.type || scope === typeScope))
    return 'supportType'
  return ambient(t)
}

export function python(t: ScopeWriter): Role {
  if (t.kind === Kind.keyword) {
    if (t.word === Word.class) return 'storage'
    if (t.word === 'global' || t.word === 'nonlocal') return 'modifier'
    if (t.word === Word.def || t.word === 'lambda' || t.word === 'async') return 'functionKeyword'
    return 'keyword'
  }
  if (t.kind === Kind.punctuation || (t.kind === Kind.plain && !/\w/.test(t.ch)))
    return pythonSymbol(t)
  return pythonName(t)
}

function substitution(t: ScopeWriter, start: number, content: string) {
  const python = t.id === 'python'
  const base = python ? ambient(t) : 'stringName'
  part.lastIndex = 0
  for (let token = part.exec(content); token; token = part.exec(content)) {
    const pos = start + token.index
    const word = token[0]
    let role: Role = base
    if ('.,:()[]'.includes(word)) role = 'punctuation'
    if (python && (word === Word.self || word === 'cls')) role = 'self'
    if (python && t.text[pos + word.length] === '(') role = 'call'
    t.paint(pos, pos + word.length, role)
  }
}

function interpolate(t: ScopeWriter, start: number, end: number) {
  const value = t.text.slice(start, end)
  const brace = t.id === 'python' ? 'character' : 'stringBrace'
  let from = start
  format.lastIndex = 0
  for (let token = format.exec(value); token; token = format.exec(value)) {
    if (token[1] === undefined) continue
    const left = start + token.index
    body(t, from, left, 'string')
    t.paint(left, left + 1, brace)
    substitution(t, left + 1, token[1])
    from = start + format.lastIndex
    t.paint(from - 1, from, brace)
  }
  body(t, from, end, 'string')
}

export function csharpString(t: ScopeWriter): Role {
  if (t.ch !== '$' && t.ch !== '@') return 'string'
  if (!t.text.slice(t.start, t.start + 2).includes('$')) return 'string'
  interpolate(t, t.start, t.end)
  return 'plain'
}

export function pythonString(t: ScopeWriter): Role {
  const { text, start, end } = t
  const value = text.slice(start, end)
  const head = quote.exec(value)
  const prefix = head?.[1] ?? ''
  const marks = head?.[2] ?? ''
  const left = start + prefix.length
  const first = left + marks.length
  const closed = !t.state.continued && marks && value.endsWith(marks)
  let last = closed ? Math.max(first, end - marks.length) : end
  if (!head && !t.state.continued && /(?:"""|''')$/.test(value)) last -= 3
  const doc =
    marks === '"""' &&
    !text
      .slice(Math.max(0, start - 100), start)
      .split('\n')
      .pop()!
      .trim()
  const mark = doc || !head ? 'string' : 'quoteBegin'
  t.paint(start, left, 'storage')
  t.paint(left, first, mark)
  if (/f/i.test(prefix)) interpolate(t, first, last)
  else if (/r/i.test(prefix)) t.paint(first, last, 'string')
  else body(t, first, last, 'string')
  t.paint(last, end, mark === 'quoteBegin' ? 'quoteEnd' : mark)
  return 'plain'
}
