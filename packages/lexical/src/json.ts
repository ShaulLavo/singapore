import { LanguageId, Word } from './context'
import type { LexicalLanguage } from './language'
import * as Kind from './kinds'
import { Input, blockComment } from './code'

// The queries give keys and strings the same color. Skip JSON punctuation and
// whitespace in one pass, using the shared cursor for comments and escapes.
const token = /["']|\/\/[^\r\n]*|\/\*|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|[a-z_$][\w$]*/gi

function read(input: Input, word: string, end: number, relaxed: boolean) {
  const ch = word[0]!
  if (ch === '"' || ch === "'") return input.quoted(end, ch)
  if (word === '/*') return blockComment(input, end, 1, false)
  if (ch === '/') return input.emit(end, Kind.comment)
  if (relaxed || word === Word.true || word === Word.false || word === Word.null)
    return input.emit(end, Kind.constant)
  return input.emit(end, ch === '-' || (ch >= '0' && ch <= '9') ? Kind.number : Kind.plain)
}

function data(id: string, aliases: string, relaxed: boolean): LexicalLanguage {
  return {
    id,
    aliases,
    scan(text, state, runs) {
      const input = new Input(text, state, runs)
      if (state.continued.startsWith('*/')) blockComment(input, 0, 1, false)
      else if (state.continued) input.quoted(0, state.continued)
      token.lastIndex = input.index
      for (let part = token.exec(text); part; part = token.exec(text)) {
        input.emit(part.index, Kind.plain)
        read(input, part[0], token.lastIndex, relaxed)
        token.lastIndex = input.index
      }
      if (runs.scopes && !relaxed) input.emit(text.length, Kind.plain)
    },
  }
}

export const json = /* @__PURE__ */ data('json', 'json', false)
export const jsonc = /* @__PURE__ */ data(LanguageId.jsonc, 'json5', true)
