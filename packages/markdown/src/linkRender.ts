import type {
  EditorViewContributionContext,
  InlineReplacementSpec,
  InlineWrapStyleRun,
} from '@singapore-editor/dom'

import type { TextReadSnapshot } from '@singapore-editor/core'
import type { MarkdownSpan } from './linkDestination'
import { radixOrderByOffset } from './radixOrder'
import {
  linkOuterStyleClasses,
  MARKDOWN_LINK_PRIORITY,
  type MarkdownStyleSpan,
} from './inlineStyles'

export type MarkdownLinkOptions = {
  readonly registerKeymapNode?: EditorViewContributionContext['registerKeymapNode']
  readonly openLink?: (href: string) => void
}

export type MarkdownLink = {
  readonly span: MarkdownSpan
  readonly label: MarkdownSpan
  readonly href: string
}

export function renderMarkdownLinks(
  specs: InlineReplacementSpec[],
  source: TextReadSnapshot,
  links: readonly MarkdownLink[],
  options: MarkdownLinkOptions,
  styles: readonly MarkdownStyleSpan[],
): void {
  if (!links.length) return
  const ordered = radixOrderByOffset(specs, (spec) => spec.startIndex)
  const topLinks = topLevelLinks(links)
  const outerStyles = linkOuterStyleClasses(topLinks, styles)
  let cursor = 0
  const rendered = new Map<MarkdownLink, InlineReplacementSpec[]>()
  for (const link of topLinks) {
    const collected = collectLinkRuns(source, link, ordered, cursor, outerStyles.get(link), options)
    rendered.set(link, collected.runs)
    cursor = collected.cursor
  }
  for (const link of links) {
    for (const run of rendered.get(link) ?? []) specs.push(run)
  }
}

function collectLinkRuns(
  source: TextReadSnapshot,
  link: MarkdownLink,
  ordered: readonly InlineReplacementSpec[],
  cursor: number,
  outerClassName: string | undefined,
  options: MarkdownLinkOptions,
) {
  const runs: InlineReplacementSpec[] = []
  const firstRow = source.lineAt(link.label.start)
  const lastRow = source.lineAt(link.label.end - 1)
  for (let row = firstRow; row <= lastRow; row += 1) {
    const line = source.lineRange(row)
    const start = Math.max(link.label.start, line.start)
    const end = Math.min(link.label.end, line.end)
    if (end <= start) continue
    const inner: InlineReplacementSpec[] = []
    while (cursor < ordered.length && ordered[cursor]!.startIndex < end) {
      const spec = ordered[cursor++]!
      if (spec.startIndex >= start && spec.endIndex <= end) inner.push(spec)
    }
    runs.push(linkRun(source, link, { start, end }, inner, outerClassName, options))
  }
  return { runs, cursor }
}

function topLevelLinks(links: readonly MarkdownLink[]): readonly MarkdownLink[] {
  const top: MarkdownLink[] = []
  for (const link of radixOrderByOffset(links, (candidate) => candidate.span.start)) {
    const current = top.at(-1)
    if (!current || !contains(current.label, link.span)) top.push(link)
  }
  return top
}

function linkRun(
  source: TextReadSnapshot,
  link: MarkdownLink,
  label: MarkdownSpan,
  inner: readonly InlineReplacementSpec[],
  outerClassName: string | undefined,
  options: MarkdownLinkOptions,
): InlineReplacementSpec {
  const { displayText, styledParts } = projectLinkLabel(
    source.readRange(label.start, label.end),
    label,
    inner,
  )
  return {
    id: `link-label:${label.start}:${label.end}`,
    startIndex: label.start,
    endIndex: label.end,
    text: displayText,
    kind: 'link',
    wrap: 'text',
    className: outerClassName ? `editor-markdown-text ${outerClassName}` : 'editor-markdown-text',
    wrapStyleRuns: styledParts.length > 0 ? styledParts : undefined,
    priority: MARKDOWN_LINK_PRIORITY,
    groupId: `link:${link.span.start}:${link.span.end}`,
    revealRange: link.span,
    render: linkMount(link, options, styledParts, outerClassName),
  }
}

export function projectLinkLabel(
  source: string,
  label: MarkdownSpan,
  inner: readonly InlineReplacementSpec[],
): { displayText: string; styledParts: readonly InlineWrapStyleRun[] } {
  if (inner.length === 0) return { displayText: source, styledParts: [] }
  const chunks: string[] = []
  const styledParts: InlineWrapStyleRun[] = []
  let sourceOffset = 0
  let displayOffset = 0
  for (const spec of inner) {
    const start = spec.startIndex - label.start
    const end = spec.endIndex - label.start
    if (start < sourceOffset) continue
    const plain = source.slice(sourceOffset, start)
    const text = spec.passthrough ? source.slice(start, end) : spec.text
    chunks.push(plain, text)
    displayOffset += plain.length
    if (spec.passthrough && spec.className && text) {
      styledParts.push({
        start: displayOffset,
        end: displayOffset + text.length,
        className: spec.className,
      })
    }
    displayOffset += text.length
    sourceOffset = end
  }
  chunks.push(source.slice(sourceOffset))
  return { displayText: chunks.join(''), styledParts }
}

function linkMount(
  link: MarkdownLink,
  options: MarkdownLinkOptions,
  styles: readonly InlineWrapStyleRun[],
  outerClassName: string | undefined,
): InlineReplacementSpec['render'] {
  return (container, displayText, displayStart) => {
    const anchor = container.ownerDocument.createElement('a')
    anchor.href = link.href
    appendStyledLinkText(anchor, displayText, displayStart, styles)
    anchor.title = link.href
    anchor.className = outerClassName
      ? `editor-markdown-link ${outerClassName}`
      : 'editor-markdown-link'
    anchor.target = '_blank'
    anchor.rel = 'noopener noreferrer'
    anchor.addEventListener('pointerdown', (event) => event.stopPropagation())
    anchor.addEventListener('mousedown', (event) => event.stopPropagation())
    anchor.addEventListener('click', (event) => {
      event.stopPropagation()
      if (!options.openLink) return
      event.preventDefault()
      options.openLink(link.href)
    })
    container.append(anchor)
    return options.registerKeymapNode?.({
      element: anchor,
      context: 'EditorWidget MarkdownLink',
      commands: {
        'markdown.openLink': () => {
          anchor.click()
          return true
        },
      },
    })
  }
}

function appendStyledLinkText(
  anchor: HTMLAnchorElement,
  text: string,
  displayStart: number,
  styles: readonly InlineWrapStyleRun[],
): void {
  if (styles.length === 0) {
    anchor.textContent = text
    return
  }
  const displayEnd = displayStart + text.length
  let cursor = 0
  for (let index = firstStyleAfter(styles, displayStart); index < styles.length; index += 1) {
    const style = styles[index]!
    if (style.start >= displayEnd) break
    const from = Math.max(0, style.start - displayStart)
    const to = Math.min(text.length, style.end - displayStart)
    if (from > cursor) anchor.append(text.slice(cursor, from))
    const span = anchor.ownerDocument.createElement('span')
    span.className = style.className
    span.textContent = text.slice(from, to)
    const clip = inlineLinkClip(style.start < displayStart, style.end > displayEnd)
    if (clip) span.dataset.editorInlineClip = clip
    anchor.append(span)
    cursor = to
  }
  if (cursor < text.length) anchor.append(text.slice(cursor))
}

function firstStyleAfter(styles: readonly InlineWrapStyleRun[], offset: number): number {
  let low = 0
  let high = styles.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (styles[middle]!.end <= offset) low = middle + 1
    else high = middle
  }
  return low
}

function inlineLinkClip(start: boolean, end: boolean): string {
  if (start && end) return 'start end'
  if (start) return 'start'
  return end ? 'end' : ''
}

function contains(outer: MarkdownSpan, inner: MarkdownSpan): boolean {
  return outer.start <= inner.start && outer.end >= inner.end
}
