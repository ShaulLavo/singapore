import type { EditorTheme, VscodeTheme } from '@singapore-editor/core'
import {
  computeCanonicalContentDigest,
  computeVscodeThemeRevision,
} from '@singapore-editor/tree-sitter'

/** Theme data for a highlight: an Editor palette or an imported VS Code theme. */
export type HighlightTheme =
  | { readonly format: 'editor'; readonly definition: EditorTheme; readonly name?: string }
  | { readonly format: 'vscode'; readonly definition: VscodeTheme }

/** A worker theme name that changes whenever `content` does. */
export function revisionName(name: string, content: unknown): string {
  return `${name}@${computeCanonicalContentDigest(content)}`
}

/** A collision-safe worker revision for a normalized VS Code theme registration. */
export function vscodeThemeRevisionName(name: string, registration: VscodeTheme): string {
  return `${name}@${computeVscodeThemeRevision(registration)}`
}
