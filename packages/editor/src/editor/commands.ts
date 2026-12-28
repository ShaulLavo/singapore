import type { EditorContributedCommandDeclaration } from '@singapore-editor/core'

/**
 * The nesting depths that get a command, and with it a key, of their own. Seven is where one more
 * costs a chord and buys nothing: a region deeper than this is reached by folding what encloses it,
 * not by naming its depth.
 */
export const EDITOR_FOLD_LEVELS = [1, 2, 3, 4, 5, 6, 7] as const

export type EditorFoldLevel = (typeof EDITOR_FOLD_LEVELS)[number]

export type { EditorCommandId } from '@singapore-editor/core'

export type EditorCommandContext = {
  readonly event?: KeyboardEvent
}

export type PluginCommandDeclaration = EditorContributedCommandDeclaration & {
  /** A single stroke or a space-separated chord, for example `Mod+K Mod+I`. */
  readonly shortcut?: string
}

export type PluginCommand = Omit<PluginCommandDeclaration, 'mutates'> & {
  /** Defaults to true. Set false for commands available in a read-only view. */
  readonly mutates?: boolean
  /** Return false to let another eligible handler try the keystroke. */
  run(context: EditorCommandContext): boolean | void
}
