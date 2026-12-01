import type { EditorDisposable } from '@singapore-editor/core'
import type { EditorPlugin } from '@singapore-editor/dom'

import { createTreeSitterSyntaxPlugin } from '@singapore-editor/tree-sitter'

import {
  createHighlightingService,
  type HighlightingService,
  type HighlightingThemeSelection,
  type HighlightingThemeSource,
} from './service'

export type HighlightingPluginOptions = {
  /** Borrowed: the plugin never disposes it. Omitted, each activation owns a service of its own. */
  readonly service?: HighlightingService
  /** Defaults to the editor's own palette, colored by Tree-sitter captures. */
  readonly theme?: HighlightingThemeSelection | HighlightingThemeSource
  readonly name?: string
}

/**
 * Syntax for an editor: Tree-sitter structure always, with colors from the editor palette or, under
 * an imported theme, from its TextMate rules. Changing between the two swaps only the colors.
 */
export function createHighlightingPlugin(options: HighlightingPluginOptions = {}): EditorPlugin {
  const theme = options.theme ? themeSource(options.theme) : undefined
  const name = options.name ?? 'highlighting'

  return {
    name,
    activate(context) {
      const owned = options.service ? null : createHighlightingService()
      const service = options.service ?? (owned as HighlightingService)
      const provider = service.syntaxProvider(theme)
      const activation = createTreeSitterSyntaxPlugin(provider, { name }).activate(context)

      return {
        dispose: () => {
          disposeActivation(activation)
          void owned?.dispose()
        },
      }
    },
  }
}

function themeSource(
  theme: HighlightingThemeSelection | HighlightingThemeSource,
): HighlightingThemeSource {
  if ('current' in theme) return theme
  return { current: () => theme }
}

function disposeActivation(result: ReturnType<EditorPlugin['activate']>): void {
  if (!result) return
  if (Array.isArray(result)) {
    for (const disposable of result as readonly EditorDisposable[]) disposable.dispose()
    return
  }
  ;(result as EditorDisposable).dispose()
}
