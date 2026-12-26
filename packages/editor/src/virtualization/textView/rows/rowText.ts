import {
  recordEditorPerformanceDiagnostic,
  visualColumnToBufferColumn,
  nextGraphemeBoundary,
  previousGraphemeBoundary,
  segmentGraphemes,
  type TextContent,
  TransformBias,
} from '@singapore-editor/core'
import {
  type MeasuredText,
  sliceTextContent,
  isSimpleRowText,
} from '@singapore-editor/core/internals'

import { clamp } from '../../../style-utils'
import type { EditorMountedChunkPaintJSON } from '../../../plugins'

import type {
  FixedRowVirtualItem,
  FixedRowVirtualizerSnapshot,
} from '../../viewport/fixedRowVirtualizer'
import {
  alignChunkEnd,
  alignChunkStart,
  setStyleValue,
  updateMutableRowChunks,
} from '../../virtualizedTextViewHelpers'
import { lineContent } from '../../virtualizedTextViewLayout'
import type {
  HorizontalChunkWindow,
  MountedVirtualizedTextRow,
  SameLineEditPatch,
  VirtualizedTextChunk,
  VirtualizedTextChunkPart,
} from '../../virtualizedTextViewTypes'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import {
  type RowInlineMapping,
  offsetForLocalIndex,
  rowInlineMappingForDisplayRow,
} from '../../virtualizedTextViewInlineMapping'
import {
  type InlineWidgetPlacement,
  type RenderedChunkParts,
  createRenderedChunkParts,
  createTextChunkParts,
  estimatedColumnToBufferColumn,
  estimatedDisplayCellForColumn,
} from '../../virtualizedTextViewGeometry'
import { memoizedContainsRTL } from '../../virtualizedTextViewBidi'
import type { GlyphAdvances } from '../../projection/glyphAdvances'
import {
  hasInlineRowBoxes,
  inlineRowPixelLayout,
  inlineRowPixelsBefore,
  textPixelsBeforeColumn,
  type InlineRowPixelLayout,
} from './inlineRowWidth'
import { columnAtPixels } from '../../proportionalRows'
import { PROPORTIONAL_INTACT_NODE_CEILING } from '../../nativeCarets'
import {
  inlineWidgetPlacement,
  type InlineWidgetRun,
  inlineWidgetMeasuredWidth,
  measureUnobservedInlineWidgets,
} from './inlineWidgetHosts'
import { characterWidth, gutterWidth, shouldChunkLine, visibleGutterWidth } from './viewportRows'
import {
  VirtualizedTextRenderMode,
  VirtualizedTextViewScrollMode,
} from '../../virtualizedTextViewTypes'

const MAX_ROW_TEXT_NODE_LENGTH = 50

const MAX_SINGLE_NODE_ROW_LENGTH = 512

/** Above this, the row shows a fixed endpoint-only placeholder instead of laying out unbounded text. */
export const BIDI_LINE_MEASUREMENT_CEILING = 32_000

type BidiMeasurementRefusal = 'line-length' | 'grapheme-length'

/** A run that stays the text it stands for, boxed so it can be styled apart from that text. */
type InlineClassRun = {
  readonly id: string
  readonly localStart: number
  readonly localEnd: number
  readonly className: string
  readonly clippedStart: boolean
  readonly clippedEnd: boolean
}

type InlineRowRuns = {
  readonly widgets: readonly InlineWidgetRun[]
  readonly classes: readonly InlineClassRun[]
}

const NO_INLINE_ROW_RUNS: InlineRowRuns = { widgets: [], classes: [] }

export function updateRowTextForSameLineEdit(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
  content: MeasuredText,
  patch: SameLineEditPatch,
  startOffset: number,
  mapping: RowInlineMapping | null,
  snapshot: FixedRowVirtualizerSnapshot,
): boolean {
  const { text } = content
  if (typeof text !== 'string' || bidiMeasurementRefusal(view, content)) {
    updateRowTextChunks(view, row, content, startOffset, mapping, snapshot)
    return false
  }

  if (item.index !== patch.rowIndex) {
    if (row.text !== text) updateRowTextChunks(view, row, content, startOffset, mapping, snapshot)
    if (row.text === text) syncRowChunkOffsets(row, startOffset, mapping)
    return false
  }

  if (memoizedContainsRTL(view, content)) {
    updateRowTextChunks(view, row, content, startOffset, mapping, snapshot)
    return false
  }

  if (row.hasTokenSpans || row.textNode.data !== row.text) {
    updateRowTextChunks(view, row, content, startOffset, mapping, snapshot)
    return false
  }

  if (shouldChunkLine(view, content)) {
    updateRowTextChunks(view, row, content, startOffset, mapping, snapshot)
    return false
  }

  row.textNode.replaceData(patch.localFrom, patch.deleteLength, patch.text)
  if (row.textRenderMode === VirtualizedTextRenderMode.simple) {
    syncSimpleDirectRowChunk(row, text, startOffset, mapping)
    return true
  }

  syncDirectRowChunk(row, text, startOffset, mapping)
  return true
}

export function syncRowChunkOffsets(
  row: MountedVirtualizedTextRow,
  startOffset: number,
  mapping: RowInlineMapping | null,
): void {
  const chunks = row.chunks.map((chunk) => ({
    ...chunk,
    startOffset: offsetForLocalIndex(mapping, startOffset, chunk.localStart, TransformBias.before),
    endOffset: offsetForLocalIndex(mapping, startOffset, chunk.localEnd, TransformBias.after),
  }))
  updateMutableRowChunks(row, chunks)
}

export function updateRowTextChunks(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  content: MeasuredText,
  startOffset: number,
  mapping: RowInlineMapping | null,
  snapshot = view.viewport.virtualizer.getSnapshot(),
): void {
  const { text } = content
  setCoreBidiRefusal(row, false)
  if (!view.viewport.monospace) {
    const rtl = memoizedContainsRTL(view, content)
    const ceiling = rtl ? BIDI_LINE_MEASUREMENT_CEILING : PROPORTIONAL_INTACT_NODE_CEILING
    let geometry = 'native'
    if (!isSimpleRowText(content)) geometry = 'rendered'
    if (mapping) geometry = 'inline'
    if (!rtl && text.length >= ceiling) {
      geometry = 'approximate'
      recordEditorPerformanceDiagnostic('view.nativeShaping.degraded', () => ({
        reason: 'line-length',
        length: text.length,
        ceiling,
        path: 'bounded-shaped-runs',
      }))
    }
    row.element.dataset.editorShapingGeometry = geometry
    row.element.dataset.editorShapingCeiling = String(ceiling)
  } else {
    delete row.element.dataset.editorShapingGeometry
    delete row.element.dataset.editorShapingCeiling
  }
  const runs = inlineRowRuns(mapping, text)
  const refusal = bidiMeasurementRefusal(view, content)
  if (refusal) {
    setUnmeasurableBidiRowText(row, text, startOffset, mapping, refusal)
    return
  }
  if (runs.widgets.length > 0 || runs.classes.length > 0) {
    setInlineRunRowText(view, row, content, startOffset, mapping, runs)
    return
  }

  if (!shouldChunkLine(view, content)) {
    setDirectRowText(view, row, content, startOffset, mapping)
    return
  }

  setChunkedRowText(view, row, content, startOffset, mapping, snapshot)
}

function setDirectRowText(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  content: MeasuredText,
  startOffset: number,
  mapping: RowInlineMapping | null,
): void {
  const text =
    typeof content.text === 'string' ? content.text : content.text.slice(0, content.text.length)
  if (reuseDirectRowText(row, text, startOffset, mapping)) return
  setLeftSpacerWidth(row, 0)

  // Splitting costs the row the in-place `Text.data` patch it lives on while the user types, so a
  // row short enough to be scanned cheaply keeps its single node and pays nothing.
  if (
    !isSimpleRowText(content) ||
    (view.viewport.monospace && text.length > MAX_SINGLE_NODE_ROW_LENGTH)
  ) {
    setRenderedDirectRowText(view, row, content, startOffset, mapping)
    return
  }

  if (
    row.textRenderMode !== VirtualizedTextRenderMode.simple ||
    row.hasTokenSpans ||
    rowHasInlineAttachments(row)
  ) {
    if (!isSoleRowChild(row, row.textNode)) {
      row.element.replaceChildren(row.textNode)
      markRowBaseDomReplaced(row)
    } else if (row.hasTokenSpans) {
      markRowBaseDomReplaced(row)
    }
    setTextRenderMode(row, 'simple')
  }
  if (row.textNode.data !== text) row.textNode.data = text
  syncSimpleDirectRowChunk(row, text, startOffset, mapping)
}

function setRenderedDirectRowText(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  content: MeasuredText,
  startOffset: number,
  mapping: RowInlineMapping | null,
): void {
  const text =
    typeof content.text === 'string' ? content.text : content.text.slice(0, content.text.length)
  const simple = isSimpleRowText(content)
  const maxTextNodeLength = simple ? Number.POSITIVE_INFINITY : bidiTextNodeLength(view, content)
  const rendered = simple
    ? createSplitTextChunkParts(row.element.ownerDocument, text, 0, characterWidth(view))
    : createRenderedChunkParts(
        row.element.ownerDocument,
        text,
        0,
        characterWidth(view),
        [],
        maxTextNodeLength,
      )
  if (rendered.oversizedGrapheme) {
    setUnmeasurableBidiRowText(row, text, startOffset, mapping, 'grapheme-length')
    return
  }

  if (!adoptRenderedSingleTextPart(row, rendered)) {
    row.element.replaceChildren(...rendered.nodes)
    markRowBaseDomReplaced(row)
  } else if (row.hasTokenSpans) {
    markRowBaseDomReplaced(row)
  }
  setTextRenderMode(row, 'rendered')
  syncDirectRowChunk(row, text, startOffset, mapping, rendered.parts, rendered.textNode)
}

/**
 * Most non-simple lines still render as a single text part (no
 * control-character spans). When the row's current DOM is already exactly one
 * text node, adopt it: write `Text.data` in place and point the fresh parts at
 * the retained node. `replaceChildren` would tear down and rebuild the row's
 * layout objects on every recycle, for DOM-identical output.
 */
function adoptRenderedSingleTextPart(
  row: MountedVirtualizedTextRow,
  rendered: RenderedChunkParts,
): boolean {
  const part = rendered.parts[0]
  if (rendered.parts.length !== 1 || part?.kind !== 'text') return false
  if (!isSoleRowChild(row, row.textNode)) return false

  const existing = row.textNode
  if (existing.data !== rendered.textNode.data) existing.data = rendered.textNode.data

  const mutablePart = part as { node: Text }
  mutablePart.node = existing
  const mutableRendered = rendered as { textNode: Text }
  mutableRendered.textNode = existing
  return true
}

function isSoleRowChild(row: MountedVirtualizedTextRow, node: Text): boolean {
  if (node.parentNode !== row.element) return false
  return node.previousSibling === null && node.nextSibling === null
}

function reuseDirectRowText(
  row: MountedVirtualizedTextRow,
  text: string,
  startOffset: number,
  mapping: RowInlineMapping | null,
): boolean {
  if (row.text !== text) return false
  if (
    row.hasTokenSpans &&
    (row.textRenderMode === VirtualizedTextRenderMode.simple ||
      row.textRenderMode === VirtualizedTextRenderMode.rendered)
  ) {
    const chunk = row.chunks[0]
    if (!isReusableRenderedDirectChunk(row, chunk)) return false
    syncRowChunkOffsets(row, startOffset, mapping)
    return true
  }
  if (row.textRenderMode === VirtualizedTextRenderMode.simple) {
    syncSimpleDirectRowChunk(row, text, startOffset, mapping)
    return true
  }

  if (row.textRenderMode !== VirtualizedTextRenderMode.rendered) return false

  const chunk = row.chunks[0]
  if (!isReusableRenderedDirectChunk(row, chunk)) return false

  syncDirectRowChunk(row, text, startOffset, mapping, chunk.parts, chunk.textNode)
  return true
}

function syncDirectRowChunk(
  row: MountedVirtualizedTextRow,
  text: TextContent,
  startOffset: number,
  mapping: RowInlineMapping | null,
  parts: readonly VirtualizedTextChunkPart[] = createTextChunkParts(row.textNode, 0, text.length),
  textNode = row.textNode,
  mountedPaint = captureMountedPaint(parts),
): void {
  const chunk = {
    startOffset,
    endOffset: offsetForLocalIndex(mapping, startOffset, text.length, TransformBias.after),
    localStart: 0,
    localEnd: text.length,
    text,
    element: null,
    textNode,
    parts,
    mountedPaint,
  }
  updateMutableRowChunks(row, [chunk])
}

function captureMountedPaint(
  parts: readonly VirtualizedTextChunkPart[],
): EditorMountedChunkPaintJSON {
  const captured: Extract<EditorMountedChunkPaintJSON, { kind: 'replayable' }>['parts'][number][] =
    []
  for (const part of parts) {
    if (part.kind === 'widget') return { kind: 'unreplayable-widget' }
    if (part.kind === 'text') {
      captured.push({ kind: 'text', text: part.node.data })
      continue
    }

    captured.push({
      kind: 'control',
      text: part.element.textContent ?? '',
      widthCells: part.widthCells,
    })
  }

  return { kind: 'replayable', parts: captured }
}

function syncSimpleDirectRowChunk(
  row: MountedVirtualizedTextRow,
  text: string,
  startOffset: number,
  mapping: RowInlineMapping | null,
): void {
  const chunk = row.chunks[0]
  if (!isReusableSimpleDirectChunk(row, chunk)) {
    syncDirectRowChunk(row, text, startOffset, mapping)
    return
  }

  const mutableChunk = chunk as {
    startOffset: number
    endOffset: number
    localEnd: number
    text: string
    mountedPaint: EditorMountedChunkPaintJSON
  }
  mutableChunk.startOffset = startOffset
  // Chunk offsets are buffer offsets; with an inline mapping the display text is shorter than the
  // buffer span, and `startOffset + text.length` silently clips every token range to the display
  // length before the boundary math ever maps it.
  mutableChunk.endOffset = offsetForLocalIndex(
    mapping,
    startOffset,
    text.length,
    TransformBias.after,
  )
  mutableChunk.localEnd = text.length
  mutableChunk.text = text
  mutableChunk.mountedPaint = {
    kind: 'replayable',
    parts: [{ kind: 'text', text: chunk.textNode.data }],
  }

  const part = chunk.parts[0] as { localEnd: number }
  part.localEnd = text.length
  updateMutableRowChunks(row, row.chunks)
}

function isReusableSimpleDirectChunk(
  row: MountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk | undefined,
): chunk is VirtualizedTextChunk {
  if (!chunk) return false
  if (row.chunks.length !== 1) return false
  if (chunk.element !== null || chunk.textNode !== row.textNode) return false

  const part = chunk.parts[0]
  if (chunk.parts.length !== 1 || !part) return false
  return part.kind === 'text' && part.localStart === 0 && part.node === row.textNode
}

function isReusableRenderedDirectChunk(
  row: MountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk | undefined,
): chunk is VirtualizedTextChunk {
  if (!chunk) return false
  if (row.chunks.length !== 1) return false
  if (chunk.element !== null) return false
  if (chunk.localStart !== 0) return false
  return chunk.localEnd === row.text.length
}

function rowHasInlineAttachments(row: MountedVirtualizedTextRow): boolean {
  if (row.foldCollapsed) return true
  return row.hiddenCharactersKey.length > 0
}

/**
 * Which of the row's replacements need a box of their own — one that renders itself, one that only
 * asks to be styled apart from the text around it. The row's display columns are line-absolute in
 * the mapping, so a wrapped row only claims the runs that fall inside the slice it renders: a run
 * cut by a wrap boundary has no single box to be, and stays the text it stands for.
 */
function inlineRowRuns(mapping: RowInlineMapping | null, text: TextContent): InlineRowRuns {
  if (!mapping) return NO_INLINE_ROW_RUNS

  const widgets: InlineWidgetRun[] = []
  const classes: InlineClassRun[] = []
  for (const segment of mapping.line.segments) {
    if (segment.kind !== 'replacement' || segment.id === undefined) continue
    const { className, render } = segment
    if (!render && className === undefined) continue

    const fragment = segment.wrap === 'text'
    const start = segment.displayStartColumn - mapping.displayStartColumn
    const end = segment.displayEndColumn - mapping.displayStartColumn
    const localStart = fragment ? Math.max(0, start) : start
    const localEnd = fragment ? Math.min(text.length, end) : end
    // A run with no display column of its own would put both its boundaries on one x, leaving the
    // caret no side to stop on and the measured advance nothing to span.
    if (localStart < 0 || localEnd > text.length || localEnd <= localStart) continue

    const replacementId = segment.render ? (segment.key ?? segment.id) : segment.id
    const id = fragment
      ? `${replacementId}:${mapping.displayStartColumn + localStart}:${mapping.displayStartColumn + localEnd}`
      : replacementId
    const styling = className === undefined ? {} : { className }
    if (render)
      widgets.push({
        id,
        replacementId,
        fragment,
        displayText: text.slice(localStart, localEnd),
        displayStart: mapping.displayStartColumn + localStart - segment.displayStartColumn,
        localStart,
        localEnd,
        render,
        ...styling,
      })
    else if (className !== undefined)
      classes.push({
        id,
        localStart,
        localEnd,
        className,
        clippedStart: localStart > start,
        clippedEnd: localEnd < end,
      })
  }

  return { widgets, classes }
}

// Window boundaries expand around widgets so a replacement keeps one complete box.
function setInlineRunRowText(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  content: MeasuredText,
  startOffset: number,
  mapping: RowInlineMapping | null,
  runs: InlineRowRuns,
): void {
  const { text } = content
  const { window, layout } = inlineRowWindow(view, content, runs.widgets, mapping)
  const placements = runs.widgets
    .filter((run) => run.localStart < window.end && run.localEnd > window.start)
    .map((run) => inlineWidgetPlacement(view, run))
    .filter((placement) => placement !== null)
  if (view.disposed) return
  const classes = inlineClassesInWindow(runs.classes, window)
  const leftWidth = inlineRowPixelsBefore(view, content, layout, window.start)
  setLeftSpacerWidth(row, Math.round(leftWidth))
  const chunk = row.chunks[0]
  if (chunk && reusesInlineRunRowText(row, chunk, text, placements, classes, window)) {
    syncRowChunkOffsets(row, startOffset, mapping)
    return
  }

  const rendered = createInlineRunParts(
    row.element.ownerDocument,
    text,
    characterWidth(view),
    placements,
    classes,
    bidiTextNodeLength(view, content),
    window,
  )
  if (rendered.oversizedGrapheme) {
    setUnmeasurableBidiRowText(row, text, startOffset, mapping, 'grapheme-length')
    return
  }

  row.element.replaceChildren(row.leftSpacerElement, ...rendered.nodes)
  markRowBaseDomReplaced(row)
  setTextRenderMode(row, 'widget')
  updateMutableRowChunks(row, [
    {
      startOffset: offsetForLocalIndex(mapping, startOffset, window.start, TransformBias.before),
      endOffset: offsetForLocalIndex(mapping, startOffset, window.end, TransformBias.after),
      localStart: window.start,
      localEnd: window.end,
      text: sliceTextContent(text, window.start, window.end),
      element: null,
      textNode: rendered.textNode,
      parts: rendered.parts,
      mountedPaint: captureMountedPaint(rendered.parts),
    },
  ])
}

function inlineRowWindow(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  widgets: readonly InlineWidgetRun[],
  mapping: RowInlineMapping | null,
  snapshot = view.viewport.virtualizer.getSnapshot(),
): { window: HorizontalChunkWindow; layout: InlineRowPixelLayout | null } {
  if (!shouldChunkLine(view, content, true))
    return { window: { start: 0, end: content.text.length }, layout: null }
  measureUnobservedInlineWidgets(view, widgets)
  const layout = inlineRowPixelLayout(view, content, mapping)
  const window = horizontalChunkWindow(view, content, snapshot, widgets, layout)
  let start = window.start
  let end = window.end
  for (const run of widgets) {
    if (run.localStart >= end || run.localEnd <= start) continue
    start = Math.min(start, run.localStart)
    end = Math.max(end, run.localEnd)
  }
  return { window: { start, end }, layout }
}

function columnBeforeWidgetAdvances(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  widgets: readonly InlineWidgetRun[],
  column: number,
  bias: Exclude<TransformBias, 'nearest'>,
): number {
  let delta = 0
  const cellWidth = characterWidth(view)
  for (const widget of widgets) {
    const width = inlineWidgetMeasuredWidth(view, widget.id)
    if (width === null) continue
    const start = estimatedDisplayCellForColumn(content, widget.localStart, view.viewport.tabSize)
    if (column < start + delta) break
    const end = estimatedDisplayCellForColumn(content, widget.localEnd, view.viewport.tabSize)
    if (column <= start + delta + width / cellWidth)
      return bias === TransformBias.before ? start : end
    delta += width / cellWidth - (end - start)
  }
  return column - delta
}

function inlineClassesInWindow(
  classes: readonly InlineClassRun[],
  window: HorizontalChunkWindow,
): InlineClassRun[] {
  return classes
    .filter((run) => run.localStart < window.end && run.localEnd > window.start)
    .map((run) => ({
      ...run,
      localStart: Math.max(window.start, run.localStart),
      localEnd: Math.min(window.end, run.localEnd),
      clippedStart: run.clippedStart || run.localStart < window.start,
      clippedEnd: run.clippedEnd || run.localEnd > window.end,
    }))
}

/**
 * The row's text, with every styled run boxed in a span of its own. The parts still point at the
 * text nodes inside those boxes, so a column inside a run measures, hit-tests and paints exactly as
 * one outside it does — the box changes what the run looks like, not what it is.
 */
function createInlineRunParts(
  document: Document,
  text: TextContent,
  cellWidth: number,
  placements: readonly InlineWidgetPlacement[],
  classes: readonly InlineClassRun[],
  maxTextNodeLength: number,
  window: HorizontalChunkWindow,
): RenderedChunkParts {
  if (
    Number.isFinite(maxTextNodeLength) &&
    hasOversizedGrapheme(text.slice(window.start, window.end), maxTextNodeLength)
  ) {
    return {
      nodes: [],
      parts: [],
      textNode: document.createTextNode(''),
      oversizedGrapheme: true,
    }
  }

  const nodes: Node[] = []
  const parts: VirtualizedTextChunkPart[] = []
  let cursor = window.start

  for (const run of classes) {
    appendInlineRunSlice(
      document,
      nodes,
      parts,
      text,
      cursor,
      run.localStart,
      cellWidth,
      placements,
      maxTextNodeLength,
    )
    appendInlineClassRun(document, nodes, parts, text, run, cellWidth, maxTextNodeLength)
    cursor = run.localEnd
  }

  appendInlineRunSlice(
    document,
    nodes,
    parts,
    text,
    cursor,
    window.end,
    cellWidth,
    placements,
    maxTextNodeLength,
  )
  return {
    nodes,
    parts,
    textNode: firstRowTextNode(parts) ?? document.createTextNode(''),
    oversizedGrapheme: false,
  }
}

function appendInlineRunSlice(
  document: Document,
  nodes: Node[],
  parts: VirtualizedTextChunkPart[],
  text: TextContent,
  localStart: number,
  localEnd: number,
  cellWidth: number,
  placements: readonly InlineWidgetPlacement[],
  maxTextNodeLength: number,
): void {
  if (localEnd <= localStart) return

  const rendered = createRenderedChunkParts(
    document,
    sliceTextContent(text, localStart, localEnd),
    localStart,
    cellWidth,
    placements.filter(
      (placement) => placement.localStart >= localStart && placement.localEnd <= localEnd,
    ),
    maxTextNodeLength,
  )
  nodes.push(...rendered.nodes)
  parts.push(...rendered.parts)
}

function appendInlineClassRun(
  document: Document,
  nodes: Node[],
  parts: VirtualizedTextChunkPart[],
  text: TextContent,
  run: InlineClassRun,
  cellWidth: number,
  maxTextNodeLength: number,
): void {
  const boxed = createRenderedChunkParts(
    document,
    text.slice(run.localStart, run.localEnd),
    run.localStart,
    cellWidth,
    [],
    maxTextNodeLength,
  )
  const element = document.createElement('span')
  element.className = run.className
  element.dataset.editorInlineRun = run.id
  const clip = inlineClassClip(run)
  if (clip) element.dataset.editorInlineClip = clip
  element.append(...boxed.nodes)

  nodes.push(element)
  parts.push(...boxed.parts)
}

function firstRowTextNode(parts: readonly VirtualizedTextChunkPart[]): Text | null {
  for (const part of parts) {
    if (part.kind === 'text') return part.node
  }

  return null
}

/**
 * Reuse is what keeps a widget out of the DOM churn a scroll frame otherwise causes, so it asks the
 * row itself rather than a key: the mounted nodes are still where this row put them, in the columns
 * these runs claim. A node another row has since taken fails on its parent.
 */
function reusesInlineRunRowText(
  row: MountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  text: TextContent,
  placements: readonly InlineWidgetPlacement[],
  classes: readonly InlineClassRun[],
  window: HorizontalChunkWindow,
): boolean {
  if (
    row.text !== text ||
    row.textRenderMode !== VirtualizedTextRenderMode.widget ||
    row.chunks.length !== 1
  )
    return false
  if (chunk.localStart !== window.start || chunk.localEnd !== window.end) return false

  const mounted = chunk.parts.filter((part) => part.kind === 'widget')
  if (mounted.length !== placements.length) return false

  const reused = placements.every((placement, index) => {
    const part = mounted[index]
    if (!part || part.element !== placement.element) return false
    if (part.localStart !== placement.localStart || part.localEnd !== placement.localEnd)
      return false
    return part.element.parentNode === row.element
  })

  return reused && reusesInlineClassRuns(row, chunk, classes)
}

/**
 * A box is rebuilt rather than remounted, so all that has to still hold is which run it was built
 * for: everything else about it is the text the row has already been found to be painting.
 */
function reusesInlineClassRuns(
  row: MountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  classes: readonly InlineClassRun[],
): boolean {
  const boxes = inlineClassRunElements(row, chunk)
  if (boxes.length !== classes.length) return false

  return classes.every((run, index) => {
    const box = boxes[index]!
    return (
      box.element.dataset.editorInlineRun === run.id &&
      box.element.className === run.className &&
      box.start === run.localStart &&
      box.end === run.localEnd &&
      (box.element.dataset.editorInlineClip ?? '') === inlineClassClip(run)
    )
  })
}

function inlineClassClip(run: InlineClassRun): string {
  if (run.clippedStart) return run.clippedEnd ? 'start end' : 'start'
  return run.clippedEnd ? 'end' : ''
}

function inlineClassRunElements(row: MountedVirtualizedTextRow, chunk: VirtualizedTextChunk) {
  const boxes: { element: HTMLElement; start: number; end: number }[] = []
  for (const part of chunk.parts) {
    if (part.kind === 'widget') continue
    const node = part.kind === 'text' ? part.node.parentElement : part.element
    const parent = node?.closest<HTMLElement>('[data-editor-inline-run]')
    if (!parent || !row.element.contains(parent)) continue
    const previous = boxes.at(-1)
    if (previous?.element === parent) previous.end = part.localEnd
    else boxes.push({ element: parent, start: part.localStart, end: part.localEnd })
  }
  return boxes
}

function setChunkedRowText(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  content: MeasuredText,
  startOffset: number,
  mapping: RowInlineMapping | null,
  snapshot: FixedRowVirtualizerSnapshot,
): void {
  const { text } = content
  const window = horizontalChunkWindow(view, content, snapshot)
  const leftSpacerWidth = Math.round(textPixelsBeforeColumn(view, content, window.start))
  setLeftSpacerWidth(row, leftSpacerWidth)
  if (reuseRowChunks(view, row, text, window, startOffset, mapping)) return

  const chunks = createRowChunks(view, text, window, startOffset, mapping)
  const elements = chunks
    .map((chunk) => chunk.element)
    .filter((element): element is HTMLSpanElement => element !== null)
  row.element.dataset.editorVirtualWindowStart = String(window.start)
  row.element.dataset.editorVirtualWindowEnd = String(window.end)
  row.element.replaceChildren(row.leftSpacerElement, ...elements)
  markRowBaseDomReplaced(row)
  setTextRenderMode(row, 'chunked')
  updateMutableRowChunks(row, chunks)
}

function reuseRowChunks(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  text: TextContent,
  window: HorizontalChunkWindow,
  startOffset: number,
  mapping: RowInlineMapping | null,
): boolean {
  if (row.textRenderMode !== VirtualizedTextRenderMode.chunked) return false
  if (row.chunks[0]?.localStart !== window.start) return false
  if (row.chunks.at(-1)?.localEnd !== window.end) return false

  let rebuiltCount = 0
  for (const chunk of row.chunks) {
    if (chunk.element === null) return false
    if (updateRowChunk(view, row, chunk, chunk.element, text, startOffset, mapping)) {
      rebuiltCount += 1
    }
  }

  if (rebuiltCount > 0) {
    if (rebuiltCount === row.chunks.length) markRowBaseDomReplaced(row)
    else markRowPartialBaseDomReplaced(row)
  }
  updateMutableRowChunks(row, row.chunks)
  return true
}

function updateRowChunk(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  element: HTMLSpanElement,
  text: TextContent,
  startOffset: number,
  mapping: RowInlineMapping | null,
): boolean {
  const mutableChunk = chunk as {
    startOffset: number
    endOffset: number
    text: string
    parts: readonly VirtualizedTextChunkPart[]
    textNode: Text
    mountedPaint: EditorMountedChunkPaintJSON
  }
  mutableChunk.startOffset = offsetForLocalIndex(
    mapping,
    startOffset,
    chunk.localStart,
    TransformBias.before,
  )
  mutableChunk.endOffset = offsetForLocalIndex(
    mapping,
    startOffset,
    chunk.localEnd,
    TransformBias.after,
  )
  const chunkText = text.slice(chunk.localStart, chunk.localEnd)
  if (chunkText === chunk.text) {
    refreshChunkControlWidths(view, chunk)
    return false
  }

  const paint = row.hasTokenSpans ? null : patchSimpleChunkText(chunk, chunkText)
  mutableChunk.text = chunkText
  if (paint !== null) {
    mutableChunk.mountedPaint = paint
    return false
  }

  const rendered = createRowChunkParts(view, chunkText, chunk.localStart)
  element.replaceChildren(...rendered.nodes)
  mutableChunk.parts = rendered.parts
  mutableChunk.textNode = rendered.textNode
  mutableChunk.mountedPaint = captureMountedPaint(rendered.parts)
  return true
}

function refreshChunkControlWidths(
  view: VirtualizedTextViewInternal,
  chunk: VirtualizedTextChunk,
): void {
  for (const part of chunk.parts) {
    if (part.kind !== 'control') continue
    setStyleValue(part.element, 'width', `${part.widthCells * characterWidth(view)}px`)
  }
}

function patchSimpleChunkText(
  chunk: VirtualizedTextChunk,
  text: string,
): EditorMountedChunkPaintJSON | null {
  if (!isSimpleRowText(chunk.text) || !isSimpleRowText(text)) return null
  const paint = chunk.mountedPaint
  if (paint.kind !== 'replayable') return null

  let changedPaint: (typeof paint.parts)[number][] | null = null
  for (let index = 0; index < chunk.parts.length; index += 1) {
    const part = chunk.parts[index]!
    if (part.kind !== 'text') return null
    const partText = text.slice(
      part.localStart - chunk.localStart,
      part.localEnd - chunk.localStart,
    )
    if (part.node.data === partText) continue

    part.node.data = partText
    changedPaint ??= paint.parts.slice()
    changedPaint[index] = { kind: 'text', text: partText }
  }

  return changedPaint === null ? paint : { kind: 'replayable', parts: changedPaint }
}

function createRowChunks(
  view: VirtualizedTextViewInternal,
  text: TextContent,
  window: HorizontalChunkWindow,
  startOffset: number,
  mapping: RowInlineMapping | null,
): VirtualizedTextChunk[] {
  const chunks: VirtualizedTextChunk[] = []
  const simple = isSimpleRowText(text)
  let localStart = window.start
  while (localStart < window.end) {
    const targetEnd = Math.min(localStart + view.viewport.longLineChunkSize, window.end)
    const localEnd = simple ? targetEnd : graphemeChunkEnd(text, targetEnd)
    chunks.push(createRowChunk(view, text, localStart, localEnd, startOffset, mapping))
    localStart = localEnd
  }
  return chunks
}

function graphemeChunkEnd(text: TextContent, target: number): number {
  if (target >= text.length) return text.length
  const start = previousGraphemeBoundary(text, target)
  return nextGraphemeBoundary(text, start)
}

function createRowChunk(
  view: VirtualizedTextViewInternal,
  text: TextContent,
  localStart: number,
  localEnd: number,
  startOffset: number,
  mapping: RowInlineMapping | null,
): VirtualizedTextChunk {
  const element = view.scrollElement.ownerDocument.createElement('span')
  const chunkText = text.slice(localStart, localEnd)
  const rendered = createRowChunkParts(view, chunkText, localStart)

  element.className = 'editor-virtualized-row-chunk'
  element.dataset.editorVirtualChunkStart = String(localStart)
  element.dataset.editorVirtualChunkEnd = String(localEnd)
  element.append(...rendered.nodes)

  return {
    startOffset: offsetForLocalIndex(mapping, startOffset, localStart, TransformBias.before),
    endOffset: offsetForLocalIndex(mapping, startOffset, localEnd, TransformBias.after),
    localStart,
    localEnd,
    text: chunkText,
    element,
    textNode: rendered.textNode,
    parts: rendered.parts,
    mountedPaint: captureMountedPaint(rendered.parts),
  }
}

function createRowChunkParts(
  view: VirtualizedTextViewInternal,
  text: string,
  localStart: number,
): RenderedChunkParts {
  return createSplitTextChunkParts(
    view.scrollElement.ownerDocument,
    text,
    localStart,
    characterWidth(view),
  )
}

// Bound browser text-node scans without splitting grapheme clusters.
function createSplitTextChunkParts(
  document: Document,
  text: string,
  localStart: number,
  characterWidth: number,
): RenderedChunkParts {
  if (!isSimpleRowText(text))
    return createRenderedChunkParts(document, text, localStart, characterWidth)

  const nodeCount = Math.max(1, Math.ceil(text.length / MAX_ROW_TEXT_NODE_LENGTH))
  const nodes: Text[] = []
  const parts: VirtualizedTextChunkPart[] = []

  for (let index = 0; index < nodeCount; index += 1) {
    const start = index * MAX_ROW_TEXT_NODE_LENGTH
    const end = Math.min(start + MAX_ROW_TEXT_NODE_LENGTH, text.length)
    const node = document.createTextNode(text.slice(start, end))
    nodes.push(node)
    parts.push({
      kind: 'text',
      localStart: localStart + start,
      localEnd: localStart + end,
      node,
    })
  }

  return { nodes, parts, textNode: nodes[0]!, oversizedGrapheme: false }
}

function bidiTextNodeLength(view: VirtualizedTextViewInternal, content: MeasuredText): number {
  if (memoizedContainsRTL(view, content)) return MAX_ROW_TEXT_NODE_LENGTH
  return Number.POSITIVE_INFINITY
}

function bidiMeasurementRefusal(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
): BidiMeasurementRefusal | null {
  const { text } = content
  if (text.length <= MAX_ROW_TEXT_NODE_LENGTH) return null
  if (!memoizedContainsRTL(view, content)) return null
  if (text.length >= BIDI_LINE_MEASUREMENT_CEILING) return 'line-length'
  return null
}

function hasOversizedGrapheme(text: string, maxLength: number): boolean {
  if (!Number.isFinite(maxLength)) return false

  for (const segment of segmentGraphemes(text)) {
    if (segment.segment.length > maxLength) return true
  }
  return false
}

function setUnmeasurableBidiRowText(
  row: MountedVirtualizedTextRow,
  text: TextContent,
  startOffset: number,
  mapping: RowInlineMapping | null,
  refusal: BidiMeasurementRefusal,
): void {
  const document = row.element.ownerDocument
  const element = document.createElement('span')
  const startEndpoint = document.createElement('span')
  const endEndpoint = document.createElement('span')
  element.className = 'editor-virtualized-bidi-ceiling'
  element.dataset.editorBidiLineLength = String(text.length)
  element.dataset.editorBidiMeasurementRefusal = refusal
  startEndpoint.dataset.editorBidiEndpoint = 'start'
  startEndpoint.textContent = '…'
  endEndpoint.dataset.editorBidiEndpoint = 'end'
  endEndpoint.textContent = bidiMeasurementRefusalLabel(refusal)
  element.append(startEndpoint, endEndpoint)
  setLeftSpacerWidth(row, 0)
  row.element.replaceChildren(element)
  markRowBaseDomReplaced(row)
  setTextRenderMode(row, 'widget')
  syncDirectRowChunk(
    row,
    text,
    startOffset,
    mapping,
    [
      {
        kind: 'widget',
        localStart: 0,
        localEnd: 0,
        element: startEndpoint,
      },
      {
        kind: 'widget',
        localStart: text.length,
        localEnd: text.length,
        element: endEndpoint,
      },
    ],
    document.createTextNode(''),
    {
      kind: 'replayable',
      parts: [
        { kind: 'refusal', text: startEndpoint.textContent ?? '' },
        { kind: 'refusal', text: endEndpoint.textContent ?? '' },
      ],
    },
  )
  setCoreBidiRefusal(row, true)
}

function bidiMeasurementRefusalLabel(refusal: BidiMeasurementRefusal): string {
  if (refusal === 'grapheme-length') {
    return ` BiDi grapheme exceeds the ${MAX_ROW_TEXT_NODE_LENGTH}-unit geometry ceiling`
  }
  return ` BiDi line exceeds the ${BIDI_LINE_MEASUREMENT_CEILING}-unit geometry ceiling`
}

export function rowChunkKey(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  snapshot = view.viewport.virtualizer.getSnapshot(),
  mapping: RowInlineMapping | null = null,
): string {
  if (!shouldChunkLine(view, content, hasInlineRowBoxes(mapping, content.text.length)))
    return 'direct'

  // Only the aligned window bounds describe what the row rendered. Folding the raw scroll position
  // or viewport width in would invalidate the row — and the geometry measured for it — on every
  // pixel of horizontal scroll, even though the mounted chunks are identical.
  const widgets = inlineRowRuns(mapping, content.text).widgets
  const { window } = inlineRowWindow(view, content, widgets, mapping, snapshot)
  return `${window.start}:${window.end}`
}

function horizontalChunkWindow(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  snapshot = view.viewport.virtualizer.getSnapshot(),
  widgets: readonly InlineWidgetRun[] = [],
  layout: InlineRowPixelLayout | null = null,
): HorizontalChunkWindow {
  if (view.viewport.scrollMode === VirtualizedTextViewScrollMode.content)
    return { start: 0, end: content.text.length }
  const glyphs = layout?.glyphs ?? view.viewport.glyphs
  if (glyphs) return proportionalChunkWindow(view, content, snapshot, glyphs, layout)
  const { text } = content
  const viewportColumns = horizontalViewportColumns(view, snapshot.viewportWidth)
  const leftColumn = Math.max(
    0,
    Math.floor(horizontalTextScrollLeft(view, snapshot.scrollLeft) / characterWidth(view)),
  )
  const startColumn = Math.max(0, leftColumn - view.viewport.horizontalOverscanColumns)
  const endColumn = leftColumn + viewportColumns + view.viewport.horizontalOverscanColumns
  const startBufferColumn = bufferColumnForEstimatedColumn(
    content,
    columnBeforeWidgetAdvances(view, content, widgets, startColumn, TransformBias.before),
    TransformBias.before,
    view.viewport.tabSize,
  )
  const endBufferColumn = bufferColumnForEstimatedColumn(
    content,
    columnBeforeWidgetAdvances(view, content, widgets, endColumn, TransformBias.after),
    TransformBias.after,
    view.viewport.tabSize,
  )
  const start = alignChunkStart(startBufferColumn, view.viewport.longLineChunkSize)
  const end = alignChunkEnd(Math.min(text.length, endBufferColumn), view.viewport.longLineChunkSize)

  const clampedEnd = clamp(end, start, text.length)
  if (isSimpleRowText(content)) return { start, end: clampedEnd }
  return {
    start: start === 0 ? 0 : previousGraphemeBoundary(text, start + 1),
    end: graphemeChunkEnd(text, clampedEnd),
  }
}

/**
 * The window a scroll offset reaches along a row in a proportional face, found from measured
 * advances: column arithmetic would mount text far from where the spacer puts the viewport.
 */
function proportionalChunkWindow(
  view: VirtualizedTextViewInternal,
  content: MeasuredText,
  snapshot: FixedRowVirtualizerSnapshot,
  glyphs: GlyphAdvances,
  layout: InlineRowPixelLayout | null,
): HorizontalChunkWindow {
  const { text } = content
  const left = horizontalTextScrollLeft(view, snapshot.scrollLeft)
  const overscan = view.viewport.horizontalOverscanColumns * characterWidth(view)
  const right =
    left +
    Math.max(0, snapshot.viewportWidth - visibleGutterWidth(view, snapshot.scrollLeft)) +
    overscan
  const columnAt = (pixels: number, bias: Exclude<TransformBias, 'nearest'>) =>
    layout
      ? layout.widths.columnAt(pixels, bias)
      : columnAtPixels(text, pixels, glyphs, view.viewport.tabSize, bias)
  const startColumn = columnAt(left - overscan, TransformBias.before)
  const endColumn = columnAt(right, TransformBias.after)
  const start = alignChunkStart(startColumn, view.viewport.longLineChunkSize)
  const end = clamp(alignChunkEnd(endColumn, view.viewport.longLineChunkSize), start, text.length)
  if (isSimpleRowText(content)) return { start, end }
  return {
    start: start === 0 ? 0 : previousGraphemeBoundary(text, start + 1),
    end: graphemeChunkEnd(text, end),
  }
}

function bufferColumnForEstimatedColumn(
  content: MeasuredText,
  visualColumn: number,
  bias: Exclude<TransformBias, 'nearest'>,
  tabSize: number,
): number {
  if (isSimpleRowText(content))
    return visualColumnToBufferColumn(content, visualColumn, bias, tabSize)
  return estimatedColumnToBufferColumn(content, visualColumn, bias, tabSize)
}

export function horizontalViewportColumns(
  view: VirtualizedTextViewInternal,
  viewportWidth = view.viewport.virtualizer.getSnapshot().viewportWidth,
  wrapEnabled = view.viewport.wrapEnabled,
): number {
  if (viewportWidth === 0) return view.rows.model.wrapColumn ?? 1

  const inset = wrapEnabled ? gutterWidth(view) : visibleGutterWidth(view)
  const width = Math.max(0, viewportWidth - inset)
  if (wrapEnabled) return Math.max(1, Math.floor(width / characterWidth(view)) - 1)
  return Math.max(1, Math.ceil(width / characterWidth(view)))
}

function horizontalTextScrollLeft(
  view: VirtualizedTextViewInternal,
  scrollLeft = view.viewport.virtualizer.getSnapshot().scrollLeft,
): number {
  return Math.max(0, scrollLeft - gutterWidth(view))
}

export function horizontalWindowKey(
  view: VirtualizedTextViewInternal,
  items: readonly FixedRowVirtualItem[],
  snapshot: FixedRowVirtualizerSnapshot,
): string {
  // Same reasoning as `rowChunkKey`: the render pass only has work to do once a chunked row's
  // window actually shifts, so the key is the windows themselves rather than the scroll offset
  // they were derived from. Rows that are not chunked contribute nothing — horizontal scroll never
  // changes what they render.
  let key = ''
  for (const item of items) {
    const content = lineContent(view, item.index)
    const mapping = rowInlineMappingForDisplayRow(view.rows.model.projection.getRow(item.index))
    if (!shouldChunkLine(view, content, hasInlineRowBoxes(mapping, content.text.length))) continue
    const widgets = inlineRowRuns(mapping, content.text).widgets
    const { window } = inlineRowWindow(view, content, widgets, mapping, snapshot)
    key += `${item.index}:${window.start}:${window.end}|`
  }

  return key === '' ? 'direct' : key
}

function setTextRenderMode(
  row: MountedVirtualizedTextRow,
  textRenderMode: VirtualizedTextRenderMode,
): void {
  const wasChunked = row.textRenderMode === VirtualizedTextRenderMode.chunked
  const mutable = row as { textRenderMode: VirtualizedTextRenderMode }
  mutable.textRenderMode = textRenderMode
  if (!wasChunked || textRenderMode === VirtualizedTextRenderMode.chunked) return
  delete row.element.dataset.editorVirtualWindowStart
  delete row.element.dataset.editorVirtualWindowEnd
}

function setLeftSpacerWidth(row: MountedVirtualizedTextRow, width: number): void {
  const mutable = row as { leftSpacerWidth: number }
  mutable.leftSpacerWidth = width
  row.leftSpacerElement.style.width = `${width}px`
}

function setCoreBidiRefusal(row: MountedVirtualizedTextRow, active: boolean): void {
  const mutable = row as { coreBidiRefusal: boolean }
  mutable.coreBidiRefusal = active
}

function markRowBaseDomReplaced(row: MountedVirtualizedTextRow): void {
  const mutable = row as { hasTokenSpans: boolean; baseDomRevision: number }
  mutable.hasTokenSpans = false
  mutable.baseDomRevision += 1
}

function markRowPartialBaseDomReplaced(row: MountedVirtualizedTextRow): void {
  const mutable = row as { baseDomRevision: number }
  mutable.baseDomRevision += 1
}
