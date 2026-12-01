import { Editor } from '@singapore-editor/dom'
import { html } from '@singapore-editor/tree-sitter-languages/html'
import { markdown } from '@singapore-editor/tree-sitter-languages/markdown'
import { typeScript } from '@singapore-editor/tree-sitter-languages/typescript'
import {
  DARK_IMPORTED_TOKEN_HEXES,
  GITHUB_STYLE_DARK_THEME,
  hasVisibleHighlightColor,
} from '../vscode-theme-fixture.mjs'

function hasGenericSharedHighlight(host) {
  return [...CSS.highlights].some(
    ([name, ranges]) =>
      name.startsWith('editor-shared-token-') &&
      [...ranges].some((range) => host.contains(range.startContainer)),
  )
}

function hasImportedDarkThemePaint(host) {
  const themed = host.querySelector('[data-editor-theme-type="dark"]')
  if (!themed) return false
  if (themed.style.getPropertyValue('--editor-background').trim().toLowerCase() !== '#0d1117') {
    return false
  }
  return hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES)
}

export function mount(host, text, highlighted) {
  const params = new URLSearchParams(location.search)
  const corpus = params.get('corpus')
  const themeMode = params.get('theme') === 'vscode' ? 'vscode' : 'palette'
  const language = corpus === 'html' || corpus === 'markdown' ? corpus : 'typescript'
  const plugin = highlighted ? { typescript: typeScript, html, markdown }[language] : null
  const pluginOptions =
    highlighted && themeMode === 'vscode'
      ? {
          theme: {
            current: () => ({ format: 'vscode', theme: GITHUB_STYLE_DARK_THEME.name }),
            peekTheme: () => GITHUB_STYLE_DARK_THEME,
            resolveTheme: async () => GITHUB_STYLE_DARK_THEME,
          },
        }
      : undefined
  const editor = new Editor(host, {
    plugins: highlighted ? [plugin(pluginOptions)] : [],
    fontSize: 14,
    fontFamily: 'monospace',
    lineHeight: 20,
  })
  editor.setText(text, { languageId: highlighted ? language : null })
  return {
    slice: (from, to) => editor.getTextSnapshot().readRange(from, to),
    length: () => editor.getState().length,
    position(offset) {
      editor.setSelection(offset, offset, { reveal: true })
      editor.focus()
    },
    scroll(top) {
      editor.setScrollPosition({ top })
    },
    scrollTop: () => editor.getScrollPosition().top,
    highlighted: () =>
      themeMode === 'vscode' ? hasImportedDarkThemePaint(host) : hasGenericSharedHighlight(host),
    viewport: () => host.querySelector('.editor-virtualized'),
    rowCount: () => host.querySelectorAll('.editor-virtualized-row:not([hidden])').length,
    dispose: () => editor.dispose(),
    snapshot: () => editor.getTextSnapshot(),
    edit: (from, to, text) => editor.edit({ from, to, text }),
    reset: (text) => editor.setText(text, { languageId: language }),
    facts: () => editor.getState(),
  }
}
