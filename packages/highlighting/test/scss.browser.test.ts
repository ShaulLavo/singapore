import { Editor } from '@singapore-editor/core'
import { expect, test } from 'vitest'
import { createHighlightingPlugin, createHighlightingService } from '../src/index'

function themedRanges(host: HTMLElement): string[] {
  const texts: string[] = []
  for (const [name, highlight] of CSS.highlights) {
    for (const range of highlight) {
      const element = range.startContainer.parentElement
      if (!element || !host.contains(element)) continue
      if (getComputedStyle(element, `::highlight(${name})`).color !== 'rgb(3, 151, 167)') continue
      const text = new Range()
      text.setStart(range.startContainer, range.startOffset)
      text.setEnd(range.endContainer, range.endOffset)
      texts.push(text.toString())
    }
  }
  return texts
}

test('paints SCSS variables with an imported VS Code theme', async () => {
  const highlighting = createHighlightingService({
    resolveTheme: async () => ({
      name: 'scss-theme',
      type: 'dark',
      colors: { 'editor.background': '#111111', 'editor.foreground': '#eeeeee' },
      tokenColors: [{ scope: 'source.css.scss variable', settings: { foreground: '#0397a7' } }],
    }),
  })
  const host = document.createElement('div')
  host.style.cssText = 'width: 600px; height: 240px;'
  document.body.append(host)
  let editor: Editor | undefined
  try {
    editor = new Editor(host, {
      plugins: [
        createHighlightingPlugin({
          service: highlighting,
          theme: { format: 'vscode', id: 'scss-theme' },
        }),
      ],
    })
    editor.openDocument({
      documentId: 'card.scss',
      languageId: 'scss',
      text: '$color: red; .card { color: $color; &:hover { opacity: 0.8; } }',
    })

    await expect
      .poll(() => themedRanges(host).filter((text) => text === '$color'), { timeout: 4000 })
      .toHaveLength(2)
  } finally {
    editor?.dispose()
    host.remove()
    await highlighting.dispose()
  }
})
