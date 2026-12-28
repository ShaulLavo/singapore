import { scheduleFrame, type ScheduledFrame } from '../../runtime/scheduleFrame'
import { EditorWorkScheduler } from '@singapore-editor/core'
import { nextWorkSchedulerScopeId } from '@singapore-editor/core/internals'
import { installNativeWheelScrollOwner } from './wheelScrollTarget'
import { observePageViewport, readPageViewport, type PageViewportMetrics } from './pageViewport'
import {
  requestedScrollOffset,
  type EditorScrollIntent,
  type EditorScrollPosition,
} from '../../scroll'
import {
  createRowHeightIndex,
  rowHeightIndexRowAfterOffset,
  rowHeightIndexRowAtOffset,
  rowHeightIndexStart,
  updateRowHeightIndex,
  type RowHeightIndex,
} from './rowHeightIndex'
import { VirtualizedTextViewScrollMode } from '../scrollMode'

export type FixedRowVisibleRange = {
  readonly start: number
  readonly end: number
}

export type FixedRowVirtualItem = {
  readonly index: number
  readonly start: number
  readonly size: number
}

export type FixedRowVirtualizerSnapshot = {
  readonly scrollTop: number
  readonly scrollRow: number
  readonly scrollLeft: number
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly borderBoxWidth: number
  readonly borderBoxHeight: number
  readonly totalSize: number
  readonly scrollHeight: number
  readonly nativeScrollHeight: number
  readonly nativeScrollTop: number
  readonly visibleRange: FixedRowVisibleRange
  readonly virtualItems: readonly FixedRowVirtualItem[]
}

export type FixedRowVirtualizerOptions = {
  readonly count: number
  readonly rowHeight: number
  readonly rowGap?: number
  readonly rowSizes?: readonly number[]
  readonly overscan?: number
  readonly enabled?: boolean
  readonly maxScrollHeight?: number
  readonly scrollMode?: FixedRowScrollMode
  /** Room below the last row to scroll it to the top. On by default. */
  readonly scrollPastEnd?: boolean
  readonly scheduler?: EditorWorkScheduler
}

type FixedRowScrollMode = 'virtualized' | 'static' | 'content'

export type FixedRowScrollMetrics = {
  readonly scrollTop: number
  readonly viewportHeight: number
  readonly borderBoxHeight?: number
  readonly borderBoxWidth?: number
  readonly scrollLeft?: number
  readonly viewportWidth?: number
}

export type FixedRowVirtualizerChangeHandler = (snapshot: FixedRowVirtualizerSnapshot) => void

export type FixedRowVirtualizerAttachOptions = {
  readonly readInitialScrollPosition?: boolean
  readonly onScroll?: () => void
  readonly observeNativeClip?: boolean
}

type AttachedScrollElement = {
  readonly element: HTMLElement
  readonly onScroll: () => void
  readonly resizeObserver: ResizeObserver | null
  readonly wheelScrollOwner: ReturnType<typeof installNativeWheelScrollOwner>
  readonly observeNativeClip: boolean
  scrollportHeight: NativeScrollportHeight | null
  scrollListenerAttached: boolean
}

type NativeScrollportHeight = {
  readonly clientHeight: number
  readonly usedHeight: string | undefined
}

type ObservedScrollMetrics = FixedRowScrollMetrics & {
  readonly observedScrollportHeight?: NativeScrollportHeight
}

type PendingResizeMetrics = {
  readonly borderBoxHeight: number
  readonly borderBoxWidth: number
  readonly observedScrollportHeight: NativeScrollportHeight
  readonly scrollLeft: number
  readonly viewportHeight: number
  readonly viewportWidth: number
}

const DEFAULT_ROW_HEIGHT = 1
const DEFAULT_ROW_GAP = 0
// Keep native spacer heights below browser element-size caps while preserving logical scroll size.
export const DEFAULT_MAX_SCROLL_HEIGHT = 16_000_000
const NATIVE_SCROLL_ROUNDING_TOLERANCE = 1
const NATIVE_ENDPOINT_ESTIMATE_MARGIN = 2
// Quiet period before a scroll-only change delivers its trailing snapshot.
const TRAILING_SCROLL_EMIT_DELAY_MS = 100
const TRAILING_SCROLL_EMIT_KEY = 'editor.virtualizer.trailingScroll'

export function computeFixedRowTotalSize(
  count: number,
  rowHeight: number,
  rowGap?: number,
): number {
  const normalizedCount = normalizeCount(count)
  const normalizedRowHeight = normalizeRowHeight(rowHeight)
  const normalizedRowGap = normalizeRowGap(rowGap)
  return normalizedCount * normalizedRowHeight + totalRowGap(normalizedCount, normalizedRowGap)
}

export function computeFixedRowVisibleRange(options: {
  readonly count: number
  readonly rowHeight: number
  readonly rowGap?: number
  readonly scrollTop: number
  readonly viewportHeight: number
  readonly enabled?: boolean
}): FixedRowVisibleRange {
  const count = normalizeCount(options.count)
  if (options.enabled === false || count === 0) return { start: 0, end: 0 }

  const rowHeight = normalizeRowHeight(options.rowHeight)
  const rowGap = normalizeRowGap(options.rowGap)
  const scrollTop = Math.max(0, normalizeNumber(options.scrollTop))
  const viewportHeight = Math.max(0, normalizeNumber(options.viewportHeight))
  if (viewportHeight === 0) return { start: 0, end: 0 }

  const start = fixedRowIndexAtOffset(count, rowHeight, rowGap, scrollTop)
  const rawEnd = fixedRowIndexAfterOffset(count, rowHeight, rowGap, scrollTop + viewportHeight)
  const end = clamp(Math.max(start + 1, rawEnd), start + 1, count)
  return { start, end }
}

export function computeFixedRowVirtualItems(options: {
  readonly count: number
  readonly rowHeight: number
  readonly rowGap?: number
  readonly range: FixedRowVisibleRange
  readonly overscan?: number
  readonly enabled?: boolean
}): FixedRowVirtualItem[] {
  const count = normalizeCount(options.count)
  if (options.enabled === false || count === 0) return []

  const rowHeight = normalizeRowHeight(options.rowHeight)
  const rowGap = normalizeRowGap(options.rowGap)
  const window = computeOverscannedRange(count, options.range, options.overscan)
  const items: FixedRowVirtualItem[] = []

  for (let index = window.start; index < window.end; index += 1) {
    items.push(createVirtualItem(index, rowHeight, rowGap))
  }

  return items
}

export class FixedRowVirtualizer {
  private options: NormalizedFixedRowVirtualizerOptions
  private scrollTop = 0
  private scrollLeft = 0
  private viewportWidth = 0
  private viewportHeight = 0
  #viewportMeasured = false
  #nativeScrollNeedsRestore = false
  private borderBoxWidth = 0
  private borderBoxHeight = 0
  private attached: AttachedScrollElement | null = null
  #releaseViewportObservation: (() => void) | null = null
  #nativeClip: PageViewportMetrics | null = null
  #changeHandler: FixedRowVirtualizerChangeHandler | null = null
  #scrollHandler: (() => void) | null = null
  #scrollAnimationFrame: ScheduledFrame | null = null
  #resizeAnimationFrame: ScheduledFrame | null = null
  readonly #trailingScrollScheduler: EditorWorkScheduler
  readonly #ownsTrailingScrollScheduler: boolean
  readonly #trailingScrollKey: string
  #pendingResizeMetrics: PendingResizeMetrics | null = null
  #itemCache = new Map<number, FixedRowVirtualItem>()
  #cachedRowHeight = DEFAULT_ROW_HEIGHT
  #cachedRowGap = DEFAULT_ROW_GAP
  #stableVirtualWindow: FixedRowVisibleRange | null = null
  #observedNativeScrollTop = 0
  #nativeScrollMapping: { readonly requested: number; readonly actual: number } | null = null
  #provisionalNativeScrollTop: number | null = null
  #requestedScrollTop: number | null = null

  public constructor(options: FixedRowVirtualizerOptions) {
    this.options = normalizeOptions(options)
    this.#cachedRowHeight = this.options.rowHeight
    this.#cachedRowGap = this.options.rowGap
    this.#trailingScrollScheduler = options.scheduler ?? new EditorWorkScheduler()
    this.#ownsTrailingScrollScheduler = !options.scheduler
    this.#trailingScrollKey = options.scheduler
      ? `${TRAILING_SCROLL_EMIT_KEY}:${nextWorkSchedulerScopeId(options.scheduler)}`
      : TRAILING_SCROLL_EMIT_KEY
  }

  /**
   * The offset the next options update should land on, in place of the one anchored from the rows
   * currently on screen. Lets a caller that is about to replace the text restore a position in the
   * same pass, rather than rendering the old offset first and the new one after.
   */
  public requestScrollTop(value: number): void {
    this.#requestedScrollTop = Math.max(0, normalizeNumber(value))
  }

  public updateOptions(options: Partial<FixedRowVirtualizerOptions>): boolean {
    const anchor = this.#viewportAnchor()
    const next = normalizeOptions({ ...denormalizeOptions(this.options), ...options }, this.options)
    const requested = this.#requestedScrollTop
    this.#requestedScrollTop = null
    const nextScrollTop = nextScrollTopForOptions(
      next,
      requested ?? anchoredScrollTop(anchor, next, this.scrollTop),
      this.viewportHeight,
    )
    if (sameNormalizedOptions(this.options, next) && nextScrollTop === this.scrollTop) return false

    this.#updateCacheForFixedRows(next.rowHeight, next.rowGap)
    if (this.options.scrollMode !== next.scrollMode) this.#stopViewportObservation()
    this.options = next
    this.scrollTop = nextScrollTop
    if (next.scrollMode === VirtualizedTextViewScrollMode.content) this.scrollLeft = 0
    this.#stableVirtualWindow = null
    this.#syncAttachedScrollMode()
    this.#emitChange()
    // An unmeasured viewport has no end padding yet, so native scrolling would clamp the restore.
    if (this.viewportHeight > 0) this.#syncAttachedNativeScrollTop()
    return true
  }

  public refresh(): void {
    this.#emitChange()
  }

  public attachScrollElement(
    element: HTMLElement,
    onChange?: FixedRowVirtualizerChangeHandler,
    options: FixedRowVirtualizerAttachOptions = {},
  ): void {
    this.detachScrollElement()
    this.#changeHandler = onChange ?? null
    this.#scrollHandler = options.onScroll ?? null

    const onScroll = (): void => this.#scheduleScrollSync()
    const resizeObserver = createResizeObserver((entries) => this.#syncFromResizeEntries(entries))
    const wheelScrollOwner = installNativeWheelScrollOwner(element, {
      lineHeight: () => this.options.rowHeight,
      isEnabled: () =>
        this.options.scrollMode !== VirtualizedTextViewScrollMode.content &&
        this.#viewportMeasured &&
        this.options.enabled &&
        this.#provisionalNativeScrollTop === null &&
        !this.#isHidden() &&
        !this.#nativeScrollNeedsRestore,
      canScrollVertically: () =>
        this.options.scrollMode === VirtualizedTextViewScrollMode.virtualized,
      onScrolled: () => this.#scheduleScrollSync(),
    })
    this.attached = {
      element,
      onScroll,
      resizeObserver,
      wheelScrollOwner,
      observeNativeClip: options.observeNativeClip ?? false,
      scrollportHeight: null,
      scrollListenerAttached: false,
    }
    this.#syncAttachedScrollMode()
    resizeObserver?.observe(element)
    if (
      options.readInitialScrollPosition !== false &&
      this.options.scrollMode === VirtualizedTextViewScrollMode.virtualized
    ) {
      this.#syncScrollPositionFromElement()
    }
  }

  public detachScrollElement(): void {
    const attached = this.attached
    if (!attached) return

    attached.wheelScrollOwner.dispose()
    this.#stopViewportObservation()
    this.#disableAttachedScrollElement(attached)
    attached.resizeObserver?.disconnect()
    this.#clearPendingResizeSync()
    this.#cancelTrailingScrollEmit()
    this.attached = null
    this.#scrollHandler = null
  }

  public dispose(): void {
    this.detachScrollElement()
    this.#cancelTrailingScrollEmit()
    if (this.#ownsTrailingScrollScheduler) this.#trailingScrollScheduler.dispose()
    this.#changeHandler = null
    this.#itemCache.clear()
  }

  public setScrollMetrics(metrics: ObservedScrollMetrics): void {
    this.#clearPendingResizeSync()
    this.#applyScrollMetrics(metrics)
  }

  public get logicalScrollTop(): number {
    return this.#snapshotScrollTop()
  }

  /** Read the live logical position on each axis that a relative move requests. */
  public scrollOriginForDelta({ top, left }: EditorScrollPosition): EditorScrollPosition {
    const height = this.#pendingResizeMetrics?.viewportHeight ?? this.viewportHeight
    return {
      top:
        top && Number.isFinite(top) ? this.#logicalScrollTopFromNativeElement(height) : undefined,
      left: left && Number.isFinite(left) ? this.#scrollLeftFromElement(height) : undefined,
    }
  }

  /** Apply finite requests using the same viewport size for bounds and publication. */
  public setLogicalScrollPosition(
    position: EditorScrollPosition,
    scrollWidth: number,
    intent: EditorScrollIntent = 'explicit',
  ): boolean {
    if (
      this.options.scrollMode === VirtualizedTextViewScrollMode.content ||
      this.#provisionalNativeScrollTop !== null
    )
      return false

    const top = requestedScrollOffset(position.top)
    const left = requestedScrollOffset(position.left)
    if (top === undefined && left === undefined) return false

    const previousTop = this.scrollTop
    const previousLeft = this.scrollLeft
    const resize = this.#takePendingResizeMetrics()
    const viewportHeight = resize?.viewportHeight ?? this.viewportHeight
    const viewportWidth = resize?.viewportWidth ?? this.viewportWidth
    // Folding a resize into the request must observe native movement on omitted axes.
    const currentTop =
      resize && top === undefined
        ? this.#logicalScrollTopFromNativeElement(viewportHeight)
        : previousTop
    const scrollTop =
      top === undefined
        ? currentTop
        : clampScrollTopForGeometry(top, this.#scrollGeometry(viewportHeight))
    const currentLeft = left ?? (resize ? this.#scrollLeftFromElement(viewportHeight) : undefined)
    const scrollLeft =
      currentLeft === undefined
        ? undefined
        : clamp(currentLeft, 0, Math.max(0, scrollWidth - viewportWidth))
    const element = this.attached?.element
    // Explicit requests supersede native offsets even before the browser delivers its scroll event.
    if (
      intent === 'explicit' &&
      top !== undefined &&
      element &&
      this.options.scrollMode === VirtualizedTextViewScrollMode.virtualized &&
      !this.#isHidden()
    ) {
      this.#observedNativeScrollTop = element.scrollTop
    }
    this.#applyScrollMetrics(
      {
        scrollTop,
        scrollLeft,
        viewportHeight,
        viewportWidth,
        borderBoxHeight: resize?.borderBoxHeight ?? this.borderBoxHeight,
        borderBoxWidth: resize?.borderBoxWidth ?? this.borderBoxWidth,
        observedScrollportHeight: resize?.observedScrollportHeight,
      },
      resize !== null,
      left !== undefined,
    )
    if (top !== undefined && this.scrollTop === previousTop) this.#syncAttachedNativeScrollTop()
    if (intent === 'explicit' && left !== undefined && this.scrollLeft === previousLeft) {
      this.#syncAttachedNativeScrollLeft()
    }
    return this.scrollTop !== previousTop || this.scrollLeft !== previousLeft
  }

  /** Restore the browser offset if it changes during provisional paint. */
  public restoreNativeScrollTop(): void {
    this.#syncAttachedNativeScrollTop(true)
  }

  public hasMeasuredViewport(): boolean {
    return this.#viewportMeasured
  }

  public refreshPageViewport(): void {
    this.#synchronizePageViewport(false)
  }

  public pagePositionForRowOffset(
    offset: number,
    viewportHeight: number,
    alignment: number,
  ): number {
    const geometry = this.#scrollGeometry(viewportHeight)
    if (geometry.scrollHeight === geometry.nativeScrollHeight) return offset
    const position = clampScrollTopForGeometry(offset - alignment, geometry)
    return nativeScrollTopForLogical(position, geometry) + alignment
  }

  #applyScrollMetrics(
    metrics: ObservedScrollMetrics,
    viewportMeasured = true,
    writeScrollLeft = false,
  ): void {
    if (this.attached && metrics.observedScrollportHeight)
      this.attached.scrollportHeight = metrics.observedScrollportHeight

    const nextViewportMeasured = this.#viewportMeasured || viewportMeasured
    const measurementChanged = nextViewportMeasured !== this.#viewportMeasured
    const nextViewportHeight = Math.max(0, normalizeNumber(metrics.viewportHeight))
    const restoreScrollPosition =
      nextViewportHeight > 0 && (this.#isHidden() || this.#nativeScrollNeedsRestore)
    const nextScrollLeft =
      this.options.scrollMode === VirtualizedTextViewScrollMode.content
        ? 0
        : optionalNonNegative(metrics.scrollLeft, this.scrollLeft)
    const nextViewportWidth = optionalNonNegative(metrics.viewportWidth, this.viewportWidth)
    const nextBorderBoxWidth = optionalBorderBoxMetric(
      metrics.borderBoxWidth,
      this.borderBoxWidth,
      nextViewportWidth,
      metrics.viewportWidth,
    )
    const nextBorderBoxHeight = optionalBorderBoxMetric(
      metrics.borderBoxHeight,
      this.borderBoxHeight,
      nextViewportHeight,
      metrics.viewportHeight,
    )
    const nextScrollTop = this.#normalizeScrollTopForMetrics(metrics.scrollTop, nextViewportHeight)
    const viewportHeightChanged = nextViewportHeight !== this.viewportHeight
    if (
      !measurementChanged &&
      !restoreScrollPosition &&
      nextScrollTop === this.scrollTop &&
      nextScrollLeft === this.scrollLeft &&
      nextViewportWidth === this.viewportWidth &&
      nextViewportHeight === this.viewportHeight &&
      nextBorderBoxWidth === this.borderBoxWidth &&
      nextBorderBoxHeight === this.borderBoxHeight
    )
      return

    const previousScrollTop = this.scrollTop
    const previousScrollLeft = this.scrollLeft
    const viewportBoxChanged =
      measurementChanged ||
      nextViewportWidth !== this.viewportWidth ||
      viewportHeightChanged ||
      nextBorderBoxWidth !== this.borderBoxWidth ||
      nextBorderBoxHeight !== this.borderBoxHeight
    const geometryChanged =
      viewportBoxChanged || restoreScrollPosition || nextScrollLeft !== this.scrollLeft

    this.scrollTop = nextScrollTop
    this.scrollLeft = nextScrollLeft
    this.viewportWidth = nextViewportWidth
    this.viewportHeight = nextViewportHeight
    this.#viewportMeasured = nextViewportMeasured
    this.borderBoxWidth = nextBorderBoxWidth
    this.borderBoxHeight = nextBorderBoxHeight
    if (viewportHeightChanged) this.#stableVirtualWindow = null
    if (viewportBoxChanged && this.options.scrollMode === VirtualizedTextViewScrollMode.virtualized)
      this.#synchronizeNativeClip(false)
    this.#finishScrollMetrics(previousScrollTop, geometryChanged, restoreScrollPosition)
    if ((writeScrollLeft || restoreScrollPosition) && this.attached && !this.#isHidden()) {
      this.attached.element.scrollLeft = this.scrollLeft
    }
    if (this.scrollTop !== previousScrollTop || this.scrollLeft !== previousScrollLeft) {
      this.#scrollHandler?.()
    }
  }

  #finishScrollMetrics(
    previousScrollTop: number,
    geometryChanged: boolean,
    restoreScrollPosition: boolean,
  ): void {
    if (restoreScrollPosition) {
      this.#nativeScrollNeedsRestore = false
      this.#emitChange()
      this.#syncAttachedNativeScrollTop(true)
      return
    }

    if (this.#shouldEmitImmediately(previousScrollTop, geometryChanged)) {
      // Render the new scroll extent before a native write can be clamped to the old one.
      this.#emitChange()
      this.#syncAttachedNativeScrollTop()
      return
    }
    this.#syncAttachedNativeScrollTop()
    this.#scheduleTrailingScrollEmit()
  }

  /**
   * Scroll events arrive at display rate, but most frames change nothing a
   * consumer can observe: the stable window still covers the visible range
   * and the geometry is untouched. Emitting there pushes a fresh snapshot
   * into every subscriber (React stores included) for no visible effect, so
   * those frames defer to one trailing emit that delivers the exact final
   * scrollTop once scrolling stops. Geometry changes and stable-window shifts
   * still emit at once, and so does capped native scroll (huge files), where
   * the spacer transform derives from scrollTop on every change.
   */
  #shouldEmitImmediately(previousScrollTop: number, geometryChanged: boolean): boolean {
    if (geometryChanged) return true
    if (this.scrollTop === previousScrollTop) return true

    const geometry = this.#scrollGeometry()
    if (geometry.nativeScrollHeight !== geometry.scrollHeight) return true
    return this.#stableWindowWouldChange()
  }

  #scheduleTrailingScrollEmit(): void {
    this.#trailingScrollScheduler.schedule({
      key: this.#trailingScrollKey,
      taskClass: 'visible-render',
      delayMs: TRAILING_SCROLL_EMIT_DELAY_MS,
      run: () => undefined,
      apply: () => this.#emitChange(),
    })
  }

  #cancelTrailingScrollEmit(): void {
    this.#trailingScrollScheduler.cancel(this.#trailingScrollKey)
  }

  #stableWindowWouldChange(): boolean {
    const currentWindow = this.#stableVirtualWindow
    const deadband = stableWindowDeadband(this.overscan())
    if (!currentWindow || deadband === 0) return true

    const visibleRange = this.#getVisibleRange()
    return !stableWindowContainsVisibleRange(
      currentWindow,
      visibleRange,
      deadband,
      this.options.count,
    )
  }

  public getSnapshot(): FixedRowVirtualizerSnapshot {
    const snapshot = this.getViewportSnapshot()
    return { ...snapshot, virtualItems: this.#getVirtualItems(snapshot.visibleRange) }
  }

  public getViewportSnapshot(): Omit<FixedRowVirtualizerSnapshot, 'virtualItems'> {
    const visibleRange = this.#getVisibleRange()
    const totalSize = computeTotalSize(this.options)
    const viewportHeight = this.#snapshotViewportHeight(totalSize)
    const scrollTop = this.#snapshotScrollTop()
    const geometry = this.#scrollGeometry(viewportHeight, totalSize)
    return {
      scrollTop,
      scrollRow: scrollRowForViewport(this.options, visibleRange, scrollTop, totalSize),
      scrollLeft: this.scrollLeft,
      viewportWidth: this.viewportWidth,
      viewportHeight,
      borderBoxWidth: this.borderBoxWidth,
      borderBoxHeight: this.borderBoxHeight,
      totalSize,
      scrollHeight: geometry.scrollHeight,
      nativeScrollHeight: geometry.nativeScrollHeight,
      nativeScrollTop: nativeScrollTopForLogical(scrollTop, geometry),
      visibleRange,
    }
  }

  public get nativeOverlayOffset(): number {
    return this.#nativeClip?.top ?? 0
  }

  public getClippedViewportSnapshot(): Omit<FixedRowVirtualizerSnapshot, 'virtualItems'> {
    const snapshot = this.getViewportSnapshot()
    const clip = this.#nativeClip
    if (!clip || snapshot.viewportHeight === 0) return snapshot
    const scrollTop = snapshot.scrollTop + clip.top
    const visibleRange = this.#getVisibleRange(scrollTop, clip.height)
    return {
      ...snapshot,
      scrollTop,
      scrollRow: scrollRowForViewport(this.options, visibleRange, scrollTop, snapshot.totalSize),
      viewportHeight: clip.height,
      visibleRange,
    }
  }

  #getVisibleRange(
    scrollTop = this.scrollTop,
    viewportHeight = this.viewportHeight,
  ): FixedRowVisibleRange {
    if (this.#isHidden()) return { start: 0, end: 0 }
    if (this.#isAllRowsMode()) return staticVisibleRange(this.options)

    if (this.options.rowHeightIndex) {
      return computeVariableRowVisibleRange({
        rowHeightIndex: this.options.rowHeightIndex,
        scrollTop,
        viewportHeight,
        enabled: this.options.enabled,
      })
    }

    return computeFixedRowVisibleRange({
      count: this.options.count,
      rowHeight: this.options.rowHeight,
      rowGap: this.options.rowGap,
      scrollTop,
      viewportHeight,
      enabled: this.options.enabled,
    })
  }

  #getVirtualItems(range: FixedRowVisibleRange): readonly FixedRowVirtualItem[] {
    const count = this.options.count
    if (!this.options.enabled || count === 0 || range.start === range.end) {
      this.#itemCache.clear()
      this.#stableVirtualWindow = null
      return []
    }

    const window = computeOverscannedRange(count, range, this.overscan())
    const stableWindow = this.#stableWindowForRange(range, window, count)
    if (this.options.rowHeightIndex)
      return collectVariableVirtualItems(this.options.rowHeightIndex, stableWindow)

    this.#pruneItemCache(stableWindow)
    return this.#collectVirtualItems(stableWindow)
  }

  #stableWindowForRange(
    visibleRange: FixedRowVisibleRange,
    desiredWindow: FixedRowVisibleRange,
    count: number,
  ): FixedRowVisibleRange {
    const currentWindow = this.#stableVirtualWindow
    const deadband = stableWindowDeadband(this.overscan())
    if (!currentWindow || deadband === 0) {
      this.#stableVirtualWindow = desiredWindow
      return desiredWindow
    }

    if (stableWindowContainsVisibleRange(currentWindow, visibleRange, deadband, count)) {
      return currentWindow
    }

    this.#stableVirtualWindow = desiredWindow
    return desiredWindow
  }

  #collectVirtualItems(range: FixedRowVisibleRange): FixedRowVirtualItem[] {
    const items: FixedRowVirtualItem[] = []
    for (let index = range.start; index < range.end; index += 1) {
      items.push(this.#getCachedVirtualItem(index))
    }

    return items
  }

  private overscan(): number {
    if (this.options.scrollMode !== VirtualizedTextViewScrollMode.content)
      return this.options.overscan
    const viewportRows = Math.ceil(
      this.viewportHeight / (this.options.rowHeight + this.options.rowGap),
    )
    return Math.max(this.options.overscan, viewportRows)
  }

  #getCachedVirtualItem(index: number): FixedRowVirtualItem {
    const existing = this.#itemCache.get(index)
    if (existing) return existing

    const item = createVirtualItem(index, this.options.rowHeight, this.options.rowGap)
    this.#itemCache.set(index, item)
    return item
  }

  #pruneItemCache(range: FixedRowVisibleRange): void {
    for (const index of this.#itemCache.keys()) {
      if (index >= range.start && index < range.end) continue
      this.#itemCache.delete(index)
    }
  }

  #updateCacheForFixedRows(rowHeight: number, rowGap: number): void {
    if (rowHeight === this.#cachedRowHeight && rowGap === this.#cachedRowGap) return

    this.#cachedRowHeight = rowHeight
    this.#cachedRowGap = rowGap
    this.#itemCache.clear()
    this.#stableVirtualWindow = null
  }

  public setProvisionalNativeScrollTop(top: number | null): void {
    this.#provisionalNativeScrollTop = top
    this.#syncAttachedNativeScrollTop(true)
  }

  #syncScrollPositionFromElement(): void {
    const element = this.attached?.element
    if (!element) return

    const resizeMetrics = this.#takePendingResizeMetrics()
    const viewportHeight = resizeMetrics?.viewportHeight ?? this.viewportHeight
    this.#applyScrollMetrics(
      {
        scrollTop:
          this.#provisionalNativeScrollTop !== null
            ? this.scrollTop
            : this.#logicalScrollTopFromNativeElement(viewportHeight),
        scrollLeft: this.#scrollLeftFromElement(viewportHeight),
        borderBoxHeight: resizeMetrics?.borderBoxHeight ?? this.borderBoxHeight,
        borderBoxWidth: resizeMetrics?.borderBoxWidth ?? this.borderBoxWidth,
        viewportHeight,
        viewportWidth: resizeMetrics?.viewportWidth ?? this.viewportWidth,
        observedScrollportHeight: resizeMetrics?.observedScrollportHeight,
      },
      resizeMetrics !== null,
    )
  }

  #syncFromResizeEntries(entries: readonly ResizeObserverEntry[]): void {
    const element = this.attached?.element
    if (!element) return

    const entry = resizeEntryForElement(entries, element)
    if (!entry) return

    const size = resizeEntrySize(entry)
    if (size.content.height === 0) this.#nativeScrollNeedsRestore = true
    this.#pendingResizeMetrics = {
      scrollLeft: this.#scrollLeftFromElement(size.content.height),
      borderBoxHeight: size.border.height,
      borderBoxWidth: size.border.width,
      viewportHeight: size.content.height,
      viewportWidth: size.content.width,
      // Seeded viewport metrics bypass this browser sample and remain layout-free.
      observedScrollportHeight: readNativeScrollportHeight(element),
    }
    this.#scheduleResizeSync()
  }

  #scheduleScrollSync(): void {
    if (this.#pendingResizeMetrics) this.#cancelScheduledResizeSync()
    if (this.#scrollAnimationFrame !== null) return

    this.#scrollAnimationFrame = scheduleFrame(() => {
      this.#scrollAnimationFrame = null
      this.#syncScrollPositionFromElement()
    })
  }

  #cancelScheduledScrollSync(): void {
    if (this.#scrollAnimationFrame === null) return

    this.#scrollAnimationFrame.cancel()
    this.#scrollAnimationFrame = null
  }

  #scheduleResizeSync(): void {
    if (this.#scrollAnimationFrame !== null) return
    if (this.#resizeAnimationFrame !== null) return

    this.#resizeAnimationFrame = scheduleFrame(() => {
      this.#resizeAnimationFrame = null
      this.#flushPendingResizeMetrics()
    })
  }

  #flushPendingResizeMetrics(): void {
    if (this.options.scrollMode === VirtualizedTextViewScrollMode.content) {
      this.refreshPageViewport()
      return
    }
    const resizeMetrics = this.#takePendingResizeMetrics()
    if (!resizeMetrics) return

    this.#applyScrollMetrics({
      ...resizeMetrics,
      scrollTop: this.scrollTop,
    })
  }

  #takePendingResizeMetrics(): PendingResizeMetrics | null {
    const resizeMetrics = this.#pendingResizeMetrics
    if (!resizeMetrics) return null

    this.#pendingResizeMetrics = null
    this.#cancelScheduledResizeSync()
    return resizeMetrics
  }

  #clearPendingResizeSync(): void {
    this.#pendingResizeMetrics = null
    this.#cancelScheduledResizeSync()
  }

  #cancelScheduledResizeSync(): void {
    if (this.#resizeAnimationFrame === null) return

    this.#resizeAnimationFrame.cancel()
    this.#resizeAnimationFrame = null
  }

  #emitChange(): void {
    this.#cancelTrailingScrollEmit()
    this.#changeHandler?.(this.getSnapshot())
  }

  #scrollGeometry(
    viewportHeight = this.viewportHeight,
    totalSize?: number,
  ): FixedRowScrollGeometry {
    return scrollGeometryForOptions(this.options, viewportHeight, totalSize)
  }

  #logicalScrollTopFromNativeElement(viewportHeight = this.viewportHeight): number {
    if (this.#isAllRowsMode()) return 0
    if (
      this.#isHidden() ||
      this.#nativeScrollNeedsRestore ||
      (this.#viewportMeasured && viewportHeight === 0)
    ) {
      return this.scrollTop
    }

    const attached = this.attached
    const nativeScrollTop = Math.max(0, attached?.element.scrollTop ?? 0)
    if (isHiddenScrollReset(attached, this.scrollTop, nativeScrollTop)) return this.scrollTop
    this.#observedNativeScrollTop = nativeScrollTop
    const geometry = this.#scrollGeometry()
    const mappedTop = nativeScrollTopForLogical(this.scrollTop, geometry)
    const mapping = this.#nativeScrollMapping
    const previousNativeTop = mapping?.requested === mappedTop ? mapping.actual : mappedTop
    // The current mapping identifies the anchor even while a new viewport height is pending.
    if (nativeScrollTop === mappedTop || nativeScrollTop === previousNativeTop)
      return this.scrollTop

    if (
      attached &&
      nativeScrollTop < previousNativeTop &&
      nativeExtentClampedOffset(attached, nativeScrollTop, previousNativeTop)
    )
      return this.scrollTop

    const nextGeometry =
      viewportHeight === this.viewportHeight ? geometry : this.#scrollGeometry(viewportHeight)
    const logicalTop = logicalScrollTopForNative(nativeScrollTop, nextGeometry)
    // Preserve the browser sample through the inverse mapping, including floating-point error.
    this.#nativeScrollMapping =
      nativeScrollTop <= nextGeometry.maxNativeScrollTop + NATIVE_ENDPOINT_ESTIMATE_MARGIN
        ? {
            requested: nativeScrollTopForLogical(logicalTop, nextGeometry),
            actual: nativeScrollTop,
          }
        : null
    return logicalTop
  }

  #scrollLeftFromElement(viewportHeight: number): number {
    if (this.#isHidden() || this.#nativeScrollNeedsRestore || viewportHeight === 0) {
      return this.scrollLeft
    }
    const left = this.attached?.element.scrollLeft ?? this.scrollLeft
    return isHiddenScrollReset(this.attached, this.scrollLeft, left) ? this.scrollLeft : left
  }

  #syncAttachedNativeScrollLeft(): void {
    const element = this.attached?.element
    if (!element || this.#isHidden() || element.scrollLeft === this.scrollLeft) return
    element.scrollLeft = this.scrollLeft
  }

  #syncAttachedNativeScrollTop(readCurrent = false): void {
    if (this.options.scrollMode !== VirtualizedTextViewScrollMode.virtualized || this.#isHidden())
      return

    const element = this.attached?.element
    if (!element) return
    const requested =
      this.#provisionalNativeScrollTop ??
      nativeScrollTopForLogical(this.scrollTop, this.#scrollGeometry())
    if (readCurrent) this.#observedNativeScrollTop = element.scrollTop
    const actual = this.#observedNativeScrollTop
    if (requested === actual) return
    const mapping = this.#nativeScrollMapping
    if (mapping?.requested === requested && mapping.actual === actual) return

    element.scrollTop = requested
    this.#observedNativeScrollTop = element.scrollTop
    // Keep the logical request when the browser rounds it. A write clamped to an old extent
    // must remain retryable once the spacer is laid out.
    this.#nativeScrollMapping =
      Math.abs(this.#observedNativeScrollTop - requested) <= NATIVE_SCROLL_ROUNDING_TOLERANCE
        ? { requested, actual: this.#observedNativeScrollTop }
        : null
  }

  #syncAttachedScrollMode(): void {
    const attached = this.attached
    if (!attached) return

    if (this.options.scrollMode !== VirtualizedTextViewScrollMode.virtualized) {
      this.#disableAttachedScrollElement(attached)
      if (this.options.scrollMode === VirtualizedTextViewScrollMode.content) {
        this.#releaseViewportObservation ??= observePageViewport(
          attached.element,
          () => this.refreshPageViewport(),
          () => this.#synchronizePageViewport(true),
        )
      } else this.#stopViewportObservation()
      return
    }

    this.#enableAttachedScrollElement(attached)
    if (attached.observeNativeClip && !this.#releaseViewportObservation) {
      this.#synchronizeNativeClip(false)
      this.#releaseViewportObservation = observePageViewport(
        attached.element,
        () => this.#updateNativeClip(false),
        () => this.#updateNativeClip(true),
        true,
      )
    }
  }

  #stopViewportObservation(): void {
    this.#releaseViewportObservation?.()
    this.#releaseViewportObservation = null
    this.#nativeClip = null
  }

  #updateNativeClip(hidden: boolean): void {
    if (this.#synchronizeNativeClip(hidden)) this.#emitChange()
  }

  #synchronizeNativeClip(hidden: boolean): boolean {
    const attached = this.attached
    if (!attached?.observeNativeClip || this.viewportHeight === 0) return false
    const element = attached.element
    if (!hidden && element.offsetHeight === 0) return false
    const viewport = hidden ? { top: 0, height: 0 } : readPageViewport(element, this.viewportHeight)
    const clipped = viewport.top > 0 || viewport.height < this.viewportHeight
    const next = clipped ? viewport : null
    if (next?.top === this.#nativeClip?.top && next?.height === this.#nativeClip?.height)
      return false
    this.#nativeClip = next
    return true
  }

  #synchronizePageViewport(hidden: boolean): void {
    const element = this.attached?.element
    if (!element || this.options.scrollMode !== VirtualizedTextViewScrollMode.content) return
    const resize = this.#takePendingResizeMetrics()
    const visible = hidden ? { top: 0, height: 0 } : readPageViewport(element)
    this.#applyScrollMetrics({
      scrollTop: logicalScrollTopForNative(visible.top, this.#scrollGeometry(visible.height)),
      viewportHeight: visible.height,
      viewportWidth:
        resize?.viewportWidth ??
        (this.#viewportMeasured ? this.viewportWidth : element.clientWidth),
      borderBoxHeight: resize?.borderBoxHeight ?? this.borderBoxHeight,
      borderBoxWidth: resize?.borderBoxWidth ?? this.borderBoxWidth,
      observedScrollportHeight: resize?.observedScrollportHeight,
    })
  }

  #enableAttachedScrollElement(attached: AttachedScrollElement): void {
    if (attached.scrollListenerAttached) return

    attached.element.addEventListener('scroll', attached.onScroll, { passive: true })
    attached.scrollListenerAttached = true
  }

  #disableAttachedScrollElement(attached: AttachedScrollElement): void {
    if (attached.scrollListenerAttached) {
      attached.element.removeEventListener('scroll', attached.onScroll)
      attached.scrollListenerAttached = false
    }

    this.#observedNativeScrollTop = 0
    this.#nativeScrollMapping = null
    this.#cancelScheduledScrollSync()
  }

  #normalizeScrollTopForMetrics(scrollTop: number, viewportHeight: number): number {
    if (this.#isAllRowsMode()) return 0

    return normalizeScrollTopForMetrics(scrollTop, this.#scrollGeometry(viewportHeight))
  }

  #snapshotViewportHeight(totalSize: number): number {
    if (this.#isHidden()) return 0
    if (this.#isAllRowsMode()) return totalSize

    return this.viewportHeight
  }

  #snapshotScrollTop(): number {
    if (this.#isAllRowsMode()) return 0

    return this.scrollTop
  }

  /**
   * Read before the new sizes are folded in, because adopting them rewrites the
   * very offsets the anchor is measured against.
   */
  #viewportAnchor(): ViewportAnchor | null {
    if (
      this.options.scrollMode !== VirtualizedTextViewScrollMode.virtualized ||
      this.scrollTop <= 0 ||
      this.options.count === 0
    )
      return null

    const index = this.options.rowHeightIndex
    const row = index
      ? rowHeightIndexRowAtOffset(index, this.scrollTop)
      : fixedRowIndexAtOffset(
          this.options.count,
          this.options.rowHeight,
          this.options.rowGap,
          this.scrollTop,
        )
    return {
      row,
      start: index
        ? rowHeightIndexStart(index, row)
        : row * (this.options.rowHeight + this.options.rowGap),
      rowCount: this.options.count,
      rowSizes: index?.rowSizes ?? null,
      rowHeight: this.options.rowHeight,
    }
  }

  #isAllRowsMode(): boolean {
    return this.options.scrollMode === VirtualizedTextViewScrollMode.static
  }

  #isHidden(): boolean {
    return this.#viewportMeasured && this.viewportHeight === 0
  }
}

/** The row at the top of the viewport, as the layout being replaced saw it. */
type ViewportAnchor = {
  readonly row: number
  readonly start: number
  readonly rowCount: number
  readonly rowSizes: readonly number[] | null
  readonly rowHeight: number
}

/**
 * Height that appears, disappears or resolves above the viewport must not drag
 * the rows the reader is looking at down the screen: whatever offset the top
 * visible row gains, the scroll offset gains with it. Heights below it need no
 * correction — they leave its offset alone — so the whole rule is one lookup of
 * where that row ended up.
 */
function anchoredScrollTop(
  anchor: ViewportAnchor | null,
  next: NormalizedFixedRowVirtualizerOptions,
  scrollTop: number,
): number {
  if (!anchor || next.scrollMode !== VirtualizedTextViewScrollMode.virtualized) return scrollTop

  // A layout with no height index is one where every row is the base height, not
  // one that cannot be anchored: withdrawing the last variable row above the
  // viewport is exactly the case that needs the correction most.
  const index = next.rowHeightIndex
  const nextLayout = {
    rowSizes: index?.rowSizes ?? null,
    rowCount: index ? index.rowSizes.length : next.count,
    rowHeight: next.rowHeight,
  }

  const anchorRow = anchorRowInNextLayout(anchor, nextLayout)
  if (anchorRow === null) return scrollTop

  const nextStart = index
    ? rowHeightIndexStart(index, anchorRow)
    : anchorRow * (next.rowHeight + next.rowGap)
  return scrollTop + nextStart - anchor.start
}

/** Row heights of one layout, whether or not it needed an index to hold them. */
type AnchorLayout = {
  readonly rowSizes: readonly number[] | null
  readonly rowCount: number
  readonly rowHeight: number
}

function layoutRowSize(layout: AnchorLayout, row: number): number {
  return layout.rowSizes?.[row] ?? layout.rowHeight
}

/**
 * An unchanged row count makes the index itself the anchor row's identity. When
 * rows were added or dropped the anchor survives only if every row from the
 * first height change onwards reappears displaced by the whole count
 * difference — one contiguous run inserted or taken away, which is what
 * collapsing or expanding a fold produces. Anything else is a different set of rows,
 * where carrying the offset over would preserve a position that means nothing.
 *
 * Heights are the only evidence there is, so a run of rows identical in height
 * to the ones it displaced is invisible here: prepending five plain lines to a
 * document of plain lines reads exactly like appending five to the end, and the
 * anchor stays put. Distinguishing them needs the caller to say where it edited,
 * which is a wider change than this layer.
 */
function anchorRowInNextLayout(anchor: ViewportAnchor, next: AnchorLayout): number | null {
  const displacement = next.rowCount - anchor.rowCount
  if (displacement === 0) return anchor.row

  const changedRow = firstChangedAnchorRow(anchor, next)
  if (anchor.row < changedRow) return anchor.row

  // Removed rows have no counterpart, so the anchor has to sit past the run.
  const firstDisplacedRow = changedRow - Math.min(0, displacement)
  if (anchor.row < firstDisplacedRow) return null
  if (!anchorRowsDisplacedFrom(anchor, next, firstDisplacedRow, displacement)) return null

  return anchor.row + displacement
}

function firstChangedAnchorRow(anchor: ViewportAnchor, next: AnchorLayout): number {
  const shared = Math.min(anchor.rowCount, next.rowCount)
  for (let row = 0; row < shared; row += 1) {
    if (anchorRowSize(anchor, row) !== layoutRowSize(next, row)) return row
  }

  return shared
}

function anchorRowsDisplacedFrom(
  anchor: ViewportAnchor,
  next: AnchorLayout,
  fromRow: number,
  displacement: number,
): boolean {
  for (let row = fromRow; row < anchor.rowCount; row += 1) {
    if (anchorRowSize(anchor, row) !== layoutRowSize(next, row + displacement)) return false
  }

  return true
}

function anchorRowSize(anchor: ViewportAnchor, row: number): number {
  return anchor.rowSizes?.[row] ?? anchor.rowHeight
}

function computeOverscannedRange(
  count: number,
  range: FixedRowVisibleRange,
  overscan: number | undefined,
): FixedRowVisibleRange {
  if (range.start === range.end) return range

  const normalizedOverscan = normalizeOverscan(overscan)
  return {
    start: clamp(range.start - normalizedOverscan, 0, count),
    end: clamp(range.end + normalizedOverscan, 0, count),
  }
}

function stableWindowDeadband(overscan: number): number {
  if (overscan < 2) return 0

  // TODO(editor-perf): Make WebKit faster without weakening syntax quality.
  // 2026-06-05 seeded platform scroll bench, 80 x 36px steps:
  // before stable windows, Chrome ran 80 token-highlight range updates
  // (21.3ms total range work, 13.67ms segment work). This capped deadband
  // measured 10 updates in Chrome (3.83ms range, 2.27ms segment, 0 long frames),
  // WebKit still averaged 36.64ms/frame with 11.5 long frames. Keep this gate:
  // `bun run --cwd apps/web bench:editor-scroll:gate`.
  //
  // Direction: recycle headroom is `overscan - deadband`, so RAISING the
  // deadband recycles MORE often, on every engine. The deadband is a trigger
  // margin, not a throttle; the lever for less-frequent recycling is overscan.
  return Math.min(2, Math.floor(overscan / 2))
}

function stableWindowContainsVisibleRange(
  window: FixedRowVisibleRange,
  visibleRange: FixedRowVisibleRange,
  deadband: number,
  count: number,
): boolean {
  const safeStart = window.start === 0 ? window.start : window.start + deadband
  const safeEnd = window.end === count ? window.end : window.end - deadband
  return visibleRange.start >= safeStart && visibleRange.end <= safeEnd
}

function createVirtualItem(index: number, rowHeight: number, rowGap: number): FixedRowVirtualItem {
  return {
    index,
    start: index * (rowHeight + rowGap),
    size: rowHeight,
  }
}

type NormalizedFixedRowVirtualizerOptions = Required<
  Omit<FixedRowVirtualizerOptions, 'rowSizes' | 'scheduler'>
> & {
  readonly rowSizes: readonly number[] | null
  readonly rowHeightIndex: RowHeightIndex | null
}

function normalizeOptions(
  options: FixedRowVirtualizerOptions,
  previous: NormalizedFixedRowVirtualizerOptions | null = null,
): NormalizedFixedRowVirtualizerOptions {
  const count = normalizeCount(options.count)
  const rowGap = normalizeRowGap(options.rowGap)
  const rowHeightIndex = normalizeRowHeightIndex(options.rowSizes, count, rowGap, previous)
  return {
    count,
    rowHeight: normalizeRowHeight(options.rowHeight),
    rowGap,
    rowSizes: rowHeightIndex?.rowSizes ?? null,
    rowHeightIndex,
    overscan: normalizeOverscan(options.overscan),
    enabled: options.enabled ?? true,
    maxScrollHeight: normalizeMaxScrollHeight(options.maxScrollHeight),
    scrollMode: normalizeScrollMode(options.scrollMode),
    scrollPastEnd: options.scrollPastEnd ?? false,
  }
}

function denormalizeOptions(
  options: NormalizedFixedRowVirtualizerOptions,
): FixedRowVirtualizerOptions {
  return {
    count: options.count,
    rowHeight: options.rowHeight,
    rowGap: options.rowGap,
    rowSizes: options.rowSizes ?? undefined,
    overscan: options.overscan,
    enabled: options.enabled,
    maxScrollHeight: options.maxScrollHeight,
    scrollMode: options.scrollMode,
    scrollPastEnd: options.scrollPastEnd,
  }
}

function sameNormalizedOptions(
  left: NormalizedFixedRowVirtualizerOptions,
  right: NormalizedFixedRowVirtualizerOptions,
): boolean {
  return (
    left.count === right.count &&
    left.rowHeight === right.rowHeight &&
    left.rowGap === right.rowGap &&
    left.overscan === right.overscan &&
    left.enabled === right.enabled &&
    left.maxScrollHeight === right.maxScrollHeight &&
    left.scrollMode === right.scrollMode &&
    left.scrollPastEnd === right.scrollPastEnd &&
    sameRowSizes(left.rowSizes, right.rowSizes)
  )
}

function sameRowSizes(left: readonly number[] | null, right: readonly number[] | null): boolean {
  if (left === right) return true
  if (!left || !right) return false
  if (left.length !== right.length) return false

  return left.every((size, index) => size === right[index])
}

function computeTotalSize(options: NormalizedFixedRowVirtualizerOptions): number {
  if (options.rowHeightIndex) return options.rowHeightIndex.totalSize

  return computeFixedRowTotalSize(options.count, options.rowHeight, options.rowGap)
}

type FixedRowScrollGeometry = {
  readonly scrollHeight: number
  readonly nativeScrollHeight: number
  readonly maxScrollTop: number
  readonly maxNativeScrollTop: number
}

function scrollGeometryForOptions(
  options: NormalizedFixedRowVirtualizerOptions,
  viewportHeight: number,
  totalSize = computeTotalSize(options),
): FixedRowScrollGeometry {
  if (options.scrollMode === VirtualizedTextViewScrollMode.static)
    return staticScrollGeometry(totalSize)

  const normalizedViewportHeight = Math.max(0, normalizeNumber(viewportHeight))
  const scrollHeight =
    totalSize +
    (options.scrollMode === VirtualizedTextViewScrollMode.content
      ? 0
      : scrollPaddingEnd(options, normalizedViewportHeight))
  const nativeScrollHeight = nativeScrollHeightFor(
    scrollHeight,
    normalizedViewportHeight,
    options.maxScrollHeight,
  )

  return {
    scrollHeight,
    nativeScrollHeight,
    maxScrollTop: Math.max(0, scrollHeight - normalizedViewportHeight),
    maxNativeScrollTop: Math.max(0, nativeScrollHeight - normalizedViewportHeight),
  }
}

function staticScrollGeometry(totalSize: number): FixedRowScrollGeometry {
  return {
    scrollHeight: totalSize,
    nativeScrollHeight: totalSize,
    maxScrollTop: 0,
    maxNativeScrollTop: 0,
  }
}

function nextScrollTopForOptions(
  options: NormalizedFixedRowVirtualizerOptions,
  currentScrollTop: number,
  viewportHeight: number,
): number {
  if (options.scrollMode === VirtualizedTextViewScrollMode.static) return 0

  return clampScrollTopForGeometry(
    currentScrollTop,
    scrollGeometryForOptions(options, viewportHeight),
  )
}

function staticVisibleRange(options: NormalizedFixedRowVirtualizerOptions): FixedRowVisibleRange {
  const count = options.rowHeightIndex?.rowSizes.length ?? options.count
  if (!options.enabled || count === 0) return { start: 0, end: 0 }

  return { start: 0, end: count }
}

function scrollPaddingEnd(
  options: NormalizedFixedRowVirtualizerOptions,
  viewportHeight: number,
): number {
  if (options.count === 0 || !options.scrollPastEnd) return 0

  return Math.max(0, viewportHeight - lastRowHeight(options))
}

function lastRowHeight(options: NormalizedFixedRowVirtualizerOptions): number {
  if (options.rowHeightIndex) {
    return options.rowHeightIndex.rowSizes.at(-1) ?? DEFAULT_ROW_HEIGHT
  }

  return options.rowHeight
}

function nativeScrollHeightFor(
  scrollHeight: number,
  viewportHeight: number,
  maxScrollHeight: number,
): number {
  if (scrollHeight <= maxScrollHeight) return scrollHeight

  return Math.max(viewportHeight, maxScrollHeight)
}

function nativeScrollTopForLogical(scrollTop: number, geometry: FixedRowScrollGeometry): number {
  const logical = clampScrollTopForGeometry(scrollTop, geometry)
  if (geometry.maxScrollTop <= geometry.maxNativeScrollTop) return logical
  if (geometry.maxScrollTop === 0 || geometry.maxNativeScrollTop === 0) return 0

  return (logical / geometry.maxScrollTop) * geometry.maxNativeScrollTop
}

function logicalScrollTopForNative(
  nativeScrollTop: number,
  geometry: FixedRowScrollGeometry,
): number {
  const native = clamp(nativeScrollTop, 0, geometry.maxNativeScrollTop)
  if (geometry.maxScrollTop <= geometry.maxNativeScrollTop) return native
  if (geometry.maxScrollTop === 0 || geometry.maxNativeScrollTop === 0) return 0

  return (native / geometry.maxNativeScrollTop) * geometry.maxScrollTop
}

export function readNativeScrollportHeight(
  element: HTMLElement,
  clientHeight = element.clientHeight,
): NativeScrollportHeight {
  return { clientHeight, usedHeight: usedNativeScrollportHeight(element) }
}

function usedNativeScrollportHeight(element: HTMLElement): string | undefined {
  return element.ownerDocument.defaultView?.getComputedStyle(element).height
}

// A queued scroll frame can run after the host hides and before ResizeObserver reports it.
function isHiddenScrollReset(
  attached: AttachedScrollElement | null,
  previous: number,
  observed: number,
): boolean {
  if (observed !== 0 || previous === 0 || !attached?.scrollportHeight?.clientHeight) return false
  return attached.element.clientHeight === 0
}

function nativeExtentClampedOffset(
  attached: AttachedScrollElement,
  observed: number,
  previous: number,
): boolean {
  const { element, scrollportHeight } = attached
  if (!scrollportHeight) return false
  const clientHeight = element.clientHeight
  if (clientHeight === 0) return false
  const roundedEndpoint = element.scrollHeight - clientHeight
  if (Math.abs(observed - roundedEndpoint) > NATIVE_ENDPOINT_ESTIMATE_MARGIN) return false
  if (
    clientHeight === scrollportHeight.clientHeight &&
    usedNativeScrollportHeight(element) === scrollportHeight.usedHeight
  )
    return false

  // Integer dimensions locate the endpoint but cannot distinguish it from nearby input.
  // Ask the browser how the old offset fits, then restore any different observation before paint.
  element.scrollTo({ top: previous, behavior: 'instant' })
  if (element.scrollTop === observed) return true
  element.scrollTo({ top: observed, behavior: 'instant' })
  return false
}

function clampScrollTopForGeometry(scrollTop: number, geometry: FixedRowScrollGeometry): number {
  return clamp(scrollTop, 0, geometry.maxScrollTop)
}

function normalizeScrollTopForMetrics(scrollTop: number, geometry: FixedRowScrollGeometry): number {
  const normalized = Math.max(0, normalizeNumber(scrollTop))
  if (geometry.scrollHeight === geometry.maxScrollTop) return normalized
  return clampScrollTopForGeometry(normalized, geometry)
}

function computeVariableRowVisibleRange(options: {
  readonly rowHeightIndex: RowHeightIndex
  readonly scrollTop: number
  readonly viewportHeight: number
  readonly enabled?: boolean
}): FixedRowVisibleRange {
  const count = options.rowHeightIndex.rowSizes.length
  if (options.enabled === false || count === 0) return { start: 0, end: 0 }

  const scrollTop = Math.max(0, normalizeNumber(options.scrollTop))
  const viewportHeight = Math.max(0, normalizeNumber(options.viewportHeight))
  if (viewportHeight === 0) return { start: 0, end: 0 }

  const start = rowHeightIndexRowAtOffset(options.rowHeightIndex, scrollTop)
  const end = clamp(
    rowHeightIndexRowAfterOffset(options.rowHeightIndex, scrollTop + viewportHeight),
    start + 1,
    count,
  )
  return { start, end }
}

function collectVariableVirtualItems(
  rowHeightIndex: RowHeightIndex,
  range: FixedRowVisibleRange,
): FixedRowVirtualItem[] {
  const items: FixedRowVirtualItem[] = []

  for (let index = range.start; index < range.end; index += 1) {
    items.push({
      index,
      start: rowHeightIndexStart(rowHeightIndex, index),
      size: rowHeightIndex.rowSizes[index] ?? DEFAULT_ROW_HEIGHT,
    })
  }

  return items
}

function scrollRowForViewport(
  options: NormalizedFixedRowVirtualizerOptions,
  visibleRange: FixedRowVisibleRange,
  scrollTop: number,
  totalSize: number,
): number {
  if (visibleRange.start === visibleRange.end) return 0
  const index = options.rowHeightIndex
  const stride = options.rowHeight + options.rowGap
  let row = visibleRange.start
  let top = index ? rowHeightIndexStart(index, row) : row * stride
  // The first visible row skips a preceding gap; motion still belongs to that preceding row.
  if (scrollTop < top && row > 0) {
    row -= 1
    top = index ? rowHeightIndexStart(index, row) : row * stride
  }
  const nextTop = index ? rowHeightIndexStart(index, row + 1) : (row + 1) * stride
  const bottom = Math.min(totalSize, nextTop)
  return row + clamp((scrollTop - top) / (bottom - top), 0, 1)
}

function fixedRowIndexAtOffset(
  count: number,
  rowHeight: number,
  rowGap: number,
  offset: number,
): number {
  const stride = rowHeight + rowGap
  const index = clamp(Math.floor(offset / stride), 0, count - 1)
  const rowBottom = index * stride + rowHeight
  if (offset < rowBottom) return index
  return Math.min(index + 1, count - 1)
}

function fixedRowIndexAfterOffset(
  count: number,
  rowHeight: number,
  rowGap: number,
  offset: number,
): number {
  const stride = rowHeight + rowGap
  const index = clamp(Math.floor(offset / stride), 0, count)
  const rowStart = index * stride
  if (offset <= rowStart) return index
  return Math.min(index + 1, count)
}

function totalRowGap(count: number, rowGap: number): number {
  return Math.max(0, count - 1) * rowGap
}

function normalizeRowHeightIndex(
  rowSizes: readonly number[] | undefined,
  count: number,
  rowGap: number,
  previous: NormalizedFixedRowVirtualizerOptions | null,
): RowHeightIndex | null {
  if (!rowSizes || rowSizes.length !== count) return null

  const previousIndex = previous?.rowHeightIndex ?? null
  // Options that leave the sizes alone hand back the array we already normalized.
  const normalized = rowSizes === previous?.rowSizes ? rowSizes : rowSizes.map(normalizeRowHeight)
  if (!previousIndex) return createRowHeightIndex(normalized, rowGap)

  return updateRowHeightIndex(previousIndex, normalized, rowGap)
}

function normalizeCount(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.floor(value)
}

function normalizeRowHeight(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_ROW_HEIGHT
  return value
}

function normalizeRowGap(value: number | undefined): number {
  if (!Number.isFinite(value) || value === undefined || value < 0) return DEFAULT_ROW_GAP
  return value
}

function normalizeOverscan(value: number | undefined): number {
  if (!Number.isFinite(value) || value === undefined || value <= 0) return 0
  return Math.floor(value)
}

function normalizeMaxScrollHeight(value: number | undefined): number {
  if (!Number.isFinite(value) || value === undefined || value <= 0) {
    return DEFAULT_MAX_SCROLL_HEIGHT
  }

  return Math.floor(value)
}

function normalizeScrollMode(value: FixedRowScrollMode | undefined): FixedRowScrollMode {
  if (
    value === VirtualizedTextViewScrollMode.static ||
    value === VirtualizedTextViewScrollMode.content
  )
    return value

  return 'virtualized'
}

function normalizeNumber(value: number): number {
  if (!Number.isFinite(value)) return 0
  return value
}

function optionalNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  return Math.max(0, normalizeNumber(value))
}

function optionalBorderBoxMetric(
  value: number | undefined,
  current: number,
  viewportValue: number,
  rawViewportValue: number | undefined,
): number {
  if (value !== undefined) return Math.max(0, normalizeNumber(value))
  if (rawViewportValue !== undefined) return viewportValue
  return current
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function resizeEntryForElement(
  entries: readonly ResizeObserverEntry[],
  element: Element,
): ResizeObserverEntry | null {
  for (const entry of entries) {
    if (entry.target === element) return entry
  }

  return entries[0] ?? null
}

function resizeEntrySize(entry: ResizeObserverEntry): {
  readonly content: {
    readonly width: number
    readonly height: number
  }
  readonly border: {
    readonly width: number
    readonly height: number
  }
} {
  const content = resizeObserverBox(entry.contentBoxSize) ?? {
    width: entry.contentRect.width,
    height: entry.contentRect.height,
  }
  const border = resizeObserverBox(entry.borderBoxSize) ?? content
  return { content, border }
}

function resizeObserverBox(
  size: ResizeObserverEntry['contentBoxSize'],
): { readonly width: number; readonly height: number } | null {
  const box = Array.isArray(size) ? size[0] : size
  if (!box) return null
  return { width: box.inlineSize, height: box.blockSize }
}

function createResizeObserver(callback: ResizeObserverCallback): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') return null
  return new ResizeObserver(callback)
}
