import {
  encodeDocumentPaint,
  DOCUMENT_PAINT_LIMITS,
  safePaintLink,
  type DocumentPaintCapture,
  type DocumentPaintRow,
  type DocumentPaintRun,
  type DocumentPaintStyle,
} from '../../paint/documentPaint'
import type { EditorTokenStyle } from '@singapore-editor/core'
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
import { EditorHeight } from '../viewport/editorHeight'
import { VirtualizedTextViewScrollMode, RowSnapshotStyle } from '../virtualizedTextViewTypes'
import { CssKeyword } from '../../runtime/cssKeywords'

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
  if (
    view.viewport.sizing?.height !== EditorHeight.content &&
    view.viewport.scrollMode !== VirtualizedTextViewScrollMode.content
  )
    return unsupported('content-layout-required')
  if (view.rows.model.foldMap?.ranges.length) return unsupported('folded-document')
  if (view.overlays.rangeHighlightGroups.size) return unsupported('range-highlight')
  if (view.selection.selections.some((selection) => selection.start !== selection.end))
    return unsupported('unsafe-or-unsupported-fragment')
  if (
    view.rows.model.visibleLineCount > DOCUMENT_PAINT_LIMITS.rows ||
    view.rows.model.textLength > DOCUMENT_PAINT_LIMITS.text ||
    view.viewport.virtualizer.getViewportSnapshot().totalSize > DOCUMENT_PAINT_LIMITS.height
  )
    return unsupported('document-paint-limit')
  const startStyle = captureStyle(view.scrollElement)
  const startGutterBackgroundColor = currentGutterBackgroundColor(view)
  const rows: DocumentPaintRow[] = []
  const refusal = captureDocumentRowBatches(
    view,
    startStyle,
    startGutterBackgroundColor,
    (source, batch) => captureBatch(source, batch, rows, headings),
  )
  if (refusal) return unsupported(refusal)
  if (rows.length !== view.rows.model.lineCount) return unsupported('incomplete-document')
  return encodeDocumentPaint({
    format: 6,
    scope: 'document',
    appearance,
    style: startStyle,
    gutterBackgroundColor: startGutterBackgroundColor,
    characterWidth: view.viewport.metrics.characterWidth,
    monospace: view.viewport.monospace,
    gutterWidth: view.viewport.currentGutterWidth,
    rowGap: view.viewport.rowGap,
    tabSize: view.viewport.tabSize,
    wrap: view.viewport.wrapEnabled ? view.viewport.wrapBreak : null,
    rows,
  })
}

function currentGutterBackgroundColor(view: VirtualizedTextViewInternal): string {
  return view.viewport.currentGutterWidth
    ? getComputedStyle(view.gutterElement).backgroundColor
    : 'transparent'
}

function captureDocumentRowBatches(
  view: VirtualizedTextViewInternal,
  startStyle: DocumentPaintStyle,
  startGutterBackgroundColor: string,
  capture: (
    source: VirtualizedTextViewInternal,
    rows: readonly MountedVirtualizedTextRow[],
  ) => string | null,
): string | null {
  const startTextRevision = view.rows.textRevision
  const startProjectionRevision = view.rows.displayProjectionRevision
  const startSnapshot = view.rows.model.textSnapshot
  const startTabSize = view.viewport.tabSize
  const startWrapEnabled = view.viewport.wrapEnabled
  const startWrapBreak = view.viewport.wrapBreak
  const startMonospace = view.viewport.monospace
  const startGutterWidth = view.viewport.currentGutterWidth
  const startRowGap = view.viewport.rowGap
  const startLineHeightOverride = view.viewport.lineHeightOverride
  const startRowHeight = view.viewport.metrics.rowHeight
  const startCharacterWidth = view.viewport.metrics.characterWidth
  const startTokensRevision = view.overlays.tokens.revision
  const startRangeHighlightRuleVersion = view.overlays.rangeHighlightRuleVersion
  const startRangeHighlightSize = view.overlays.rangeHighlightGroups.size
  const startFoldRangeCount = view.rows.model.foldMap?.ranges.length ?? 0
  const startStyleKey = JSON.stringify(startStyle)
  const startStyleText = view.styleEl.textContent
  const startScrollCss = view.scrollElement.style.cssText
  const startGutterCss = view.gutterElement.style.cssText
  const captureUnchanged = () => {
    const layoutUnchanged =
      !view.disposed &&
      view.rows.textRevision === startTextRevision &&
      view.rows.displayProjectionRevision === startProjectionRevision &&
      view.rows.model.textSnapshot === startSnapshot &&
      view.viewport.tabSize === startTabSize &&
      view.viewport.wrapEnabled === startWrapEnabled &&
      view.viewport.wrapBreak === startWrapBreak &&
      view.viewport.monospace === startMonospace &&
      view.viewport.currentGutterWidth === startGutterWidth &&
      view.viewport.rowGap === startRowGap
    return (
      layoutUnchanged &&
      view.viewport.lineHeightOverride === startLineHeightOverride &&
      view.viewport.metrics.rowHeight === startRowHeight &&
      view.viewport.metrics.characterWidth === startCharacterWidth &&
      view.overlays.tokens.revision === startTokensRevision &&
      view.overlays.rangeHighlightRuleVersion === startRangeHighlightRuleVersion &&
      view.overlays.rangeHighlightGroups.size === startRangeHighlightSize &&
      (view.rows.model.foldMap?.ranges.length ?? 0) === startFoldRangeCount
    )
  }
  const capturePaintStable = () =>
    captureUnchanged() &&
    view.styleEl.textContent === startStyleText &&
    view.scrollElement.style.cssText === startScrollCss &&
    view.gutterElement.style.cssText === startGutterCss &&
    JSON.stringify(captureStyle(view.scrollElement)) === startStyleKey &&
    currentGutterBackgroundColor(view) === startGutterBackgroundColor
  const count = view.rows.model.visibleLineCount
  const mounted = getMountedRows(view)
  if (mounted.length === count && !mounted.some((row) => row.hasTokenSpans)) {
    const refusal = capture(view, mounted)
    return refusal ?? (capturePaintStable() ? null : 'document-not-ready')
  }

  const snapshot = view.viewport.virtualizer.getViewportSnapshot()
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
    contentElement: viewport.textContent,
    spacer: viewport.textSpacer,
    gutterElement,
    viewport: {
      ...view.viewport,
      scrollMode: 'content',
      scroll: viewport,
    },
    rows: {
      ...view.rows,
      rowElements: new Map(),
      rowPool: [],
    },
    selection: {
      ...view.selection,
    },
    overlays: {
      ...view.overlays,
      rowTokenSignatures: new Map(),
      nextTokenHighlightSlotId: 0,
    },
  }
  viewport.setViewportSize(
    snapshot.viewportWidth,
    CAPTURE_BATCH_SIZE * view.viewport.metrics.rowHeight,
  )
  viewport.setDocumentWidth(snapshot.viewportWidth)
  let refusal: string | null = null
  try {
    refusal = captureDocumentRows(source, count, snapshot, captureUnchanged, capture)
  } finally {
    const releaseWidgets = takeInlineWidgets(source)
    const releaseCells = takeGutterCells(
      source,
      Array.from(source.rows.rowElements.values()).concat(source.rows.rowPool),
    )
    viewport.dispose()
    try {
      releaseWidgets()
    } finally {
      releaseCells()
    }
  }
  return refusal ?? (capturePaintStable() ? null : 'document-not-ready')
}

function captureDocumentRows(
  source: VirtualizedTextViewInternal,
  count: number,
  snapshot: Omit<FixedRowVirtualizerSnapshot, 'virtualItems'>,
  captureUnchanged: () => boolean,
  capture: (
    source: VirtualizedTextViewInternal,
    rows: readonly MountedVirtualizedTextRow[],
  ) => string | null,
): string | null {
  for (let start = 0; start < count; start += CAPTURE_BATCH_SIZE) {
    if (!captureUnchanged()) return 'document-not-ready'
    const end = Math.min(start + CAPTURE_BATCH_SIZE, count)
    const items = Array.from({ length: end - start }, (_, offset) => {
      const index = start + offset
      return { index, start: rowTop(source, index), size: source.viewport.metrics.rowHeight }
    })
    const batch = { ...snapshot, scrollTop: 0, scrollLeft: 0, virtualItems: items }
    const mounted = renderCaptureBatch(source, batch, captureUnchanged)
    if (!captureUnchanged()) return 'document-not-ready'
    const refusal = capture(source, mounted)
    if (refusal) return refusal
    if (!captureUnchanged()) return 'document-not-ready'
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
  if (
    row.rowDecorationGutterClassName &&
    row.rowDecorationSnapshotStyle !== RowSnapshotStyle.colors
  )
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
    characterWidth:
      glyphAdvancesFor(row.element)?.advance(48) ?? view.viewport.metrics.characterWidth,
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
    gutterBackgroundColor: view.viewport.currentGutterWidth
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
    visibility: style.visibility === CssKeyword.hidden ? 'hidden' : 'visible',
  }
}

function captureRuns(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): readonly DocumentPaintRun[] | null {
  const window = row.element.ownerDocument.defaultView
  if (!window) return null
  for (const element of row.element.querySelectorAll('*')) {
    if (!(element instanceof window.HTMLElement) || !safeInlineElement(element, window)) return null
  }
  const document = row.element.ownerDocument
  const walker = document.createTreeWalker(row.element, 4)
  const nodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
  const runs: DocumentPaintRun[] = []
  const ranges = documentPaintTokenRanges(view, row)
  const nodeIndexes = new Map(nodes.map((node, index) => [node, index]))
  for (const node of nodes) {
    const parent = node.parentElement!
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
    const boundaries = Array.from(cuts)
    boundaries.sort((a, b) => a - b)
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
  let { color, backgroundColor, textDecoration } = base
  for (const token of styles) {
    if (token.start > start || token.end < end) continue
    const resolved = resolvedStyles.get(token.style) ?? resolveTokenStyle(parent, token.style)
    if (!resolved) return null
    resolvedStyles.set(token.style, resolved)
    color = resolved.color ?? color
    backgroundColor = resolved.backgroundColor ?? backgroundColor
    textDecoration = resolved.textDecoration ?? textDecoration
  }
  return { ...base, color, backgroundColor, textDecoration }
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

const UNREPRESENTED_ROW_NONE_PROPS = [
  'filter',
  'text-shadow',
  'box-shadow',
  'background-image',
  'mask-image',
  '-webkit-mask-image',
  'backdrop-filter',
  '-webkit-backdrop-filter',
] as const

const UNREPRESENTED_ROW_TRANSFORMS = ['translate', 'scale', 'rotate'] as const

const UNREPRESENTED_ROW_TYPOGRAPHY_PROPS = [
  'font-variant-caps',
  'font-variant-numeric',
  'font-variant-east-asian',
  'font-variant-alternates',
  'font-variant-position',
  'font-stretch',
  'font-optical-sizing',
  'font-synthesis-weight',
  'font-synthesis-style',
  'font-synthesis-small-caps',
  'text-align',
  'word-spacing',
  'direction',
  'writing-mode',
  'tab-size',
  'zoom',
  'text-orientation',
  'unicode-bidi',
  'text-rendering',
  'text-combine-upright',
  'paint-order',
] as const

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
  if (row.rowDecorationSnapshotStyle === RowSnapshotStyle.colors && row.rowDecorationAffectsMetrics)
    return false
  const window = row.element.ownerDocument.defaultView
  if (!window) return false
  const style = window.getComputedStyle(row.element)
  if (!hasSupportedRowEffects(window, view, row, style)) return false
  const baseStyle = window.getComputedStyle(view.scrollElement)
  if (!hasSupportedRowLayout(window, view, row, style)) return false
  return hasSupportedRowTypography(style, baseStyle)
}

function hasSupportedRowEffects(
  window: Window,
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  style: CSSStyleDeclaration,
): boolean {
  if (style.opacity !== '1') return false
  if (style.clipPath !== CssKeyword.none || style.mixBlendMode !== 'normal') return false
  if (style.clip && style.clip !== CssKeyword.auto) return false
  if (
    UNREPRESENTED_ROW_NONE_PROPS.some((prop) => {
      const value = style.getPropertyValue(prop)
      return value !== '' && value !== CssKeyword.none
    })
  )
    return false
  if (style.outlineStyle !== CssKeyword.none && style.outlineWidth !== '0px') return false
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
    if (value && value !== CssKeyword.none) return false
  }
  const expectedY = row.top + view.viewport.scroll.paintOffsetY
  if (view.viewport.rowPositioning === 'top') return style.transform === CssKeyword.none
  if (style.transform === CssKeyword.none) return Math.abs(expectedY) <= 0.5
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
  if (style.boxSizing !== 'border-box') return false
  if (style.overflowX !== CssKeyword.visible || style.overflowY !== CssKeyword.visible) return false
  if (style.textOverflow !== CssKeyword.clip) return false
  if (style.maxWidth !== CssKeyword.none || style.maxHeight !== CssKeyword.none) return false
  const contentVisibility = style.getPropertyValue('content-visibility')
  if (contentVisibility && contentVisibility !== CssKeyword.visible) return false
  if (
    view.scrollElement.dataset.editorScrollMode === 'content' &&
    /\b(?:paint|strict|content)\b/.test(style.contain)
  )
    return false
  if (UNREPRESENTED_ROW_BOX_ZERO.some((key) => style[key] !== '0px')) return false
  return hasSupportedRowBoxMetrics(window, view, row, style)
}

function hasSupportedRowBoxMetrics(
  window: Window,
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  style: CSSStyleDeclaration,
): boolean {
  const height = Number.parseFloat(style.height)
  const lineHeight = Number.parseFloat(style.lineHeight)
  const left = Number.parseFloat(style.left)
  const right = Number.parseFloat(style.right)
  const top = Number.parseFloat(style.top)
  const width = Number.parseFloat(style.width)
  if (!(Math.abs(height - row.height) <= 0.5) || !(Math.abs(lineHeight - row.height) <= 0.5))
    return false
  if (!(Math.abs(left - view.viewport.currentGutterWidth) <= 0.5) || !(Math.abs(right) <= 0.5))
    return false
  const expectedTop =
    view.viewport.rowPositioning === 'top' ? row.top + view.viewport.scroll.paintOffsetY : 0
  if (!(Math.abs(top - expectedTop) <= 0.5)) return false
  const spacer = row.element.parentElement
  if (!spacer) return false
  const spacerWidth = Number.parseFloat(window.getComputedStyle(spacer).width)
  const expectedWidth = Math.max(0, spacerWidth - view.viewport.currentGutterWidth)
  return Math.abs(width - expectedWidth) <= 0.5
}

function hasSupportedRowTypography(
  style: CSSStyleDeclaration,
  baseStyle: CSSStyleDeclaration,
): boolean {
  if (style.textTransform !== CssKeyword.none) return false
  for (const prop of UNREPRESENTED_ROW_TYPOGRAPHY_PROPS) {
    if (style.getPropertyValue(prop) !== baseStyle.getPropertyValue(prop)) return false
  }
  const strokeWidth = style.getPropertyValue('-webkit-text-stroke-width')
  if (strokeWidth && strokeWidth !== '0px') return false
  const textFill = style.getPropertyValue('-webkit-text-fill-color')
  if (textFill && textFill !== style.color) return false
  return hasSupportedRowTextDecoration(style, baseStyle)
}

function hasSupportedRowTextDecoration(
  style: CSSStyleDeclaration,
  baseStyle: CSSStyleDeclaration,
): boolean {
  if (style.textDecorationLine === CssKeyword.none) return true
  if (
    style.getPropertyValue('text-decoration-style') !==
    baseStyle.getPropertyValue('text-decoration-style')
  )
    return false
  if (
    style.getPropertyValue('text-decoration-thickness') !==
    baseStyle.getPropertyValue('text-decoration-thickness')
  )
    return false
  if (
    style.getPropertyValue('text-underline-offset') !==
    baseStyle.getPropertyValue('text-underline-offset')
  )
    return false
  return style.getPropertyValue('text-decoration-color') === style.color
}

function supportedInlinePaint(element: HTMLElement, view: Window): boolean {
  const style = view.getComputedStyle(element)
  if (style.opacity !== '1' || UNREPRESENTED_EFFECTS.some((key) => style[key] !== CssKeyword.none))
    return false
  return (['::before', '::after'] as const).every((pseudo) =>
    ['none', 'normal'].includes(view.getComputedStyle(element, pseudo).content),
  )
}

function safeInlineElement(element: HTMLElement, view: Window): boolean {
  if (element.tagName !== 'SPAN' && element.tagName !== 'A') return false
  if (element.tagName === 'A' && element.className !== 'editor-markdown-link') return false
  if ([...element.classList].some((name) => !SAFE_INLINE_CLASS.has(name))) return false
  return supportedInlinePaint(element, view)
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
  for (const contribution of view.viewport.gutterContributions) {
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
      width: view.viewport.gutterContributionWidths.get(contribution.id) ?? 0,
      color: style.color,
      backgroundColor: style.backgroundColor,
      paddingRight: Number.parseFloat(style.paddingRight) || 0,
    })
  }
  return result
}
