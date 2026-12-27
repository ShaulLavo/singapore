import { Frame } from './context'
import { codeLanguage, isUpper, match, skipSpace, type Input } from './code'
import * as Kind from './kinds'

const builtin = /@[a-zA-Z_]\w*/y
const moduleAssignment = /\s*=\s*@c?Import\(\s*"[^"\n]+"\s*\)\s*;/iy
const typeAssignment = /\s*=\s*(?:packed\s+|extern\s+)?(?:struct|enum|union|opaque)\b/y
const label = /\b(?:break|continue)\s*:\s*$/
const functionHead = /\bfn\s*(?:\w+\s*)?$/
const typeName = /^[iu]\d+$|^f(?:16|32|64|80|128)$/
const allCaps = /^[A-Z][A-Z_\d]+$/

function zigWord(input: Input, word: string, end: number) {
  const { text, previous, scope } = input
  const next = skipSpace(text, end)
  if (
    previous === '.' &&
    /(?:^|[\s({,=])\.$/.test(text.slice(Math.max(0, input.index - 2), input.index))
  )
    return Kind.constant
  if (previous === 'fn') return Kind.callable
  if (text[next] === ':' && scope === Frame.parameters) return Kind.parameter
  if (text[next] === ':' && text[skipSpace(text, next + 1)] === '{') return Kind.property
  if (previous === ':' && label.test(text.slice(Math.max(0, input.index - 32), input.index)))
    return Kind.property
  if (scope === 'callconv') return Kind.builtin
  if (word === '_') return Kind.builtin
  if (text[next] === '=' && match(moduleAssignment, text, next)) return Kind.namespace
  if (allCaps.test(word)) return Kind.constant
  if (text[next] === '=' && match(typeAssignment, text, next)) return Kind.type
  if (text[next] === '(') return Kind.callable
  if (isUpper(word) || word[0] === '_' || typeName.test(word)) return Kind.type
  return Kind.variable
}

function zigSpecial(input: Input, ch: string) {
  if (ch === '\\' && input.next === '\\') return input.line(Kind.string)
  if (ch === '@') {
    if (input.next === '"') return input.emit(input.index + 1, Kind.plain)
    const end = match(builtin, input.text, input.index)
    if (end) return input.emit(end, Kind.callable, '@')
  }
  if (ch === '.' && input.text.startsWith('...', input.index))
    return input.emit(input.index + 3, Kind.builtin, '...')
  return false
}

export const zig = codeLanguage({
  id: 'zig',
  aliases: 'zon',
  punctuation: '()[]{};.,:=*%|/+-<>&^!~?',
  words: [
    [
      Kind.keyword,
      'asm defer errdefer test error const var async await suspend nosuspend resume fn and or orelse return if else switch for while break continue try catch volatile allowzero noalias addrspace align callconv linksection pub inline noinline extern comptime packed threadlocal',
    ],
    [Kind.typeParameter, 'struct enum union opaque'],
    [Kind.imported, 'usingnamespace export'],
    [
      Kind.type,
      'type bool void noreturn anytype anyframe anyopaque anyerror isize usize comptime_int comptime_float c_short c_ushort c_int c_uint c_long c_ulong c_longlong c_ulonglong c_longdouble',
    ],
    [Kind.constant, 'true false undefined null unreachable'],
  ],
  charKind: Kind.constant,
  word: zigWord,
  special: zigSpecial,
  open({ previous, text, index, runs }, ch) {
    if (
      ch === '{' &&
      runs.scopes &&
      /\benum\s*(?:\([^()]*\))?\s*$/.test(text.slice(Math.max(0, index - 80), index))
    )
      return Frame.enum
    if (ch !== '(') return ch
    if (previous === 'callconv') return 'callconv'
    return functionHead.test(text.slice(Math.max(0, index - 96), index)) ? Frame.parameters : ch
  },
})
