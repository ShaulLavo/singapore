import type { VscodeTheme } from '@singapore-editor/core'
import type { LexicalLanguage, LexicalTheme } from './language'
import { compilePalette } from './scopes/palette'
import { ScopeWriter, type Classify } from './scopes/writer'
import { fallbackString, stringLiteral } from './scopes/literals'
import { go, rust, rustString, zig, fallback } from './scopes/systems'
import { css, cssString, json, jsonString, jsonc } from './scopes/data'
import { script, symbol } from './scopes/script'
import { scriptLiteral } from './scopes/embedded'
import { python, pythonString, csharpString } from './scopes/python'

const classifiers: Record<string, Classify> = {
  javascript: script,
  typescript: script,
  tsx: script,
  rust,
  zig,
  go,
  css,
  json,
  jsonc,
  python,
}
const literals: Record<string, Classify> = {
  javascript: scriptLiteral,
  typescript: scriptLiteral,
  tsx: scriptLiteral,
  rust: rustString,
  go: stringLiteral,
  css: cssString,
  json: jsonString,
  python: pythonString,
  csharp: csharpString,
}

function compile(theme: VscodeTheme): LexicalTheme['resolve'] {
  const paletteFor = compilePalette(theme)
  const cache = new WeakMap<LexicalLanguage, LexicalLanguage>()
  return (language) => {
    const cached = cache.get(language)
    if (cached) return cached
    const { id } = language
    const { styles, palette } = paletteFor(language.packLanguageId ?? id)
    const classify = classifiers[id] ?? fallback
    const literal = literals[id] ?? fallbackString
    const themed: LexicalLanguage = {
      ...language,
      styles,
      scan(text, state, output) {
        language.scan(
          text,
          state,
          new ScopeWriter(id, text, state, output, palette, classify, literal, symbol),
        )
      },
    }
    cache.set(language, themed)
    return themed
  }
}

export type VscodeLexicalThemeSource = {
  /** Return a stable definition for each scheme, or undefined for the editor palette. */
  readonly current: () => VscodeTheme | undefined
  /** Notify mounted plugins when the active definition changes. */
  readonly subscribe?: LexicalTheme['subscribe']
}

/** Share VS Code token rules across snippets and editor views. No grammar or worker is loaded. */
export function createVscodeLexicalTheme(
  source: VscodeTheme | VscodeLexicalThemeSource,
): LexicalTheme {
  if (!('current' in source)) return { resolve: compile(source) }
  const themes = new WeakMap<VscodeTheme, LexicalTheme['resolve']>()
  return {
    subscribe: source.subscribe?.bind(source),
    resolve(language) {
      const current = source.current()
      if (!current) return language
      let resolve = themes.get(current)
      if (!resolve) {
        resolve = compile(current)
        themes.set(current, resolve)
      }
      return resolve(language)
    },
  }
}
