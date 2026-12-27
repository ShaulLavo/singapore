import { ascii, letter, digits, identifierEnd, match } from './characters'
export { match } from './characters'
import type { LexicalLanguage, ScanState } from './language'
import * as Kind from './kinds'
import type { TokenSink } from './runs'

// Shared stack entries for struct members and type arguments.
export const fieldScope = 'fields'
export const typeScope = 'types'

type CodeRules = {
  readonly id: string
  readonly aliases: string
  readonly words: readonly (readonly [number, string])[]
  readonly punctuation: string
  readonly numbers?: RegExp
  readonly numberKind?: number
  readonly charKind?: number
  readonly backticks?: boolean
  readonly hashComments?: boolean
  readonly nestedComments?: boolean
  readonly multilineStrings?: boolean
  readonly word?: (input: Input, word: string, end: number) => number
  readonly resume?: (input: Input) => boolean
  readonly special?: (input: Input, ch: string) => boolean
  readonly open?: (input: Input, ch: string) => string
}

const number =
  /(?:0x[\da-f_]+(?:\.[\da-f_]+)?(?:p[+-]?[\d_]+)?|0o[0-7_]+|0b[01_]+|(?:[\d_]+(?:\.(?!\.)[\d_]*)?|\.\d[\d_]*)(?:e[+-]?[\d_]+)?)/iy

export function skipSpace(text: string, index: number) {
  while (text.charCodeAt(index) <= 32) index++
  return index
}

export function lineEnd(text: string, start: number) {
  let end = start
  while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end++
  return end
}

export function isUpper(word: string) {
  const code = word.charCodeAt(0)
  return code >= 65 && code <= 90
}

/** One cursor per input block. Only the lexical state survives a block boundary. */
export class Input {
  index = 0

  constructor(
    readonly text: string,
    readonly state: ScanState,
    readonly runs: TokenSink,
  ) {}

  get previous() {
    return this.state.previous
  }
  get scope() {
    const frames = this.state.stack
    return frames.length ? frames[frames.length - 1]! : ''
  }
  get next() {
    return this.text[this.index + 1]
  }

  emit(end: number, kind: number, previous?: string): true {
    this.runs.add(this.index, end, kind)
    this.index = end
    if (previous !== undefined) this.state.previous = previous
    return true
  }

  line(kind: number) {
    return this.emit(lineEnd(this.text, this.index + 1), kind)
  }

  /** A raw delimiter includes any hashes or tag required to close the literal. */
  raw(from: number, delimiter: string) {
    const close = this.text.indexOf(delimiter, from)
    this.state.continued = close < 0 ? 'raw' + delimiter : ''
    return this.emit(close < 0 ? this.text.length : close + delimiter.length, Kind.string, 'value')
  }

  quoted(from: number, quote: string, kind: number = Kind.string, multiline = false) {
    const text = this.text
    let end = from
    this.state.continued = quote
    while (end < text.length) {
      const ch = text[end++]!
      if (ch === '\\') {
        end = Math.min(text.length, end + (text.startsWith('\r\n', end) ? 2 : 1))
        continue
      }
      if (ch === quote || (!multiline && (ch === '\n' || ch === '\r'))) {
        this.state.continued = ''
        if (ch !== quote) end--
        break
      }
    }
    return this.emit(end, kind, 'value')
  }
}

const nestedDelimiter = /\/\*|\*\//g

export function blockComment(input: Input, start: number, depth: number, nested: boolean) {
  const text = input.text
  let end = start
  if (!nested) {
    const close = text.indexOf('*/', start)
    if (close >= 0) depth = 0
    end = close < 0 ? text.length : close + 2
  }
  nestedDelimiter.lastIndex = start
  while (nested && depth && nestedDelimiter.test(text)) {
    end = nestedDelimiter.lastIndex
    depth += text[end - 1] === '/' ? -1 : 1
  }
  input.state.continued = depth ? '*/' + depth : ''
  return input.emit(depth ? text.length : end, Kind.comment)
}

function continuation(input: Input, rules: CodeRules) {
  if (rules.resume?.(input)) return
  const mark = input.state.continued
  if (mark.startsWith('*/'))
    return blockComment(input, 0, Number(mark.slice(2)), Boolean(rules.nestedComments))
  if (mark.startsWith('raw')) return input.raw(0, mark.slice(3))
  return input.quoted(0, mark, Kind.string, rules.multilineStrings)
}

function symbol(input: Input, ch: string, rules: CodeRules) {
  if (ch === '(' || ch === '[' || ch === '{') input.state.stack.push(rules.open?.(input, ch) ?? ch)
  input.emit(input.index + 1, rules.punctuation.includes(ch) ? Kind.punctuation : Kind.plain, ch)
  if (ch === ')' || ch === ']' || ch === '}') input.state.stack.pop()
}

function word(input: Input, end: number, rules: CodeRules, words: Record<string, number>) {
  if (end === input.index) {
    input.index++
    return
  }
  const value = input.text.slice(input.index, end)
  const kind = words[value] ?? rules.word?.(input, value, end) ?? Kind.variable
  input.emit(end, kind, value.length > 24 ? 'identifier' : value)
}

function scan(input: Input, rules: CodeRules, words: Record<string, number>) {
  const { text, state } = input
  if (state.continued) continuation(input, rules)
  while (input.index < text.length) {
    const i = input.index
    const code = text.charCodeAt(i)
    if (code <= 32) {
      input.index = skipSpace(text, i + 1)
      continue
    }
    const ch = text[i]!
    if (rules.special?.(input, ch)) continue
    if (ch === '#' && rules.hashComments) {
      input.line(Kind.comment)
      continue
    }
    if (ch === '/' && !rules.hashComments && input.next === '/') {
      input.line(Kind.comment)
      continue
    }
    if (ch === '/' && !rules.hashComments && input.next === '*') {
      blockComment(input, i + 2, 1, Boolean(rules.nestedComments))
      continue
    }
    if (ch === '"' || ch === "'") {
      input.quoted(
        i + 1,
        ch,
        ch === "'" ? rules.charKind : Kind.string,
        rules.multilineStrings && ch === '"',
      )
      continue
    }
    if (ch === '`' && rules.backticks) {
      input.raw(i + 1, ch)
      continue
    }
    const kind = ascii[code]
    if (kind === letter || code > 127) {
      word(input, identifierEnd(text, i), rules, words)
      continue
    }
    const numeric =
      (kind === digits || ch === '.' || ch === '-') && match(rules.numbers ?? number, text, i)
    if (numeric) {
      input.emit(numeric, rules.numberKind ?? Kind.number, 'value')
      continue
    }
    symbol(input, ch, rules)
  }
}

export function codeLanguage(rules: CodeRules): LexicalLanguage {
  const words: Record<string, number> = Object.create(null)
  for (const [id, list] of rules.words) {
    for (const name of list.split(' ')) words[name] = id
  }
  return {
    id: rules.id,
    aliases: rules.aliases,
    scan(source, state, runs) {
      scan(new Input(source, state, runs), rules, words)
    },
  }
}
