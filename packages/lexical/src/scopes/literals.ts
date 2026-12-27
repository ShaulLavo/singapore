import { Word } from '../context'
import { match } from '../characters'
import type { Role } from './palette'
import type { ScopeWriter } from './writer'

const escape = /\\(?:x[\da-fA-F]{2}|u\{[\da-fA-F_]+\}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|.)/y

export function body(t: ScopeWriter, start: number, end: number, role: Role) {
  for (let pos = start; pos < end; pos++) {
    if (t.text.charCodeAt(pos) !== 92) continue
    const to = match(escape, t.text, pos)
    if (!to || to > end) continue
    t.paint(start, pos, role)
    t.paint(pos, to, 'escape')
    start = to
    pos = to - 1
  }
  t.paint(start, end, role)
}

export function quoted(t: ScopeWriter, role: Role, delimiter: Role = 'quote', width = 1) {
  const { start, end, text } = t
  const first = start + width
  const closed = end - first >= width && text[end - 1] === text[start] && !t.state.continued
  const last = closed ? end - width : end
  const pair = delimiter === 'quote' && t.id !== 'rust'
  t.paint(start, first, pair ? 'quoteBegin' : delimiter)
  body(t, first, last, role)
  t.paint(last, end, pair ? 'quoteEnd' : delimiter)
}

export function stringLiteral(t: ScopeWriter): Role {
  if (t.id === 'go' && t.previous === Word.import && t.ch === '"') {
    quoted(t, 'importPath')
    return 'plain'
  }
  if (t.form !== 'template-literal' && (t.ch === '"' || t.ch === "'")) {
    quoted(t, t.ch === '"' ? 'string' : 'single')
    return 'plain'
  }
  if (t.form === 'template-literal') {
    const left = t.start + Number(t.ch === '`')
    const right = t.end - Number(t.text[t.end - 1] === '`' && !t.state.continued)
    t.paint(t.start, left, 'quote')
    body(t, left, right, 'template')
    t.paint(Math.max(left, right), t.end, 'quote')
    return 'plain'
  }
  body(t, t.start, t.end, 'string')
  return 'plain'
}

export function fallbackString(t: ScopeWriter): Role {
  if (t.id !== 'zig' || t.ch !== '"') return 'string'
  body(t, t.start, t.end, 'string')
  return 'plain'
}
