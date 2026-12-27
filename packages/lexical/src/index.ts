import { type LexicalOptions, highlight } from './language'
import { languageFor } from './catalog'
import { type LexicalPluginOptions, viewportPlugin } from './viewport'

export type { LexicalOptions, LexicalPluginOptions, LexicalTheme } from './languages'

/** Scan a complete snippet. Offsets are UTF-16 positions in the supplied string. */
export function highlightLexical(text: string, options: LexicalOptions = {}) {
  return highlight(text, languageFor(options.language, options.filename), options.theme)
}

export function createLexicalPlugin(options: LexicalPluginOptions = {}) {
  return viewportPlugin(options, languageFor)
}
