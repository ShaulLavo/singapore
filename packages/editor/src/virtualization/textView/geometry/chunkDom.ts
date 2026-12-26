import { isHtmlElement } from '../../../dom'
import { type TextContent, segmentGraphemes, TransformBias } from '@singapore-editor/core'
import {
  controlCharacterInfo,
  oneCellControlCharacterLabel,
  type ControlCharacterInfo,
} from '@singapore-editor/core/internals'

import { clamp } from '../../../style-utils'
import {
  rowLocalIndexForOffset,
  rowOffsetForLocalIndex,
} from '../../virtualizedTextViewInlineMapping'
import type {
  ReadonlyMountedVirtualizedTextRow,
  VirtualizedTextChunk,
  VirtualizedTextChunkPart,
  VirtualizedTextChunkTextPart,
} from '../../virtualizedTextViewTypes'
import { RangeEdge } from '../../../text/rangeEdge'

const CONTROL_CHARACTER_CLASS = 'editor-virtualized-control-character'

// These are exactly the code units the renderer replaces with visible labels or fixed-width boxes.
// oxlint-disable-next-line eslint/no-control-regex
const RENDERED_CONTROL_CHARACTER = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/

export type DomBoundary = {
  readonly node: Node
  readonly offset: number
}

export type RenderedChunkParts = {
  readonly nodes: readonly Node[]
  readonly parts: readonly VirtualizedTextChunkPart[]
  readonly textNode: Text
  readonly oversizedGrapheme: boolean
}

/** Where a mounted inline replacement sits in a row's rendered text, in row-local indices. */
export type InlineWidgetPlacement = {
  readonly localStart: number
  readonly localEnd: number
  readonly element: HTMLSpanElement
}

export function createTextChunkParts(
  node: Text,
  localStart: number,
  localEnd: number,
): readonly VirtualizedTextChunkTextPart[] {
  return [
    {
      kind: 'text',
      localStart,
      localEnd,
      node,
    },
  ]
}

export function createRenderedChunkParts(
  document: Document,
  text: TextContent,
  localStart: number,
  cellWidth: number,
  widgets: readonly InlineWidgetPlacement[] = [],
  maxTextNodeLength = Number.POSITIVE_INFINITY,
): RenderedChunkParts {
  const parts: VirtualizedTextChunkPart[] = []
  const nodes: Node[] = []
  let cursor = 0

  for (const widget of widgets) {
    const start = widget.localStart - localStart
    const fitsTextNodeBound = appendRenderedText(
      document,
      parts,
      nodes,
      text.slice(cursor, start),
      localStart + cursor,
      cellWidth,
      maxTextNodeLength,
    )
    if (!fitsTextNodeBound) return oversizedRenderedChunkParts(document)

    nodes.push(widget.element)
    parts.push({
      kind: 'widget',
      localStart: widget.localStart,
      localEnd: widget.localEnd,
      element: widget.element,
    })
    cursor = widget.localEnd - localStart
  }

  const fitsTextNodeBound = appendRenderedText(
    document,
    parts,
    nodes,
    text.slice(cursor),
    localStart + cursor,
    cellWidth,
    maxTextNodeLength,
  )
  if (!fitsTextNodeBound) return oversizedRenderedChunkParts(document)

  return {
    nodes,
    parts,
    textNode: firstTextNode(parts) ?? document.createTextNode(''),
    oversizedGrapheme: false,
  }
}

function appendRenderedText(
  document: Document,
  parts: VirtualizedTextChunkPart[],
  nodes: Node[],
  text: string,
  localStart: number,
  cellWidth: number,
  maxTextNodeLength: number,
): boolean {
  if (!RENDERED_CONTROL_CHARACTER.test(text)) {
    return appendTextParts(document, parts, nodes, localStart, text, maxTextNodeLength)
  }

  let run = ''
  let runStart = localStart
  let index = 0

  while (index < text.length) {
    const code = text.charCodeAt(index)
    const oneCell = oneCellControlCharacterLabel(code)
    if (oneCell !== null) {
      run += oneCell
      index += 1
      continue
    }

    const control = controlCharacterInfo(code)
    if (!control) {
      run += text[index]!
      index += 1
      continue
    }

    if (!appendTextParts(document, parts, nodes, runStart, run, maxTextNodeLength)) return false

    run = ''
    index += 1
    appendControlPart(document, parts, nodes, localStart + index - 1, control, cellWidth)
    runStart = localStart + index
  }

  return appendTextParts(document, parts, nodes, runStart, run, maxTextNodeLength)
}

function oversizedRenderedChunkParts(document: Document): RenderedChunkParts {
  return {
    nodes: [],
    parts: [],
    textNode: document.createTextNode(''),
    oversizedGrapheme: true,
  }
}

export function createDomRangeForChunkLocalRange(
  document: Document,
  chunk: VirtualizedTextChunk,
  localStart: number,
  localEnd: number,
): Range | null {
  const startLocal = clampChunkLocal(chunk, localStart)
  const endLocal = clampChunkLocal(chunk, localEnd)
  if (endLocal <= startLocal) return null
  const startBoundary = domBoundaryForChunkLocalOffset(chunk, startLocal)
  const endBoundary = domBoundaryForChunkLocalOffset(chunk, endLocal, TransformBias.before)
  if (!startBoundary || !endBoundary) return null
  const start = normalizedRangeBoundary(startBoundary, 'start')
  const end = normalizedRangeBoundary(endBoundary, 'end')
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  return range
}

export function createDomRangeForChunkRange(
  document: Document,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  start: number,
  end: number,
  purpose: 'geometry' | 'highlight' = 'geometry',
): Range | null {
  const boundaries = domBoundariesForChunkRange(row, chunk, start, end, purpose)
  if (!boundaries) return null

  const range = document.createRange()
  range.setStart(boundaries.start.node, boundaries.start.offset)
  range.setEnd(boundaries.end.node, boundaries.end.offset)
  return range
}

export function createStaticRangeForChunkRange(
  document: Document,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  start: number,
  end: number,
): StaticRange | null {
  const boundaries = domBoundariesForChunkRange(row, chunk, start, end, 'highlight')
  const StaticRangeConstructor = document.defaultView?.StaticRange
  if (!boundaries || !StaticRangeConstructor) return null

  return new StaticRangeConstructor({
    endContainer: boundaries.end.node,
    endOffset: boundaries.end.offset,
    startContainer: boundaries.start.node,
    startOffset: boundaries.start.offset,
  })
}

function domBoundariesForChunkRange(
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  start: number,
  end: number,
  purpose: 'geometry' | 'highlight',
): { readonly start: DomBoundary; readonly end: DomBoundary } | null {
  if (end <= start) return null
  if (end <= chunk.startOffset || start >= chunk.endOffset) return null

  const localStart = clampChunkLocal(
    chunk,
    rowLocalIndexForOffset(row, start, TransformBias.before),
  )
  const localEnd = clampChunkLocal(chunk, rowLocalIndexForOffset(row, end, TransformBias.after))
  if (purpose === 'highlight' && localEnd <= localStart) return null
  const startBoundary = domBoundaryForChunkLocalOffset(chunk, localStart)
  const endBoundary = domBoundaryForChunkLocalOffset(
    chunk,
    localEnd,
    purpose === 'highlight' ? TransformBias.before : TransformBias.after,
  )
  if (!startBoundary || !endBoundary) return null
  if (purpose === 'geometry') return { end: endBoundary, start: startBoundary }

  return {
    end: normalizedRangeBoundary(endBoundary, 'end'),
    start: normalizedRangeBoundary(startBoundary, 'start'),
  }
}

// Keep native highlights and snapshot capture bounded by the text they cover.
function normalizedRangeBoundary(boundary: DomBoundary, side: 'start' | 'end'): DomBoundary {
  if (boundary.node.nodeType === 3) return boundary
  const child = boundary.node.childNodes[boundary.offset - (side === RangeEdge.end ? 1 : 0)]
  if (!child) return boundary
  if (child.nodeType === 3) {
    const text = child as Text
    return { node: text, offset: side === RangeEdge.start ? 0 : text.length }
  }
  const walker = child.ownerDocument!.createTreeWalker(child, 4)
  let covered: Text | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node as Text).length) continue
    covered = node as Text
    if (side === RangeEdge.start) break
  }
  if (!covered) return boundary
  return { node: covered, offset: side === RangeEdge.start ? 0 : covered.length }
}

export function domBoundaryForOffset(
  row: ReadonlyMountedVirtualizedTextRow,
  offset: number,
): DomBoundary | null {
  return domBoundaryForRowLocalOffset(row, rowLocalIndexForOffset(row, offset))
}

export function domBoundaryForRowLocalOffset(
  row: ReadonlyMountedVirtualizedTextRow,
  localOffset: number,
): DomBoundary | null {
  const local = clamp(localOffset, 0, row.text.length)
  const chunk = chunkForLocalOffset(row, local)
  if (!chunk) return null
  return domBoundaryForChunkLocalOffset(chunk, local)
}

export function localOffsetFromDomBoundary(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
  offset: number,
): number | null {
  const textPart = textPartForNode(row, node)
  if (textPart) return textPart.localStart + clamp(offset, 0, textPart.node.length)
  if (!isHtmlElement(node)) return null
  if (!row.element.contains(node) && node !== row.element) return null
  const mountedStart = row.chunks[0]?.localStart ?? 0
  const mountedEnd = row.chunks.at(-1)?.localEnd ?? row.text.length
  if (node === row.element && offset <= 0) return mountedStart
  if (node === row.element && offset >= node.childNodes.length) return mountedEnd

  const chunk = chunkForElement(row, node)
  if (chunk && offset <= 0) return chunk.localStart
  if (chunk && offset >= node.childNodes.length) return chunk.localEnd

  const part = partAtElementChildBoundary(row, node, offset)
  if (part) return part.localStart
  if (node !== row.element) {
    const trailing = lastPartInElement(row, node)
    if (trailing) return trailing.localEnd
  }
  return mountedEnd
}

export function offsetFromDomBoundary(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
  offset: number,
): number | null {
  const textOffset = offsetFromTextPartBoundary(row, node, offset)
  if (textOffset !== null) return textOffset

  const controlOffset = offsetFromControlPartBoundary(row, node, offset)
  if (controlOffset !== null) return controlOffset

  const widgetOffset = offsetFromInlineWidgetBoundary(row, node, offset)
  if (widgetOffset !== null) return widgetOffset

  return offsetFromElementBoundary(row, node, offset)
}

/**
 * A replacement stands for its whole source span, so a boundary the browser found somewhere in the
 * rendered node — a double-click reaching into an image's alt text, a drag that ended over it —
 * resolves to an edge of the span rather than to whatever the row ends in.
 */
function offsetFromInlineWidgetBoundary(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
  offset: number,
): number | null {
  const part = inlineWidgetPartForNode(row, node)
  if (!part) return null
  if (node === part.element && offset > 0) return rowOffsetForLocalIndex(row, part.localEnd)

  return rowOffsetForLocalIndex(row, part.localStart)
}

function inlineWidgetPartForNode(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
): Extract<VirtualizedTextChunkPart, { readonly kind: 'widget' }> | null {
  for (const chunk of row.chunks) {
    const part = chunk.parts.find((candidate) => {
      if (candidate.kind !== 'widget') return false
      return candidate.element === node || candidate.element.contains(node)
    })
    if (part?.kind === 'widget') return part
  }

  return null
}

const clampChunkLocal = (chunk: VirtualizedTextChunk, local: number): number =>
  clamp(local, chunk.localStart, chunk.localEnd)

export function renderedPartNode(part: VirtualizedTextChunkPart): Node {
  if (part.kind === 'text') return part.node
  return part.element
}

function appendTextPart(
  document: Document,
  parts: VirtualizedTextChunkPart[],
  nodes: Node[],
  localStart: number,
  text: string,
): void {
  if (text.length === 0) return

  const node = document.createTextNode(text)
  nodes.push(node)
  parts.push({
    kind: 'text',
    localStart,
    localEnd: localStart + text.length,
    node,
  })
}

function appendTextParts(
  document: Document,
  parts: VirtualizedTextChunkPart[],
  nodes: Node[],
  localStart: number,
  text: string,
  maxTextNodeLength: number,
): boolean {
  if (text.length === 0) return true
  if (text.length <= maxTextNodeLength) {
    appendTextPart(document, parts, nodes, localStart, text)
    return true
  }
  if (hasOnlyStandaloneGraphemes(text)) {
    appendFixedLengthTextParts(document, parts, nodes, localStart, text, maxTextNodeLength)
    return true
  }

  let sliceStart = 0
  for (const segment of segmentGraphemes(text)) {
    if (segment.segment.length > maxTextNodeLength) return false

    const segmentEnd = segment.index + segment.segment.length
    if (segmentEnd - sliceStart <= maxTextNodeLength) continue
    appendTextPart(
      document,
      parts,
      nodes,
      localStart + sliceStart,
      text.slice(sliceStart, segment.index),
    )
    sliceStart = segment.index
  }
  appendTextPart(document, parts, nodes, localStart + sliceStart, text.slice(sliceStart))
  return true
}

function hasOnlyStandaloneGraphemes(text: TextContent): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (!isStandaloneGraphemeCodeUnit(text.charCodeAt(index))) return false
  }
  return true
}

const HEBREW_MAQAF = 0x05be
const HEBREW_PASEQ = 0x05c0
const HEBREW_SOF_PASUQ = 0x05c3
const HEBREW_NUN_HAFUKHA = 0x05c6

/**
 * This intentionally narrow whitelist covers the editor's common Latin/Hebrew BiDi rows. Every
 * accepted UTF-16 unit is independently a grapheme; marks, joiners, surrogates, Jamo, and other
 * scripts stay on the complete Unicode segmenter path below.
 */
function isStandaloneGraphemeCodeUnit(code: number): boolean {
  if (code === 9 || (code >= 32 && code <= 126)) return true
  if (
    code === HEBREW_MAQAF ||
    code === HEBREW_PASEQ ||
    code === HEBREW_SOF_PASUQ ||
    code === HEBREW_NUN_HAFUKHA
  )
    return true
  return code >= 0x05d0 && code <= 0x05f4
}

function appendFixedLengthTextParts(
  document: Document,
  parts: VirtualizedTextChunkPart[],
  nodes: Node[],
  localStart: number,
  text: string,
  maxTextNodeLength: number,
): void {
  for (let start = 0; start < text.length; start += maxTextNodeLength) {
    appendTextPart(
      document,
      parts,
      nodes,
      localStart + start,
      text.slice(start, start + maxTextNodeLength),
    )
  }
}

function appendControlPart(
  document: Document,
  parts: VirtualizedTextChunkPart[],
  nodes: Node[],
  localStart: number,
  control: ControlCharacterInfo,
  cellWidth: number,
): void {
  const element = document.createElement('span')
  element.className = CONTROL_CHARACTER_CLASS
  element.dataset.editorControlCharacter = control.key
  element.style.width = `${control.widthCells * cellWidth}px`
  element.textContent = control.label
  nodes.push(element)
  parts.push({
    kind: 'control',
    localStart,
    localEnd: localStart + 1,
    element,
    widthCells: control.widthCells,
  })
}

function firstTextNode(parts: readonly VirtualizedTextChunkPart[]): Text | null {
  const part = parts.find((candidate) => candidate.kind === 'text')
  return part?.kind === 'text' ? part.node : null
}

function chunkForLocalOffset(
  row: ReadonlyMountedVirtualizedTextRow,
  local: number,
): VirtualizedTextChunk | null {
  for (const chunk of row.chunks) {
    if (local < chunk.localStart || local > chunk.localEnd) continue
    return chunk
  }

  return null
}

function domBoundaryForChunkLocalOffset(
  chunk: VirtualizedTextChunk,
  local: number,
  bias: Exclude<TransformBias, 'nearest'> = TransformBias.after,
): DomBoundary | null {
  if (bias === TransformBias.before) {
    const previous = chunk.parts.find((part) => part.localEnd === local && part.localStart < local)
    if (previous) return boundaryAfterPart(previous)
  }
  for (const part of chunk.parts) {
    if (part.localStart !== local) continue
    return boundaryBeforePart(part)
  }

  for (const part of chunk.parts) {
    if (local <= part.localStart) continue
    const boundary = domBoundaryForPartLocalOffset(part, local)
    if (boundary) return boundary
  }

  return fallbackChunkDomBoundary(chunk, local)
}

function domBoundaryForPartLocalOffset(
  part: VirtualizedTextChunkPart,
  local: number,
): DomBoundary | null {
  if (local < part.localStart || local > part.localEnd) return null
  if (part.kind === 'text') return { node: part.node, offset: local - part.localStart }
  if (local <= part.localStart) return elementBoundary(part.element, TransformBias.before)
  return elementBoundary(part.element, TransformBias.after)
}

function fallbackChunkDomBoundary(chunk: VirtualizedTextChunk, local: number): DomBoundary | null {
  const first = chunk.parts[0]
  const last = chunk.parts.at(-1)
  if (local <= chunk.localStart && first) return boundaryBeforePart(first)
  if (last) return boundaryAfterPart(last)
  return { node: chunk.textNode, offset: 0 }
}

function boundaryBeforePart(part: VirtualizedTextChunkPart): DomBoundary | null {
  if (part.kind === 'text') return { node: part.node, offset: 0 }
  return elementBoundary(part.element, TransformBias.before)
}

function boundaryAfterPart(part: VirtualizedTextChunkPart): DomBoundary | null {
  if (part.kind === 'text') return { node: part.node, offset: part.node.length }
  return elementBoundary(part.element, TransformBias.after)
}

export function elementBoundary(
  element: HTMLElement,
  side: Exclude<TransformBias, 'nearest'>,
): DomBoundary | null {
  const parent = element.parentNode
  if (!parent) return null

  const offset = childNodeIndex(parent, element) + (side === TransformBias.after ? 1 : 0)
  return { node: parent, offset }
}

function childNodeIndex(parent: Node, child: Node): number {
  return Array.prototype.indexOf.call(parent.childNodes, child) as number
}

function offsetFromTextPartBoundary(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
  offset: number,
): number | null {
  const part = textPartForNode(row, node)
  if (!part) return null

  const local = part.localStart + clamp(offset, 0, part.node.length)
  return rowOffsetForLocalIndex(row, local)
}

function offsetFromControlPartBoundary(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
  offset: number,
): number | null {
  const part = controlPartForNode(row, node)
  if (!part) return null
  if (node === part.element && offset <= 0) return rowOffsetForLocalIndex(row, part.localStart)

  const labelLength = part.element.textContent?.length ?? 0
  if (node !== part.element && offset <= 0) return rowOffsetForLocalIndex(row, part.localStart)
  if (node !== part.element && offset < labelLength / 2)
    return rowOffsetForLocalIndex(row, part.localStart)
  return rowOffsetForLocalIndex(row, part.localEnd)
}

function offsetFromElementBoundary(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
  offset: number,
): number | null {
  if (!isHtmlElement(node)) return null
  if (!row.element.contains(node) && node !== row.element) return null
  if (node === row.element && offset <= 0) return row.startOffset
  if (node === row.element && offset >= node.childNodes.length) return row.endOffset

  const chunk = chunkForElement(row, node)
  if (chunk && offset <= 0) return chunk.startOffset
  if (chunk && offset >= node.childNodes.length) return chunk.endOffset

  const part = partAtElementChildBoundary(row, node, offset)
  if (part) return rowOffsetForLocalIndex(row, part.localStart)
  if (node !== row.element) {
    const trailing = lastPartInElement(row, node)
    if (trailing) return rowOffsetForLocalIndex(row, trailing.localEnd)
  }
  return row.endOffset
}

function chunkForElement(
  row: ReadonlyMountedVirtualizedTextRow,
  element: HTMLElement,
): VirtualizedTextChunk | null {
  for (const chunk of row.chunks) {
    if (chunk.element === element) return chunk
  }

  return null
}

function textPartForNode(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
): VirtualizedTextChunkTextPart | null {
  for (const chunk of row.chunks) {
    const part = chunk.parts.find(
      (candidate) => candidate.kind === 'text' && candidate.node === node,
    )
    if (part?.kind === 'text') return part
  }

  return null
}

function controlPartForNode(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
): Extract<VirtualizedTextChunkPart, { readonly kind: 'control' }> | null {
  for (const chunk of row.chunks) {
    const part = chunk.parts.find((candidate) => {
      if (candidate.kind !== 'control') return false
      return candidate.element === node || candidate.element.contains(node)
    })
    if (part?.kind === 'control') return part
  }

  return null
}

function partAtElementChildBoundary(
  row: ReadonlyMountedVirtualizedTextRow,
  element: HTMLElement,
  offset: number,
): VirtualizedTextChunkPart | null {
  if (offset >= element.childNodes.length) return null

  for (let index = Math.max(0, offset); index < element.childNodes.length; index += 1) {
    const child = element.childNodes.item(index)
    const part = child ? partForNode(row, child) : null
    if (part) return part
  }

  return null
}

function partForNode(
  row: ReadonlyMountedVirtualizedTextRow,
  node: Node,
): VirtualizedTextChunkPart | null {
  for (const chunk of row.chunks) {
    const part = chunk.parts.find((candidate) => partContainsNode(candidate, node))
    if (part) return part
  }

  return null
}

function lastPartInElement(
  row: ReadonlyMountedVirtualizedTextRow,
  element: HTMLElement,
): VirtualizedTextChunkPart | null {
  let last: VirtualizedTextChunkPart | null = null
  for (const chunk of row.chunks) {
    for (const part of chunk.parts) {
      if (partContainsNode(part, element)) last = part
    }
  }
  return last
}

function partContainsNode(part: VirtualizedTextChunkPart, node: Node): boolean {
  if (part.kind === 'text') {
    return part.node === node || (isHtmlElement(node) && node.contains(part.node))
  }
  return part.element === node || part.element.contains(node)
}
