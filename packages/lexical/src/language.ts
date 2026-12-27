import { LanguageId } from './context'
import { EditorTokenStore, type EditorTokenStyle } from '@singapore-editor/core'
import { Runs, type TokenSink } from './runs'

export type LexicalOptions = {
  /** Overrides the editor's language. Bare text uses the first selected language, normally TypeLanguageId. */
  readonly language?: string
  readonly filename?: string
  /** Optional compiled scope rules, shared by snippets and viewport scans. */
  readonly theme?: LexicalTheme
}

export type ScanState = { stack: string[]; previous: string; continued: string }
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
  readonly aliases: string
  readonly scan: Scanner
  readonly styles?: readonly EditorTokenStyle[]
}

export type ResolveLanguage = (
  language?: string | null,
  filename?: string,
) => LexicalLanguage | null

/** Resolve once per snippet or frame. No process-wide registry or async language imports. */
export function resolveLanguages(languages: readonly LexicalLanguage[]): ResolveLanguage {
  const fallback = languages[0]?.id
  const names = new Map<string, LexicalLanguage>()
  for (const language of languages) {
    names.set(language.id, language)
    for (const alias of language.aliases.split(' ')) names.set(alias, language)
  }
  return (language, filename) => {
    const extension =
      filename && /(?:^|[/\\])bun\.lock$/i.test(filename)
        ? 'jsonc'
        : filename?.slice(filename.lastIndexOf('.') + 1).toLowerCase()
    const id = language?.toLowerCase() ?? extension ?? fallback
    if (!id) return null
    if ((id === 'ts' || id === LanguageId.typescript) && extension === LanguageId.tsx)
      return names.get('tsx') ?? null
    return names.get(id) ?? null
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
