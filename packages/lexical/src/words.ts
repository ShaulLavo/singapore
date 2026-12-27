import { Frame, Word } from './context'
import * as Kind from './kinds'
export type Dialect = { readonly types: boolean; readonly jsx: boolean }

const js: Record<string, number> = Object.create(null)
const ts: Record<string, number> = Object.create(null)

let longestKeyword = 0

function group(map: Record<string, number>, id: number, list: string) {
  for (const word of list.split(' ')) {
    longestKeyword = Math.max(longestKeyword, word.length)
    map[word] = id
  }
}

group(
  js,
  Kind.keyword,
  'if else for while do switch case break continue throw try catch finally with in of instanceof return yield new delete typeof extends static async await debugger get set void',
)
group(js, Kind.declaration, 'let const var function class')
group(js, Kind.imported, 'import export from as default')
group(js, Kind.builtin, 'this super console document window arguments module')
group(js, Kind.constant, 'true false null undefined')
group(js, Kind.callable, 'require')
Object.assign(ts, js)
group(
  ts,
  Kind.keyword,
  'implements declare abstract private protected public readonly keyof enum infer override satisfies namespace',
)
group(ts, Kind.type, 'any object never unknown boolean string number bigint void symbol')
group(ts, Kind.typeParameter, 'type interface')

// Sticky lookahead only where a local cue suggests a call, parameter or binding.
const arrow =
  /[ \t]*(?:=|:)\s*(?:async\s*)?(?:function\b|\([^()]{0,192}\)\s*(?::[^=\n]{1,80})?=>|[\w$]+\s*=>)/y
const genericCall = /<[\w$, .|[\]]{1,80}>\(/y
const arrowParameters = /(?:,[\w$, \t]{1,100})?\)\s*=>/y
const shorthand = /\s*[,}=]/y
const modifier = /^(?:private|protected|readonly|public|static)$/

export function at(pattern: RegExp, source: string, index: number): boolean {
  pattern.lastIndex = index
  return pattern.test(source)
}

// These intermediate roles cannot be confused with actual identifier text.
export const Previous = { typeName: ':type', typeBody: ':body', functionName: ':fn' } as const

export function braceScope(previous: string, scope: string) {
  if (previous === Word.import || previous === Word.export || previous === 'import type')
    return Frame.imports
  if (previous === Previous.typeName || previous === Previous.typeBody || scope === Frame.type)
    return Frame.type
  if (scope === '>' || scope === '<') return 'jsx'
  return '{'
}

export function rememberWord(id: number, word: string, previous: string) {
  if (previous === Word.function) return Previous.functionName
  if (id === Kind.imported && word === Word.type) return 'import type'
  if (id === Kind.definition) return Previous.typeName
  if (id < 0 || word.length > 16) return 'value'
  return word
}

function typeMember(
  word: string,
  next: string | undefined,
  previous: string,
  scope: string,
  annotated: boolean,
): number | undefined {
  if (previous === 'interface' || (previous === Word.type && /^[A-Z]/.test(word)))
    return Kind.definition
  if (scope === Frame.type && (next === '(' || annotated || next === '?')) return Kind.property
  if (scope === '{' && modifier.test(previous) && next !== '(' && !modifier.test(word))
    return Kind.property
  if (
    (scope === '(' || scope === '[' || scope === Frame.parameters) &&
    annotated &&
    js[word] !== Kind.builtin
  )
    return Kind.parameter
  if (scope === Frame.parameters && (previous === '(' || previous === ',')) return Kind.parameter
  return undefined
}

function typeRole(
  source: string,
  word: string,
  end: number,
  previous: string,
  scope: string,
  annotated: boolean,
): number | undefined {
  const next = source[end]
  if (word === Word.type && previous === Word.import) return Kind.imported
  if (
    word === Word.type &&
    (scope === Frame.imports || (previous === Word.export && source[end + 1] === '{'))
  )
    return Kind.plain
  const member = typeMember(word, next, previous, scope, annotated)
  if (member !== undefined) return member
  if (next === '<' && previous !== Word.new && at(genericCall, source, end)) return Kind.callable
  if (scope === '(' && (previous === '(' || previous === ',') && at(arrowParameters, source, end))
    return Kind.parameter
  return undefined
}

function identifierKind(
  word: string,
  upper: boolean,
  call: boolean,
  scope: string,
  language: Dialect,
): number {
  if (!upper && word.length <= longestKeyword) {
    const keyword = (language.types ? ts : js)[word]
    if (keyword !== undefined) return keyword
  }
  if (call) return Kind.callable
  if (!upper && word[0] !== '_') return scope === '$' ? Kind.string : Kind.variable
  if (/^[A-Z_][A-Z0-9_]+$/.test(word)) return Kind.constant
  if (!upper) return Kind.variable
  return language.types ? Kind.type : Kind.definition
}

function memberKind(word: string, call: boolean, typedName: boolean): number {
  if (call) return Kind.callable
  if (typedName && !/^[A-Z_]+$/.test(word)) return Kind.type
  return Kind.property
}

function objectShorthand(source: string, end: number, previous: string, word: string) {
  return (
    (previous === '{' || previous === ',') && js[word] === undefined && at(shorthand, source, end)
  )
}

export function wordKind(
  source: string,
  word: string,
  end: number,
  previous: string,
  scope: string,
  language: Dialect,
): number {
  if (previous === '#') return Kind.plain
  const next = source[end]
  const upper = word.charCodeAt(0) >= 65 && word.charCodeAt(0) <= 90
  if (previous === Word.function || (next === '?' && source.startsWith('?.(', end)))
    return Kind.callable
  if (previous === '.') return memberKind(word, next === '(', language.types && upper)
  const annotated = next === ':' || (next === '?' && source[end + 1] === ':')
  if (language.types) {
    const role = typeRole(source, word, end, previous, scope, annotated)
    if (role !== undefined) return role
  }
  if (scope === '{' && next === '?' && source[end + 1] === '(') return Kind.property
  if (scope === '{' && !upper && objectShorthand(source, end, previous, word)) return Kind.plain
  if ((next === ' ' || next === ':' || next === '=') && at(arrow, source, end)) return Kind.callable
  if (annotated && scope === '{' && js[previous] !== Kind.declaration) return Kind.property
  return identifierKind(word, upper, next === '(' && previous !== Word.new, scope, language)
}
