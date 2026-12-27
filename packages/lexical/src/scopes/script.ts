import { Frame, LanguageId, Word } from '../context'
import * as Kind from '../kinds'
import { isUpper, match, skipSpace } from '../code'
import { Previous } from '../words'
import type { Role } from './palette'
import type { ScopeWriter } from './writer'

const modifier =
  /^(?:async|static|readonly|public|private|protected|abstract|declare|override|extends|implements)$/
const storage = /^(?:type|interface|enum|class|namespace|module|get|set|var|let|const)$/
const operator = /^(?:new|typeof|instanceof|in|of|delete|keyof)$/
const imported = /^(?:import|export|from|as|default)$/
const flow =
  /^(?:return|yield|await|break|continue|if|else|switch|case|for|while|do|try|catch|finally|throw|satisfies|debugger|with)$/
const declaration = /^(?:let|var|const)$/
const typePosition =
  /^(?:type|interface|class|enum|namespace|as|satisfies|keyof|implements|infer|readonly|:body)$/
const parameterTail = /\s*(?::[^=\n;{}]{1,96})?=>/y
const generic = /<[^;<>]{1,150}>\s*\(/y
const signature = /\s*\{/y
const declarationBody = /\b(?:interface|type|class)\s+\w+[^;{]*$/
const typeQuery = /\btypeof\s+[$\w.]*$/
const typeMember = /(?:[:<]|\bas|\breadonly|=>)\s*[$\w.]+\.$/
const classMember = /^(?:private|protected|public|readonly|abstract|static|override|declare)$/
const arrowValue =
  /\s*(?::[^;=\n]{1,120})?=\s*(?:async\s*)?(?:function\b|[\w$]+\s*=>|\([^;()]{0,175}\)\s*(?::[^=;]{1,90})?=>)/y
const property = /(?:\?\.|\.)[\w$]+(?:\??\.[\w$]+)*\s*[<(]/y
const aliasMember = /\btype\s+[$\w]+(?:<[^;{}]*>)?\s*=\s*[$\w.]+\.$/
const qualified = /(?:\.[\w$]+){3,}/y
const nextExpression = /^(?:=|\(|\[|,|return|:|\?|default|\{|\.\.\.)$/

function genericCall(t: ScopeWriter): boolean {
  if (t.text[t.end] !== '<') return false
  if (match(generic, t.text, t.end)) return true
  let depth = 1
  const limit = Math.min(t.text.length, t.end + 384)
  for (let i = t.end + 1; i < limit; i++) {
    const ch = t.text[i]
    if (ch === '<') depth++
    if (ch !== '>' || t.text[i - 1] === '=') continue
    if (--depth === 0) return t.text[skipSpace(t.text, i + 1)] === '('
  }
  return false
}

function prefix(t: ScopeWriter, length = 96) {
  return t.text.slice(Math.max(0, t.start - length), t.start)
}

function member(t: ScopeWriter): Role {
  const { text, end, word } = t
  if (t.next === '(' || genericCall(t) || text.startsWith('?.(', end)) return 'fn'
  if (word === 'meta' && prefix(t, 7) === 'import.') return 'plain'
  if (kindIsAssignment(t)) return 'fn'
  if ((word === 'length' || word === 'prototype') && t.next !== '.') {
    if (t.id === LanguageId.typescript)
      return t.scope === '$' ? 'templateProperty' : 'supportProperty'
    if (t.scope === 'object' || t.scope === '$' || /[)\]]\.$/.test(prefix(t, 2))) return 'property'
    return t.inCall ? 'call' : 'supportProperty'
  }
  if (t.id === LanguageId.tsx && typeQuery.test(prefix(t))) return 'plain'
  if (
    t.id !== LanguageId.javascript &&
    isUpper(word) &&
    (t.scope === Frame.generic ||
      (t.scope !== 'object' && typeMember.test(prefix(t))) ||
      aliasMember.test(prefix(t)))
  )
    return 'type'
  if (t.next === '.' || text.startsWith('?.', end)) {
    if (t.id === LanguageId.tsx && /[)\]]\??\.$/.test(prefix(t, 3))) return 'property'
    return 'path'
  }
  return 'property'
}

function kindIsAssignment(t: ScopeWriter) {
  return t.next === '=' && match(arrowValue, t.text, t.end)
}

function field(t: ScopeWriter): Role | undefined {
  const { scope, kind, previous, word } = t
  if (t.next === '(' || genericCall(t) || t.text.startsWith('?(', t.end)) return 'fn'
  if (scope === Frame.type && (kind === Kind.property || t.next === ':' || t.next === '?'))
    return 'field'
  if (scope === Frame.class && classMember.test(previous) && !modifier.test(word) && t.next !== '[')
    return 'field'
  return undefined
}

function binding(t: ScopeWriter): Role | undefined {
  const { scope, previous, word, kind, text, end } = t
  if (scope === Frame.imports) {
    if (word === 'as') return 'keyword'
    if (word === Word.type && /\w/.test(t.next ?? '')) return 'storage'
    return match(/\s+as\b/y, text, end) ? 'importName' : 'alias'
  }
  if (scope === 'binding') return 'plain'
  if (previous === '#') return 'property'
  if (scope === 'pattern' && (t.next === ':' || previous === ':')) return 'plain'
  if (scope === 'pattern' && t.state.stack.at(-2) === Frame.parameters) return 'parameter'
  if (scope === Frame.parameters && classMember.test(previous) && t.next === ':') return 'parameter'
  if (
    scope === Frame.parameters &&
    (previous === '(' || previous === ',' || previous === '...') &&
    !modifier.test(word)
  )
    return 'parameter'
  if (scope === Frame.type || scope === Frame.class) return field(t)
  if (scope === 'object' && (previous === '{' || previous === ',')) {
    if (kind === Kind.callable) return 'fn'
    if (t.next === ':') return enclosing(t, scope, 'key')
    if (t.next === ',' || t.next === '}') return 'variable'
  }
  if (previous === Word.function || previous === Word.new) return 'fn'
  if (
    declaration.test(previous) &&
    word !== Word.export &&
    word !== 'satisfies' &&
    word !== Word.function &&
    word !== Word.type
  ) {
    if (kind === Kind.callable || match(arrowValue, text, end)) return 'fn'
    return previous === Word.const ? 'constantName' : 'variable'
  }
  if (genericCall(t) || text.charCodeAt(end) === 96) return 'fn'
  if (previous !== ':' && text.startsWith('=>', skipSpace(text, end))) return 'parameter'
  return undefined
}

function typeContext(t: ScopeWriter) {
  if (t.id === LanguageId.javascript) return false
  const { scope, previous } = t
  if (scope === Frame.generic || previous === Previous.typeBody || typePosition.test(previous))
    return true
  if (previous === ':' && scope !== 'object' && scope !== 'jsx' && scope !== 'pattern')
    return !/\?[^?:;{}]+:\s*$/.test(prefix(t))
  if (previous === '|' || previous === '&') return !/(&&|\|\|)\s*$/.test(prefix(t, 12))
  return false
}

function typeRole(t: ScopeWriter): Role | undefined {
  if (t.id === LanguageId.javascript) return
  const { kind, word, previous } = t
  if (previous === 'as' && /\b(import|export)\s+\*\s+as\s*$/.test(prefix(t))) return 'variable'
  if (
    previous === 'typeof' &&
    t.id === LanguageId.tsx &&
    (t.scope === Frame.generic || t.scope === Frame.type || /[:=|&]\s+typeof\s*$/.test(prefix(t)))
  )
    return 'plain'
  if (previous === 'implements') return 'inherited'
  if (previous === '>' && isUpper(word) && (t.scope === Frame.type || t.scope === Frame.generic))
    return 'type'
  if (previous === 'extends' && t.scope !== Frame.generic)
    return t.text[t.end] === '<' ? 'type' : 'inherited'
  if (t.next === '(' && kind === Kind.callable) return 'fn'
  if (t.next === 'i' && match(/\s+is\s/y, t.text, t.end)) return 'parameter'
  if (kind === Kind.type && !isUpper(word)) return 'primitive'
  if (t.scope === Frame.generic && t.next !== '.') return 'generic'
  if (kind !== Kind.definition && !typeContext(t)) return
  if (t.next === '.')
    return t.id === LanguageId.tsx && isUpper(word) && previous !== '|' && previous !== '&'
      ? 'plain'
      : 'variable'
  return 'type'
}

// TSX's member-expression captures stop after two accesses. On longer
// chains the enclosing expression supplies the foreground up to the callee.
function longChain(t: ScopeWriter): Role | undefined {
  if (t.path) return t.path
  if (t.id !== LanguageId.tsx || t.previous === '.' || t.text[t.end] !== '.') return
  const end = match(qualified, t.text, t.end)
  if (!end) return
  const call = t.text[end] === '(' || t.text[end] === '<'
  if (call) return t.startPath(t.text.lastIndexOf('.', end), 'call')
  return t.startPath(end, enclosing(t, t.scope, 'plain'))
}

export function script(t: ScopeWriter): Role {
  const { scope, previous, kind, word } = t
  if (kind === Kind.number) return 'number'
  if (kind === Kind.punctuation) {
    t.enterTemplate()
    return 'interpolation'
  }
  if (scope === '<' || scope === '/') {
    if (kind === Kind.attribute) return 'attribute'
    return isUpper(word) || previous === '.' ? 'component' : 'tag'
  }
  const path = longChain(t)
  if (path) return path
  if (previous === '.') return member(t)
  if (word === 'constructor' && t.next === '(') return 'storage'
  const role = binding(t)
  if (role) return role
  if (word === Word.function) return 'functionKeyword'
  if (word === Word.const && previous === 'as') return 'type'
  if (word === 'this' || word === Word.super) return 'builtin'
  if (
    word === Word.true ||
    word === Word.false ||
    word === Word.null ||
    word === 'undefined' ||
    word === 'NaN' ||
    word === 'Infinity'
  ) {
    if (typeContext(t)) return 'literalType'
    if (word === Word.null || word === 'undefined') return word
    return 'constant'
  }
  if (word === 'Promise' && t.next === '.') return 'promise'
  if (word === Word.import && t.next === '.') return 'plain'
  if (word === Word.import || word === Word.export) return 'import'
  if (word === 'from' && previous !== '}' && !/\b(?:import|export)\s+[^;]{1,88}$/.test(prefix(t)))
    return 'variable'
  if (imported.test(word) || flow.test(word)) return 'keyword'
  if (word === Word.type && (scope === '[' || scope === 'jsx' || t.next === ')' || t.next === '='))
    return 'variable'
  if (storage.test(word)) return 'storage'
  if (modifier.test(word)) return 'modifier'
  if (operator.test(word)) return word as Role
  if (word === 'infer' || word === Word.is) return 'expression'
  if (kind === Kind.parameter && previous !== 'as' && previous !== Word.type) return 'parameter'
  if (
    (t.next === '.' && !typeContext(t)) ||
    (t.text.startsWith('?.', t.end) && t.text[t.end + 2] !== '(')
  )
    return scope === '$' ? 'templateReceiver' : 'receiver'
  const type = typeRole(t)
  if (type) return type
  if (kind === Kind.callable || (t.next === '(' && !textBreak(t))) return 'fn'
  return 'variable'
}

function textBreak(t: ScopeWriter) {
  return t.text.slice(t.end, skipSpace(t.text, t.end)).includes('\n')
}

function replaceScope(t: ScopeWriter, value: string) {
  const stack = t.state.stack
  stack[stack.length - 1] = value
  if (value === Frame.chain) t.enterCall()
}

function openParen(t: ScopeWriter, scope: string, previous: string) {
  const { text } = t
  if (t.scope === Frame.parameters || previous === Word.function)
    return replaceScope(t, Frame.parameters)
  if ((scope === Frame.type || scope === Frame.class) && /^[\w?]/.test(previous))
    return replaceScope(t, Frame.parameters)
  const close = t.closeParen
  if (!close) return
  if (match(parameterTail, text, close)) return replaceScope(t, Frame.parameters)
  if (!flow.test(previous) && /^[\w>]/.test(previous) && match(signature, text, close))
    return replaceScope(t, Frame.parameters)
  if (match(property, text, skipSpace(text, close))) replaceScope(t, Frame.chain)
}

function brace(t: ScopeWriter, scope: string, previous: string) {
  if (previous === '{' && scope === 'object') return replaceScope(t, 'object')
  if (previous === ',' && /\bimport\s+[$\w]+\s*,\s*$/.test(prefix(t)))
    return replaceScope(t, Frame.imports)
  if (previous === 'readonly' && t.id !== LanguageId.javascript) return replaceScope(t, Frame.type)
  if (scope === 'pattern' && previous === ':') return replaceScope(t, 'pattern')
  if (t.scope === '{' && /\binterface\s+\w+[^;{}()]*$/.test(prefix(t)))
    return replaceScope(t, Frame.type)
  if ((t.scope === '{' || t.scope === Frame.type) && /\bclass\s+\w+[^;{}()]*$/.test(prefix(t)))
    return replaceScope(t, Frame.class)
  if (t.scope !== '{') return
  if (scope === Frame.generic || previous === '|' || previous === '&' || previous === 'as')
    return replaceScope(t, Frame.type)
  if (
    previous === ':' &&
    scope !== 'object' &&
    scope !== 'jsx' &&
    t.id !== LanguageId.javascript &&
    !/\?[^?;:]+:\s*$/.test(prefix(t))
  )
    return replaceScope(t, Frame.type)
  if (declaration.test(previous) || scope === Frame.parameters) return replaceScope(t, 'pattern')
  if (nextExpression.test(previous)) replaceScope(t, 'object')
}

function angle(t: ScopeWriter, scope: string, previous: string): Role {
  const { text, start, ch } = t
  if (scope === '<' || scope === '/' || t.scope === '<' || t.scope === '/' || previous === '</')
    return 'delimiter'
  if (ch === '>' && text[start - 1] === '=') return 'arrow'
  if (t.id === LanguageId.javascript) return 'operator'
  if (
    ch === '<' &&
    text[start + 1] !== '=' &&
    (/\w/.test(text[start - 1] ?? '') || match(generic, text, start))
  ) {
    t.state.stack.push(Frame.generic)
    return 'angle'
  }
  if (ch === '>' && scope === Frame.generic) {
    t.state.stack.pop()
    if (declarationBody.test(prefix(t))) t.state.previous = Previous.typeName
    return 'angle'
  }
  return 'operator'
}

function enclosing(t: ScopeWriter, scope: string, role: Role): Role {
  if (scope === Frame.chain || t.inCall) {
    if (role === 'round') return 'callRound'
    if (role === 'square') return 'callSquare'
    if (role === 'key') return 'callKey'
    return 'call'
  }
  if (scope === '$' || t.inTemplate)
    return role === 'round' ? 'templateRound' : 'templateExpression'
  return role
}

export function symbol(t: ScopeWriter, scope: string, previous: string): Role {
  const { ch, text, start, end } = t
  if (t.path) return t.path
  if (ch === '<' || ch === '>') return angle(t, scope, previous)
  if (ch === '/' && scope === '<') return 'delimiter'
  if (ch === '=' && text[end] === '>') return 'arrow'
  if (text.startsWith('...', start)) return 'spread'
  if (ch === '.' && (scope === '<' || scope === '/')) return 'component'
  if (
    ch === '.' &&
    (previous === Word.import ||
      (t.id === LanguageId.tsx &&
        (scope === Frame.generic || scope === Frame.type) &&
        typeQuery.test(prefix(t))))
  )
    return 'plain'
  if (text.startsWith('?.(', start)) return 'plain'
  if (ch === '.' || text.startsWith('?.', start))
    return scope === '$' ? 'templateAccessor' : 'accessor'
  if (ch === '(' || ch === ')') {
    if (ch === '(') openParen(t, scope, previous)
    const frame = ch === '(' ? t.scope : scope
    if (frame === Frame.parameters) return 'parameters'
    return enclosing(t, frame, 'round')
  }
  if (ch === '[' || ch === ']') {
    if (ch === '[' && declaration.test(previous)) replaceScope(t, 'binding')
    if (ch === '[' && match(/\[[^[\]]{0,256}\]\s*\.[\w$]+\s*\(/y, text, start))
      replaceScope(t, Frame.chain)
    return enclosing(t, ch === '[' ? t.scope : scope, 'square')
  }
  if (ch === '{') brace(t, scope, previous)
  if (ch === '}' && scope === '$') return 'interpolationEnd'
  if (ch === '{' && t.scope === 'jsx') return 'expressionBrace'
  if (ch === '}' && scope === 'jsx') return 'expressionEnd'
  if (ch === ';') return 'terminator'
  if (ch === '{' || ch === '}' || ch === ',') return 'punctuation'
  if (ch === ':' && (scope === 'object' || scope === 'pattern' || t.id === LanguageId.javascript)) {
    if (/\?[^?;:{,]+\s*$/.test(prefix(t))) return 'operator'
    return scope === 'object' ? 'keySeparator' : 'separator'
  }
  if (ch === '*' && (previous === Word.import || previous === Word.export)) return 'constant'
  if (ch === '#') return 'property'
  if (ch === '=' && text[end] !== '=' && !/^[!<>=]$/.test(text[start - 1] ?? ''))
    return 'assignment'
  if (ch === '=' || (ch === '!' && text[end] === '=')) return 'comparison'
  if (
    (ch === '?' && end === start + 1) ||
    (ch === ':' && (scope === 'jsx' || /\?[^?;:{,]+\s*$/.test(prefix(t))))
  )
    return 'conditional'
  if (ch === ':') return 'annotation'
  if (ch === '!' || text.startsWith('??', start)) return 'logical'
  if (ch === '|' || ch === '&')
    return text[end] === ch || text[start - 1] === ch ? 'logical' : 'typeOperator'
  if ('+-*/%'.includes(ch)) return 'arithmetic'
  return 'operator'
}
