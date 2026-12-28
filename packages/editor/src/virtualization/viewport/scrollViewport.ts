import { DEFAULT_MAX_SCROLL_HEIGHT, type FixedRowVirtualizerSnapshot } from './fixedRowVirtualizer'
import type { VirtualizedTextViewOptions } from '../virtualizedTextViewTypes'
import { invalidateScrollElementPadding, scrollElementPadding } from '../virtualizedTextViewHelpers'
import { GutterScrollMode } from '../virtualizedTextViewTypes'
import { clamp } from '../../style-utils'
import { HorizontalDirection } from '../../text/horizontalDirection'

type ScrollLayer = ReturnType<typeof createScrollLayer>
type GutterScroll = NonNullable<VirtualizedTextViewOptions['gutterScroll']>

const stickyScrollHeightLimits = new WeakMap<Document, number>()

export class ScrollViewport {
  public readonly textContent: HTMLDivElement
  public readonly textSpacer: HTMLDivElement
  public readonly gutterSpacer: HTMLDivElement
  public readonly overlay: HTMLDivElement
  readonly #extent: HTMLDivElement
  readonly #lead: HTMLDivElement
  #windowStart = 0
  #travel = 0
  private readonly frame: HTMLDivElement
  private readonly layers: readonly [ScrollLayer, ScrollLayer]
  #gutterScroll: GutterScroll
  // CSS serializes fractional sizes with less precision than ResizeObserver reports.
  private viewportWidth = -1
  private viewportHeight = -1
  #originY = 0
  #documentWidth = -1
  #gutterScrollLeft = 0
  #pageScrolled = false
  /** Every reservation change passes through here, including the provisional paint's. */
  public onReservedOverlayWidthChange: ((side: 'left' | 'right') => void) | null = null

  public constructor(
    private readonly scrollElement: HTMLDivElement,
    options: { readonly capture?: boolean; readonly gutterScroll?: GutterScroll } = {},
  ) {
    this.#gutterScroll = options.gutterScroll ?? 'fixed'
    const document = scrollElement.ownerDocument
    this.#extent = document.createElement('div')
    this.#extent.className = 'editor-virtualized-extent'
    if (options.capture) {
      this.#extent.style.cssText = 'position:absolute;inset:0 auto auto 0;opacity:0;contain:strict'
      this.#extent.inert = true
      this.#extent.setAttribute('aria-hidden', 'true')
    }
    this.#lead = document.createElement('div')
    this.frame = document.createElement('div')
    this.frame.className = 'editor-virtualized-viewport'
    this.overlay = document.createElement('div')
    this.overlay.className = 'editor-virtualized-viewport-overlay'
    const text = createScrollLayer(document, 'text')
    const gutter = createScrollLayer(document, 'gutter')
    this.layers = [text, gutter]
    this.textContent = text.content
    this.textSpacer = text.spacer
    this.gutterSpacer = gutter.spacer
    this.frame.append(text.clip, gutter.clip)
    this.#extent.append(this.overlay, this.#lead, this.frame)
    scrollElement.append(this.#extent)
    // The origin waits for the first viewport size: reading padding here would force a style pass
    // on every editor built, before the open that lays it out anyway.
  }

  public dispose(): void {
    this.#extent.remove()
  }

  public reserveOverlayWidth(side: 'left' | 'right', width: number): boolean {
    const value = width > 0 && Number.isFinite(width) ? `${Math.ceil(width)}px` : ''
    const property = overlayPaddingProperty(side)
    if (this.scrollElement.style[property] === value) return false

    this.scrollElement.style[property] = value
    invalidateScrollElementPadding(this.scrollElement)
    this.#synchronizeOrigin()
    this.onReservedOverlayWidthChange?.(side)
    return true
  }

  public reservedOverlayWidth(side: 'left' | 'right'): number {
    const width = Number.parseFloat(this.scrollElement.style[overlayPaddingProperty(side)])
    return Number.isFinite(width) ? width : 0
  }

  public setViewportSize(width: number, height: number): boolean {
    width = Math.max(0, width)
    height = Math.max(0, height)
    if (this.viewportWidth === width && this.viewportHeight === height) return false
    this.viewportWidth = width
    this.viewportHeight = height
    const nextWidth = `${width}px`
    const nextHeight = `${height}px`

    // A host stylesheet that changes the padding also changes the content box, which lands here.
    invalidateScrollElementPadding(this.scrollElement)
    this.#synchronizeOrigin()
    this.overlay.style.width = nextWidth
    this.overlay.style.height = nextHeight
    // The pinned overlay shares the scrollport with the rows without taking up flow space.
    this.overlay.style.marginBottom = `-${nextHeight}`
    this.frame.style.width = nextWidth
    this.frame.style.height = nextHeight
    for (const layer of this.layers) {
      layer.content.style.width = nextWidth
      layer.content.style.height = nextHeight
    }
    return true
  }

  public setDocumentWidth(width: number): void {
    // Compared with what was written, not with `style.width`: CSS serializes a fractional width
    // with fewer digits, so that comparison never matches and every call would rewrite it.
    if (this.#documentWidth === width) return

    this.#documentWidth = width
    const value = `${width}px`
    this.#extent.style.width = value
    for (const layer of this.layers) layer.spacer.style.width = value
  }

  public visibleGutterWidth(width: number, left: number): number {
    return this.#gutterScroll === GutterScrollMode.content ? Math.max(0, width - left) : width
  }

  public get gutterScroll(): GutterScroll {
    return this.#gutterScroll
  }

  public setGutterScroll(mode: GutterScroll): boolean {
    if (this.#gutterScroll === mode) return false
    this.#gutterScroll = mode
    return true
  }

  /** A pointer can arrive before the virtualizer observes the native offset. */
  public paintedScrollTop(logicalTop: number): number {
    if (!this.#travel) return logicalTop
    return clamp(this.scrollElement.scrollTop, this.#windowStart, this.#windowStart + this.#travel)
  }

  /** Native travel is safe only while the mounted rows cover a whole screen. */
  public setPaintWindow(snapshot?: FixedRowVirtualizerSnapshot): void {
    const first = snapshot?.virtualItems[0]
    const last = snapshot?.virtualItems.at(-1)
    if (!snapshot || !first || !last || snapshot.nativeScrollHeight !== snapshot.scrollHeight) {
      this.#setTravel(0, 0)
      return
    }
    // A vertically padded scrollport needs a stationary clip inside its padding.
    const padding = scrollElementPadding(this.scrollElement)
    if (padding.top || padding.bottom) return this.#setTravel(0, 0)
    const start = first.start
    const end = last.start + last.size
    const limit = end >= snapshot.totalSize ? snapshot.scrollHeight : end
    const travel = limit - snapshot.viewportHeight - start
    if (travel <= 0 || snapshot.scrollTop < start || snapshot.scrollTop > start + travel) {
      this.#setTravel(0, 0)
      return
    }
    this.#setTravel(start, travel)
  }

  #setTravel(start: number, travel: number): void {
    if (start === this.#windowStart && travel === this.#travel) return
    // A separate block puts the sticky frame at the first mounted row. A margin on
    // the frame would also constrain its sticky position when scrolling back up.
    this.#windowStart = start
    this.#lead.style.height = `${start}px`
    if (travel === this.#travel) return
    this.#travel = travel
    this.#synchronizeOrigin()
    for (const layer of this.layers) layer.clip.style.bottom = `${-travel}px`
  }

  public setScrollPosition(
    left: number,
    top: number,
    pageScrolled = false,
    nativeOverlayOffset = 0,
  ): void {
    if (this.#pageScrolled !== pageScrolled) {
      this.#pageScrolled = pageScrolled
      this.#synchronizeOrigin()
    }
    const overlayTop = pageScrolled ? top : nativeOverlayOffset
    const overlayTransform = overlayTop ? `translateY(${overlayTop}px)` : ''
    if (this.overlay.style.transform !== overlayTransform)
      this.overlay.style.transform = overlayTransform
    if (this.#travel) top = this.#windowStart
    if (pageScrolled) top = 0
    const textTransform = `translate(${-left}px, ${-top}px)`
    const gutterLeft = this.#gutterScroll === GutterScrollMode.content ? left : 0
    const gutterTransform = `translate(${-gutterLeft}px, ${-top}px)`
    if (this.#gutterScrollLeft !== gutterLeft) {
      this.#gutterScrollLeft = gutterLeft
      this.scrollElement.style.setProperty('--editor-gutter-scroll-left', `${gutterLeft}px`)
    }
    if (this.layers[0].content.style.transform !== textTransform)
      this.layers[0].content.style.transform = textTransform
    if (this.layers[1].content.style.transform !== gutterTransform)
      this.layers[1].content.style.transform = gutterTransform
  }

  public get maxScrollHeight(): number | undefined {
    const limit = stickyScrollHeightLimit(this.scrollElement.ownerDocument)
    if (limit === undefined) return undefined
    const zoom = Math.max(1, cssZoom(this.scrollElement))
    return Math.min(DEFAULT_MAX_SCROLL_HEIGHT, Math.floor(limit / zoom))
  }

  public get paintOffsetY(): number {
    return -this.#originY
  }

  public setDocumentHeight(
    height: number,
    offsetY: number,
    scrollTop = 0,
    compressed = false,
  ): boolean {
    // Capped scrolling needs viewport-sized row coordinates to retain fractional paint precision.
    const originStep = offsetY !== 0 && this.viewportHeight > 0 ? this.viewportHeight : height
    const originY = height > 0 ? Math.floor(scrollTop / originStep) * originStep : 0
    const originChanged = this.#originY !== originY
    this.#originY = originY
    const value = `${height}px`
    const shiftedOffsetY = offsetY + originY
    const transform = shiftedOffsetY === 0 ? '' : `translateY(${shiftedOffsetY}px)`
    const overflowY = this.#pageScrolled && compressed ? 'clip' : ''
    if (this.#extent.style.overflowY !== overflowY) this.#extent.style.overflowY = overflowY
    if (this.#extent.style.height !== value) {
      this.#extent.style.height = value
      for (const layer of this.layers) layer.spacer.style.height = value
    }
    if (this.textSpacer.style.transform !== transform) {
      for (const layer of this.layers) layer.spacer.style.transform = transform
    }
    return originChanged
  }

  #synchronizeOrigin(): void {
    const padding = scrollElementPadding(this.scrollElement)
    this.frame.style.left = this.#pageScrolled ? '0px' : `${padding.left}px`
    this.overlay.style.left = this.frame.style.left
    this.overlay.style.top = '0px'
    // Pin the first and last prepared screens. The sticky bottom percentage
    // follows the live scrollport, so even before ResizeObserver runs a shrink
    // cannot pull the old, taller frame above the first prepared position.
    this.frame.style.top = `${-this.#travel}px`
    this.frame.style.bottom = this.#travel ? `calc(100% - ${this.viewportHeight}px)` : ''
  }
}

function stickyScrollHeightLimit(document: Document): number | undefined {
  const cached = stickyScrollHeightLimits.get(document)
  if (cached !== undefined) return cached
  if (!document.body) return undefined

  // Gecko's sticky translation limit is lower than its element-height limit.
  // A viewport-sized probe avoids single-pixel rounding near the native height cap.
  const probe = document.createElement('div')
  probe.style.cssText =
    'position:fixed;top:0;left:0;width:256px;height:256px;overflow:auto;scrollbar-width:none;visibility:hidden;contain:strict;margin:0;padding:0;border:0;box-sizing:content-box'
  const extent = document.createElement('div')
  extent.style.cssText = `height:${DEFAULT_MAX_SCROLL_HEIGHT}px;margin:0;padding:0;border:0;box-sizing:content-box`
  const sticky = document.createElement('div')
  sticky.style.cssText =
    'position:sticky;top:0;height:256px;margin:0;padding:0;border:0;box-sizing:content-box'
  extent.append(sticky)
  probe.append(extent)
  document.body.append(probe)
  probe.scrollTop = DEFAULT_MAX_SCROLL_HEIGHT
  const probeRect = probe.getBoundingClientRect()
  const zoom = cssZoom(probe)
  const displacement = sticky.getBoundingClientRect().top - probeRect.top
  const reached = probe.scrollTop + (displacement * probe.clientHeight) / probeRect.height
  probe.remove()
  if (!Number.isFinite(reached) || reached <= 0) return undefined

  const limit =
    displacement === 0
      ? DEFAULT_MAX_SCROLL_HEIGHT
      : Math.min(DEFAULT_MAX_SCROLL_HEIGHT, Math.floor(reached))
  // Share the physical cap across editors with different inherited CSS zoom.
  const unzoomedLimit = limit * zoom
  stickyScrollHeightLimits.set(document, unzoomedLimit)
  return unzoomedLimit
}

function cssZoom(element: Element): number {
  const reported = element.currentCSSZoom
  if (reported > 0) return reported

  const window = element.ownerDocument.defaultView
  if (!window) return 1

  let zoom = 1
  let ancestor: Element | null = element
  while (ancestor) {
    const value = window.getComputedStyle(ancestor).getPropertyValue('zoom')
    const factor = Number.parseFloat(value)
    if (factor > 0) zoom *= value.endsWith('%') ? factor / 100 : factor

    const parent: Element | null = ancestor.assignedSlot ?? ancestor.parentElement
    if (parent) {
      ancestor = parent
      continue
    }
    const root: Node = ancestor.getRootNode()
    ancestor = root instanceof window.ShadowRoot ? root.host : null
  }
  return zoom
}

function createScrollLayer(document: Document, kind: 'text' | 'gutter') {
  const clip = document.createElement('div')
  clip.className = `editor-virtualized-clip editor-virtualized-${kind}-clip`
  const content = document.createElement('div')
  content.className = 'editor-virtualized-content'
  const spacer = document.createElement('div')
  spacer.className = 'editor-virtualized-spacer'
  content.append(spacer)
  clip.append(content)
  return { clip, content, spacer }
}

function overlayPaddingProperty(side: 'left' | 'right'): 'paddingLeft' | 'paddingRight' {
  return side === HorizontalDirection.left ? 'paddingLeft' : 'paddingRight'
}
