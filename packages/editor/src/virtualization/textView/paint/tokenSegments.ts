import { splitHighlightOverlay, overlayColorStyle } from '../../highlightOverlay'
import {
  type EditorTokenStyle,
  editorPerformanceDiagnosticsEnabled,
  recordEditorPerformanceDiagnostic,
} from '@singapore-editor/core/internals'

import { clamp, normalizeTokenStyle, serializeTokenStyle } from '../../../style-utils'
import {
  appendTokenSegmentForChunk,
  getOrCreateTokenSegments,
  type TokenSegmentAppendResult,
} from '../../virtualizedTextViewHelpers'
import type { TokenRowSegment, VirtualizedTextChunk } from '../../virtualizedTextViewTypes'
import type {
  ReadonlyMountedVirtualizedTextRow,
  VirtualizedTextViewInternal,
} from '../../virtualizedTextViewInternals'

type TokenRenderStyle = {
  readonly style: EditorTokenStyle
  readonly styleKey: string
}

type OverlayTokenSource = {
  readonly overlays: Pick<VirtualizedTextViewInternal['overlays'], 'highlightOverlayMask'> & {
    readonly tokenPainter: Pick<
      VirtualizedTextViewInternal['overlays']['tokenPainter'],
      'paintsOverlayBase'
    >
  }
}

type TokenSegmentSource = {
  readonly overlays: OverlayTokenSource['overlays'] &
    Pick<VirtualizedTextViewInternal['overlays'], 'tokens'>
  readonly rows: {
    readonly model: Pick<VirtualizedTextViewInternal['rows']['model'], 'textLength'>
  }
}

type TokenSegmentBuildStats = {
  addedSegmentCount: number
  adjacentMergedSegmentCount: number
  chunkCount: number
  gapMergedSegmentCount: number
  mergedSegmentCount: number
  rawSegmentCount: number
  readonly rowCount: number
  tokenScanCount: number
}

export function retainOverlayTokenStyles(
  view: OverlayTokenSource,
  styles: Map<string, EditorTokenStyle>,
): void {
  if (view.overlays.highlightOverlayMask.length === 0) return
  const overlays = new Map(
    view.overlays.highlightOverlayMask.map((range) => [
      JSON.stringify(range.overlay),
      range.overlay,
    ]),
  )
  for (const style of Array.from(styles.values())) {
    for (const overlay of overlays.values()) {
      const twin = overlayColorStyle(style, overlay)
      styles.set(serializeTokenStyle(twin), twin)
    }
  }
  if (view.overlays.tokenPainter.paintsOverlayBase) {
    for (const overlay of overlays.values()) {
      const base = overlayColorStyle({}, overlay)
      styles.set(serializeTokenStyle(base), base)
    }
  }
}

// Keyed by the palette's style object, which every store derived from one answer shares.
const tokenRenderStyles = new WeakMap<EditorTokenStyle, TokenRenderStyle | null>()

export function tokenRenderStyle(source: EditorTokenStyle): TokenRenderStyle | null {
  const cached = tokenRenderStyles.get(source)
  if (cached !== undefined) return cached

  const style = normalizeTokenStyle(source)
  const renderStyle = style ? { style, styleKey: serializeTokenStyle(style) } : null
  tokenRenderStyles.set(source, renderStyle)
  return renderStyle
}

export function appendTokenSegmentsForMountedRow(
  view: TokenSegmentSource,
  segmentsByRow: Map<number, TokenRowSegment[]>,
  row: ReadonlyMountedVirtualizedTextRow,
  stats: TokenSegmentBuildStats | null,
): void {
  if (row.source !== 'document') return

  for (const chunk of row.chunks) {
    appendTokenSegmentsForChunk(view, segmentsByRow, row, chunk, stats)
  }
}

function appendTokenSegmentsForChunk(
  view: TokenSegmentSource,
  segmentsByRow: Map<number, TokenRowSegment[]>,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  stats: TokenSegmentBuildStats | null,
): void {
  if (chunk.endOffset <= chunk.startOffset) return
  if (stats) stats.chunkCount += 1

  const paintsOverlayBase =
    view.overlays.tokenPainter.paintsOverlayBase && view.overlays.highlightOverlayMask.length > 0
  const tokens = view.overlays.tokens
  const endIndex = tokens.firstStartingAtOrAfter(chunk.endOffset)
  const startIndex = tokens.firstEndingAfter(chunk.startOffset, endIndex)
  if (startIndex >= endIndex) {
    if (paintsOverlayBase) {
      const segments = getOrCreateTokenSegments(segmentsByRow, row.tokenHighlightSlotId)
      appendOverlayBaseTokenSegments(
        view,
        segments,
        row,
        chunk,
        chunk.startOffset,
        chunk.endOffset,
        stats,
      )
    }
    return
  }

  const textLength = view.rows.model.textLength
  const segments = getOrCreateTokenSegments(segmentsByRow, row.tokenHighlightSlotId)
  let coveredUntil = chunk.startOffset
  tokens.forEachInRange(startIndex, endIndex, (tokenStart, tokenEnd, styleId) => {
    if (stats) stats.tokenScanCount += 1

    const renderStyle = tokenRenderStyle(tokens.styles[styleId]!)
    if (!renderStyle) return
    const start = clamp(tokenStart, 0, textLength)
    const end = clamp(tokenEnd, start, textLength)
    if (end <= start || end <= chunk.startOffset) return

    if (paintsOverlayBase) {
      const clippedStart = Math.max(start, chunk.startOffset)
      if (clippedStart > coveredUntil) {
        appendOverlayBaseTokenSegments(
          view,
          segments,
          row,
          chunk,
          coveredUntil,
          clippedStart,
          stats,
        )
      }
      coveredUntil = Math.max(coveredUntil, Math.min(end, chunk.endOffset))
    }

    if (view.overlays.highlightOverlayMask.length > 0) {
      appendOverlayTokenSegments(view, segments, row, chunk, start, end, renderStyle, stats)
      return
    }
    const result = appendTokenSegmentForChunk(
      segments,
      row,
      chunk,
      { start, end },
      renderStyle.style,
      renderStyle.styleKey,
    )
    recordTokenSegmentAppend(stats, result)
  })
  if (paintsOverlayBase && coveredUntil < chunk.endOffset) {
    appendOverlayBaseTokenSegments(view, segments, row, chunk, coveredUntil, chunk.endOffset, stats)
  }
}

function appendOverlayBaseTokenSegments(
  view: { readonly overlays: Pick<OverlayTokenSource['overlays'], 'highlightOverlayMask'> },
  segments: TokenRowSegment[],
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  start: number,
  end: number,
  stats: TokenSegmentBuildStats | null,
): void {
  if (end <= start) return
  for (const part of splitHighlightOverlay(start, end, view.overlays.highlightOverlayMask)) {
    if (!part.overlay) continue
    const style = overlayColorStyle({}, part.overlay)
    const key = serializeTokenStyle(style)
    recordTokenSegmentAppend(
      stats,
      appendTokenSegmentForChunk(segments, row, chunk, part, style, key),
    )
  }
}

export function createTokenSegmentBuildStats(
  rows: readonly ReadonlyMountedVirtualizedTextRow[],
): TokenSegmentBuildStats | null {
  if (!editorPerformanceDiagnosticsEnabled()) return null

  return {
    addedSegmentCount: 0,
    adjacentMergedSegmentCount: 0,
    chunkCount: 0,
    gapMergedSegmentCount: 0,
    mergedSegmentCount: 0,
    rawSegmentCount: 0,
    rowCount: rows.length,
    tokenScanCount: 0,
  }
}

function recordTokenSegmentAppend(
  stats: TokenSegmentBuildStats | null,
  result: TokenSegmentAppendResult,
): void {
  if (!stats) return
  if (result === 'skipped') return

  stats.rawSegmentCount += 1
  if (result === 'merged-adjacent') {
    stats.adjacentMergedSegmentCount += 1
    stats.mergedSegmentCount += 1
    return
  }

  if (result === 'merged-gap') {
    stats.gapMergedSegmentCount += 1
    stats.mergedSegmentCount += 1
    return
  }

  stats.addedSegmentCount += 1
}

export function recordTokenSegmentBuildStats(
  stats: TokenSegmentBuildStats | null,
  segmentsByRow: ReadonlyMap<number, readonly TokenRowSegment[]>,
  startedAt: number,
): void {
  if (!stats) return

  const finalSegmentCount = tokenSegmentCount(segmentsByRow)
  recordEditorPerformanceDiagnostic(
    'editor.tokenHighlights.segments',
    {
      addedSegmentCount: stats.addedSegmentCount,
      adjacentMergedSegmentCount: stats.adjacentMergedSegmentCount,
      chunkCount: stats.chunkCount,
      finalSegmentCount,
      gapMergedSegmentCount: stats.gapMergedSegmentCount,
      mergedSegmentCount: stats.mergedSegmentCount,
      rawSegmentCount: stats.rawSegmentCount,
      rowCount: stats.rowCount,
      rowSlotCount: segmentsByRow.size,
      tokenScanCount: stats.tokenScanCount,
    },
    performanceNow() - startedAt,
  )
}

export function tokenSegmentCount(
  segmentsByRow: ReadonlyMap<number, readonly TokenRowSegment[]>,
): number {
  let count = 0
  for (const segments of segmentsByRow.values()) count += segments.length
  return count
}

export function performanceNow(): number {
  return globalThis.performance?.now() ?? Date.now()
}

function appendOverlayTokenSegments(
  view: { readonly overlays: Pick<OverlayTokenSource['overlays'], 'highlightOverlayMask'> },
  segments: TokenRowSegment[],
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  start: number,
  end: number,
  renderStyle: TokenRenderStyle,
  stats: TokenSegmentBuildStats | null,
): void {
  for (const part of splitHighlightOverlay(
    Math.max(start, chunk.startOffset),
    Math.min(end, chunk.endOffset),
    view.overlays.highlightOverlayMask,
  )) {
    const style = part.overlay
      ? overlayColorStyle(renderStyle.style, part.overlay)
      : renderStyle.style
    const key = part.overlay ? serializeTokenStyle(style) : renderStyle.styleKey
    recordTokenSegmentAppend(
      stats,
      appendTokenSegmentForChunk(segments, row, chunk, part, style, key),
    )
  }
}
