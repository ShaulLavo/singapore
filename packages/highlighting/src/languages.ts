import type { TreeSitterHighlightLanguageMap } from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_METADATA } from '@singapore-editor/tree-sitter-languages/metadata'

const GRAMMAR_BY_ALIAS: ReadonlyMap<string, string> = new Map(
  TREE_SITTER_LANGUAGE_METADATA.flatMap((info): readonly (readonly [string, string])[] => {
    const base: readonly (readonly [string, string])[] = [[info.id, info.id]]
    return base.concat(info.aliases.map((alias) => [alias.toLowerCase(), info.id] as const))
  }),
)

// Editor language ids and JSX/TSX aliases whose Wave 1 scope pack differs from their base grammar.
const PACK_ALIAS_OVERRIDES: ReadonlyMap<string, string> = new Map([
  ['javascriptreact', 'jsx'],
  ['jsx', 'jsx'],
  ['tsx', 'tsx'],
  ['typescriptreact', 'tsx'],
])

/** The Tree-sitter grammar or scope-pack id for an editor language id or alias; null when unsupported. */
export function highlightingGrammar(language: string): string | null {
  const key = language.trim().toLowerCase()
  return PACK_ALIAS_OVERRIDES.get(key) ?? GRAMMAR_BY_ALIAS.get(key) ?? null
}

// Languages whose dialect or signature parser depends on the document extension stay out of the
// explicit override map; their default aliases live in `@singapore-editor/tree-sitter`'s
// `DEFAULT_LANGUAGE_MAP` so custom resolvers still resolve them without blocking extension checks.
const EXTENSION_INFERRED_LANGUAGES = new Set(['javascript', 'typescript', 'ocaml', 'fsharp'])

/** Every editor language id Tree-sitter can color, for the document highlighter's language map. */
export const HIGHLIGHTING_DOCUMENT_LANGUAGES: TreeSitterHighlightLanguageMap = Object.fromEntries(
  Array.from(GRAMMAR_BY_ALIAS)
    .filter(([, grammar]) => !EXTENSION_INFERRED_LANGUAGES.has(grammar))
    .concat(Array.from(PACK_ALIAS_OVERRIDES)),
)
