import type { EditorTrackedRanges, EditorViewContributionContext } from '@singapore-editor/dom'
import type { MarkdownPresentation } from '@singapore-editor/tree-sitter'
import { CodeHighlights } from './codeHighlights'
import { ArticleBuilder, approvedImage } from './article'
import type { MarkdownPluginOptions } from './plugin'

function firstAfter<T>(
  items: ArrayLike<T>,
  position: number,
  end: (item: T) => number,
): T | undefined {
  let low = 0,
    high = items.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (end(items[middle]!) <= position) low = middle + 1
    else high = middle
  }
  return items[low]
}

function selectedRange(element: HTMLElement): Range | null {
  const selection = element.ownerDocument.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  return range.intersectsNode(element) ? range : null
}

function retainedNotes(body: HTMLElement) {
  const notes = new Map<string, number>()
  for (const sup of body.querySelectorAll<HTMLElement>('sup[data-note]')) {
    notes.set(sup.dataset.note!, Number(sup.dataset.number))
  }
  return notes
}

// Approved images acquire a src only once mounted. It isn't part of the Markdown.
function sameInline(current: Node, next: Node): boolean {
  if (current.isEqualNode(next)) return true
  if (!(current instanceof HTMLElement && next instanceof HTMLElement)) return false
  if (current.tagName !== next.tagName) return false
  if (current instanceof HTMLImageElement && next instanceof HTMLImageElement) {
    return current.alt === next.alt && current.dataset.source === next.dataset.source
  }
  if (!current.querySelector('img') || current.attributes.length !== next.attributes.length)
    return false
  for (const attribute of Array.from(current.attributes)) {
    if (next.getAttribute(attribute.name) !== attribute.value) return false
  }
  return sameChildren(current, next)
}

function sameChildren(current: HTMLElement, next: HTMLElement) {
  if (current.childNodes.length !== next.childNodes.length) return false
  for (let i = 0; i < current.childNodes.length; i++) {
    if (!sameInline(current.childNodes[i]!, next.childNodes[i]!)) return false
  }
  return true
}

function syncAttributes(current: HTMLElement, next: HTMLElement) {
  for (const attr of current.getAttributeNames()) {
    if (!next.hasAttribute(attr) && attr !== 'data-revision') current.removeAttribute(attr)
  }
  for (const attr of Array.from(next.attributes)) {
    if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value)
  }
}

export class ArticleUpdate {
  private readonly tracks = new WeakMap<HTMLElement, EditorTrackedRanges>()
  private readonly highlights = new CodeHighlights()
  private readonly images = new WeakSet<HTMLImageElement>()
  private readonly deferred = new Set<HTMLElement>()
  private renumber = false
  private byEnd?: HTMLElement[]
  private model?: MarkdownPresentation
  private revision = 0
  private options: MarkdownPluginOptions = {}
  private selection: Range | null = null

  constructor(
    private readonly article: HTMLElement,
    private readonly view: EditorViewContributionContext,
  ) {
    article.ownerDocument.addEventListener('selectionchange', this.resume)
    article.addEventListener('click', this.navigate)
  }

  private readonly navigate = (event: MouseEvent) => {
    const link = (event.target as Element).closest('a')
    const href = link?.getAttribute('href')
    if (!href) return
    if (href.startsWith('#')) {
      event.preventDefault()
      let fragment: string
      try {
        fragment = decodeURIComponent(href.slice(1))
      } catch {
        return
      }
      const target = this.article.ownerDocument.getElementById(
        this.view.highlightPrefix + '-' + fragment,
      )
      if (target && this.article.contains(target)) target.scrollIntoView({ block: 'start' })
      return
    }
    if (!this.options.openLink) return
    event.preventDefault()
    this.options.openLink(href)
  }

  private readonly resume = () => {
    if (!this.deferred.size && !this.renumber) return
    const selection = selectedRange(this.article)
    if (!selection) return this.patch()
    for (const node of this.deferred) {
      if (!selection.intersectsNode(node)) return this.patch()
    }
  }

  render(model: MarkdownPresentation, revision: number, options: MarkdownPluginOptions) {
    const changed =
      options.highlightCode !== this.options.highlightCode ||
      options.previewCode !== this.options.previewCode ||
      options.resolveImage !== this.options.resolveImage
    if (options.resolveImage !== this.options.resolveImage) {
      for (const image of this.article.querySelectorAll('img')) this.images.delete(image)
    }
    this.options = options
    if (model === this.model) {
      if (changed) this.resources(false)
      return
    }
    this.model = model
    this.revision = revision
    this.patch()
  }

  flush() {
    if (this.deferred.size || this.renumber) this.patch(true)
  }

  private patch(force = false) {
    if (!this.model) return
    this.selection = force ? null : selectedRange(this.article)
    this.deferred.clear()
    this.byEnd = undefined
    this.renumber = false
    const numbers = this.selection ? retainedNotes(this.article) : new Map<string, number>()
    const builder = new ArticleBuilder(
      this.article.ownerDocument,
      this.view.highlightPrefix + '-',
      numbers,
    )
    const body = builder.build(this.model)
    const port = this.article.parentElement!
    const anchor = this.visibleBlock(port)
    const top = anchor?.getBoundingClientRect().top
    this.children(this.article, body)
    this.renumber = numbers.size > 0
    this.selection = null
    this.resources(force)
    if (anchor?.isConnected && top !== undefined)
      port.scrollTop += anchor.getBoundingClientRect().top - top
  }

  /** Source order differs from display order for nested blocks and footnotes. */
  blockAt(offset: number) {
    if (!this.byEnd) {
      this.byEnd = Array.from(this.article.querySelectorAll<HTMLElement>('[data-end]'))
      this.byEnd.sort(
        (a, b) =>
          Number(a.dataset.end) - Number(b.dataset.end) ||
          Number(b.dataset.start) - Number(a.dataset.start),
      )
    }
    return (
      firstAfter(this.byEnd, offset, (element) => Number(element.dataset.end)) ?? this.byEnd.at(-1)
    )
  }

  private visibleBlock(port: HTMLElement) {
    if (!port.scrollTop) return null
    return firstAfter(
      this.article.children,
      port.getBoundingClientRect().top,
      (element) => element.getBoundingClientRect().bottom,
    )
  }

  private children(parent: HTMLElement, body: HTMLElement) {
    let current = parent.firstElementChild as HTMLElement | null
    for (const next of Array.from(body.children) as HTMLElement[]) {
      current = this.advance(current, next)
      if (!current || this.before(current, next)) {
        parent.insertBefore(next, current)
        this.trackTree(next)
        continue
      }
      const sibling = current.nextElementSibling as HTMLElement | null
      this.merge(current, next)
      current = sibling
    }
    while (current) current = this.remove(current)
  }

  private remove(current: HTMLElement) {
    const sibling = current.nextElementSibling as HTMLElement | null
    if (this.selection?.intersectsNode(current)) this.deferred.add(current)
    else current.remove()
    return sibling
  }

  private advance(current: HTMLElement | null, next: HTMLElement) {
    const start = Number(next.dataset.start)
    while (current && Number.isFinite(start)) {
      const track = this.tracks.get(current)
      if (!track) break
      const range = track.resolve()[0]
      if (range && range.end > start) break
      current = this.remove(current)
    }
    return current
  }

  private before(current: HTMLElement, next: HTMLElement) {
    const range = this.tracks.get(current)?.resolve()[0]
    return range && range.start >= Number(next.dataset.end)
  }

  private merge(current: HTMLElement, next: HTMLElement) {
    const container = current.matches('blockquote,ul,ol,li,.table-scroll,table,thead,tbody,tr')
    if (container && current.tagName === next.tagName) {
      syncAttributes(current, next)
      this.track(current)
      this.children(current, next)
      return
    }
    if (this.selection?.intersectsNode(current)) {
      const range = this.tracks.get(current)?.resolve()[0]
      if (range) {
        current.dataset.start = String(range.start)
        current.dataset.end = String(range.end)
      }
      this.deferred.add(current)
      return
    }
    if (current.tagName === next.tagName && this.sameContent(current, next)) {
      syncAttributes(current, next)
      this.track(current)
      return
    }
    current.replaceWith(next)
    this.trackTree(next)
  }

  private sameContent(current: HTMLElement, next: HTMLElement) {
    if (current.matches('pre') && current.firstElementChild?.matches('code')) {
      return (
        current.textContent === next.textContent &&
        current.firstElementChild.getAttribute('data-language') ===
          next.firstElementChild?.getAttribute('data-language')
      )
    }
    return sameChildren(current, next)
  }

  private trackTree(element: HTMLElement) {
    this.track(element)
    for (const child of element.querySelectorAll<HTMLElement>('[data-start]')) this.track(child)
  }

  private track(element: HTMLElement) {
    if (!element.hasAttribute('data-start')) return
    element.dataset.revision = String(this.revision)
    const start = Number(element.dataset.start)
    const end = Number(element.dataset.end)
    const track = this.tracks.get(element)
    const existing = track?.resolve()[0]
    if (existing?.start === start && existing.end === end) return
    track?.dispose()
    this.tracks.set(
      element,
      this.view.trackRanges([{ start, end }], { startBias: 'right', endBias: 'left' }),
    )
  }

  private resources(force: boolean) {
    this.highlights.update(this.article, this.options, (code) => {
      if (force || !selectedRange(code)) return false
      this.deferred.add(code)
      return true
    })
    for (const img of this.article.querySelectorAll<HTMLImageElement>('img[data-source]'))
      this.image(img)
  }

  private image(img: HTMLImageElement) {
    if (this.images.has(img)) return
    const url = approvedImage(img.dataset.source!, img.ownerDocument, this.options.resolveImage)
    this.images.add(img)
    if (!url) {
      img.removeAttribute('src')
      return
    }
    img.onerror = () => img.removeAttribute('src')
    img.src = url
  }

  // Leave mounted nodes intact, but never patch old offsets into a newer buffer.
  invalidate() {
    this.model = undefined
    this.deferred.clear()
    this.byEnd = undefined
    this.renumber = false
  }

  reset() {
    this.invalidate()
    this.highlights.reset()
    this.article.replaceChildren()
  }

  dispose() {
    this.reset()
    this.article.ownerDocument.removeEventListener('selectionchange', this.resume)
    this.article.removeEventListener('click', this.navigate)
  }
}
