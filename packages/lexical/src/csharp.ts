import { Frame, LanguageId, Word } from './context'
import { codeLanguage, isUpper, lineEnd, match, skipSpace, type Input } from './code'
import * as Kind from './kinds'

const modifier =
  /^(?:public|static|private|protected|internal|sealed|abstract|override|readonly|partial|virtual|async|extern|ref|out|in|params)$/
const typeContext = /^(?:as|is|new|class|interface|enum|struct|record|:|<|typeof|default)$/
const declaration =
  /(?:^|[^\w.])(?!(?:new|throw|return|await|case|else|using)\b)(?:[\w.]+|[>\]?])[ \t]+(\w+)(?:<[\w, ]+>)?[ \t]*$/
const baseList = /\b(?:class|interface|struct|record)\s+[\w<> ,]+:\s*[\w<> ,.\n]*$/
const generic = /<[\w, ]+>\s*\(/y
const namedType = /^(?:class|interface|struct|record|enum|operator)$/
const directive = /#\s*(?:if|elif|define|undef|pragma\s+warning(?:\s+disable|\s+restore)?)\b/y
const method = /[ \t]+\w+(?:<[\w, ]+>)?[ \t]*\(/y
const typeFollower =
  /(?:[ \t]*(?:\?|\[\]))?[ \t]+(?!(?:is|as|not|in|when|or|and|switch)\b)[a-zA-Z_]/y
const number =
  /(?:0x[\da-f_]+|0b[01_]+|(?:[\d_]+(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:e[+-]?\d+)?)[mfuld]*/iy

function baseType(text: string, index: number) {
  const prefix = text.slice(Math.max(0, index - 160), index)
  return prefix.includes(':') && baseList.test(prefix)
}

function declarationAt(text: string, next: number) {
  const prefix = text.slice(Math.max(0, next - 100), next)
  const boundary = Math.max(
    prefix.lastIndexOf(';'),
    prefix.lastIndexOf('{'),
    prefix.lastIndexOf('('),
  )
  const head = boundary < 0 ? prefix : prefix.slice(boundary)
  if (/=>\s*\w+(?:<[^>]*>)?$/.test(head)) return false
  return declaration.test(head) || /[>\]?]\s+\w+(?:<[\w, ]+>)?\s*$/.test(head)
}

function csharpWord(input: Input, word: string, end: number) {
  const { text, index, previous, scope } = input
  const next = skipSpace(text, end)
  const ch = text[next] ?? ''
  if (previous === 'namespace' && ch !== '.') return Kind.namespace
  if (namedType.test(previous)) return Kind.type
  if (scope === 'typeParams') return Kind.property
  if (scope === Frame.generic) return Kind.type
  if (text.startsWith('=>', next) && !isUpper(word)) return Kind.plain
  if (scope === '[' && isUpper(word) && (previous === '[' || previous === ',' || previous === ':'))
    return Kind.attribute
  if (
    previous === '(' &&
    isUpper(word) &&
    ch === ')' &&
    /(?:typeof|default|sizeof)\s*\($/.test(text.slice(Math.max(0, index - 20), index))
  )
    return Kind.type
  if (previous === '(' && isUpper(word) && ch === ')' && /[a-zA-Z_(]/.test(text[next + 1] ?? ''))
    return Kind.type
  if (previous === Word.new) return ch === '.' ? Kind.variable : Kind.type
  if (ch === '(') {
    if (previous === '.' && /\bnew\s+[\w.]+\.$/.test(text.slice(Math.max(0, index - 96), index)))
      return Kind.variable
    if (isUpper(word) && modifier.test(previous)) return Kind.definition
    if ((previous === '.' && text[index - 2] !== '?') || declarationAt(text, next))
      return Kind.callable
    return Kind.variable
  }
  if (
    scope === Frame.parameters &&
    (ch === ',' || ch === ')' || ch === '=') &&
    previous !== '.' &&
    previous !== '='
  )
    return Kind.parameter
  if (text[end] === '<') {
    const to = match(generic, text, next)
    return to && declarationAt(text, to - 1) ? Kind.callable : Kind.type
  }
  if (word === 'not' && previous === Word.is) return Kind.plain
  if (typeContext.test(previous)) return Kind.type
  if (
    isUpper(word) &&
    previous !== '.' &&
    (match(typeFollower, text, end) || baseType(text, index))
  )
    return match(method, text, end) ? Kind.variable : Kind.type
  return Kind.variable
}

function verbatim(input: Input, start: number) {
  const { text } = input
  let end = text.indexOf('"', start)
  while (end !== -1 && text[end + 1] === '"') end = text.indexOf('"', end + 2)
  input.state.continued = end < 0 ? '@"' : ''
  return input.emit(end < 0 ? text.length : end + 1, Kind.string, 'value')
}

function csharpSpecial(input: Input, ch: string) {
  if (
    ch === '<' &&
    input.text[input.index - 1] !== ' ' &&
    match(/<[\w, ?.[\]]+>/y, input.text, input.index)
  ) {
    const to = match(generic, input.text, input.index)
    const params = to && declarationAt(input.text, to - 1)
    input.state.stack.push(params ? 'typeParams' : Frame.generic)
    return input.emit(input.index + 1, Kind.punctuation, ch)
  }
  if (ch === '>' && (input.scope === Frame.generic || input.scope === 'typeParams')) {
    input.state.stack.pop()
    return input.emit(input.index + 1, Kind.punctuation, ch)
  }
  if (ch === '#') {
    const prefix = match(directive, input.text, input.index)
    if (prefix) return input.emit(prefix, Kind.plain, '#')
    const end = lineEnd(input.text, input.index)
    const startComment = input.text.slice(input.index, end).indexOf('//')
    return input.emit(startComment > 0 ? input.index + startComment : end, Kind.plain)
  }
  if (ch === '@' && input.next === '"') return verbatim(input, input.index + 2)
  if (ch === '$' && input.next === '"') return input.quoted(input.index + 2, '"')
  if (
    (ch === '@' || ch === '$') &&
    /^(?:@\$|\$@)"/.test(input.text.slice(input.index, input.index + 3))
  )
    return verbatim(input, input.index + 3)
  if (ch === '"' && input.text.startsWith('"""', input.index))
    return input.raw(input.index + 3, '"""')
  return false
}

export const csharp = codeLanguage({
  id: LanguageId.csharp,
  aliases: 'cs c-sharp c#',
  words: [
    [
      Kind.keyword,
      'abstract add alias as async await base break case catch checked class const continue default delegate do else enum event explicit extern finally fixed for foreach from get global goto if implicit in init interface internal is let lock namespace new notnull operator out override params partial private protected public readonly record ref remove required return sealed select set sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using var virtual volatile when where while with yield',
    ],
    [
      Kind.type,
      'bool byte char decimal double float int long nint nuint object sbyte short string uint ulong ushort void',
    ],
    [Kind.constant, 'true false null'],
  ],
  punctuation: ';.,-&+<=>!|?^~*/%:()[]{}',
  numbers: number,
  word: csharpWord,
  open: ({ text, index }, ch) => (ch === '(' && declarationAt(text, index) ? Frame.parameters : ch),
  special: csharpSpecial,
  resume: (input) => input.state.continued === '@"' && verbatim(input, 0),
})
