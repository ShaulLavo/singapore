import type { DocumentSessionChange, DocumentTextSnapshot, TextEdit } from '@singapore-editor/core'
import type { FixedRowVirtualizerSnapshot } from '../../src/virtualization/viewport/fixedRowVirtualizer'
import type { EditorRow, EditorRowMap } from './types'

export type Boundary = { readonly node: Node; readonly offset: number }

// Empty lines have a BR at the text origin, after any line-number gutter.
export function caretRect(range: Range | null): DOMRect | undefined {
  if (!range) return undefined
  const rect = range.getClientRects()[0]
  if (rect || range.startContainer.nodeType !== 1) return rect
  return (range.startContainer as Element).firstElementChild?.getBoundingClientRect()
}

/** Locate the first mounted line that can contain text in a half-open range. */
export function firstTextRow(rows: readonly EditorRow[], start: number): number {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (rows[middle]!.end <= start) low = middle + 1
    else high = middle
  }
  return low
}

function writeText(element: HTMLElement, text: string): void {
  if (!text) {
    element.replaceChildren(element.ownerDocument.createElement('br'))
    return
  }
  const first = element.firstChild
  if (first?.nodeType === 3 && !first.nextSibling) {
    if (first.nodeValue !== text) first.nodeValue = text
    return
  }
  element.textContent = text
}

function renderLine(
  snapshot: DocumentTextSnapshot,
  row: number,
  element: HTMLDivElement,
): EditorRow {
  const { start, end } = snapshot.lineRange(row)
  if (element.className !== 'sg-base-line') element.className = 'sg-base-line'
  const label = String(row + 1)
  if (element.dataset.line !== label) element.dataset.line = label
  writeText(element, snapshot.readRange(start, end))
  return { row, start, end, element }
}

function simpleEdit(
  change: DocumentSessionChange | null,
  before: DocumentTextSnapshot | null,
  after: DocumentTextSnapshot,
) {
  if (change?.edits.length !== 1 || change.textSnapshot !== after || !before) return null
  const edit = change.edits[0]!
  if (before.lineCount !== after.lineCount || edit.text.includes('\n')) return null
  if (before.length + edit.text.length - (edit.to - edit.from) !== after.length) return null
  return edit
}

function shiftLine(line: EditorRow, delta: number): EditorRow {
  return { ...line, start: line.start + delta, end: line.end + delta }
}

/** The browser owns the caret and text layout within a contiguous window of rows. */
export class Rows {
  readonly content: HTMLDivElement
  private readonly page: HTMLDivElement
  private mounted = new Map<number, EditorRow>()
  private visibleRows?: readonly EditorRow[]
  private snapshot: DocumentTextSnapshot | null = null
  private firstIndex = -1

  constructor(parent: HTMLElement) {
    const document = parent.ownerDocument
    this.page = document.createElement('div')
    this.page.className = 'sg-base-page'
    this.content = document.createElement('div')
    this.content.className = 'sg-base-input'
    this.page.append(this.content)
    parent.append(this.page)
  }

  get renderedSnapshot() {
    return this.snapshot?.snapshot
  }

  get visible(): readonly EditorRow[] {
    return (this.visibleRows ??= Array.from(this.mounted.values()))
  }

  invalidate(): void {
    this.snapshot = null
    this.visibleRows = undefined
    this.mounted.clear()
    this.content.replaceChildren()
  }

  render(
    snapshot: DocumentTextSnapshot,
    viewport: FixedRowVirtualizerSnapshot,
    map: EditorRowMap | undefined,
    change: DocumentSessionChange | null,
  ): void {
    const { virtualItems, nativeScrollHeight, nativeScrollTop, scrollTop } = viewport
    const start = virtualItems[0]?.start ?? 0
    const top = start - scrollTop + nativeScrollTop
    const height = nativeScrollHeight + 'px'
    if (this.page.style.height !== height) this.page.style.height = height
    const transform = 'translateY(' + top + 'px)'
    if (this.content.style.transform !== transform) this.content.style.transform = transform
    const first = virtualItems[0]?.index ?? -1
    const edit = simpleEdit(change, this.snapshot, snapshot)
    if (virtualItems.length === this.mounted.size && this.sameWindow(viewport, map)) {
      if (this.snapshot === snapshot) return
      if (edit) return this.patch(snapshot, edit)
    }
    this.firstIndex = map ? -1 : first
    const indices = virtualItems.map(({ index }) => map?.bufferRow(index) ?? index)
    const wanted = new Set(indices)
    const pool: HTMLDivElement[] = []
    for (const [row, line] of this.mounted) {
      if (wanted.has(row)) continue
      line.element.remove()
      pool.push(line.element)
    }
    const next = new Map<number, EditorRow>()
    let cursor = this.content.firstChild
    for (const row of indices) {
      const line = this.line(snapshot, row, pool)
      next.set(row, line)
      if (line.element !== cursor) this.content.insertBefore(line.element, cursor)
      cursor = line.element.nextSibling
    }
    this.snapshot = snapshot
    this.mounted = next
    this.visibleRows = undefined
  }

  private sameWindow(
    viewport: FixedRowVirtualizerSnapshot,
    map: EditorRowMap | undefined,
  ): boolean {
    if (!map) return this.firstIndex === (viewport.virtualItems[0]?.index ?? -1)
    const previous = this.mounted.keys()
    return viewport.virtualItems.every(
      ({ index }) => previous.next().value === map.bufferRow(index),
    )
  }

  private patch(snapshot: DocumentTextSnapshot, edit: TextEdit): void {
    this.visibleRows = undefined
    const delta = edit.text.length - (edit.to - edit.from)
    for (const [row, line] of this.mounted) {
      if (line.end < edit.from) continue
      if (line.start <= edit.to) this.mounted.set(row, renderLine(snapshot, row, line.element))
      else if (delta) this.mounted.set(row, shiftLine(line, delta))
    }
    this.snapshot = snapshot
  }

  private line(snapshot: DocumentTextSnapshot, row: number, pool: HTMLDivElement[]): EditorRow {
    const old = this.mounted.get(row)
    if (old && snapshot === this.snapshot) return old
    const element = old?.element ?? pool.pop() ?? this.content.ownerDocument.createElement('div')
    return renderLine(snapshot, row, element)
  }

  offset(node: Node | null, offset: number): number | null {
    if (!node) return null
    if (node.nodeName === 'BR') return this.offset(node.parentElement, 0)
    if (node === this.content) {
      const child = this.content.childNodes[offset]
      if (child) return this.offset(child, 0)
      return this.visible.at(-1)?.end ?? null
    }
    const element = node.nodeType === 3 ? node.parentElement : node
    if (!element || element.parentNode !== this.content) return null
    const line = this.mounted.get(Number((element as HTMLElement).dataset.line) - 1)
    if (!line || line.element !== element) return null
    if (node === element) return offset === 0 ? line.start : line.end
    return Math.min(line.end, line.start + offset)
  }

  boundary(offset: number): Boundary | null {
    if (!this.snapshot) return null
    const line = this.mounted.get(this.snapshot.lineAt(offset))
    if (!line) return null
    if (line.start === line.end) return { node: line.element, offset: 0 }
    return { node: line.element.firstChild!, offset: offset - line.start }
  }

  range(from: number, to: number): Range | null {
    const start = this.boundary(from)
    const end = this.boundary(to)
    if (!start || !end) return null
    const range = this.content.ownerDocument.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  }
}
