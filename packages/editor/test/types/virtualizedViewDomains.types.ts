import type {
  OverlaysDomainView,
  ReadonlyVirtualizedView,
  RowsDomainView,
  SelectionDomainView,
  ViewportDomainView,
  VirtualizedTextViewInternal,
} from '../../src/virtualization/virtualizedTextViewInternals'

declare const full: VirtualizedTextViewInternal
declare const readonlyView: ReadonlyVirtualizedView
declare const viewportView: ViewportDomainView
declare const rowsView: RowsDomainView
declare const selectionView: SelectionDomainView
declare const overlaysView: OverlaysDomainView
declare const caretDiv: HTMLDivElement

// Positive: full internal view widens cleanly to readonly and each narrow domain view.
const asReadonlyFromFull: ReadonlyVirtualizedView = full
const asViewport: ViewportDomainView = full
const asRows: RowsDomainView = full
const asSelection: SelectionDomainView = full
const asOverlays: OverlaysDomainView = full
const asReadonlyFromDomains: readonly ReadonlyVirtualizedView[] = [
  asReadonlyFromFull,
  asViewport,
  asRows,
  asSelection,
  asOverlays,
]
void asReadonlyFromDomains

// Negative: ReadonlyVirtualizedView cannot widen back to mutable views.
// @ts-expect-error ReadonlyVirtualizedView must not be assignable to VirtualizedTextViewInternal.
const illegalFullFromReadonly: VirtualizedTextViewInternal = readonlyView
// @ts-expect-error ReadonlyVirtualizedView must not be assignable to ViewportDomainView.
const illegalViewportFromReadonly: ViewportDomainView = readonlyView
// @ts-expect-error ReadonlyVirtualizedView must not be assignable to RowsDomainView.
const illegalRowsFromReadonly: RowsDomainView = readonlyView
// @ts-expect-error ReadonlyVirtualizedView must not be assignable to SelectionDomainView.
const illegalSelectionFromReadonly: SelectionDomainView = readonlyView
// @ts-expect-error ReadonlyVirtualizedView must not be assignable to OverlaysDomainView.
const illegalOverlaysFromReadonly: OverlaysDomainView = readonlyView
void [
  illegalFullFromReadonly,
  illegalViewportFromReadonly,
  illegalRowsFromReadonly,
  illegalSelectionFromReadonly,
  illegalOverlaysFromReadonly,
]

// Negative: domain views cannot cross-assign to each other or to VirtualizedTextViewInternal.
// @ts-expect-error ViewportDomainView must not be assignable to VirtualizedTextViewInternal.
const illegalFullFromViewport: VirtualizedTextViewInternal = viewportView
// @ts-expect-error RowsDomainView must not be assignable to OverlaysDomainView.
const illegalOverlaysFromRows: OverlaysDomainView = rowsView
// @ts-expect-error SelectionDomainView must not be assignable to RowsDomainView.
const illegalRowsFromSelection: RowsDomainView = selectionView
// @ts-expect-error OverlaysDomainView must not be assignable to SelectionDomainView.
const illegalSelectionFromOverlays: SelectionDomainView = overlaysView
void [
  illegalFullFromViewport,
  illegalOverlaysFromRows,
  illegalRowsFromSelection,
  illegalSelectionFromOverlays,
]

// Negative: cross-domain writes on borrowed fields and collections are rejected at compile time.
// @ts-expect-error RowsDomainView cannot mutate viewport.wrapEnabled.
rowsView.viewport.wrapEnabled = true
// @ts-expect-error RowsDomainView cannot mutate overlays.rowTokenSignatures.
rowsView.overlays.rowTokenSignatures.delete(0)
// @ts-expect-error SelectionDomainView cannot delete from overlays.highlightRegistry.
selectionView.overlays.highlightRegistry?.delete('selection')
// @ts-expect-error SelectionDomainView cannot mutate viewport.scroll.
selectionView.viewport.scroll.setDocumentWidth(100)
// @ts-expect-error ViewportDomainView cannot mutate rows.rowElements.
viewportView.rows.rowElements.delete(0)
// @ts-expect-error OverlaysDomainView cannot mutate selection.secondaryCaretElements.
overlaysView.selection.secondaryCaretElements.push(caretDiv)
// @ts-expect-error RowsDomainView cannot call overlays.tokenPainter mutators.
rowsView.overlays.tokenPainter.clearRow(0)
// @ts-expect-error ReadonlyVirtualizedView cannot mutate rows.rowPool.
readonlyView.rows.rowPool.pop()

// Negative: nested borrowed state (projection, model fields, nested maps, timers/observers) cannot be mutated.
// @ts-expect-error SelectionDomainView cannot mutate rows.model.projection.
selectionView.rows.model.projection.reconfigure({ tabSize: 16 })
// @ts-expect-error OverlaysDomainView cannot mutate rows.model.lineCount.
overlaysView.rows.model.lineCount = 0
// @ts-expect-error ViewportDomainView cannot mutate nested row.gutterCells map.
viewportView.rows.rowElements.get(0)?.gutterCells.clear()
// @ts-expect-error RowsDomainView cannot mutate nested styledRowFaces inlineBoxes map.
rowsView.viewport.styledRowFaces.get('face')?.inlineBoxes.clear()
// @ts-expect-error RowsDomainView cannot dispose borrowed styledRowFace observer.
rowsView.viewport.styledRowFaces.get('face')?.observer.dispose()
// @ts-expect-error SelectionDomainView cannot mutate nested highlight group twins map.
selectionView.overlays.rangeHighlightGroups.get('group')?.twins?.clear()
// @ts-expect-error OverlaysDomainView cannot cancel borrowed selection deferredCaret.
overlaysView.selection.deferredCaret?.cancel()
// @ts-expect-error RowsDomainView cannot invoke borrowed viewport onStyledFaceChange callback.
rowsView.viewport.onStyledFaceChange()

// Negative: borrowed query methods and highlight handles cannot be overwritten or mutated.
// @ts-expect-error SelectionDomainView cannot overwrite borrowed projection.getRow.
selectionView.rows.model.projection.getRow = () => undefined
// @ts-expect-error SelectionDomainView cannot overwrite borrowed virtualizer.getSnapshot.
selectionView.viewport.virtualizer.getSnapshot = () =>
  selectionView.viewport.virtualizer.getSnapshot()
// @ts-expect-error SelectionDomainView cannot overwrite borrowed textSnapshot.getLine.
selectionView.rows.model.textSnapshot.getLine = () => ''
// @ts-expect-error RowsDomainView cannot overwrite borrowed gutter contribution updateCell.
rowsView.viewport.gutterContributions[0]!.updateCell = () => {}
// @ts-expect-error RowsDomainView cannot overwrite borrowed glyphs.advance.
rowsView.viewport.glyphs!.advance = () => 0
// @ts-expect-error SelectionDomainView cannot overwrite borrowed foldMarkerSource.readRows.
selectionView.rows.foldMarkerSource!.readRows = () => new Map()
// @ts-expect-error SelectionDomainView cannot clear borrowed range highlight handle.
selectionView.overlays.rangeHighlightGroups.get('group')?.highlight?.clear()
// @ts-expect-error RowsDomainView cannot clear borrowed token-group highlight handle.
rowsView.overlays.tokenPainter.tokenGroups?.get('token')?.highlight.clear()
// @ts-expect-error SelectionDomainView cannot clear borrowed highlight registry entry.
Array.from(selectionView.overlays.highlightRegistry?.entries?.() ?? [])[0]?.[1].clear()
const borrowedRangeHighlight = selectionView.overlays.rangeHighlightGroups.get('group')?.highlight
const borrowedTokenHighlight = rowsView.overlays.tokenPainter.tokenGroups?.get('token')?.highlight
const borrowedRegistryEntry = selectionView.overlays.highlightRegistry?.entries?.().next().value
// @ts-expect-error SelectionDomainView cannot access forEach on borrowed range highlight.
borrowedRangeHighlight?.forEach(() => {})
// @ts-expect-error RowsDomainView cannot access forEach on borrowed token highlight.
borrowedTokenHighlight?.forEach(() => {})
// @ts-expect-error SelectionDomainView cannot mutate borrowed registry highlight via iterator next().
borrowedRegistryEntry?.[1].clear()
// @ts-expect-error SelectionDomainView cannot access forEach on borrowed registry highlight.
borrowedRegistryEntry?.[1].forEach(() => {})
