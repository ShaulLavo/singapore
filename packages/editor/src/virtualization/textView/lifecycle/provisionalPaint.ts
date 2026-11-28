import type { SavedPaint } from '../../../paint/paintSnapshot'
import type { PaintSnapshot, SavedDocumentPaint } from '../../../paint/documentPaint'
import type { EditorPaintSnapshotSupport } from '../../virtualizedTextViewInternals'
import type { MountedPaintSnapshot } from '../../paint/documentPaintRows'
import { scrollElementPadding } from '../../virtualizedTextViewHelpers'
import { clearSelectionHighlight, clearTokenHighlights } from '../../virtualizedTextViewHighlights'
import { getMountedRows, setGutterLeadingInsetProperty } from '../../virtualizedTextViewRows'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'

export class ProvisionalPaint {
  private provisionalPaint: { readonly paint: SavedPaint; readonly release: () => void } | null =
    null
  private pendingOverlayWidths: Map<'left' | 'right', number> | null = null
  private provisionalDocumentPaint: {
    readonly paint: SavedDocumentPaint
    readonly support: EditorPaintSnapshotSupport
    mounted: MountedPaintSnapshot
    readonly releaseRows: () => void
    width: number
  } | null = null

  public constructor(
    private readonly view: VirtualizedTextViewInternal,
    private readonly setInputEditable: (editable: boolean) => void,
    private readonly reportContentHeight: (height: number) => void,
    private readonly takeOver: () => void,
  ) {}

  public get savedPaint(): PaintSnapshot | null {
    return this.provisionalDocumentPaint?.paint ?? this.provisionalPaint?.paint ?? null
  }

  private restoreDocumentPaint(
    paint: SavedDocumentPaint,
    support: EditorPaintSnapshotSupport,
  ): boolean {
    if (this.view.scrollMode !== 'content') return false
    const width = this.documentPaintWidth()
    this.release()
    const mounted = support.mountDocument(this.view.spacer, paint, { width })
    if (!mounted) return false
    const rows = getMountedRows(this.view)
    const visibility = rows.map((row) => row.element.style.visibility)
    const gutterVisibility = this.view.gutterElement.style.visibility
    for (const row of rows) row.element.style.visibility = 'hidden'
    this.view.gutterElement.style.visibility = 'hidden'
    clearTokenHighlights(this.view)
    clearSelectionHighlight(this.view)
    this.view.caretLayerElement.hidden = true
    this.view.provisional = true
    this.view.scrollElement.dataset.editorPresentation = 'provisional'
    this.view.scrollElement.setAttribute('aria-busy', 'true')
    this.setInputEditable(false)
    this.provisionalDocumentPaint = {
      paint,
      support,
      mounted,
      width,
      releaseRows: () => {
        rows.forEach((row, index) => {
          row.element.style.visibility = visibility[index]!
        })
        this.view.gutterElement.style.visibility = gutterVisibility
      },
    }
    this.synchronizeDocumentPaint()
    return true
  }

  private documentPaintWidth(): number {
    const padding = scrollElementPadding(this.view.scrollElement)
    return Math.max(0, this.view.scrollElement.clientWidth - padding.left - padding.right)
  }

  private synchronizeDocumentPaint(): void {
    const provisional = this.provisionalDocumentPaint
    if (!provisional) return
    const width = this.documentPaintWidth()
    if (width !== provisional.width) {
      const mounted = provisional.support.mountDocument(this.view.spacer, provisional.paint, {
        width,
      })
      if (!mounted) return
      provisional.mounted.dispose()
      provisional.mounted = mounted
      provisional.width = width
    }
    const height = provisional.mounted.height
    this.view.viewport.setDocumentWidth(width)
    this.view.viewport.setDocumentHeight(height, 0)
    this.view.viewport.setViewportSize(width, height)
    this.view.virtualizer.setProvisionalScrollGeometry({ scrollTop: 0, scrollHeight: height })
    this.reportContentHeight(height)
  }

  public get provisionalScrollPosition(): { top: number; left: number } | null {
    const paint = this.provisionalPaint?.paint
    return paint ? { top: paint.scrollTop, left: paint.scrollLeft } : null
  }

  public restore(paint: PaintSnapshot, support: EditorPaintSnapshotSupport): boolean {
    if (paint.format === 6) return this.restoreDocumentPaint(paint, support)
    const inset = paint.gutterWidth > 0 ? this.view.gutterLeadingInset : 0
    if (paint.gutterLayout.leadingInset !== inset) return false

    const liveWidths =
      this.pendingOverlayWidths ??
      new Map<'left' | 'right', number>([
        ['left', this.view.viewport.reservedOverlayWidth('left')],
        ['right', this.view.viewport.reservedOverlayWidth('right')],
      ])
    this.release()
    clearTokenHighlights(this.view)
    clearSelectionHighlight(this.view)
    this.view.caretLayerElement.hidden = true
    this.view.provisional = true
    this.pendingOverlayWidths = liveWidths
    this.view.viewport.reserveOverlayWidth('left', paint.reservedLeft)
    this.view.viewport.reserveOverlayWidth('right', paint.reservedRight)
    this.view.scrollElement.dataset.editorPresentation = 'provisional'
    this.view.scrollElement.setAttribute('aria-busy', 'true')
    this.view.scrollElement.inert = true
    this.setInputEditable(false)
    this.view.viewport.setDocumentWidth(paint.scrollWidth)
    this.view.viewport.setDocumentHeight(paint.scrollHeight, 0)
    this.view.viewport.setViewportSize(paint.viewportWidth, paint.viewportHeight)
    this.view.viewport.setScrollPosition(
      paint.scrollLeft,
      paint.scrollTop,
      this.view.scrollMode === 'content',
    )
    this.view.scrollElement.style.setProperty('--editor-gutter-width', `${paint.gutterWidth}px`)
    setGutterLeadingInsetProperty(this.view, inset)
    const release = support.paintViewportRows(this.view, paint)
    if (!release) {
      this.takeOver()
      return false
    }
    this.provisionalPaint = { paint, release }
    this.view.virtualizer.setProvisionalScrollGeometry(paint)
    this.view.scrollElement.addEventListener('wheel', this.preventProvisionalInput, {
      passive: false,
      capture: true,
    })
    this.view.scrollElement.addEventListener('touchmove', this.preventProvisionalInput, {
      passive: false,
      capture: true,
    })
    this.view.scrollElement.addEventListener('scroll', this.freezeProvisionalScroll, true)
    this.freezeProvisionalScroll()
    return true
  }

  public release(): void {
    this.provisionalDocumentPaint?.mounted.dispose()
    this.provisionalDocumentPaint?.releaseRows()
    this.provisionalDocumentPaint = null
    this.provisionalPaint?.release()
    this.provisionalPaint = null
    this.pendingOverlayWidths = null
    this.view.provisional = false
    this.view.virtualizer.setProvisionalScrollGeometry(null)
    this.view.scrollElement.inert = false
    this.view.caretLayerElement.hidden = false
    this.view.scrollElement.dataset.editorPresentation = 'live'
    this.view.scrollElement.removeAttribute('aria-busy')
    this.view.scrollElement.removeEventListener('wheel', this.preventProvisionalInput, true)
    this.view.scrollElement.removeEventListener('touchmove', this.preventProvisionalInput, true)
    this.view.scrollElement.removeEventListener('scroll', this.freezeProvisionalScroll, true)
  }

  private readonly preventProvisionalInput = (event: Event): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  private readonly freezeProvisionalScroll = (): void => {
    const paint = this.provisionalPaint?.paint
    if (!paint) return
    this.view.scrollElement.scrollTop = paint.scrollTop
    this.view.scrollElement.scrollLeft = paint.scrollLeft
  }

  public synchronize(): void {
    this.synchronizeDocumentPaint()
    this.freezeProvisionalScroll()
  }

  public takeOverlayWidths(): ReadonlyMap<'left' | 'right', number> | null {
    const widths = this.pendingOverlayWidths
    this.release()
    return widths
  }

  public reserveOverlayWidth(side: 'left' | 'right', width: number): boolean {
    if (this.view.provisional) {
      this.pendingOverlayWidths?.set(side, width)
      return false
    }
    return this.view.viewport.reserveOverlayWidth(side, width)
  }

  public contentHeight(): number | undefined {
    return this.provisionalDocumentPaint?.mounted.height
  }
}
