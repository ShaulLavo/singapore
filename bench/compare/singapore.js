import { Editor } from '@singapore-editor/dom'
import { html } from '@singapore-editor/tree-sitter-languages/html'
import { markdown } from '@singapore-editor/tree-sitter-languages/markdown'
import { typeScript } from '@singapore-editor/tree-sitter-languages/typescript'

const BENCH_VSCODE_THEME = {
  name: 'compare-github-dark',
  type: 'dark',
  colors: {
    'editor.background': '#0d1117',
    'editor.foreground': '#e6edf3',
    'editor.lineHighlightBackground': '#161b22',
    'editor.selectionBackground': '#264f78',
    'editorLineNumber.foreground': '#6e7681',
    'editorCursor.foreground': '#58a6ff',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#8b949e' } },
    { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#ff7b72' } },
    { scope: ['entity.name.type', 'support.type'], settings: { foreground: '#ffa657' } },
    { scope: ['entity.name.function', 'support.function'], settings: { foreground: '#d2a8ff' } },
    { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#a5d6ff' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: '#79c0ff' } },
    {
      scope: ['variable', 'variable.other', 'variable.parameter'],
      settings: { foreground: '#e6edf3' },
    },
    { scope: ['keyword.operator', 'punctuation'], settings: { foreground: '#c9d1d9' } },
    { scope: ['entity.name.tag'], settings: { foreground: '#7ee787' } },
    { scope: ['entity.other.attribute-name'], settings: { foreground: '#79c0ff' } },
    { scope: ['markup.heading', 'entity.name.section'], settings: { foreground: '#79c0ff' } },
  ],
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
            current: () => ({ format: 'vscode', theme: BENCH_VSCODE_THEME.name }),
            peekTheme: () => BENCH_VSCODE_THEME,
            resolveTheme: async () => BENCH_VSCODE_THEME,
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
      [...CSS.highlights].some(
        ([name, ranges]) =>
          name.startsWith('editor-shared-token-') &&
          [...ranges].some((range) => host.contains(range.startContainer)),
      ),
    viewport: () => host.querySelector('.editor-virtualized'),
    rowCount: () => host.querySelectorAll('.editor-virtualized-row:not([hidden])').length,
    dispose: () => editor.dispose(),
    snapshot: () => editor.getTextSnapshot(),
    edit: (from, to, text) => editor.edit({ from, to, text }),
    reset: (text) => editor.setText(text, { languageId: language }),
    facts: () => editor.getState(),
  }
}
