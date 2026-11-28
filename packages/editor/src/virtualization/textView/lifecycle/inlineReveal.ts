import { type InlineMap, revealInlineMap } from '../../../text/inlineMap'
import type { InlineReplacement } from '../../../text/displayTransforms'
import { clearRowTokenStateForRows } from '../../virtualizedTextViewHighlights'
import { refreshDisplayProjection, updateVirtualizerRows } from '../../virtualizedTextViewLayout'
import { horizontalViewportColumns } from '../../virtualizedTextViewRows'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import type { MountedVirtualizedTextRow } from '../../virtualizedTextViewTypes'

// Selection reveal, mapping, and painting share the same derived inline map.
export function refreshInlineReveal(view: VirtualizedTextViewInternal): void {
  const base = view.inlineMapBase
  const previous = view.model.inlineMap
  const next = base
    ? revealInlineMap(
        base,
        view.selections.map(({ start, end }) => ({ start, end })),
      )
    : null
  if (previous === next) return

  const changedBufferRows = changedInlineBufferRows(previous, next)
  view.model.inlineMap = next
  if (changedBufferRows.size === 0) return

  refreshDisplayProjection(view, horizontalViewportColumns(view))
  const invalidated = mountedRowsInvalidatedByInlineReveal(
    view.rowElements.values(),
    view.model.projection,
    changedBufferRows,
  )
  clearRowTokenStateForRows(view, invalidated)
  view.lastRenderedRowsKey = ''
  updateVirtualizerRows(view)
}

function changedInlineBufferRows(
  previous: InlineMap | null,
  next: InlineMap | null,
): ReadonlySet<number> {
  const changed = new Set<number>()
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
      a.kind !== b.kind ||
      a.className !== b.className ||
      a.cursorStops !== b.cursorStops ||
      a.wrap !== b.wrap ||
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
  projection: Pick<VirtualizedTextViewInternal['model']['projection'], 'getRowMetrics'>,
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
