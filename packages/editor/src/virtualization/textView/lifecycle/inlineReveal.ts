import {
  type InlineMap,
  inlineReplacementsForBufferRow,
  inlineRowsAffectedByReveal,
  revealInlineMap,
} from '../../../text/inlineMap'
import type { InlineReplacement } from '../../../text/displayTransforms'
import { clearRowTokenStateForRows } from '../../virtualizedTextViewHighlights'
import {
  refreshDisplayProjection,
  resetContentWidthScan,
  updateVirtualizerRows,
} from '../../virtualizedTextViewLayout'
import { horizontalViewportColumns } from '../../virtualizedTextViewRows'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import type { MountedVirtualizedTextRow } from '../../virtualizedTextViewTypes'

export function reconcileInlineReveal(
  view: VirtualizedTextViewInternal,
  isAtomicRenderPending: () => boolean,
): boolean {
  const pass = view.selection.selectionRenderPass
  const rerendered = refreshInlineReveal(view)
  return (
    view.disposed ||
    view.selection.selectionRenderPass !== pass ||
    (rerendered && isAtomicRenderPending())
  )
}

// Selection reveal, mapping, and painting share the same derived inline map.
export function refreshInlineReveal(view: VirtualizedTextViewInternal): boolean {
  const base = view.selection.inlineMapBase
  const previous = view.rows.model.inlineMap
  const next = base ? revealInlineMap(base, view.selection.selections, previous) : null
  if (previous === next) return false

  const affected = inlineRowsAffectedByReveal(previous, next)
  const changedBufferRows = changedInlineBufferRows(previous, next, affected)
  view.rows.model.inlineMap = next
  refreshDisplayProjection(
    view,
    horizontalViewportColumns(view),
    undefined,
    affected ? changedBufferRows : undefined,
  )
  if (changedBufferRows.size === 0) return false
  if (!view.viewport.wrapEnabled && !affected) resetContentWidthScan(view)
  else view.viewport.lastWidthScanEnd = -1
  const invalidated = mountedRowsInvalidatedByInlineReveal(
    view.rows.rowElements.values(),
    view.rows.model.projection,
    changedBufferRows,
  )
  clearRowTokenStateForRows(view, invalidated)
  view.rows.lastRenderedRowsKey = ''
  updateVirtualizerRows(view)
  return true
}

function changedInlineBufferRows(
  previous: InlineMap | null,
  next: InlineMap | null,
  affected: ReadonlySet<number> | undefined,
): ReadonlySet<number> {
  const changed = new Set<number>()
  if (affected && previous && next) {
    for (const row of affected) {
      if (
        sameInlineReplacements(
          inlineReplacementsForBufferRow(previous, row),
          inlineReplacementsForBufferRow(next, row),
        )
      )
        continue
      changed.add(row)
    }
    return changed
  }
  const previousRows = previous?.rowReplacements
  const nextRows = next?.rowReplacements
  if (previousRows === nextRows) return changed
  if (previousRows) {
    for (const [row, prevList] of previousRows) {
      if (!sameInlineReplacements(prevList, nextRows?.get(row))) changed.add(row)
    }
  }
  if (nextRows) {
    for (const [row, nextList] of nextRows) {
      if (previousRows?.has(row)) continue
      if (nextList.length > 0) changed.add(row)
    }
  }
  return changed
}

function sameInlineReplacements(
  left: readonly InlineReplacement[] | undefined,
  right: readonly InlineReplacement[] | undefined,
): boolean {
  if (left === right) return true
  const leftLength = left?.length ?? 0
  const rightLength = right?.length ?? 0
  if (leftLength !== rightLength) return false
  for (let index = 0; index < leftLength; index += 1) {
    const a = left![index]!
    const b = right![index]!
    if (
      a.id !== b.id ||
      a.startColumn !== b.startColumn ||
      a.endColumn !== b.endColumn ||
      a.text !== b.text ||
      a.insertion !== b.insertion ||
      a.passthrough !== b.passthrough ||
      a.hiddenForNavigation !== b.hiddenForNavigation ||
      a.kind !== b.kind ||
      a.className !== b.className
    )
      return false
    if (
      a.cursorStops !== b.cursorStops ||
      a.wrap !== b.wrap ||
      a.wrapStyleRuns !== b.wrapStyleRuns ||
      a.render !== b.render ||
      a.key !== b.key ||
      a.metadata !== b.metadata
    ) {
      return false
    }
  }
  return true
}

function mountedRowsInvalidatedByInlineReveal(
  rows: Iterable<MountedVirtualizedTextRow>,
  projection: Pick<VirtualizedTextViewInternal['rows']['model']['projection'], 'getRowMetrics'>,
  changedBufferRows: ReadonlySet<number>,
): readonly MountedVirtualizedTextRow[] {
  const invalidated: MountedVirtualizedTextRow[] = []
  for (const row of rows) {
    if (changedBufferRows.has(row.bufferRow)) {
      invalidated.push(row)
      continue
    }
    const metrics = projection.getRowMetrics(row.index)
    if (
      !metrics ||
      metrics.source !== row.source ||
      metrics.bufferRow !== row.bufferRow ||
      metrics.startOffset !== row.startOffset ||
      metrics.endOffset !== row.endOffset
    ) {
      invalidated.push(row)
    }
  }
  return invalidated
}
