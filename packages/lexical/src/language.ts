import { LanguageId } from './context'
import { EditorTokenStore, type EditorTokenStyle } from '@singapore-editor/core'
import { Runs, type TokenSink } from './runs'

export type LexicalOptions = {
  /** Overrides the editor's language. Bare text uses the first selected language, normally TypeScript. */
  readonly language?: string
  readonly filename?: string
  /** Optional compiled scope rules, shared by snippets and viewport scans. */
  readonly theme?: LexicalTheme
}

export type ScanState = {
  stack: string[]
  previous: string
  continued: string
  blockComment?: 'block' | 'doc'
}
export type Scanner = (source: string, state: ScanState, output: TokenSink) => void
export type LexicalTheme = {
  readonly resolve: (language: LexicalLanguage) => LexicalLanguage
  readonly subscribe?: (repaint: () => void) => () => void
}

export function startState(): ScanState {
  return { stack: [], previous: '', continued: '' }
}

export type LexicalLanguage = {
  readonly id: string
  /** A dialect can share a scanner while using its own worker scope pack. */
  readonly packLanguageId?: string
  readonly aliases: string
  readonly scan: Scanner
  readonly styles?: readonly EditorTokenStyle[]
}

export type ResolveLanguage = (
  language?: string | null,
  filename?: string,
) => LexicalLanguage | null

function fileLanguage(filename: string) {
  // Only URI filenames have a query or fragment. Both characters are legal
  // in local paths, including names such as Widget#1.tsx.
  const path = /^[a-z][a-z0-9+.-]*:\/\//i.test(filename) ? filename.split(/[?#]/, 1)[0]! : filename
  if (/(?:^|[/\\])bun\.lock$/i.test(path)) return LanguageId.jsonc
  const dot = path.lastIndexOf('.')
  if (dot <= Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))) return ''
  return path.slice(dot + 1).toLowerCase()
}

/** Resolve once per snippet or frame. No process-wide registry or async language imports. */
export function resolveLanguages(languages: readonly LexicalLanguage[]): ResolveLanguage {
  const fallback = languages[0]?.id
  const names = new Map<string, LexicalLanguage>()
  for (const language of languages) {
    names.set(language.id, language)
    for (const alias of language.aliases.split(' ')) names.set(alias, language)
  }
  const javascript = names.get(LanguageId.javascript)
  if (javascript) {
    const jsx = { ...javascript, packLanguageId: LanguageId.jsx }
    for (const alias of [LanguageId.jsx, 'javascriptreact']) {
      if (names.get(alias) === javascript) names.set(alias, jsx)
    }
  }
  return (language, filename) => {
    const extension = filename ? fileLanguage(filename) : undefined
    const id = language?.trim().toLowerCase() ?? extension ?? fallback
    if (!id) return null
    const selected = names.get(id)
    if ((id === 'ts' || id === LanguageId.typescript) && extension === LanguageId.tsx)
      return names.get(LanguageId.tsx) ?? null
    if (selected?.id === LanguageId.javascript && extension === LanguageId.jsx)
      return names.get(LanguageId.jsx) ?? null
    return selected ?? null
  }
}

/** Scan one snippet with a known language, without including the catalog or viewport cache. */
export function highlight(
  text: string,
  language: LexicalLanguage | null,
  theme?: LexicalTheme,
): EditorTokenStore {
  if (!language || !text.length) return EditorTokenStore.empty()
  const selected = theme?.resolve(language) ?? language
  const runs = new Runs(text.length)
  selected.scan(text, startState(), runs)
  return EditorTokenStore.fromPacked(runs.finish(selected.styles))
}
