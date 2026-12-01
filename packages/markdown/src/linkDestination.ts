export type MarkdownSpan = { readonly start: number; readonly end: number }

export type MarkdownLinkTarget = {
  readonly start: number
  readonly end: number
  readonly labelStart: number
  readonly labelEnd: number
  readonly url: string
}

export function destinationEnd(text: string, start: number, angle: boolean): number {
  let depth = 0
  for (let index = start; index < text.length; index++) {
    const character = text[index]
    if (character === '\\') {
      index++
      continue
    }
    if (angle && character === '>') return index
    if (angle) continue
    if ((character === ')' && depth === 0) || /\s/.test(character!)) return index
    if (character === '(') depth++
    if (character === ')') depth--
  }
  return text.length
}

export function safeDestination(href: string): string | null {
  href = href.trim()
  const scheme = href.match(/^([a-z][a-z\d+.-]*):/iu)?.[1]?.toLowerCase()
  if (scheme && !['http', 'https', 'mailto', 'tel'].includes(scheme)) return null
  if (
    [...href].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    return null
  return href
}
