import { Frame, LanguageId, Word } from '../context'
import * as Kind from '../kinds'
import { isUpper, match } from '../code'
import type { Role } from './palette'
import type { ScopeWriter } from './writer'
import { stringLiteral } from './literals'

const rustStorage = /^(?:struct|enum|trait|type|union|const|static|let)$/
const rustControl = /^(?:if|else|match|loop|while|for|in|break|continue|return|yield|await)$/
const rustCaps = /^[A-Z][A-Z_0-9]*$/
const zigModifier =
  /^(?:volatile|allowzero|noalias|addrspace|align|callconv|linksection|pub|inline|noinline|extern|comptime|packed|threadlocal)$/
const zigPayload = /\|[\s*\w,]{1,64}\|/y
const goPrimitive =
  /^(?:u?int(?:8|16|32|64)?|uintptr|byte|rune|string|bool|any|error|float(?:32|64)|complex(?:64|128))$/

function rustSymbol(t: ScopeWriter): Role {
  const { ch, kind, text, start, end } = t
  if (
    (t.scope === Frame.attribute && '[](),'.includes(ch)) ||
    (ch === '#' && text[end] === '[' && t.scope !== Frame.macro)
  )
    return 'attributePunctuation'
  if (ch === '=' && text[end] !== '=' && text[end] !== '>' && !'<>!='.includes(t.previous))
    return 'assignment'
  if (t.scope === Frame.macro && (ch === "'" || ch === '#')) return 'plain'
  if ("[](){};,'".includes(ch)) return 'punctuation'
  if (ch === '#') return text[end] === '[' || text[end] === '!' ? 'punctuation' : 'plain'
  if ((ch === '<' || ch === '>') && kind === Kind.punctuation) return 'angle'
  if (ch === '<' || (ch === '>' && text[start - 1] !== '-' && text[start - 1] !== '='))
    return 'comparison'
  if (ch === '=' && (text[end] === '=' || /[!<>=]/.test(text[start - 1] ?? ''))) return 'comparison'
  if (
    ch === '!' &&
    (kind === Kind.callable ||
      (t.scope !== Frame.macro && /::\w+$/.test(text.slice(Math.max(0, start - 64), start))))
  )
    return 'macro'
  if (ch === '!' || (ch === '&' && (text[start - 1] === '&' || text[end] === '&'))) return 'logical'
  if (ch === '|') {
    const pos = text[start - 1] === '|' ? start - 1 : start
    return text.startsWith('||', pos) && /[\w)\]]\s*$/.test(text.slice(Math.max(0, pos - 24), pos))
      ? 'logical'
      : 'plain'
  }
  return ':.-=+*/%&<>!?|'.includes(ch) ? 'operator' : 'plain'
}

function rustCapsRole(t: ScopeWriter): Role {
  const { scope, previous, kind, word, text, end } = t
  if (previous === Word.const || previous === Word.static) return 'caps'
  if (scope === Frame.macro || scope === Frame.attribute) return 'caps'
  if (text.startsWith('::', end)) {
    if (text[end + 2] === '<') return 'type'
    return scope === '<' || previous === ':' || (scope === Frame.tuple && previous !== '[')
      ? 'caps'
      : 'type'
  }
  if (scope === '<' || previous === Word.struct || previous === Word.enum || previous === 'trait')
    return 'type'
  if (previous === Word.type || previous === 'for' || previous === 'impl' || previous === 'dyn')
    return 'type'
  if ((kind === Kind.type && word.length === 1) || previous === ':' || previous === 'mut')
    return 'type'
  if (previous === '=' && word.length === 1) return 'type'
  return 'caps'
}

function rustName(t: ScopeWriter): Role {
  const { kind, word, previous, scope, text, end } = t
  if (kind === Kind.property && text[t.start - 1] === "'") {
    if (scope !== Frame.macro) return 'type'
    return word === Word.static ? 'storage' : 'variable'
  }
  if (word === 'Self' && text.startsWith('::', end)) return 'type'
  if (word === Word.self || word === 'Self') return 'self'
  if (kind === Kind.constant) return /\d/.test(t.ch) ? 'number' : 'constant'
  if (word === 'macro_rules!') return 'other'
  if (previous === 'macro_rules!') return 'variable'
  if (t.ch === '$' || (word === 'fn' && scope === Frame.macro)) return 'plain'
  if (previous === ':' && /\$\w+:$/.test(text.slice(Math.max(0, t.start - 48), t.start)))
    return 'plain'
  if (scope !== Frame.macro && text[end] === '!' && text[end + 1] !== '=') return 'macro'
  if (scope === Frame.enum && (previous === '{' || previous === ',' || previous === ']'))
    return 'fn'
  if (
    isUpper(word) &&
    t.next === '(' &&
    ((scope === Frame.parameters && previous !== ':') || previous === '|')
  )
    return 'type'
  if (scope === Frame.tuple && previous === '::' && t.next === '(') return 'fn'
  if (kind === Kind.callable && match(/::<[^;{}]{1,80}>\s*;/y, text, end)) return 'variable'
  if (
    scope !== Frame.macro &&
    scope !== Frame.attribute &&
    (kind === Kind.callable || (word === 'default' && t.next === '('))
  )
    return 'fn'
  if (rustCaps.test(word)) return rustCapsRole(t)
  if (word === 'crate' || word === Word.super || word === 'default') return 'other'
  if (text.startsWith('::', end) && !isUpper(word)) {
    if (scope === Frame.attribute && text.endsWith('#[', t.start)) return 'namespace'
    if (
      scope === Frame.attribute ||
      scope === Frame.macro ||
      text[end + 2] === '{' ||
      text[end + 2] === '*'
    )
      return 'variable'
    if (
      previous === '::' &&
      /(?:->|:|<|&)\s*(?:[a-z_]\w*::)+$/.test(text.slice(Math.max(0, t.start - 80), t.start))
    )
      return 'variable'
    return 'namespace'
  }
  if (kind === Kind.type || isUpper(word)) return 'type'
  if (kind === Kind.keyword && scope !== Frame.attribute) {
    if (scope === Frame.macro && /^(?:struct|enum|trait)$/.test(word)) return 'plain'
    if (rustStorage.test(word)) return 'storage'
    if (word === 'mut') return 'modifier'
    return rustControl.test(word) ? 'keyword' : 'other'
  }
  if (word === '_') return previous === ':' || scope === '<' ? 'type' : 'plain'
  if (scope !== Frame.macro && previous === '.') return 'plain'
  if (previous === 'mod') return 'namespace'
  return 'variable'
}

export function rust(t: ScopeWriter): Role {
  if (t.kind === Kind.punctuation || (t.kind === Kind.plain && !/[\w$]/.test(t.ch)))
    return rustSymbol(t)
  if (t.ch === '!') return 'macro'
  return rustName(t)
}

export function rustString(t: ScopeWriter): Role {
  if (t.ch === 'r' || (t.text[t.start + 1] === 'r' && t.ch !== '"')) return 'string'
  if (t.ch !== "'") return stringLiteral(t)
  t.paint(t.start, t.start + 1, 'charQuote')
  const last = Math.max(t.start + 1, t.end - 1)
  t.paint(t.start + 1, last, 'single')
  t.paint(last, t.end, 'charQuote')
  return 'plain'
}

function zigSymbol(t: ScopeWriter): Role {
  const { text, start, end, ch } = t
  if (
    ch === '|' &&
    (match(zigPayload, text, start) ||
      /\|[\s*\w,]+$/.test(text.slice(Math.max(0, start - 64), start)))
  )
    return 'payload'
  if (ch === '>' && (text[start - 1] === '=' || text[start - 1] === '-')) return 'separator'
  if ((ch === '=' || ch === '-') && text[end] === '>') return 'separator'
  if (ch === '.' && (text[start - 1] === '.' || /[.*?]/.test(text[end] ?? ''))) return 'operator'
  if ('(){}[]'.includes(ch)) return 'punctuation'
  return ';.:,'.includes(ch) ? 'separator' : 'operator'
}

export function zig(t: ScopeWriter): Role {
  const { kind, word, previous } = t
  if (kind === Kind.punctuation) return zigSymbol(t)
  if (kind === Kind.keyword) {
    if (word === 'fn') return 'functionKeyword'
    if (zigModifier.test(word)) return 'modifier'
    if (word === 'and' || word === 'or' || word === 'orelse') return 'operator'
    return 'keyword'
  }
  if (kind === Kind.typeParameter) return 'storage'
  if (kind === Kind.imported && (word === Word.export || word === 'usingnamespace')) return 'import'
  if (kind === Kind.namespace) return 'module'
  if (
    (word === '@import' || word === '@cImport') &&
    match(/\(\s*"[^"\n]*"\s*\)\s*;/y, t.text, t.end)
  )
    return 'import'
  if (kind === Kind.callable && isUpper(word) && (previous === '*' || previous === '?'))
    return 'type'
  if (kind === Kind.callable && previous === '!') return 'variable'
  if (kind === Kind.callable) return t.ch === '@' ? 'supportFunction' : 'fn'
  if (kind === Kind.constant && previous === '.' && t.next === '(') return 'fn'
  if (kind === Kind.constant && previous === '.' && match(/\s*=(?![=>])/y, t.text, t.end))
    return 'property'
  if (t.scope === Frame.enum && (previous === '{' || previous === ',')) return 'property'
  if (
    t.scope === Frame.parameters &&
    previous !== '.' &&
    kind !== Kind.type &&
    (isUpper(word) || (previous === ':' && t.next !== '.'))
  )
    return 'type'
  if (kind === Kind.constant && previous === '.') {
    if (/[\w)\]]/.test(t.text[t.start - 2] ?? '')) return 'property'
    return 'namedConstant'
  }
  if (kind === Kind.constant && isUpper(word)) return 'typeConstant'
  if (kind === Kind.parameter) return 'namedParameter'
  if (t.ch === "'") return 'character'
  if (
    kind === Kind.type &&
    previous === '.' &&
    t.text.slice(Math.max(0, t.start - 6), t.start) === 'error.'
  )
    return 'type'
  if (kind === Kind.constant || kind === Kind.number || kind === Kind.builtin) return t.fallback
  if (previous === '.' && t.text[t.start - 2] !== '.') return 'property'
  if (
    t.next === ':' &&
    t.scope !== Frame.parameters &&
    previous !== Word.const &&
    previous !== 'var'
  )
    return 'property'
  if (kind === Kind.type && !isUpper(word)) return 'builtinType'
  return t.fallback
}

export function go(t: ScopeWriter): Role {
  const { ch, kind, word, previous } = t
  if ('{}[](),;'.includes(ch) || word === '.' || word === ':') return 'punctuation'
  if (word === ':=' || word === '=') return 'assignment'
  if (kind === Kind.punctuation) return 'operator'
  if (
    kind === Kind.callable &&
    previous !== '.' &&
    /^(?:append|cap|clear|close|complex|copy|delete|imag|len|make|max|min|new|panic|print|println|real|recover)$/.test(
      word,
    )
  )
    return 'supportFunction'
  if (previous === '(' && kind === Kind.variable && /^\w/.test(t.next ?? '')) return 'parameter'
  if (
    kind === Kind.keyword &&
    /^(?:package|const|var|type|func|struct|interface|map|chan)$/.test(word)
  )
    return 'other'
  if (previous === 'package') return 'type'
  if (kind === Kind.plain) return 'type'
  if (word === 'any' && kind === Kind.type) return 'storage'
  if (kind === Kind.type && goPrimitive.test(word))
    return word === 'string' ? 'stringType' : 'numericType'
  if (previous === '.' && kind === Kind.property) return 'variable'
  if (kind === Kind.variable && t.text[t.end] === ':' && t.text[t.end + 1] !== '=')
    return 'property'
  if (kind === Kind.property && t.next === '(') return 'fn'
  return t.fallback
}

export function fallback(t: ScopeWriter): Role {
  if (t.kind === Kind.plain) return 'source'
  if (t.word === 'NULL' || t.word === 'nullptr') return 'rawConstant'
  if (t.kind === Kind.constant && /^[A-Z_]/.test(t.ch) && t.word !== 'NULL') return 'namedConstant'
  if (t.id === 'java' && t.previous === 'record') return 'variable'
  if (t.id === 'java' && t.word === 'var') return 'type'
  if (
    t.kind === Kind.type &&
    (t.id === 'java' || t.id === LanguageId.csharp) &&
    /^[a-z]/.test(t.ch)
  )
    return 'builtinType'
  if (t.kind !== Kind.punctuation) return t.fallback
  if (';.,'.includes(t.ch)) return 'separator'
  if (';.,(){}[]'.includes(t.ch)) return 'punctuation'
  return 'operator'
}
