import {
  resolveTreeSitterSourceLanguage,
  treeSitterLanguageUsesFilename,
  type TreeSitterHighlightLanguageMap,
  type ResolvedTreeSitterSourceLanguage,
  type TreeSitterLanguageSource,
} from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_METADATA } from '@singapore-editor/tree-sitter-languages/metadata'

const catalogAliases = new Map<string, string>()
for (const grammar of TREE_SITTER_LANGUAGE_METADATA) {
  catalogAliases.set(grammar.id, grammar.id)
  for (const alias of grammar.aliases) catalogAliases.set(alias.toLowerCase(), grammar.id)
}

export function catalogLanguage(
  source: TreeSitterLanguageSource,
): ResolvedTreeSitterSourceLanguage | null {
  const resolution = resolveTreeSitterSourceLanguage(source, undefined, {
    resolveLanguageAlias: (alias) => (alias ? (catalogAliases.get(alias) ?? null) : null),
  })
  if (!resolution || !catalogAliases.has(resolution.languageId)) return null
  return resolution
}

/** The Tree-sitter scope-pack or parser id for a bundled language label, or null when unsupported. */
export function highlightingGrammar(language: string, filename?: string): string | null {
  const resolution = catalogLanguage({ languageId: language, filename })
  return resolution?.packLanguageId ?? resolution?.languageId ?? null
}

/** Explicit catalog mappings; filename-selected languages resolve through their source context. */
export const HIGHLIGHTING_DOCUMENT_LANGUAGES: TreeSitterHighlightLanguageMap = Object.fromEntries(
  Array.from(catalogAliases).flatMap(([label, parser]) => {
    const pack = catalogLanguage({ languageId: label })?.packLanguageId
    if (pack) return [[label, pack] as const]
    if (treeSitterLanguageUsesFilename(parser)) return []
    return [[label, parser] as const]
  }),
)
