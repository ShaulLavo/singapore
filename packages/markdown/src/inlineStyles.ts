import type { TextReadSnapshot } from '@singapore-editor/core'
import type { InlineReplacementSpec } from '@singapore-editor/dom'
import { Kind } from 'tree-sitter-md'
import type { MarkdownSpan } from './linkDestination'
import { radixOrderByOffset } from './radixOrder'

export const MARKDOWN_INLINE_PRIORITY = -10
export const MARKDOWN_LINK_PRIORITY = -5
export const MarkerReveal = { touch: 'touch', never: 'never' } as const

const styleKinds: readonly number[] = [
  Kind.Strong,
  Kind.Emphasis,
  Kind.Strikethrough,
  Kind.CodeSpan,
]
const codeStyle = styleKinds.indexOf(Kind.CodeSpan)
const styleClasses = [
  'editor-markdown-strong',
  'editor-markdown-emphasis',
  'editor-markdown-strikethrough',
  'editor-markdown-code',
] as const
const classesByMask = Array.from({ length: 1 << styleKinds.length }, (_, mask) =>
  styleClasses.filter((_, index) => mask & (1 << index)).join(' '),
)

export type MarkdownStyleSpan = MarkdownSpan & { readonly style: number }

export function inlineStyleIndex(kind: number): number {
  return styleKinds.indexOf(kind)
}

type StyleEvent = { readonly offset: number; readonly style: number; readonly delta: number }

export function appendMarkdownStyleRuns(
  specs: InlineReplacementSpec[],
  spans: readonly MarkdownStyleSpan[],
  text: TextReadSnapshot,
  tables: readonly MarkdownSpan[],
): void {
  if (spans.length === 0) return
  const events: StyleEvent[] = []
  for (const span of spans) addEvents(events, span.start, span.end, span.style)
  for (const marker of specs) addEvents(events, marker.startIndex, marker.endIndex, -1)
  const ordered = radixOrderByOffset(events, (event) => event.offset)
  const sortedTables = radixOrderByOffset(tables, (table) => table.start)
  const counts = new Int32Array(styleKinds.length)
  let blocked = 0
  let mask = 0
  let tableIndex = 0
  let start = ordered[0]!.offset
  for (let index = 0; index < ordered.length;) {
    const end = ordered[index]!.offset
    if (end > start && mask !== 0 && blocked === 0) {
      tableIndex = seekTable(sortedTables, tableIndex, start)
      const table = sortedTables[tableIndex]
      const className =
        table && table.start <= start && table.end >= end && mask & (1 << codeStyle)
          ? classesByMask[mask] + ' editor-markdown-code-table'
          : classesByMask[mask]!
      appendStyledLines(specs, text, start, end, className)
    }
    start = end
    while (ordered[index]?.offset === end) {
      const { style, delta } = ordered[index++]!
      if (style < 0) {
        blocked += delta
        continue
      }
      const count = counts[style]! + delta
      counts[style] = count
      const bit = 1 << style
      mask = count === 0 ? mask & ~bit : mask | bit
    }
  }
}

function addEvents(events: StyleEvent[], start: number, end: number, style: number): void {
  if (end <= start) return
  events.push({ offset: start, style, delta: 1 }, { offset: end, style, delta: -1 })
}

function seekTable(tables: readonly MarkdownSpan[], index: number, offset: number): number {
  while (tables[index] && tables[index]!.end <= offset) index += 1
  return index
}

function appendStyledLines(
  specs: InlineReplacementSpec[],
  source: TextReadSnapshot,
  start: number,
  end: number,
  className: string,
): void {
  const last = source.lineAt(end - 1)
  for (let row = source.lineAt(start); row <= last; row += 1) {
    const line = source.lineRange(row)
    const from = Math.max(start, line.start)
    const to = Math.min(end, line.end)
    if (to <= from) continue
    specs.push({
      id: `md-style:${from}:${to}`,
      startIndex: from,
      endIndex: to,
      text: '',
      className,
      wrap: 'text',
      passthrough: true,
      priority: MARKDOWN_INLINE_PRIORITY,
      reveal: MarkerReveal.never,
    })
  }
}

/** Computes styles of containing constructs for labels in order of source position. */
export function linkOuterStyleClasses<T extends { readonly label: MarkdownSpan }>(
  orderedLinks: readonly T[],
  spans: readonly MarkdownStyleSpan[],
): ReadonlyMap<T, string> {
  if (spans.length === 0 || orderedLinks.length === 0) return new Map()
  const ordered = radixOrderByOffset(spans, (span) => span.start)
  const farthest = new Uint32Array(codeStyle)
  const classes = new Map<T, string>()
  let cursor = 0
  for (const link of orderedLinks) {
    while (ordered[cursor] && ordered[cursor]!.start <= link.label.start) {
      const span = ordered[cursor++]!
      if (span.style < farthest.length)
        farthest[span.style] = Math.max(farthest[span.style]!, span.end)
    }
    let mask = 0
    for (let style = 0; style < farthest.length; style += 1) {
      if (farthest[style]! >= link.label.end) mask |= 1 << style
    }
    if (mask) classes.set(link, classesByMask[mask]!)
  }
  return classes
}
