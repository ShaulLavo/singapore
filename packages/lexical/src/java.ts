import { Word } from './context'
import { codeLanguage, isUpper, skipSpace, type Input } from './code'
import * as Kind from './kinds'

const caps = /^_*[A-Z][A-Z0-9_]+$/
const number =
  /(?:0x[\da-f_]+(?:\.[\da-f_]*)?(?:p[+-]?[\d_]+)?|0b[01_]+|(?:[\d_]+(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?[\d_]+)?)[lfd]?/iy
const importLine = /(?:^|\n)\s*(?:import|package)\s+[^;\n]*$/

function javaWord(input: Input, word: string, end: number) {
  const { previous, text, index } = input
  if (previous === '@') return Kind.attribute
  if (!input.scope && isUpper(word) && importLine.test(text.slice(Math.max(0, index - 128), index)))
    return Kind.variable
  if (caps.test(word)) return Kind.constant
  if (isUpper(word)) return Kind.type
  if (text[skipSpace(text, end)] === '(' && previous !== Word.new) return Kind.callable
  return Kind.variable
}

export const java = codeLanguage({
  id: 'java',
  aliases: 'java',
  words: [
    [
      Kind.keyword,
      'abstract assert break case catch class continue default do else enum extends final finally for if implements import instanceof interface native new package private protected public record return static strictfp switch synchronized throw throws transient try volatile while yield',
    ],
    [Kind.builtin, 'this'],
    [Kind.callable, 'super'],
    [Kind.constant, 'true false null'],
    [Kind.type, 'boolean byte char double float int long short void'],
  ],
  punctuation: '@',
  numbers: number,
  word: javaWord,
  special(input, ch) {
    if (ch === '"' && input.text.startsWith('"""', input.index))
      return input.raw(input.index + 3, '"""')
    return false
  },
})
