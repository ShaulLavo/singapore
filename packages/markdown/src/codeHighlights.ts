import type { EditorToken } from '@singapore-editor/core'
import type { MarkdownPluginOptions } from './plugin'

type Highlight = NonNullable<MarkdownPluginOptions['highlightCode']>
type Preview = MarkdownPluginOptions['previewCode']
const MAX_CONCURRENT = 2
const MAX_UNITS = 16_384

// Start the request immediately. Turn a synchronous provider failure into
// a rejected promise so the preview can still paint.
async function requestColors(
  highlight: Highlight,
  value: string,
  language: string,
  signal: AbortSignal,
) {
  return highlight(value, language, signal)
}

function styledCode(code: HTMLElement, value: string, tokens: readonly Readonly<EditorToken>[]) {
  const fragment = code.ownerDocument.createDocumentFragment()
  let cursor = 0
  for (const { start, end, style } of tokens) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < cursor ||
      end <= start ||
      end > value.length
    ) {
      code.textContent = value
      return
    }
    const span = code.ownerDocument.createElement('span')
    span.textContent = value.slice(start, end)
    span.style.color = style.color ?? ''
    span.style.fontStyle = style.fontStyle ?? ''
    span.style.fontWeight = String(style.fontWeight ?? '')
    fragment.append(value.slice(cursor, start), span)
    cursor = end
  }
  fragment.append(value.slice(cursor))
  code.replaceChildren(fragment)
}

export class CodeHighlights {
  private readonly active = new Map<HTMLElement, AbortController>()
  private readonly pending = new Set<HTMLElement>()
  private finished = new WeakSet<HTMLElement>()
  private provisional = new WeakMap<HTMLElement, Preview>()
  private highlight?: Highlight
  private preview?: Preview

  update(
    article: HTMLElement,
    { highlightCode: highlight, previewCode }: MarkdownPluginOptions,
    defer: (code: HTMLElement) => boolean,
  ) {
    if (highlight !== this.highlight) this.reset()
    this.highlight = highlight
    this.preview = previewCode
    this.pending.clear()
    for (const [code, job] of this.active) {
      if (article.contains(code)) continue
      job.abort()
      this.active.delete(code)
    }
    for (const code of article.querySelectorAll<HTMLElement>('pre > code[data-language]')) {
      if (this.finished.has(code) || this.active.has(code)) {
        this.refreshPreview(code, defer)
        continue
      }
      if (defer(code)) continue
      const value = code.textContent ?? ''
      if (highlight && value.length <= MAX_UNITS) this.pending.add(code)
      else if (code.childElementCount) code.textContent = value
    }
    this.drain(defer)
  }

  private drain(defer: (code: HTMLElement) => boolean) {
    const highlight = this.highlight
    if (!highlight) return
    for (const code of this.pending) {
      if (this.active.size >= MAX_CONCURRENT) break
      this.pending.delete(code)
      const job = new AbortController()
      this.active.set(code, job)
      void this.run(code, highlight, job.signal, defer)
    }
  }

  private refreshPreview(code: HTMLElement, defer: (code: HTMLElement) => boolean) {
    if (!this.provisional.has(code) || this.provisional.get(code) === this.preview) return
    if (!defer(code)) this.paintPreview(code, code.textContent ?? '', code.dataset.language!)
  }

  private paintPreview(code: HTMLElement, value: string, language: string) {
    this.provisional.set(code, this.preview)
    try {
      const tokens = this.preview?.(value, language)
      if (tokens?.length) return styledCode(code, value, tokens)
    } catch {
      // A preview failure must still allow the highlighter to answer.
    }
    if (code.childElementCount) code.textContent = value
  }

  private async run(
    code: HTMLElement,
    highlight: Highlight,
    signal: AbortSignal,
    defer: (code: HTMLElement) => boolean,
  ) {
    await Promise.resolve()
    if (signal.aborted) return
    const value = code.textContent ?? ''
    const language = code.dataset.language!
    const result = requestColors(highlight, value, language, signal)
    if (!signal.aborted && !defer(code)) this.paintPreview(code, value, language)
    try {
      const tokens = await result
      if (signal.aborted || defer(code)) return
      styledCode(code, value, tokens)
      this.provisional.delete(code)
      this.finished.add(code)
    } catch {
      if (signal.aborted || defer(code)) return
      if (!this.provisional.has(code)) this.paintPreview(code, value, language)
      this.finished.add(code)
    } finally {
      if (!signal.aborted) {
        this.active.delete(code)
        this.drain(defer)
      }
    }
  }

  reset() {
    for (const job of this.active.values()) job.abort()
    this.active.clear()
    this.pending.clear()
    this.finished = new WeakSet()
    this.provisional = new WeakMap()
  }
}
