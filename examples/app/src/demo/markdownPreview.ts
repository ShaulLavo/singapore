import type {
  Editor,
  EditorViewContributionContext,
  EditorViewSnapshot,
  EditorViewportSnapshot,
} from '@singapore-editor/dom'
import type { EditorTheme } from '@singapore-editor/core'
import type { HighlightingService } from '@singapore-editor/highlighting'
import type { MarkdownPluginOptions } from '@singapore-editor/markdown'

export function previewOptions(
  service: HighlightingService,
  definition: EditorTheme,
): MarkdownPluginOptions {
  return {
    mode: 'preview',
    openLink: (href) => {
      window.open(href, '_blank', 'noopener,noreferrer')
    },
    highlightCode: async (value, language, signal) => {
      const result = await service.highlight(value, {
        language,
        signal,
        theme: { format: 'editor', definition },
      })
      return result.tokens
    },
  }
}

export function connectMarkdownScroll(writer: Editor, reader: Editor) {
  let target: EditorViewContributionContext | undefined
  const destination = reader.addPlugin({
    name: 'demo.markdown.destination',
    activate: (context) =>
      context.registerViewContribution({
        createContribution(view) {
          target = view
          return {
            inputs: [],
            update() {},
            dispose() {
              target = undefined
            },
          }
        },
      }),
  })

  const source = writer.addPlugin({
    name: 'demo.markdown.source',
    activate: (context) =>
      context.registerViewContribution({
        createContribution: () => followSource((row) => target?.revealLine(row)),
      }),
  })
  return () => {
    source.dispose()
    destination.dispose()
  }
}

function followSource(reveal: (row: number) => void) {
  let snapshot: EditorViewSnapshot | undefined
  let lastRow: number | undefined
  const align = (viewport: EditorViewportSnapshot) => {
    const row = snapshot?.visibleRows.find(
      (item) => item.top <= viewport.scrollTop && item.top + item.height > viewport.scrollTop,
    )
    if (!row || row.bufferRow === lastRow) return
    lastRow = row.bufferRow
    reveal(lastRow)
  }
  return {
    inputs: ['viewport', 'content', 'layout'] as const,
    update(current: EditorViewSnapshot) {
      snapshot = current
      align(current.viewport)
    },
    updateViewport: align,
    dispose() {
      snapshot = undefined
    },
  }
}
