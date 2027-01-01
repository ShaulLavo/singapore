import { Editor } from '@singapore-editor/dom'
import { plugins } from 'virtual:syntax'
import { singaporeColor } from './colors.ts'
import {
  DARK_IMPORTED_TOKEN_HEXES,
  GITHUB_STYLE_DARK_THEME,
  hasVisibleHighlightColor,
} from '../vscode-theme-fixture.mjs'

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
    plugins: plugins(language, pluginOptions),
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
    highlighted() {
      if (themeMode === 'vscode' && !hasImportedDarkThemePaint(host)) return
      const token = singaporeColor(this.viewport())
      if (!token) return
      const status = editor.getState().initialHighlightStatus
      return { token, status, final: status === 'painted' }
    },
    viewport: () => host.querySelector('.editor-virtualized'),
    rowCount: () => host.querySelectorAll('.editor-virtualized-row:not([hidden])').length,
    dispose: () => editor.dispose(),
    snapshot: () => editor.getTextSnapshot(),
    edit: (from, to, text) => editor.edit({ from, to, text }),
    reset: (text) => editor.setText(text, { languageId: language }),
    facts: () => editor.getState(),
  }
}
