import type {
  EditorInlineReplacementContext,
  EditorRowPresentation,
  EditorViewContribution,
  EditorViewContributionContext,
  EditorViewSnapshot,
  VirtualizedTextRowDecoration,
} from '@singapore-editor/dom'
import type { TextOffsetRange, TextReadSnapshot } from '@singapore-editor/core'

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
  readonly complete: boolean
}

const DEFAULT_MARKDOWN_LANGUAGES: ReadonlySet<string> = new Set(['markdown'])

export function hasCompleteMarkdownRecordsRange(
  source: TextReadSnapshot,
  range: TextOffsetRange | undefined,
): boolean {
  if (!range) return false
  return range.start <= 0 && range.end >= source.length
}

const HEADING_DECORATIONS: readonly VirtualizedTextRowDecoration[] = Array.from(
  { length: 6 },
  (_, index) => ({
    className: `editor-markdown-heading editor-markdown-heading-${index + 1}`,
    affectsMetrics: true,
    snapshotStyle: 'typography',
  }),
)

export function markdownHeadings(context: EditorInlineReplacementContext): MarkdownHeadings {
  const source = context.textSnapshot
  const records = context.records?.data
  const spans: HeadingSpan[] = []
  if (!records) return { source, spans, complete: false }
  const complete = hasCompleteMarkdownRecordsRange(source, context.recordsRange)
  for (let index = 0; index < records.length; index += 4) {
    const level = records[index + 3]!
    if (records[index + 2] !== Kind.Heading || level < 1 || level > 6) continue
    const start = records[index]!
    const end = records[index + 1]!
    if (end <= start) continue
    const startRow = source.lineAt(start)
    const endRow = end - 1 === start ? startRow : source.lineAt(end - 1)
    spans.push({ startRow, endRow, level })
  }
  return { source, spans, complete }
}

export function headingDecorations(
  headings: MarkdownHeadings | null,
): ReadonlyMap<number, VirtualizedTextRowDecoration> {
  const rows = new Map<number, VirtualizedTextRowDecoration>()
  for (const span of headings?.spans ?? []) {
    const decoration = HEADING_DECORATIONS[span.level - 1] ?? {
      className: `editor-markdown-heading editor-markdown-heading-${span.level}`,
      affectsMetrics: true,
      snapshotStyle: 'typography',
    }
    for (let row = span.startRow; row <= span.endRow; row += 1) rows.set(row, decoration)
  }
  return rows
}

export function headingSlugBase(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 128) || 'heading'
  )
}

export function nextHeadingId(
  base: string,
  nextSuffix: Map<string, number>,
  used: Set<string>,
): string {
  let suffix = nextSuffix.get(base) ?? 0
  let id = suffix === 0 ? base : `${base}-${suffix}`
  while (used.has(id)) id = `${base}-${++suffix}`
  nextSuffix.set(base, suffix + 1)
  used.add(id)
  return id
}

function projectedHeadingNames(
  context: EditorViewContributionContext,
  headings: MarkdownHeadings,
): ReadonlyMap<number, Heading> {
  const rows = new Map<number, Heading>()
  const nextSuffix = new Map<string, number>()
  const used = new Set<string>()
  for (const { startRow, endRow, level } of headings.spans) {
    const name = headingName(context, headings.source, startRow, endRow)
    const id = nextHeadingId(headingSlugBase(name), nextSuffix, used)
    rows.set(startRow, { level, name, id })
  }
  return rows
}

function headingRowText(
  context: EditorViewContributionContext,
  source: TextReadSnapshot,
  row: number,
): string {
  const projected = context.getBaseInlineRowText(row)
  if (projected !== null) return projected
  const { start, end } = source.lineRange(row)
  return source.readRange(start, end)
}

function headingName(
  context: EditorViewContributionContext,
  source: TextReadSnapshot,
  startRow: number,
  endRow: number,
): string {
  if (startRow === endRow) {
    return headingRowText(context, source, startRow).replace(/\s+/g, ' ').trim()
  }
  const lines: string[] = []
  for (let row = startRow; row <= endRow; row += 1) {
    lines.push(headingRowText(context, source, row))
  }
  return lines.join(' ').replace(/\s+/g, ' ').trim()
}

function sameHeadingRows(left: MarkdownHeadings | null, right: MarkdownHeadings | null): boolean {
  if (left === right) return true
  const leftSpans = left?.spans ?? []
  const rightSpans = right?.spans ?? []
  if (leftSpans.length !== rightSpans.length) return false
  for (let index = 0; index < leftSpans.length; index += 1) {
    const leftSpan = leftSpans[index]!
    const rightSpan = rightSpans[index]!
    if (
      leftSpan.startRow !== rightSpan.startRow ||
      leftSpan.endRow !== rightSpan.endRow ||
      leftSpan.level !== rightSpan.level
    ) {
      return false
    }
  }
  return true
}

const HEADING_ROLE = 'heading'

function applyHeadingAttributes(element: HTMLElement, heading: Heading): void {
  if (element.id !== heading.id) element.id = heading.id
  if (element.getAttribute('role') !== HEADING_ROLE) element.setAttribute('role', HEADING_ROLE)
  const level = String(heading.level)
  if (element.getAttribute('aria-level') !== level) element.setAttribute('aria-level', level)
  if (element.getAttribute('aria-label') !== heading.name) {
    element.setAttribute('aria-label', heading.name)
  }
}

function syncVisibleHeadingRows(
  visibleRows: EditorViewSnapshot['visibleRows'],
  rows: ReadonlyMap<number, Heading> | undefined,
  mounted: Map<number, EditorRowPresentation>,
  mount: (index: number) => EditorRowPresentation | null,
  clear: (index: number, presentation: EditorRowPresentation) => void,
): void {
  if (!rows || rows.size === 0) {
    for (const [index, presentation] of mounted) clear(index, presentation)
    return
  }
  const retained = new Set<number>()
  for (const row of visibleRows) {
    if (!row.primaryText || !row.firstWrapSegment) continue
    const heading = rows.get(row.bufferRow)
    if (!heading) continue
    const presentation = mount(row.index)
    if (!presentation) continue
    retained.add(row.index)
    applyHeadingAttributes(presentation.element, heading)
  }
  for (const [index, presentation] of mounted) {
    if (!retained.has(index)) clear(index, presentation)
  }
}

export function headingContribution(
  context: EditorViewContributionContext,
  read: () => MarkdownHeadings | null,
  setDecorations: (headings: MarkdownHeadings | null) => void,
  languageIds: ReadonlySet<string> = DEFAULT_MARKDOWN_LANGUAGES,
): EditorViewContribution {
  const mounted = new Map<number, EditorRowPresentation>()
  let decorationHeadings: MarkdownHeadings | null = null
  let names: {
    headings: MarkdownHeadings
    version: number
    rows: ReadonlyMap<number, Heading>
  } | null = null
  const refreshNames = (headings: MarkdownHeadings | null, version: number) => {
    if (!headings) {
      names = null
      return undefined
    }
    if (names?.headings !== headings || names.version !== version) {
      names = { headings, version, rows: projectedHeadingNames(context, headings) }
    }
    return names.rows
  }
  const clear = (index: number, presentation: EditorRowPresentation): void => {
    if (mounted.get(index) !== presentation) return
    mounted.delete(index)
    presentation.element.removeAttribute('id')
    presentation.element.removeAttribute('role')
    presentation.element.removeAttribute('aria-level')
    presentation.element.removeAttribute('aria-label')
    presentation.dispose()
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
    if (headings !== decorationHeadings) {
      const changed = !sameHeadingRows(headings, decorationHeadings)
      decorationHeadings = headings
      if (changed) setDecorations(headings)
    }
    syncVisibleHeadingRows(snapshot.visibleRows, rows, mounted, mount, clear)
  }
  return {
    inputs: ['content', 'tokens', 'viewport', 'layout'],
    update,
    isDocumentPaintReady(source, languageId) {
      if (!languageId || !languageIds.has(languageId)) return true
      const current = read()
      if (!current || !current.complete || current.source !== source) return false
      if (context.getSyntaxCaptures() === null) return false
      if (current.spans.length > 0 && names?.headings !== current) return false
      if (decorationHeadings !== current && (decorationHeadings?.spans.length ?? 0) > 0)
        return false
      return true
    },
    captureDocumentHeadings(source) {
      if (!names?.headings.complete || names.headings.source !== source) return null
      return names.rows
    },
    dispose() {
      for (const [index, presentation] of mounted) clear(index, presentation)
      names = null
      decorationHeadings = null
    },
  }
}
