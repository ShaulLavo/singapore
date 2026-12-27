import type {
  EditorInitialPaintEvent,
  EditorPlugin,
  EditorViewportHighlighter,
} from '@singapore-editor/dom'
import { createLexicalPlugin, type LexicalTheme } from '@singapore-editor/lexical'

export type Passes = 'both' | 'lexical' | 'tree-sitter'

function duration(ms: number) {
  if (ms < 0.1) return '<0.1 ms'
  return ms.toFixed(ms < 100 ? 1 : 0) + ' ms'
}

export function paintTimes(root: HTMLElement) {
  const output = root.querySelector<HTMLElement>('[data-wb-times]')!
  const first = output.querySelector<HTMLElement>('[data-wb-first]')!
  const scan = output.querySelector<HTMLElement>('[data-wb-scan]')!
  const parsed = output.querySelector<HTMLElement>('[data-wb-parsed]')!
  let started = 0
  let activeDocument = ''
  let measuring = false
  let scanMs: number | undefined

  // Time the actual viewport call, including token packing. Never re-scan the sample for the meter.
  function timed(provider: EditorViewportHighlighter): EditorViewportHighlighter {
    return {
      mode: provider.mode,
      maxInputLength: provider.maxInputLength,
      highlight(request) {
        if (!measuring) return provider.highlight(request)
        const begin = performance.now()
        const result = provider.highlight(request)
        const elapsed = performance.now() - begin
        if (result) scanMs = (scanMs ?? 0) + elapsed
        return result
      },
    }
  }

  function plugins(passes: Passes, theme: LexicalTheme): EditorPlugin[] {
    if (passes === 'tree-sitter') return []
    const plugin = createLexicalPlugin({
      mode: passes === 'both' ? 'preview' : 'standalone',
      theme,
    })
    return [
      {
        ...plugin,
        activate: (context) =>
          plugin.activate({
            ...context,
            registerViewportHighlighter: (provider) =>
              context.registerViewportHighlighter(timed(provider)),
          }),
      },
    ]
  }

  function start(documentId: string, passes: Passes) {
    activeDocument = documentId
    output.dataset.passes = passes
    output.dataset.phase = 'opening'
    first.textContent = '…'
    scan.textContent = '…'
    parsed.textContent = '…'
    scanMs = undefined
    measuring = true
    started = performance.now()
  }

  function record(event: EditorInitialPaintEvent) {
    if (event.documentId !== activeDocument) return
    const elapsed = performance.now() - started
    if (event.phase === 'text') {
      measuring = false
      first.textContent = duration(elapsed)
      scan.textContent = scanMs === undefined ? '—' : duration(scanMs)
      if (scanMs !== undefined) output.dataset.phase = 'lexical'
      return
    }
    if (output.dataset.passes === 'lexical') return
    const painted = event.status === 'painted'
    parsed.textContent = painted ? duration(elapsed) : event.status
    output.dataset.phase = painted ? 'tree-sitter' : event.status
  }

  return { start, record, plugins }
}
