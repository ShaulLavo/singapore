import {
  encodeDocumentPaint,
  DOCUMENT_PAINT_LIMITS,
  safePaintLink,
  type DocumentPaintCapture,
  type DocumentPaintRow,
  type DocumentPaintRun,
  type DocumentPaintStyle,
} from '../../paint/documentPaint'
import type { EditorTokenStyle } from '@singapore-editor/core/internals'
import type { VirtualizedTextViewInternal } from '../virtualizedTextViewInternals'
import type { MountedVirtualizedTextRow } from '../virtualizedTextViewTypes'
import {
  getMountedRows,
  renderCaptureBatch,
  takeGutterCells,
  takeInlineWidgets,
} from '../virtualizedTextViewRows'
import { ScrollViewport } from '../viewport/scrollViewport'
import { rowTop } from '../virtualizedTextViewLayout'
import type { FixedRowVirtualizerSnapshot } from '../viewport/fixedRowVirtualizer'
import { documentPaintTokenRanges } from '../virtualizedTextViewHighlights'
import { glyphAdvancesFor } from '../projection/glyphAdvances'

const CAPTURE_BATCH_SIZE = 64
const MARKDOWN_KIND =
  /^editor-inline-(?:marker|heading-marker-[1-6]|fence-marker|task-marker|list-marker|quote-marker|link|link-marker|link-target)$/
const SAFE_INLINE_CLASS = new Set([
  'editor-virtualized-row-chunk',
  'editor-virtualized-row-spacer',
  'editor-inline-widget',
  'editor-markdown-text',
  'editor-markdown-link',
  'editor-markdown-padding',
])

export function captureDocumentPaint(
  view: VirtualizedTextViewInternal,
  appearance: string,
  headings: ReadonlyMap<number, NonNullable<DocumentPaintRow['heading']>>,
): DocumentPaintCapture {
  if (view.disposed) return unsupported('document-not-ready')
  if (view.sizing?.height !== 'content' && view.scrollMode !== 'content')
    return unsupported('content-layout-required')
  if (view.model.foldMap?.ranges.length) return unsupported('folded-document')
  if (view.rangeHighlightGroups.size) return unsupported('range-highlight')
  if (view.selections.some((selection) => selection.start !== selection.end))
    return unsupported('unsafe-or-unsupported-fragment')
  if (
    view.model.visibleLineCount > DOCUMENT_PAINT_LIMITS.rows ||
    view.model.textLength > DOCUMENT_PAINT_LIMITS.text ||
    view.virtualizer.getViewportSnapshot().totalSize > DOCUMENT_PAINT_LIMITS.height
  )
    return unsupported('document-paint-limit')
  const rows: DocumentPaintRow[] = []
  const refusal = captureDocumentRowBatches(view, (source, batch) =>
    captureBatch(source, batch, rows, headings),
  )
  if (refusal) return unsupported(refusal)
  if (rows.length !== view.model.lineCount) return unsupported('incomplete-document')
  return encodeDocumentPaint({
    format: 6,
    scope: 'document',
    appearance,
    style: captureStyle(view.scrollElement),
    gutterBackgroundColor: view.currentGutterWidth
      ? getComputedStyle(view.gutterElement).backgroundColor
      : 'transparent',
    characterWidth: view.metrics.characterWidth,
    monospace: view.monospace,
    gutterWidth: view.currentGutterWidth,
    rowGap: view.rowGap,
    tabSize: view.tabSize,
    wrap: view.wrapEnabled ? view.wrapBreak : null,
    rows,
  })
}

function captureDocumentRowBatches(
  view: VirtualizedTextViewInternal,
  capture: (
    source: VirtualizedTextViewInternal,
    rows: readonly MountedVirtualizedTextRow[],
  ) => string | null,
): string | null {
  const count = view.model.visibleLineCount
  const mounted = getMountedRows(view)
  if (mounted.length === count && !mounted.some((row) => row.hasTokenSpans))
    return capture(view, mounted)

  const snapshot = view.virtualizer.getViewportSnapshot()
  if (snapshot.viewportWidth <= 0) return 'document-layout-not-ready'
  const viewport = new ScrollViewport(view.scrollElement, { capture: true })
  const gutterElement = view.scrollElement.ownerDocument.createElement('div')
  gutterElement.className = view.gutterElement.className
  gutterElement.style.cssText = view.gutterElement.style.cssText
  viewport.gutterSpacer.append(gutterElement)
  const source: VirtualizedTextViewInternal = {
    ...view,
    get disposed() {
      return view.disposed
    },
    scrollMode: 'content',
    viewport,
    contentElement: viewport.textContent,
    spacer: viewport.textSpacer,
    gutterElement,
    rowElements: new Map(),
    rowPool: [],
    rowTokenSignatures: new Map(),
    nextTokenHighlightSlotId: 0,
  }
  viewport.setViewportSize(snapshot.viewportWidth, CAPTURE_BATCH_SIZE * view.metrics.rowHeight)
  viewport.setDocumentWidth(snapshot.viewportWidth)
  try {
    return captureDocumentRows(source, count, snapshot, capture)
  } finally {
    const releaseWidgets = takeInlineWidgets(source)
    const releaseCells = takeGutterCells(
      source,
      Array.from(source.rowElements.values()).concat(source.rowPool),
    )
    viewport.dispose()
    try {
      releaseWidgets()
    } finally {
      releaseCells()
    }
  }
}

function captureDocumentRows(
  source: VirtualizedTextViewInternal,
  count: number,
  snapshot: Omit<FixedRowVirtualizerSnapshot, 'virtualItems'>,
  capture: (
    source: VirtualizedTextViewInternal,
    rows: readonly MountedVirtualizedTextRow[],
  ) => string | null,
): string | null {
  for (let start = 0; start < count; start += CAPTURE_BATCH_SIZE) {
    const end = Math.min(start + CAPTURE_BATCH_SIZE, count)
    const items = Array.from({ length: end - start }, (_, offset) => {
      const index = start + offset
      return { index, start: rowTop(source, index), size: source.metrics.rowHeight }
    })
    const batch = { ...snapshot, scrollTop: 0, scrollLeft: 0, virtualItems: items }
    const mounted = renderCaptureBatch(source, batch)
    if (source.disposed) return 'document-not-ready'
    const refusal = capture(source, mounted)
    if (refusal) return refusal
  }
  return null
}

function captureBatch(
  view: VirtualizedTextViewInternal,
  batch: readonly MountedVirtualizedTextRow[],
  rows: DocumentPaintRow[],
  headings: ReadonlyMap<number, NonNullable<DocumentPaintRow['heading']>>,
): string | null {
  for (const row of batch) {
    const rowRefusal = unsupportedRowReason(view, row)
    if (rowRefusal) return rowRefusal
    const runs = captureRuns(view, row)
    if (!runs) return 'unsafe-or-unsupported-fragment'
    const prior = rows.at(-1)
    if (prior && row.bufferRow === rows.length - 1) {
      rows[rows.length - 1] = { ...prior, runs: mergeRuns(prior.runs.concat(runs)) }
      continue
    }
    const gutter = captureGutter(view, row)
    if (!gutter) return 'unsupported-gutter'
    rows.push(captureRow(view, row, runs, gutter, headings.get(row.bufferRow)))
  }
  return null
}

function unsupportedRowReason(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): string | null {
  if (row.source !== 'document') return 'injected-row'
  if (row.foldMarker?.collapsed) return 'fold-placeholder'
  if (row.coreBidiRefusal) return 'bidi-row'
  if (row.leftSpacerWidth) return 'horizontally-windowed-row'
  if (row.rowDecorationClassName && !supportedRowDecorationPaint(view, row))
    return 'plugin-row-style'
  if (row.rowDecorationGutterClassName && row.rowDecorationSnapshotStyle !== 'colors')
    return 'plugin-gutter-style'
  if (row.inlineKindsClassName.split(/\s+/).some((name) => name && !MARKDOWN_KIND.test(name)))
    return 'plugin-inline-kind'
  return null
}

function captureRow(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  runs: readonly DocumentPaintRun[],
  gutter: DocumentPaintRow['gutter'],
  heading: DocumentPaintRow['heading'] | undefined,
): DocumentPaintRow {
  return {
    height: row.height,
    characterWidth: glyphAdvancesFor(row.element)?.advance(48) ?? view.metrics.characterWidth,
    style: captureStyle(row.element),
    runs,
    heading:
      row.element.getAttribute('role') === 'heading'
        ? {
            level: Number(row.element.getAttribute('aria-level')),
            name: row.element.getAttribute('aria-label') ?? row.element.textContent ?? '',
            id: row.element.id,
          }
        : (heading ?? null),
    gutterBackgroundColor: view.currentGutterWidth
      ? getComputedStyle(row.gutterElement).backgroundColor
      : 'transparent',
    gutterInsetBackgroundColor: row.gutterElement.classList.contains(
      'editor-virtualized-cursor-line-gutter-band',
    )
      ? getComputedStyle(row.gutterElement, '::before').backgroundColor
      : 'transparent',
    gutter,
  }
}

function unsupported(reason: string): DocumentPaintCapture {
  return { status: 'unsupported', reason }
}

function captureStyle(element: HTMLElement): DocumentPaintStyle {
  const style = element.ownerDocument.defaultView!.getComputedStyle(element)
  return {
    color: style.color,
    backgroundColor: style.backgroundColor,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    textDecoration: style.textDecorationLine,
    fontSize: style.fontSize,
    fontFamily: style.fontFamily,
    letterSpacing: style.letterSpacing,
    fontFeatureSettings: style.fontFeatureSettings,
    fontVariationSettings: style.fontVariationSettings,
    fontKerning: style.fontKerning,
    fontVariantLigatures: style.fontVariantLigatures,
    visibility: style.visibility === 'hidden' ? 'hidden' : 'visible',
  }
}

function captureRuns(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): readonly DocumentPaintRun[] | null {
  if (
    [...row.element.querySelectorAll<HTMLElement>('*')].some(
      (element) => !safeInlineParents(element, row.element),
    )
  )
    return null
  const document = row.element.ownerDocument
  const walker = document.createTreeWalker(row.element, 4)
  const nodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
  const runs: DocumentPaintRun[] = []
  const ranges = documentPaintTokenRanges(view, row)
  const nodeIndexes = new Map(nodes.map((node, index) => [node, index]))
  for (const node of nodes) {
    const parent = node.parentElement!
    if (!safeInlineParents(parent, row.element)) return null
    const anchor = parent.closest('a')
    const href = anchor?.getAttribute('href') ?? null
    if (href !== null && !safePaintLink(href)) return null
    const base = captureStyle(parent)
    const cuts = new Set([0, node.length])
    const styles: {
      start: number
      end: number
      style: EditorTokenStyle
    }[] = []
    for (const { range, style } of ranges) {
      const first = nodeIndexes.get(range.startContainer as Text)
      const last = nodeIndexes.get(range.endContainer as Text)
      const index = nodeIndexes.get(node)!
      if (first === undefined || last === undefined || index < first || index > last) continue
      const start = index === first ? range.startOffset : 0
      const end = index === last ? range.endOffset : node.length
      cuts.add(start)
      cuts.add(end)
      styles.push({ start, end, style })
    }
    const resolvedStyles = new Map<EditorTokenStyle, EditorTokenStyle>()
    const boundaries = Array.from(cuts).sort((a, b) => a - b)
    for (let index = 0; index + 1 < boundaries.length; index++) {
      const start = boundaries[index]!
      const end = boundaries[index + 1]!
      if (start === end) continue
      const style = captureRunStyle(base, parent, styles, resolvedStyles, start, end)
      if (!style) return null
      runs.push({ text: node.data.slice(start, end), style, href })
    }
  }
  return mergeRuns(runs)
}

function captureRunStyle(
  base: DocumentPaintStyle,
  parent: HTMLElement,
  styles: readonly { start: number; end: number; style: EditorTokenStyle }[],
  resolvedStyles: Map<EditorTokenStyle, EditorTokenStyle>,
  start: number,
  end: number,
): DocumentPaintStyle | null {
  let style = base
  for (const token of styles) {
    if (token.start > start || token.end < end) continue
    const resolved = resolvedStyles.get(token.style) ?? resolveTokenStyle(parent, token.style)
    if (!resolved) return null
    resolvedStyles.set(token.style, resolved)
    style = {
      ...style,
      color: resolved.color ?? style.color,
      backgroundColor: resolved.backgroundColor ?? style.backgroundColor,
      textDecoration: resolved.textDecoration ?? style.textDecoration,
    }
  }
  return style
}

function resolveTokenStyle(parent: HTMLElement, token: EditorTokenStyle): EditorTokenStyle | null {
  if (!token.color && !token.backgroundColor) return token
  const document = parent.ownerDocument
  const view = document.defaultView!
  const context = view.getComputedStyle(parent)
  const host = document.createElement('div')
  host.style.setProperty('all', 'initial', 'important')
  host.style.setProperty('display', 'none', 'important')
  // Shadow isolation prevents page selectors from changing the token's paint context.
  const probe = document.createElement('span')
  host.attachShadow({ mode: 'closed' }).append(probe)
  for (const property of context) {
    if (!property.startsWith('--')) continue
    probe.style.setProperty(property, context.getPropertyValue(property) || 'initial')
  }
  probe.style.color = context.color
  probe.style.colorScheme = context.colorScheme
  // Custom properties expose failed substitution before colour declarations fall back.
  if (token.color) probe.style.setProperty('--document-paint-color', token.color)
  if (token.backgroundColor)
    probe.style.setProperty('--document-paint-background', token.backgroundColor)
  document.documentElement.append(host)
  try {
    const substituted = view.getComputedStyle(probe)
    const color = substituted.getPropertyValue('--document-paint-color').trim()
    const background = substituted.getPropertyValue('--document-paint-background').trim()
    if (token.color && (!color || !view.CSS.supports('color', color))) return null
    if (
      token.backgroundColor &&
      (!background || !view.CSS.supports('background-color', background))
    )
      return null
    if (token.color) probe.style.color = color
    if (token.backgroundColor) probe.style.backgroundColor = background
    const computed = view.getComputedStyle(probe)
    return {
      ...token,
      color: token.color ? computed.color : undefined,
      backgroundColor: token.backgroundColor ? computed.backgroundColor : undefined,
    }
  } finally {
    host.remove()
  }
}

const UNREPRESENTED_EFFECTS = [
  'transform',
  'filter',
  'textShadow',
  'boxShadow',
  'backgroundImage',
] as const

const UNREPRESENTED_ROW_EFFECTS = ['filter', 'textShadow', 'boxShadow', 'backgroundImage'] as const

const UNREPRESENTED_ROW_TRANSFORMS = ['translate', 'scale', 'rotate'] as const

const UNREPRESENTED_ROW_BOX_ZERO = [
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'borderTopLeftRadius',
  'borderTopRightRadius',
  'borderBottomRightRadius',
  'borderBottomLeftRadius',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
  'textIndent',
] as const

function supportedRowDecorationPaint(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): boolean {
  if (!row.rowDecorationSnapshotStyle) return false
  if (row.rowDecorationSnapshotStyle === 'colors' && row.rowDecorationAffectsMetrics) return false
  const window = row.element.ownerDocument.defaultView
  if (!window) return false
  const style = window.getComputedStyle(row.element)
  if (!hasSupportedRowEffects(window, view, row, style)) return false
  return hasSupportedRowLayout(window, view, row, style)
}

function hasSupportedRowEffects(
  window: Window,
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  style: CSSStyleDeclaration,
): boolean {
  if (style.opacity !== '1') return false
  if (style.clipPath !== 'none' || style.mixBlendMode !== 'normal') return false
  if (UNREPRESENTED_ROW_EFFECTS.some((key) => style[key] !== 'none')) return false
  if (style.outlineStyle !== 'none' && style.outlineWidth !== '0px') return false
  if (!hasSupportedRowTransform(view, row, style)) return false
  return (['::before', '::after'] as const).every((pseudo) =>
    ['none', 'normal'].includes(window.getComputedStyle(row.element, pseudo).content),
  )
}

function hasSupportedRowTransform(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  style: CSSStyleDeclaration,
): boolean {
  for (const key of UNREPRESENTED_ROW_TRANSFORMS) {
    const value = style[key]
    if (value && value !== 'none') return false
  }
  const expectedY = row.top + view.viewport.paintOffsetY
  if (view.rowPositioning === 'top') return style.transform === 'none'
  if (style.transform === 'none') return Math.abs(expectedY) <= 0.5
  const match = /^matrix\(1, 0, 0, 1, 0, (-?\d+(?:\.\d+)?)\)$/.exec(style.transform)
  if (!match) return false
  return Math.abs(Number(match[1]) - expectedY) <= 0.5
}

function hasSupportedRowLayout(
  window: Window,
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  style: CSSStyleDeclaration,
): boolean {
  if (style.display !== 'block' || style.position !== 'absolute' || style.whiteSpace !== 'pre')
    return false
  if (style.textTransform !== 'none') return false
  if (UNREPRESENTED_ROW_BOX_ZERO.some((key) => style[key] !== '0px')) return false
  const height = Number.parseFloat(style.height)
  const lineHeight = Number.parseFloat(style.lineHeight)
  const left = Number.parseFloat(style.left)
  if (!(Math.abs(height - row.height) <= 0.5) || !(Math.abs(lineHeight - row.height) <= 0.5))
    return false
  if (!(Math.abs(left - view.currentGutterWidth) <= 0.5)) return false
  const baseStyle = window.getComputedStyle(view.scrollElement)
  if (style.textAlign !== baseStyle.textAlign) return false
  if (style.wordSpacing !== baseStyle.wordSpacing) return false
  if (style.direction !== baseStyle.direction) return false
  if (style.writingMode !== baseStyle.writingMode) return false
  return true
}

function supportedInlinePaint(element: HTMLElement): boolean {
  const view = element.ownerDocument.defaultView!
  const style = view.getComputedStyle(element)
  if (style.opacity !== '1' || UNREPRESENTED_EFFECTS.some((key) => style[key] !== 'none'))
    return false
  return (['::before', '::after'] as const).every((pseudo) =>
    ['none', 'normal'].includes(view.getComputedStyle(element, pseudo).content),
  )
}

function safeInlineParents(element: HTMLElement, row: HTMLElement): boolean {
  for (
    let current: HTMLElement | null = element;
    current && current !== row;
    current = current.parentElement
  ) {
    if (!supportedInlinePaint(current)) return false
    if (current.tagName !== 'SPAN' && current.tagName !== 'A') return false
    if (current.tagName === 'A' && current.className !== 'editor-markdown-link') return false
    if ([...current.classList].some((name) => !SAFE_INLINE_CLASS.has(name))) return false
    if (current.querySelector('img,svg,iframe,script,style')) return false
  }
  return true
}

function mergeRuns(runs: readonly DocumentPaintRun[]): DocumentPaintRun[] {
  const merged: DocumentPaintRun[] = []
  for (const run of runs) {
    const prior = merged.at(-1)
    if (
      prior &&
      prior.href === run.href &&
      JSON.stringify(prior.style) === JSON.stringify(run.style)
    ) {
      merged[merged.length - 1] = { ...prior, text: prior.text + run.text }
      continue
    }
    merged.push(run)
  }
  return merged
}

function captureGutter(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): DocumentPaintRow['gutter'] | null {
  const result: DocumentPaintRow['gutter'][number][] = []
  for (const contribution of view.gutterContributions) {
    if (contribution.id !== 'line-gutter' || !contribution.snapshotRenderer) return null
    const cell = row.gutterCells.get(contribution.id)
    if (!cell) return null
    const style = getComputedStyle(cell)
    const counter = /^editor-line (\d+)$/.exec(cell.style.counterSet)
    const counterStyle = style.getPropertyValue('--editor-line-gutter-counter-style').trim()
    if (counterStyle && counterStyle !== 'decimal') return null
    if (!cell.hidden && !counter) return null
    result.push({
      text: cell.hidden ? '' : counter![1]!,
      width: view.gutterContributionWidths.get(contribution.id) ?? 0,
      color: style.color,
      backgroundColor: style.backgroundColor,
      paddingRight: Number.parseFloat(style.paddingRight) || 0,
    })
  }
  return result
}
