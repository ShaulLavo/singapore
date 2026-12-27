import { match } from '../characters'
import type { Role } from './palette'
import type { ScopeWriter } from './writer'
import { stringLiteral } from './literals'

const docTag = /@[a-zA-Z][\w-]*|\{[^{}\n]+\}/g
const htmlToken = /<\/?|\/?>|=|[^\s<>="'/]+|"[^"]*"|'[^']*'/g
const escaped = /\\(?:u[\da-fA-F]{4}|x[\da-fA-F]{2}|.)/y
const group = /\(\?(?:[:=!]|<[=!])/y

export function docComment(t: ScopeWriter) {
  const { text, start, end } = t
  let from = start
  let tagged = false
  const value = text.slice(start, end)
  docTag.lastIndex = 0
  for (let item = docTag.exec(value); item; item = docTag.exec(value)) {
    const braced = item[0][0] === '{'
    if (braced && !tagged) continue
    tagged = !braced
    const left = start + item.index + Number(braced)
    t.paint(from, left, 'doc')
    from = start + docTag.lastIndex - Number(braced)
    t.paint(left, from, braced ? 'type' : 'keyword')
  }
  t.paint(from, end, 'doc')
}

function html(t: ScopeWriter, start: number, end: number) {
  const value = t.text.slice(start, end)
  let from = start
  let tag = false
  let name = false
  htmlToken.lastIndex = 0
  for (let item = htmlToken.exec(value); item; item = htmlToken.exec(value)) {
    const word = item[0]
    if (word[0] === '<') tag = true
    if (!tag) continue
    const left = start + item.index
    if (from < left) t.paint(from, left, 'template')
    from = start + htmlToken.lastIndex
    htmlPart(t, left, from, name)
    name = word[0] === '<'
    if (word.endsWith('>')) tag = false
  }
  t.paint(from, end, 'template')
}

function htmlPart(t: ScopeWriter, start: number, end: number, name: boolean) {
  const ch = t.text[start]!
  if (ch === '"' || ch === "'") {
    t.paint(start, start + 1, 'quote')
    t.paint(start + 1, end - 1, 'string')
    t.paint(end - 1, end, 'quote')
    return
  }
  if ('<>=/'.includes(ch)) return t.paint(start, end, 'delimiter')
  t.paint(start, end, name ? 'tag' : 'attribute')
}

function regexRole(text: string, i: number, section: string): Role {
  const ch = text[i]!
  if (section === '[') {
    if (ch === '^' && text[i - 1] === '[') return 'operator'
    if (ch === '-' && text[i - 1] !== '[' && text[i + 1] !== ']') return 'operator'
    return ch === ']' ? 'punctuation' : 'constant'
  }
  if ('[]{}()'.includes(ch)) return 'punctuation'
  if (ch === '=' || '*+?|'.includes(ch)) return 'operator'
  if (section === '{') {
    if (ch === ',') return 'separator'
    return /\d/.test(ch) ? 'number' : 'constant'
  }
  return '.^$'.includes(ch) ? 'constant' : 'regex'
}

function regex(t: ScopeWriter) {
  const { text, start, end } = t
  const close = text.lastIndexOf('/', end - 1)
  t.paint(start, start + 1, 'regexQuote')
  let section = ''
  let i = start + 1
  while (i < close) {
    const ch = text[i]!
    const to = match(escaped, text, i) || match(group, text, i) || i + 1
    const role = ch === '\\' ? 'escape' : regexRole(text, i, section)
    t.paint(i, to, role)
    if (!section && (ch === '[' || ch === '{')) section = ch
    if (ch === ']' || (ch === '}' && section === '{')) section = ''
    i = to
  }
  t.paint(close, close + 1, 'regexQuote')
  t.paint(close + 1, end, 'other')
}

export function scriptLiteral(t: ScopeWriter): Role {
  if (t.form === 'regex') {
    regex(t)
    return 'plain'
  }
  if (t.previous !== 'html' || t.ch !== '`') return stringLiteral(t)
  t.paint(t.start, t.start + 1, 'quote')
  const closed = t.text[t.end - 1] === '`' && !t.state.continued
  const last = Math.max(t.start + 1, t.end - Number(closed))
  html(t, t.start + 1, last)
  t.paint(last, t.end, 'quote')
  return 'plain'
}
