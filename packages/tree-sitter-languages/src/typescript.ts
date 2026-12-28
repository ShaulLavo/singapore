import type { EditorPlugin } from '@singapore-editor/dom'
import type { TreeSitterLanguagePluginOptions } from '@singapore-editor/tree-sitter'
import {
  typescriptContribution,
  typescriptInjectionDependencies,
} from './languages/dependency-wasm/typescript/typescript.generated'
import { createLanguagePlugin } from './plugin'

export const TYPESCRIPT_TREE_SITTER_LANGUAGE = typescriptContribution

/** TypeScript syntax (`.ts`, `.mts`, `.cts`). TSX is its own grammar: use `tsx()`. */
export function typescript(options?: TreeSitterLanguagePluginOptions): EditorPlugin {
  return createLanguagePlugin(
    typescriptContribution,
    typescriptInjectionDependencies,
    'tree-sitter-typescript',
    options,
  )
}

export { typescript as typeScript }
