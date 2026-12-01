import { type FixedRowVirtualizerSnapshot } from '../../viewport/fixedRowVirtualizer'
import {
  knownRowScrollWidth,
  measureRowScrollWidth,
  rowHasFullWidthDom,
} from '../../virtualizedTextViewGeometry'
import { updateContentWidth } from '../../virtualizedTextViewRows'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'

function raiseVisualColumnsSeen(view: VirtualizedTextViewInternal, width: number): boolean {
  const columns = width / Math.max(1, view.metrics.characterWidth)
  if (columns <= view.maxVisualColumnsSeen) return false

  view.maxVisualColumnsSeen = columns
  return true
}

export class ContentWidthMeasurement {
  private cancelContentWidthMeasurement: (() => void) | null = null

  public constructor(private readonly view: VirtualizedTextViewInternal) {}

  public updateAfterMount(snapshot: FixedRowVirtualizerSnapshot): void {
    const view = this.view
    let unmeasured = false
    for (const row of view.rowElements.values()) {
      if (row.kind !== 'text' || !rowHasFullWidthDom(row)) continue

      const width = knownRowScrollWidth(view, row)
      if (width === null) {
        unmeasured = true
        continue
      }

      raiseVisualColumnsSeen(view, width)
    }

    updateContentWidth(view, snapshot.virtualItems)
    if (unmeasured) this.scheduleContentWidthMeasurement()
  }

  private scheduleContentWidthMeasurement(): void {
    if (this.view.disposed || this.cancelContentWidthMeasurement) return

    const win = this.view.scrollElement.ownerDocument.defaultView
    if (!win) return

    const run = () => {
      this.cancelContentWidthMeasurement = null
      this.measureContentWidths()
    }

    if (typeof win.requestIdleCallback === 'function') {
      /**
       * @justification Measuring every row's width is the work the horizontal scroll extent needs
       * and nothing on screen is waiting for, so it is deliberately given whatever the frame has
       * left rather than a place in the queue. `cancelContentWidthMeasurement` withdraws it when
       * the content it would measure has already changed.
       */
      const handle = win.requestIdleCallback(run)
      this.cancelContentWidthMeasurement = () => win.cancelIdleCallback(handle)
      return
    }

    /**
     * @justification The same deferral for an engine with no idle callback. Zero rather than a
     * delay, because the point is only to leave the current frame, and the same cancel withdraws it.
     */
    const handle = win.setTimeout(run, 0)
    this.cancelContentWidthMeasurement = () => win.clearTimeout(handle)
  }

  private measureContentWidths(): void {
    const view = this.view
    let raised = false
    for (const row of view.rowElements.values()) {
      if (row.kind !== 'text' || !rowHasFullWidthDom(row)) continue

      raised = raiseVisualColumnsSeen(view, measureRowScrollWidth(view, row)) || raised
    }

    if (!raised && !view.wrapEnabled) return
    updateContentWidth(view, view.virtualizer.getSnapshot().virtualItems)
  }

  public cancel(): void {
    this.cancelContentWidthMeasurement?.()
    this.cancelContentWidthMeasurement = null
  }
}
