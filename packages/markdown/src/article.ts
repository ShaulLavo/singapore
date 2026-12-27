import type { MarkdownPresentation } from '@singapore-editor/tree-sitter'
import type {
  PresentationBlock,
  PresentationInline,
  PresentationListItem,
  SemanticRange,
} from 'tree-sitter-md'
import { headingSlugBase, nextHeadingId } from './headings'
import { safeDestination } from './linkDestination'
import type { MarkdownPluginOptions } from './plugin'

type Footnote = Extract<PresentationBlock, { type: 'footnoteDefinition' }>
type Table = Extract<PresentationBlock, { type: 'table' }>

function marked(element: HTMLElement, range: SemanticRange): HTMLElement {
  element.dataset.start = String(range.start)
  element.dataset.end = String(range.end)
  return element
}

export function approvedImage(
  src: string,
  doc: Document,
  resolve: MarkdownPluginOptions['resolveImage'],
) {
  try {
    const approved = resolve?.(src)
    if (!approved) return null
    const url = new URL(approved, doc.baseURI)
    if (url.protocol === 'https:' || url.protocol === 'blob:') return url.href
    if (url.protocol === 'http:' && url.origin === doc.location.origin) return url.href
  } catch {
    return null
  }
  return null
}

// Colons cannot occur in a normalized heading slug.
const noteId = (number: number) => 'note:' + number
const referenceId = (number: number, count: number) => 'ref:' + number + ':' + count

export class ArticleBuilder {
  private readonly headings = new Set<string>()
  private readonly suffixes = new Map<string, number>()
  private readonly definitions = new Map<string, Footnote>()
  private readonly counts = new Map<string, number>()
  private readonly numbers: Map<string, number>
  private nextNumber = 1

  constructor(
    private readonly doc: Document,
    private readonly prefix: string,
    retained: ReadonlyMap<string, number>,
  ) {
    this.numbers = new Map(retained)
    for (const number of retained.values()) this.nextNumber = Math.max(number + 1, this.nextNumber)
  }

  build({ root, frontmatter }: MarkdownPresentation) {
    const body = this.doc.createElement('div')
    if (frontmatter) {
      const meta = this.doc.createElement('pre')
      meta.setAttribute('aria-label', 'Front matter')
      meta.textContent = frontmatter
      body.append(marked(meta, { start: 0, end: frontmatter.length }))
    }
    this.blocks(body, root.children)
    this.notes(body)
    return body
  }

  private blocks(parent: HTMLElement, blocks: readonly PresentationBlock[]) {
    for (const block of blocks) {
      if (block.type === 'definition') continue
      if (block.type === 'footnoteDefinition') {
        this.definitions.set(block.identifier, block)
        continue
      }
      parent.append(marked(this.block(block), block.range))
    }
  }

  private block(
    block: Exclude<PresentationBlock, { type: 'definition' | 'footnoteDefinition' }>,
  ): HTMLElement {
    const doc = this.doc
    switch (block.type) {
      case 'heading':
        return this.heading(block.depth, block.children)
      case 'paragraph':
        return this.inlines(doc.createElement('p'), block.children)
      case 'thematicBreak':
        return doc.createElement('hr')
      case 'quote': {
        const quote = doc.createElement('blockquote')
        this.blocks(quote, block.children)
        return quote
      }
      case 'list': {
        const list = doc.createElement(block.ordered ? 'ol' : 'ul')
        if (block.start !== null) list.setAttribute('start', String(block.start))
        if (!block.spread) list.className = 'tight'
        for (const item of block.items) list.append(this.item(item))
        return list
      }
      case 'table':
        return this.table(block)
      case 'code': {
        const pre = doc.createElement('pre')
        const code = doc.createElement('code')
        if (block.language) code.dataset.language = block.language
        code.textContent = block.value
        pre.append(code)
        return pre
      }
      case 'html':
      case 'math':
      case 'pendingMath': {
        const pre = doc.createElement('pre')
        pre.textContent = block.value
        return pre
      }
    }
  }

  private item(item: PresentationListItem) {
    const li = this.doc.createElement('li')
    if (item.checked !== null) {
      const box = this.doc.createElement('input')
      box.type = 'checkbox'
      box.disabled = true
      box.defaultChecked = item.checked
      box.setAttribute('aria-label', 'Task')
      li.className = 'task'
      li.append(box)
    }
    this.blocks(li, item.children)
    return marked(li, item.range)
  }

  private table(table: Table) {
    const wrapper = this.doc.createElement('div')
    wrapper.className = 'table-scroll'
    const grid = this.doc.createElement('table')
    const head = grid.createTHead()
    const body = grid.createTBody()
    table.rows.forEach((row, index) => {
      const tr = (index === 0 ? head : body).insertRow()
      marked(tr, row.range)
      row.cells.forEach((cell, column) => {
        const td = this.doc.createElement(index === 0 ? 'th' : 'td')
        td.style.textAlign = table.align[column] ?? 'left'
        if (cell.range) marked(td, cell.range)
        tr.append(this.inlines(td, cell.children))
      })
    })
    wrapper.append(grid)
    return wrapper
  }

  private heading(depth: number, children: readonly PresentationInline[]) {
    const heading = this.inlines(this.doc.createElement('h' + depth), children)
    const slug = nextHeadingId(
      headingSlugBase(heading.textContent ?? ''),
      this.suffixes,
      this.headings,
    )
    heading.id = this.prefix + slug
    return heading
  }

  private inlines(parent: HTMLElement, children: readonly PresentationInline[]) {
    for (const node of children) parent.append(this.inline(node))
    return parent
  }

  private inline(node: PresentationInline): string | HTMLElement {
    const doc = this.doc
    switch (node.type) {
      case 'break':
        return node.hard ? doc.createElement('br') : ' '
      case 'footnoteReference':
        return this.reference(node.identifier)
      case 'pendingImage':
        return node.alt
      case 'image': {
        const image = doc.createElement('img')
        image.alt = node.alt
        image.referrerPolicy = 'no-referrer'
        image.dataset.source = node.url
        return image
      }
      case 'code': {
        const code = doc.createElement('code')
        code.textContent = node.value
        return code
      }
      case 'link': {
        const href = safeDestination(node.url)
        if (href === null) return this.inlines(doc.createElement('span'), node.children)
        const link = doc.createElement('a')
        link.setAttribute('href', href)
        if (node.title) link.title = node.title
        return this.inlines(link, node.children)
      }
      case 'pendingLink':
        return this.inlines(doc.createElement('span'), node.children)
      case 'strong':
        return this.inlines(doc.createElement('strong'), node.children)
      case 'emphasis':
        return this.inlines(doc.createElement('em'), node.children)
      case 'delete':
        return this.inlines(doc.createElement('del'), node.children)
      case 'text':
      case 'html':
      case 'math':
      case 'pendingMath':
        return node.value
    }
  }

  private reference(id: string) {
    const number = this.numbers.get(id) ?? this.nextNumber++
    this.numbers.set(id, number)
    const count = (this.counts.get(id) ?? 0) + 1
    this.counts.set(id, count)
    const sup = this.doc.createElement('sup')
    sup.dataset.note = id
    sup.dataset.number = String(number)
    const a = this.doc.createElement('a')
    a.id = this.prefix + referenceId(number, count)
    a.setAttribute('href', '#' + noteId(number))
    a.textContent = String(number)
    sup.append(a)
    return sup
  }

  private notes(body: HTMLElement) {
    if (!this.definitions.size) return
    const list = this.doc.createElement('ol')
    list.setAttribute('aria-label', 'Footnotes')
    const entries = Array.from(this.definitions)
    const order = (id: string) => this.numbers.get(id) ?? Infinity
    entries.sort(([a], [b]) => order(a) - order(b))
    for (const [id, note] of entries) {
      const number = this.numbers.get(id) ?? this.nextNumber++
      const li = this.doc.createElement('li')
      li.id = this.prefix + noteId(number)
      li.value = number
      this.blocks(li, note.children)
      this.backlinks(li, number, this.counts.get(id) ?? 0)
      list.append(marked(li, note.range))
    }
    body.append(list)
  }

  private backlinks(li: HTMLElement, number: number, count: number) {
    for (let i = 1; i <= count; i++) {
      const a = this.doc.createElement('a')
      a.setAttribute('href', '#' + referenceId(number, i))
      a.textContent = '↩'
      a.setAttribute('aria-label', 'Back to reference ' + number + '.' + i)
      li.append(a)
    }
  }
}
