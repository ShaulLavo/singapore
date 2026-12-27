import { Word } from '../context'
import * as Kind from '../kinds'
import type { Role } from './palette'
import type { ScopeWriter } from './writer'
import { quoted, stringLiteral } from './literals'

export function json(t: ScopeWriter): Role {
  if (t.word === Word.null) return 'null'
  if (t.kind !== Kind.plain) return t.fallback
  const { text, end } = t
  for (let i = t.start; i < end; i++) {
    if (text.charCodeAt(i) > 32)
      t.paint(i, i + 1, text[i] === ':' ? 'jsonSeparator' : 'punctuation')
  }
  return 'plain'
}

export function jsonString(t: ScopeWriter): Role {
  if (t.next === ':') quoted(t, 'propertyName', 'propertyQuote')
  else quoted(t, 'string')
  return 'plain'
}

export function jsonc(t: ScopeWriter): Role {
  if (t.kind === Kind.constant && /[-\d]/.test(t.ch)) return 'number'
  return t.fallback
}

export function css(t: ScopeWriter): Role {
  const { kind, word, ch, previous } = t
  if (word.startsWith('--')) return 'cssVariable'
  if (kind === Kind.callable) return 'cssFunction'
  if (ch === ';') return 'cssTerminator'
  if (kind === Kind.property)
    return previous === '.' || previous === '#' ? 'cssClass' : 'propertyName'
  if (kind === Kind.attribute && t.scope !== '[') return 'cssPseudo'
  if (kind === Kind.keyword && ch === '@') {
    t.paint(t.start, t.start + 1, 'punctuation')
    t.paint(t.start + 1, t.end, 'keyword')
    return 'plain'
  }
  if (kind === Kind.keyword) return ch === '!' ? 'other' : 'tag'
  if (kind === Kind.type) return 'unit'
  if (kind === Kind.plain) return 'propertyValue'
  if (kind === Kind.punctuation && !'#.,;:{}()[]'.includes(ch)) return 'operator'
  if (ch === ':' && previous === 'property') return 'colon'
  if (ch === ':') return 'cssPseudo'
  if (ch === '.' || ch === '#') return 'cssDot'
  return t.fallback
}

export function cssString(t: ScopeWriter): Role {
  if (t.ch !== '#') return stringLiteral(t)
  t.paint(t.start, t.start + 1, 'colorSign')
  t.paint(t.start + 1, t.end, 'hex')
  return 'plain'
}
