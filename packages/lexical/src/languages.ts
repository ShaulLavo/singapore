import { type LexicalLanguage, type LexicalOptions, highlight, resolveLanguages } from './language'
import { type LexicalPluginOptions, viewportPlugin } from './viewport'

export { lexicalSource } from './lexicalSource'
export { highlight } from './language'
export { rust } from './rust'
export { python } from './python'
export { c, cpp } from './c'
export { go } from './go'
export { zig } from './zig'
export { java } from './java'
export { csharp } from './csharp'
export { css } from './css'
export { json, jsonc } from './json'
export { javascript, typescript, tsx } from './scan'
export type { LexicalLanguage, LexicalOptions, LexicalTheme } from './language'
export type { LexicalPluginOptions } from './viewport'

/** Select just the languages to include in a synchronous bundle. The first handles bare text. */
export function createLexicalHighlighter(languages: readonly LexicalLanguage[]) {
  const resolve = resolveLanguages(languages)
  return {
    highlight(text: string, options: LexicalOptions = {}) {
      return highlight(text, resolve(options.language, options.filename), options.theme)
    },
    plugin(options: LexicalPluginOptions = {}) {
      return viewportPlugin(options, resolve)
    },
  }
}
