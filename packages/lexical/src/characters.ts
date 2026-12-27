export const digits = 1
export const letter = 2
export const ascii = new Uint8Array(128)
ascii.fill(digits, 48, 58)
ascii.fill(letter, 65, 91)
ascii.fill(letter, 97, 123)
ascii[36] = ascii[95] = letter

export function skipSpace(text: string, index: number) {
  while (text.charCodeAt(index) <= 32) index++
  return index
}

export function lineEnd(text: string, start: number) {
  let end = start
  while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end++
  return end
}

const identifier = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy
export function identifierEnd(text: string, start: number, tag = false): number {
  let end = start
  while (end < text.length && ascii[text.charCodeAt(end)]) end++
  if (text.charCodeAt(end) > 127) end = match(identifier, text, start) || end
  if (!tag) return end
  while (end < text.length && (text.charCodeAt(end) === 45 || ascii[text.charCodeAt(end)])) end++
  return end
}

/** Sticky patterns inspect one position, never the rest of the document looking for a token. */
export function match(pattern: RegExp, source: string, start: number) {
  pattern.lastIndex = start
  return pattern.test(source) ? pattern.lastIndex : 0
}
