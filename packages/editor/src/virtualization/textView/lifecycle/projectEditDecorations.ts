import { clamp } from '../../../style-utils'
import {
  firstBatchChangeEndingAtOrAfter,
  type TextEditBatch,
} from '@singapore-editor/core/internals'
import type { TextEdit } from '@singapore-editor/core'
import { indexFoldMarkersByKey, indexFoldMarkersByStartRow } from '../../virtualizedTextViewHelpers'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import type {
  MultiLineEditPatch,
  VirtualizedFoldMarker,
  VirtualizedTextRowDecoration,
} from '../../virtualizedTextViewTypes'

export function projectFoldMarkersThroughMultiLineEdit(
  view: VirtualizedTextViewInternal,
  patch: MultiLineEditPatch,
  edit: TextEdit,
): void {
  if (view.rows.foldMarkers.length === 0) return

  const rowDelta = multiLineEditRowDelta(patch)
  const offsetDelta = patch.delta
  const markers = view.rows.foldMarkers.map((marker) =>
    projectFoldMarkerThroughEdit(marker, edit, offsetDelta, rowDelta, view.rows.model.textLength),
  )
  view.rows.foldMarkers = markers
  view.rows.foldMarkerByStartRow = indexFoldMarkersByStartRow(markers)
  view.rows.foldMarkerByKey = indexFoldMarkersByKey(markers)
}

export function projectFoldMarkersThroughBatch(
  view: VirtualizedTextViewInternal,
  batch: TextEditBatch,
): void {
  if (view.rows.foldMarkers.length === 0) return

  const markers = view.rows.foldMarkers.map((marker) =>
    projectFoldMarkerThroughBatch(marker, batch),
  )
  view.rows.foldMarkers = markers
  view.rows.foldMarkerByStartRow = indexFoldMarkersByStartRow(markers)
  view.rows.foldMarkerByKey = indexFoldMarkersByKey(markers)
}

function projectFoldMarkerThroughBatch(
  marker: VirtualizedFoldMarker,
  batch: TextEditBatch,
): VirtualizedFoldMarker {
  const first = firstBatchChangeEndingAtOrAfter(batch, marker.startOffset)
  const firstChange = batch.changes[first]
  let offsetDelta = firstChange
    ? firstChange.afterFrom - firstChange.from
    : batch.after.length - batch.before.length
  let rowDelta = firstChange
    ? firstChange.afterStartRow - firstChange.startRow
    : batch.after.lineCount - batch.before.lineCount
  let endOffsetDelta = 0
  let endRowDelta = 0
  for (let index = first; index < batch.changes.length; index += 1) {
    const change = batch.changes[index]!
    if (change.from >= marker.endOffset) break
    if (change.to <= marker.startOffset) {
      offsetDelta += change.offsetDelta
      rowDelta += change.lineDelta
      continue
    }
    if (change.from <= marker.startOffset || change.to >= marker.endOffset) continue
    endOffsetDelta += change.offsetDelta
    endRowDelta += change.lineDelta
  }

  const shifted = shiftFoldMarker(marker, offsetDelta, rowDelta, batch.after.length)
  if (endOffsetDelta === 0 && endRowDelta === 0) return shifted
  return resizeFoldMarkerEnd(shifted, endOffsetDelta, endRowDelta, batch.after.length)
}

function projectFoldMarkerThroughEdit(
  marker: VirtualizedFoldMarker,
  edit: TextEdit,
  offsetDelta: number,
  rowDelta: number,
  textLength: number,
): VirtualizedFoldMarker {
  if (edit.to <= marker.startOffset) {
    return shiftFoldMarker(marker, offsetDelta, rowDelta, textLength)
  }
  if (edit.from >= marker.endOffset) return marker
  if (edit.from > marker.startOffset && edit.to < marker.endOffset) {
    return resizeFoldMarkerEnd(marker, offsetDelta, rowDelta, textLength)
  }

  return marker
}

function shiftFoldMarker(
  marker: VirtualizedFoldMarker,
  offsetDelta: number,
  rowDelta: number,
  textLength: number,
): VirtualizedFoldMarker {
  return {
    ...marker,
    startOffset: clamp(marker.startOffset + offsetDelta, 0, textLength),
    endOffset: clamp(marker.endOffset + offsetDelta, 0, textLength),
    startRow: Math.max(0, marker.startRow + rowDelta),
    endRow: Math.max(0, marker.endRow + rowDelta),
  }
}

function resizeFoldMarkerEnd(
  marker: VirtualizedFoldMarker,
  offsetDelta: number,
  rowDelta: number,
  textLength: number,
): VirtualizedFoldMarker {
  const endOffset = clamp(marker.endOffset + offsetDelta, marker.startOffset + 1, textLength)
  return {
    ...marker,
    endOffset,
    endRow: Math.max(marker.startRow + 1, marker.endRow + rowDelta),
  }
}

export function projectRowDecorationsThroughMultiLineEdit(
  view: VirtualizedTextViewInternal,
  patch: MultiLineEditPatch,
): void {
  if (view.rows.rowDecorations.size === 0) return

  const rowDelta = multiLineEditRowDelta(patch)
  if (rowDelta === 0) return

  const decorations = new Map<number, VirtualizedTextRowDecoration>()
  for (const [row, decoration] of view.rows.rowDecorations) {
    if (row <= patch.startRow) {
      decorations.set(row, decoration)
      continue
    }

    if (row > patch.endRow) {
      decorations.set(Math.max(0, row + rowDelta), decoration)
    }
  }

  view.rows.rowDecorations = decorations
}

function multiLineEditRowDelta(patch: MultiLineEditPatch): number {
  return patch.insertedLineBreaks - (patch.endRow - patch.startRow)
}
