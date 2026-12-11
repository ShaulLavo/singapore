import type { SelectionAffinity } from '@singapore-editor/core'
import { RevealBlock } from './revealBlock'
import { contentReadingBounds, revealContentRow } from './viewport/contentLayout'
import { pointViewport } from './viewport/pointViewport'
import { scrollElementPadding } from './virtualizedTextViewHelpers'
import { flushDeferredCaret } from './virtualizedTextViewHighlights'
import type { VirtualizedTextViewInternal } from './virtualizedTextViewInternals'
import { rowForCaretPosition, rowForOffset, rowTop } from './virtualizedTextViewLayout'
import {
  ensureOffsetMounted,
  scrollOffsetIntoView,
  scrollOffsetToViewportBlock,
  settledRevealBlock,
} from './virtualizedTextViewRows'
import { VirtualizedTextViewScrollMode } from './virtualizedTextViewTypes'

/** A reveal the view cannot perform yet, kept to retry once it can measure. */
export type PendingReveal = {
  readonly offset: number
  readonly block: RevealBlock
  readonly affinity?: SelectionAffinity
}

/**
 * Scrolls `offset` into view at `requested`. Returns the reveal to retry when the view is still
 * provisional or has not measured its viewport yet, and null once it has scrolled.
 */
export function revealInView(
  view: VirtualizedTextViewInternal,
  offset: number,
  requested: RevealBlock,
  affinity?: SelectionAffinity,
): PendingReveal | null {
  if (view.provisional) return { offset, block: requested, affinity }
  if (view.viewport.scrollMode === VirtualizedTextViewScrollMode.content) {
    const index = affinity
      ? rowForCaretPosition(view, offset, affinity)
      : rowForOffset(view, offset)
    const row = view.rows.rowElements.get(index)?.element
    flushDeferredCaret(view)
    const { selection, caretElement } = view
    const target =
      selection.selections[0]?.head === offset && !caretElement.hidden ? caretElement : row
    if (target) revealContentRow(target, requested)
    else revealUnmountedPageRow(view, index, requested)
    view.viewport.virtualizer.refreshPageViewport()
    return null
  }

  // Initial navigation can arrive before ResizeObserver measures the viewport.
  if (
    requested !== RevealBlock.nearest &&
    view.viewport.virtualizer.getSnapshot().viewportHeight === 0
  ) {
    return { offset, block: requested, affinity }
  }

  const block = settledRevealBlock(view, offset, requested, affinity)
  if (block !== RevealBlock.nearest) {
    scrollOffsetToViewportBlock(view, offset, block, affinity)
    ensureOffsetMounted(view, offset, affinity)
    return null
  }

  ensureOffsetMounted(view, offset, affinity)
  scrollOffsetIntoView(view, offset, affinity)
  return null
}

function revealUnmountedPageRow(
  view: VirtualizedTextViewInternal,
  index: number,
  block: RevealBlock,
): void {
  const offset = rowTop(view, index)
  const snapshot = view.viewport.virtualizer.getViewportSnapshot()
  const bounds = contentReadingBounds(view.scrollElement)
  const height = Math.max(0, bounds.bottom - bounds.top) / pointViewport(view.scrollElement).scale
  const available = Math.max(0, height - view.viewport.metrics.rowHeight)
  let alignment = 0
  if (block === RevealBlock.center || block === RevealBlock.centerIfOutside) {
    alignment = available / 2
  } else if (block === RevealBlock.end || offset > snapshot.scrollTop) {
    alignment = available
  }
  const top =
    view.viewport.virtualizer.pagePositionForRowOffset(offset, height, alignment) +
    scrollElementPadding(view.scrollElement).top
  const target = view.scrollElement.ownerDocument.createElement('div')
  target.style.cssText = `position:absolute;pointer-events:none;inset-inline-start:0;top:${top}px;height:${view.viewport.metrics.rowHeight}px;width:1px`
  view.scrollElement.append(target)
  try {
    revealContentRow(target, block)
  } finally {
    target.remove()
  }
}
