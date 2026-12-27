import {
  decodePaintSnapshot,
  mountPaintSnapshot,
  type SavedDocumentPaint,
} from '@singapore-editor/dom'
import { mountExample } from '../src/manual/example-editor'
import { workbenchDefinition } from '../src/landing/themes'
import { highlightLexical } from '@singapore-editor/lexical'
import { createVscodeLexicalTheme } from '@singapore-editor/lexical/vscode'
import type { CaptureInput } from '../src/manual/examples'
import '../src/styles/manual.css'
import '../src/styles/examples.css'

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
Object.assign(window, {
  async capture(input: CaptureInput, theme: 'light' | 'dark') {
    document.documentElement.dataset.theme = theme
    const host = document.getElementById('capture')!
    host.style.width = '740px'
    await document.fonts.load('14px "JetBrains Mono"')
    await document.fonts.ready
    // A saved workbench includes rows outside the build browser's viewport.
    const tokens = input.lexicalOnly
      ? highlightLexical(input.text, {
          language: input.language,
          theme: createVscodeLexicalTheme(workbenchDefinition('paper-' + theme)),
        })
      : undefined
    const example = mountExample(host, { ...input, tokens, label: 'Build-time example' })
    try {
      await example.ready()
      const saved = example.editor.captureSnapshot({ scope: 'document' })
      if (saved.status !== 'ready') throw new TypeError(`Example capture: ${saved.reason}`)
      const paint = decodePaintSnapshot(saved.paint)
      if (!paint || paint.format !== 6) throw new TypeError('Invalid example paint')
      example.dispose()
      const html: Record<number, string> = {}
      for (const width of [240, 288, 358, 480, 600, 704, 740]) {
        host.style.width = `${width}px`
        const mounted = mountPaintSnapshot(host, paint)
        if (!mounted) throw new TypeError(`Example paint refused at ${width}`)
        await frame()
        // Captured colour spans paint before scripts and avoid hidden-root Highlight invalidation.
        for (const row of mounted.element.querySelectorAll<HTMLElement>(
          '[data-editor-document-paint-row]',
        )) {
          materializeRow(row, paint.rows)
        }
        html[width] = mounted.element.outerHTML
        mounted.dispose()
      }
      return { paint: saved.paint, html }
    } finally {
      example.dispose()
      host.replaceChildren()
    }
  },
})

function materializeRow(row: HTMLElement, rows: SavedDocumentPaint['rows']) {
  const index = Number(row.dataset.editorDocumentPaintSourceRow)
  const start = Number(row.dataset.editorDocumentPaintStart)
  const end = start + row.textContent!.length
  let offset = 0
  const fragments: HTMLElement[] = []
  for (const run of rows[index]!.runs) {
    const stop = offset + run.text.length
    if (stop > start && offset < end) {
      const span = document.createElement('span')
      span.textContent = run.text.slice(Math.max(0, start - offset), end - offset)
      span.style.color = run.style.color
      span.style.textDecoration = run.style.textDecoration
      fragments.push(span)
    }
    offset = stop
  }
  row.replaceChildren(...fragments)
}
