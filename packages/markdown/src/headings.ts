import type {
  EditorInlineReplacementContext,
  EditorRowPresentation,
  EditorViewContribution,
  EditorViewContributionContext,
  EditorViewSnapshot,
  VirtualizedTextRowDecoration,
} from '@singapore-editor/dom'
import type { TextReadSnapshot } from '@singapore-editor/core'

import { Kind } from 'tree-sitter-md'

type HeadingSpan = {
  readonly startRow: number
  readonly endRow: number
  readonly level: number
}

type Heading = {
  readonly level: number
  readonly name: string
  readonly id: string
}

export type MarkdownHeadings = {
  readonly source: TextReadSnapshot
  readonly spans: readonly HeadingSpan[]
}

export function markdownHeadings(context: EditorInlineReplacementContext): MarkdownHeadings {
  const source = context.textSnapshot
  const records = context.records?.data
  const spans: HeadingSpan[] = []
  if (!records) return { source, spans }
  for (let index = 0; index < records.length; index += 4) {
    const level = records[index + 3]!
    if (records[index + 2] !== Kind.Heading || level < 1 || level > 6) continue
    const start = records[index]!
    const end = records[index + 1]!
    if (end <= start) continue
    spans.push({ startRow: source.lineAt(start), endRow: source.lineAt(end - 1), level })
  }
  return { source, spans }
}

export function headingDecorations(
  headings: MarkdownHeadings | null,
): ReadonlyMap<number, VirtualizedTextRowDecoration> {
  const rows = new Map<number, VirtualizedTextRowDecoration>()
  for (const span of headings?.spans ?? []) {
    const decoration = {
      className: `editor-markdown-heading editor-markdown-heading-${span.level}`,
      affectsMetrics: true,
    }
    for (let row = span.startRow; row <= span.endRow; row += 1) rows.set(row, decoration)
  }
  return rows
}

function projectedHeadingNames(
  context: EditorViewContributionContext,
  headings: MarkdownHeadings,
): ReadonlyMap<number, Heading> {
  const rows = new Map<number, Heading>()
  const ids = new Map<string, number>()
  const used = new Set<string>()
  for (const { startRow, endRow, level } of headings.spans) {
    const name = headingName(context, headings.source, startRow, endRow)
    const base =
      name
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, '')
        .trim()
        .replace(/\s+/g, '-')
        .slice(0, 128) || 'heading'
    let suffix = ids.get(base) ?? 0
    let id = suffix === 0 ? base : `${base}-${suffix}`
    while (used.has(id)) id = `${base}-${++suffix}`
    ids.set(base, suffix + 1)
    used.add(id)
    rows.set(startRow, { level, name, id })
  }
  return rows
}

function headingName(
  context: EditorViewContributionContext,
  source: TextReadSnapshot,
  startRow: number,
  endRow: number,
): string {
  const lines: string[] = []
  for (let row = startRow; row <= endRow; row += 1) {
    const projected = context.getBaseInlineRowText(row)
    if (projected !== null) lines.push(projected)
    else {
      const { start, end } = source.lineRange(row)
      lines.push(source.readRange(start, end))
    }
  }
  return lines.join(' ').replace(/\s+/g, ' ').trim()
}

function sameHeadingRows(left: MarkdownHeadings | null, right: MarkdownHeadings | null): boolean {
  if (left === right) return true
  const leftSpans = left?.spans ?? []
  const rightSpans = right?.spans ?? []
  if (leftSpans.length !== rightSpans.length) return false
  return leftSpans.every(({ startRow, endRow, level }, index) => {
    const span = rightSpans[index]!
    return startRow === span.startRow && endRow === span.endRow && level === span.level
  })
}

export function headingContribution(
  context: EditorViewContributionContext,
  read: () => MarkdownHeadings | null,
  setDecorations: (headings: MarkdownHeadings | null) => void,
): EditorViewContribution {
  const mounted = new Map<number, EditorRowPresentation>()
  let decorationHeadings: MarkdownHeadings | null = null
  let names: {
    headings: MarkdownHeadings
    version: number
    rows: ReadonlyMap<number, Heading>
  } | null = null
  const refreshNames = (headings: MarkdownHeadings | null, version: number) => {
    if (!headings) names = null
    else if (names?.headings !== headings || names.version !== version) {
      names = { headings, version, rows: projectedHeadingNames(context, headings) }
    }
    return names?.rows
  }
  const clear = (index: number, presentation: EditorRowPresentation): void => {
    presentation.element.removeAttribute('id')
    presentation.element.removeAttribute('role')
    presentation.element.removeAttribute('aria-level')
    presentation.element.removeAttribute('aria-label')
    presentation.dispose()
    mounted.delete(index)
  }
  const mount = (index: number): EditorRowPresentation | null => {
    const existing = mounted.get(index)
    if (existing) return existing
    const presentation = context.getRowPresentation(index)
    if (!presentation) return null
    mounted.set(index, presentation)
    presentation.signal.addEventListener('abort', () => clear(index, presentation), { once: true })
    return presentation
  }
  const update = (snapshot: EditorViewSnapshot): void => {
    const candidate = read()
    const headings =
      candidate?.source === snapshot.textSnapshot && context.getSyntaxCaptures() !== null
        ? candidate
        : null
    const rows = refreshNames(headings, snapshot.baseInlineMapVersion)
    if (!sameHeadingRows(headings, decorationHeadings)) {
      decorationHeadings = headings
      setDecorations(headings)
    }
    const retained = new Set<number>()
    for (const row of snapshot.visibleRows) {
      if (!row.primaryText || !row.firstWrapSegment) continue
      const heading = rows?.get(row.bufferRow)
      if (!heading) continue
      const presentation = mount(row.index)
      if (!presentation) continue
      retained.add(row.index)
      const element = presentation.element
      if (element.id !== heading.id) element.id = heading.id
      if (element.getAttribute('role') !== 'heading') element.setAttribute('role', 'heading')
      if (element.getAttribute('aria-level') !== String(heading.level))
        element.setAttribute('aria-level', String(heading.level))
      if (element.getAttribute('aria-label') !== heading.name)
        element.setAttribute('aria-label', heading.name)
    }
    for (const [index, presentation] of mounted) {
      if (!retained.has(index)) clear(index, presentation)
    }
  }
  return {
    inputs: ['content', 'tokens', 'viewport', 'layout'],
    update,
    captureDocumentHeadings(source) {
      return names?.headings.source === source ? names.rows : null
    },
    dispose() {
      for (const [index, presentation] of mounted) clear(index, presentation)
    },
  }
}
