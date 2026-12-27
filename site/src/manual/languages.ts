import type { TreeSitterLanguageContribution } from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'

const FENCE_LANGUAGE_IDS = [
  'typescript',
  'tsx',
  'javascript',
  'rust',
  'python',
  'c',
  'cpp',
  'zig',
  'go',
  'java',
  'csharp',
  'css',
  'json',
  'jsonc',
  'shellscript',
] as const

export type FenceLanguageId = (typeof FENCE_LANGUAGE_IDS)[number]
export type PreviewLanguage = Exclude<FenceLanguageId, 'shellscript'>

export function hasLexicalPreview(language: FenceLanguageId | 'text'): language is PreviewLanguage {
  return language !== 'text' && language !== 'shellscript'
}

export function languageContribution(id: string): TreeSitterLanguageContribution {
  const contribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === id)
  if (!contribution) throw new TypeError(`Singapore ships no tree-sitter language "${id}"`)
  return contribution
}

/** The fence language an info string names, resolved the way the editor's registry resolves it. */
export function fenceLanguage(info: string): FenceLanguageId | 'text' | null {
  const name = info.trim().toLowerCase()
  if (!name || name === 'text' || name === 'txt' || name === 'plaintext') return 'text'
  for (const id of FENCE_LANGUAGE_IDS) {
    const contribution = languageContribution(id)
    if (contribution.id === name || contribution.aliases?.includes(name)) return id
  }
  return null
}
