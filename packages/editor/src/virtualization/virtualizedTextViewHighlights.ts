import {
  type HighlightOverlay,
  type HighlightOverlayRange,
  buildHighlightOverlayMask,
  splitHighlightOverlay,
  overlayColorStyle,
  validateHighlightOverlay,
} from './highlightOverlay'
import {
  type EditorTokenStore,
  toEditorTokenStore,
  type EditorTokenInput,
  type EditorTokenStyle,
  editorPerformanceDiagnosticsEnabled,
  recordEditorPerformanceDiagnostic,
} from '@singapore-editor/core'
import { tokenProjectionLiveRangeStatus } from '../syntax/tokenProjection'

import { clamp } from '../style-utils'
import { lowerBound, upperBound } from './viewport/rowHeightIndex'
import { SHARED_TOKEN_HIGHLIGHT_PREFIX } from './sharedTokenHighlights'
import {
  createRowTokenPainter,
  normalizeTokenPainting,
  resolveChunkLocalIntervals,
  resolveTokenPainterKind,
  resolveTokenPainterKindByRowCount,
  supportsCssHighlights,
} from './rowTokenPainter'
import { rowLocalIndexForOffset } from './virtualizedTextViewInlineMapping'
import { reregisterHighlights, scheduleHighlightRepaintNudge } from './geckoHighlightRepaint'
import {
  appendTokenRange,
  tokenRangeForChunk,
  tokenRowSignature,
} from './virtualizedTextViewHelpers'
import { getMountedRows } from './virtualizedTextViewRows'
import {
  createDomRangeForChunkLocalRange,
  createDomRangeForChunkRange,
} from './virtualizedTextViewGeometry'
import type {
  EditorTokenPainting,
  TokenRowSegment,
  HighlightRegistry,
  VirtualizedTextChunk,
} from './virtualizedTextViewTypes'
import type {
  ReadonlyMountedVirtualizedTextRow,
  SameLineTokenEdit,
  VirtualizedTextHighlightGroup,
  VirtualizedTextHighlightRange,
  VirtualizedTextHighlightStyle,
  OverlaysDomainView,
} from './virtualizedTextViewInternals'
import {
  appendTokenSegmentsForMountedRow,
  createTokenSegmentBuildStats,
  performanceNow,
  recordTokenSegmentBuildStats,
  retainOverlayTokenStyles,
  tokenRenderStyle,
  tokenSegmentCount,
} from './textView/paint/tokenSegments'
import { preserveNativeSelectionAroundDomMutation } from './textView/paint/selectionPaint'
import { RowTokenPainterKind } from './virtualizedTextViewTypes'
import { DocumentVisibility } from '../runtime/documentStates'
export {
  setSelections,
  clearSelection,
  renderSelectionHighlight,
  clearSelectionHighlight,
  cancelDeferredCaret,
  flushDeferredCaret,
  rebaseCaretPaint,
  clampStoredSelection,
} from './textView/paint/selectionPaint'

type OverlayPaintGroup = VirtualizedTextHighlightGroup & { ranges: VirtualizedTextHighlightRange[] }

type TokenRangeAddResult = {
  readonly addedRangeCount: number
  readonly deletedRangeCount: number
  readonly liveRangeCount: number
  readonly staticRangeCount: number
  readonly styleRulesDirty: boolean
  readonly domMutated: boolean
}

type TokenRangeReconcileStats = {
  addedRangeCount: number
  deletedRangeCount: number
  liveRangeCount: number
  readonly mountedRowCount: number
  rebuiltRowCount: number
  skippedRowCount: number
  staticRangeCount: number
  readonly tokenPaletteDirty: boolean
}

type RangeHighlightIndex = {
  readonly fingerprint: number
  /**
   * Running maximum of `end`. A range nested inside an earlier one leaves the raw ends out of
   * order even where the starts are sorted, and a bisection needs a key that only ever grows.
   */
  readonly maxEnds: readonly number[]
}

const SIGNATURE_HASH_PRIME = 0x01000193

const SIGNATURE_HASH_SEED = 0x811c9dc5

/**
 * Keyed by the range array rather than by the group, because a group holds one such array for as
 * long as the set it was given stays current — so identity is already the invalidation rule, and a
 * retired set takes its index with it.
 */
const rangeHighlightIndexes = new WeakMap<
  readonly VirtualizedTextHighlightRange[],
  RangeHighlightIndex
>()

export function setTokens(view: OverlaysDomainView, tokens: EditorTokenInput): void {
  adoptTokens(view, toEditorTokenStore(tokens))
}

export function adoptTokens(
  view: OverlaysDomainView,
  tokens: EditorTokenStore,
  rescanned = false,
): void {
  if (
    view.overlays.highlightOverlaySnapshot &&
    view.overlays.highlightOverlaySnapshot !== view.rows.model.textSnapshot
  ) {
    installTokens(view, tokens)
    view.overlays.sameLineTokenEdit = null
    view.overlays.tokenProjectionDirtyStartRow = null
    refreshHighlightOverlayMask(view)
    return
  }
  if (
    tokens.length === 0 &&
    view.overlays.tokens.length === 0 &&
    !view.overlays.highlightOverlayMask.length &&
    !view.overlays.tokenPainter.hasPaintedState() &&
    !view.overlays.rowTokenSignatures.size
  ) {
    installTokens(view, tokens)
    view.overlays.sameLineTokenEdit = null
    view.overlays.tokenProjectionDirtyStartRow = null
    return
  }
  // A new scan can change either side of the edit. Reconcile all mounted
  // signatures and keep the projection shortcut for offset-only changes.
  if (rescanned && view.overlays.sameLineTokenEdit) {
    const edit = takeSameLineTokenEdit(view)
    view.overlays.tokenProjectionDirtyStartRow = null
    installTokens(view, tokens)
    renderTokenHighlights(view, edit)
    return
  }
  const projectionStatus = tokenProjectionLiveRangeStatus(view.overlays.tokens, tokens)
  if (projectionStatus === true && !view.overlays.sameLineTokenEdit) {
    installTokens(view, tokens)
    if (
      needsPainterReconcileForTokens(view) ||
      (!view.overlays.tokenPainter.hasPaintedState() && tokens.length > 0)
    ) {
      renderTokenHighlights(view)
    }
    return
  }

  if (canKeepLiveTokenRanges(view, tokens, projectionStatus)) {
    installTokens(view, tokens)
    if (needsPainterReconcileForTokens(view)) {
      view.overlays.sameLineTokenEdit = null
      view.overlays.tokenProjectionDirtyStartRow = null
      renderTokenHighlights(view)
      return
    }
    reconcileTokenHighlightsAfterSameLineEdit(view)
    return
  }

  if (view.overlays.tokens === tokens) {
    if (
      needsPainterReconcileForTokens(view) ||
      (!view.overlays.tokenPainter.hasPaintedState() && tokens.length > 0)
    ) {
      renderTokenHighlights(view)
    }
    return
  }

  if (projectionStatus !== null) {
    adoptChangedTokens(view, tokens)
    return
  }

  view.overlays.tokenProjectionDirtyStartRow = null
  if (view.overlays.sameLineTokenEdit && view.overlays.tokens.equals(tokens)) {
    view.overlays.sameLineTokenEdit = null
    installTokens(view, tokens)
    renderTokenHighlights(view)
    return
  }

  adoptChangedTokens(view, tokens)
}

function adoptChangedTokens(view: OverlaysDomainView, tokens: EditorTokenStore): void {
  const pendingEdit = takeSameLineTokenEdit(view)
  const dirtyStartRow = view.overlays.tokenProjectionDirtyStartRow
  installTokens(view, tokens)
  if (pendingEdit && !needsPainterReconcileForTokens(view)) {
    reconcileTokenHighlightsFromRow(
      view,
      dirtyTokenProjectionStartRow(dirtyStartRow, pendingEdit.rowIndex),
      dirtyStartRow !== null,
    )
    return
  }

  view.overlays.tokenProjectionDirtyStartRow = null
  renderTokenHighlights(view)
}

function needsPainterReconcileForTokens(view: OverlaysDomainView): boolean {
  if (view.provisional) return false
  const decidedByRowCount = resolveTokenPainterKindByRowCount(
    view.overlays.tokenPainting,
    view.overlays.highlightRegistry,
    view.viewport.scrollMode,
    view.overlays.tokenPainter.kind,
    view.rows.rowElements.size,
  )
  if (decidedByRowCount !== null) return decidedByRowCount !== view.overlays.tokenPainter.kind

  const mountedRows = getMountedRows(view)
  const desired = resolveTokenPainterKind(
    view.overlays.tokenPainting,
    view.overlays.highlightRegistry,
    view.viewport.scrollMode,
    view.overlays.tokenPainter.kind,
    mountedRows.length,
    tokenSegmentCount(tokenSegmentsForRows(view, mountedRows)),
  )
  return desired !== view.overlays.tokenPainter.kind
}

// A palette only changes by growing or being replaced, so its identity says when groups are stale.
export function installTokens(view: OverlaysDomainView, tokens: EditorTokenStore): void {
  if (!sameTokenStyles(view.overlays.tokens.styles, tokens.styles))
    view.overlays.tokenPaletteDirty = true
  view.overlays.tokens = tokens
}

function sameTokenStyles(
  left: readonly EditorTokenStyle[],
  right: readonly EditorTokenStyle[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]
    const b = right[i]
    if (a === b) continue
    if (
      !a ||
      !b ||
      a.color !== b.color ||
      a.backgroundColor !== b.backgroundColor ||
      a.fontStyle !== b.fontStyle ||
      a.fontWeight !== b.fontWeight ||
      a.textDecoration !== b.textDecoration
    ) {
      return false
    }
  }
  return true
}

export function setRangeHighlight(
  view: OverlaysDomainView,
  name: string,
  ranges: readonly VirtualizedTextHighlightRange[],
  style: VirtualizedTextHighlightStyle,
): void {
  validateRangeHighlightStyle(style)
  if (ranges.length === 0) {
    emptyRangeHighlight(view, name)
    return
  }

  const previousOverlay = view.overlays.rangeHighlightGroups.get(name)?.style.overlay
  const nextRanges = sortedRangeHighlights(view, ranges)
  const group = getOrCreateRangeHighlightGroup(view, name, style)
  // Equal-priority highlights paint in registry order, which we cannot keep stable across mount
  // cycles, so the declared stacking is mirrored onto the Highlight itself.
  if (group.highlight) group.highlight.priority = (style.zIndex ?? 0) - (style.color ? 0 : 100)
  if (canSkipRangeHighlightUpdate(view, group, nextRanges, style)) return

  if (!sameHighlightStyle(group.style, style)) view.overlays.rangeHighlightRuleVersion += 1
  group.ranges = nextRanges
  group.style = style
  group.signature = staleRangeHighlightSignature()
  if (style.overlay || previousOverlay) {
    refreshHighlightOverlayMask(view)
    return
  }
  prepareRangeHighlightTwins(view, group)
  renderRangeHighlight(view, name)
  rebuildStyleRules(view)
}

// An emptied group keeps its rule, so only a style change rewrites the view's <style>. Occurrence
// highlights empty and refill every few keys; dropping the rule restyled every mounted row each time.
function emptyRangeHighlight(view: OverlaysDomainView, name: string): void {
  const group = view.overlays.rangeHighlightGroups.get(name)
  if (!group || group.ranges.length === 0) return

  group.ranges = []
  group.signature = staleRangeHighlightSignature()
  if (group.style.overlay) {
    refreshHighlightOverlayMask(view)
    return
  }
  prepareRangeHighlightTwins(view, group)
  renderRangeHighlight(view, name)
  rebuildStyleRules(view)
}

export function renderRangeHighlight(view: OverlaysDomainView, name: string): void {
  if (view.provisional) return
  const group = view.overlays.rangeHighlightGroups.get(name)
  if (!group || !view.overlays.highlightRegistry) return
  if (group.style.overlay) {
    for (const base of view.overlays.overlayBaseGroups.values()) renderPaintGroup(view, base)
    return
  }
  renderPaintGroup(view, group)
  for (const twin of group.twins?.values() ?? []) renderPaintGroup(view, twin)
}

function renderPaintGroup(view: OverlaysDomainView, group: VirtualizedTextHighlightGroup): void {
  if (!group.highlight) return
  const signature = rangeHighlightSignature(view, group)
  if (signature === group.signature) return

  group.signature = signature
  group.highlight.clear()
  addMountedRangeHighlightRanges(view, group)
  // Find/diagnostic range highlights swap StaticRanges over recycled rows the
  // same way token highlights do, so they need the same Gecko repaint nudge.
  scheduleHighlightRepaintNudge(view.overlays.highlightRegistry)
  // A group whose ranges have all scrolled out stays registered with an empty Highlight. Dropping
  // it and re-registering on the way back would move it to the end of the registry, which is
  // where paint order comes from once priorities tie.
  ensureRangeHighlightRegistered(view, group)
}

export function clearRangeHighlight(view: OverlaysDomainView, name: string): void {
  const group = view.overlays.rangeHighlightGroups.get(name)
  if (!group) return

  clearPaintGroup(view, group)
  view.overlays.rangeHighlightGroups.delete(name)
  view.overlays.rangeHighlightRuleVersion += 1
  if (group.style.overlay) refreshHighlightOverlayMask(view)
  rebuildStyleRules(view)
  scheduleHighlightRepaintNudge(view.overlays.highlightRegistry)
}

export function setTokenPaintingMode(
  view: OverlaysDomainView,
  mode: EditorTokenPainting | undefined,
): boolean {
  const next = normalizeTokenPainting(mode)
  if (view.overlays.tokenPainting === next) return false

  view.overlays.tokenPainting = next
  if (view.provisional || view.overlays.sameLineTokenEdit) return true

  const mountedRows = getMountedRows(view)
  const desired = resolveTokenPainterKind(
    next,
    view.overlays.highlightRegistry,
    view.viewport.scrollMode,
    view.overlays.tokenPainter.kind,
    mountedRows.length,
    0,
  )
  switchTokenPainterIfNeeded(view, desired, mountedRows)
  renderTokenHighlights(view)
  return true
}

export function syncTokenPainterAfterProvisionalCommit(view: OverlaysDomainView): void {
  if (view.provisional) return
  const mountedRows = getMountedRows(view)
  const desired = resolveTokenPainterKind(
    view.overlays.tokenPainting,
    view.overlays.highlightRegistry,
    view.viewport.scrollMode,
    view.overlays.tokenPainter.kind,
    mountedRows.length,
    0,
  )
  switchTokenPainterIfNeeded(view, desired, mountedRows)
}

function switchTokenPainterIfNeeded(
  view: OverlaysDomainView,
  desired: RowTokenPainterKind,
  mountedRows: readonly ReadonlyMountedVirtualizedTextRow[],
): boolean {
  if (desired === view.overlays.tokenPainter.kind) return false

  preserveNativeSelectionAroundDomMutation(view, () => {
    const outgoing = view.overlays.tokenPainter
    const previousPaintsOverlayBase = outgoing.paintsOverlayBase
    const wasSpans = outgoing.kind === RowTokenPainterKind.spans
    outgoing.clearAll(mountedRows)
    outgoing.flushStyles()
    view.overlays.rowTokenSignatures.clear()
    view.overlays.tokenPainter = createRowTokenPainter(view, desired)
    view.scrollElement.dataset.editorTokenPainting = desired
    view.overlays.tokenPaletteDirty = true
    view.overlays.rangeHighlightRuleVersion += 1
    if (previousPaintsOverlayBase !== view.overlays.tokenPainter.paintsOverlayBase) {
      syncOverlayBaseGroups(view)
      for (const base of view.overlays.overlayBaseGroups.values()) renderPaintGroup(view, base)
    }
    if (wasSpans) refreshRangeHighlightsAfterTokenDomChange(view)
    rebuildStyleRules(view)
  })
  return true
}

function refreshRangeHighlightsAfterTokenDomChange(view: OverlaysDomainView): void {
  if (
    view.overlays.rangeHighlightGroups.size === 0 ||
    !supportsCssHighlights(view.overlays.highlightRegistry)
  )
    return
  for (const name of view.overlays.rangeHighlightGroups.keys()) renderRangeHighlight(view, name)
}

export function renderTokenHighlights(
  view: OverlaysDomainView,
  edit: SameLineTokenEdit | null = null,
): void {
  if (view.provisional) return
  if (
    view.overlays.highlightOverlaySnapshot &&
    view.overlays.highlightOverlaySnapshot !== view.rows.model.textSnapshot
  ) {
    refreshHighlightOverlayMask(view)
    return
  }
  const pendingEdit = view.overlays.sameLineTokenEdit
  if (view.rows.model.textLength === 0 || view.rows.rowElements.size === 0) {
    clearTokenHighlights(view)
    return
  }

  const mountedRows = getMountedRows(view)
  if (view.overlays.tokens.length === 0) {
    const desired = resolveTokenPainterKind(
      view.overlays.tokenPainting,
      view.overlays.highlightRegistry,
      view.viewport.scrollMode,
      view.overlays.tokenPainter.kind,
      mountedRows.length,
      0,
    )
    switchTokenPainterIfNeeded(view, desired, mountedRows)
    if (
      !view.overlays.tokenPainter.paintsOverlayBase ||
      view.overlays.highlightOverlayMask.length === 0
    ) {
      clearTokenHighlights(view)
      return
    }
  } else if (
    view.overlays.tokenPainter.kind === RowTokenPainterKind.cssHighlight &&
    !supportsCssHighlights(view.overlays.highlightRegistry)
  ) {
    const desired = resolveTokenPainterKind(
      view.overlays.tokenPainting,
      view.overlays.highlightRegistry,
      view.viewport.scrollMode,
      view.overlays.tokenPainter.kind,
      mountedRows.length,
      0,
    )
    if (!switchTokenPainterIfNeeded(view, desired, mountedRows)) {
      clearTokenHighlights(view)
      return
    }
  }

  if (pendingEdit) return

  // TODO: Smooth first syntax paint without forcing CSS Highlight API color animation.
  // Highlight pseudo styles do not reliably animate color, so this likely needs a
  // separate transition/overlay strategy that preserves the current range model.
  const reconcileStats = createTokenRangeReconcileStats(view, mountedRows)
  const reconcileStartedAt = reconcileStats ? performanceNow() : 0
  let segmentsByRow = tokenSegmentsForRows(view, mountedRows)
  const desired = resolveTokenPainterKind(
    view.overlays.tokenPainting,
    view.overlays.highlightRegistry,
    view.viewport.scrollMode,
    view.overlays.tokenPainter.kind,
    mountedRows.length,
    tokenSegmentCount(segmentsByRow),
  )
  const previousPaintsOverlayBase = view.overlays.tokenPainter.paintsOverlayBase
  if (switchTokenPainterIfNeeded(view, desired, mountedRows)) {
    if (
      previousPaintsOverlayBase !== view.overlays.tokenPainter.paintsOverlayBase &&
      view.overlays.highlightOverlayMask.length > 0
    ) {
      segmentsByRow = tokenSegmentsForRows(view, mountedRows)
    } else {
      syncTokenGroupsToPalette(view)
    }
  }

  if (
    view.overlays.tokenPainter.kind === RowTokenPainterKind.cssHighlight &&
    !supportsCssHighlights(view.overlays.highlightRegistry)
  ) {
    clearTokenHighlights(view)
    return
  }

  const paintBatch = () => {
    let styleRulesDirty = false
    let domMutated = false
    for (const row of mountedRows) {
      const outcome = reconcileTokenHighlightsForRow(
        view,
        row,
        segmentsByRow.get(row.tokenHighlightSlotId) ?? [],
        shouldForceTokenRowRebuild(row, edit),
        reconcileStats,
      )
      styleRulesDirty = outcome.styleRulesDirty || styleRulesDirty
      domMutated = outcome.domMutated || domMutated
    }
    return { styleRulesDirty, domMutated }
  }

  const { styleRulesDirty, domMutated } =
    view.overlays.tokenPainter.kind === RowTokenPainterKind.spans
      ? preserveNativeSelectionAroundDomMutation(view, paintBatch)
      : paintBatch()

  recordTokenRangeReconcileStats(reconcileStats, reconcileStartedAt)
  if (domMutated) refreshRangeHighlightsAfterTokenDomChange(view)
  if (styleRulesDirty) rebuildStyleRules(view)
}

function reconcileTokenHighlightsForRow(
  view: OverlaysDomainView,
  row: ReadonlyMountedVirtualizedTextRow,
  segments: readonly TokenRowSegment[],
  force = false,
  stats: TokenRangeReconcileStats | null = null,
): { readonly styleRulesDirty: boolean; readonly domMutated: boolean } {
  const signature = tokenRowSignature(row, segments)
  const previousSignature = view.overlays.rowTokenSignatures.get(row.tokenHighlightSlotId)
  if (!force && previousSignature === signature) {
    if (stats) stats.skippedRowCount += 1
    return { styleRulesDirty: false, domMutated: false }
  }

  const result = addTokenSegmentsForRow(view, row, segments)
  if (stats) {
    stats.rebuiltRowCount += 1
    stats.deletedRangeCount += result.deletedRangeCount
    stats.addedRangeCount += result.addedRangeCount
    stats.liveRangeCount += result.liveRangeCount
    stats.staticRangeCount += result.staticRangeCount
  }
  view.overlays.rowTokenSignatures.set(row.tokenHighlightSlotId, signature)
  return { styleRulesDirty: result.styleRulesDirty, domMutated: result.domMutated }
}

function reconcileTokenHighlightsAfterSameLineEdit(view: OverlaysDomainView): void {
  const edit = takeSameLineTokenEdit(view)
  if (!edit) return

  reconcileTokenHighlightsAfterEdit(view, edit)
}

function reconcileTokenHighlightsAfterEdit(
  view: OverlaysDomainView,
  edit: SameLineTokenEdit,
): void {
  if (edit.kind === 'multi-line') {
    reconcileTokenHighlightsFromRow(view, edit.rowIndex)
    view.overlays.tokenProjectionDirtyStartRow = null
    return
  }

  reconcileSameLineTokenRows(view, edit)
}

function reconcileSameLineTokenRows(view: OverlaysDomainView, edit: SameLineTokenEdit): void {
  const rows = rowsNeedingSameLineProjectionReconcile(view, edit)
  if (rows.length === 0) return

  const segmentsByRow = tokenSegmentsForRows(view, rows)
  const run = () => {
    let styleRulesDirty = false
    let domMutated = false
    for (const row of rows) {
      const outcome = reconcileTokenHighlightsForRow(
        view,
        row,
        segmentsByRow.get(row.tokenHighlightSlotId) ?? [],
        true,
      )
      styleRulesDirty = outcome.styleRulesDirty || styleRulesDirty
      domMutated = outcome.domMutated || domMutated
    }
    return { styleRulesDirty, domMutated }
  }
  const { styleRulesDirty, domMutated } =
    view.overlays.tokenPainter.kind === RowTokenPainterKind.spans
      ? preserveNativeSelectionAroundDomMutation(view, run)
      : run()
  if (domMutated) refreshRangeHighlightsAfterTokenDomChange(view)
  if (styleRulesDirty) rebuildStyleRules(view)
}

function reconcileTokenHighlightsFromRow(
  view: OverlaysDomainView,
  startRow: number,
  force = false,
): void {
  const rows = getMountedRows(view).filter((row) => row.index >= startRow)
  if (rows.length === 0) return

  const segmentsByRow = tokenSegmentsForRows(view, rows)
  const run = () => {
    let styleRulesDirty = false
    let domMutated = false
    for (const row of rows) {
      const outcome = reconcileTokenHighlightsForRow(
        view,
        row,
        segmentsByRow.get(row.tokenHighlightSlotId) ?? [],
        force,
      )
      styleRulesDirty = outcome.styleRulesDirty || styleRulesDirty
      domMutated = outcome.domMutated || domMutated
    }
    return { styleRulesDirty, domMutated }
  }
  const { styleRulesDirty, domMutated } =
    view.overlays.tokenPainter.kind === RowTokenPainterKind.spans
      ? preserveNativeSelectionAroundDomMutation(view, run)
      : run()
  if (domMutated) refreshRangeHighlightsAfterTokenDomChange(view)
  if (styleRulesDirty) rebuildStyleRules(view)
}

function takeSameLineTokenEdit(view: OverlaysDomainView): SameLineTokenEdit | null {
  const edit = view.overlays.sameLineTokenEdit
  view.overlays.sameLineTokenEdit = null
  return edit
}

function dirtyTokenProjectionStartRow(current: number | null, row: number): number {
  if (current === null) return row
  return Math.min(current, row)
}

function rowsNeedingSameLineProjectionReconcile(
  view: OverlaysDomainView,
  edit: SameLineTokenEdit,
): readonly ReadonlyMountedVirtualizedTextRow[] {
  const rows = getMountedRows(view)
  const needed: ReadonlyMountedVirtualizedTextRow[] = []
  const seen = new Set<number>()

  const editedRow = rows.find((row) => row.index === edit.rowIndex)
  if (editedRow) {
    needed.push(editedRow)
    seen.add(editedRow.tokenHighlightSlotId)
  }

  for (const row of rows) {
    if (seen.has(row.tokenHighlightSlotId)) continue
    if (view.overlays.rowTokenSignatures.has(row.tokenHighlightSlotId)) continue

    needed.push(row)
    seen.add(row.tokenHighlightSlotId)
  }

  return needed
}

function shouldForceTokenRowRebuild(
  row: ReadonlyMountedVirtualizedTextRow,
  edit: SameLineTokenEdit | null,
): boolean {
  if (!edit) return false
  if (edit.kind === 'multi-line') return row.index >= edit.rowIndex
  return row.index === edit.rowIndex
}

export function clearTokenHighlightsFromRow(view: OverlaysDomainView, startRow: number): void {
  const run = () => {
    for (const row of getMountedRows(view)) {
      if (row.index < startRow) continue

      view.overlays.tokenPainter.clearRow(row.tokenHighlightSlotId, row)
      view.overlays.rowTokenSignatures.delete(row.tokenHighlightSlotId)
    }
  }
  if (view.overlays.tokenPainter.kind === RowTokenPainterKind.spans)
    preserveNativeSelectionAroundDomMutation(view, run)
  else run()
}

export function restoreHighlightsAfterPresentation(view: OverlaysDomainView): void {
  if (!view.scrollElement.isConnected) return
  view.overlays.tokenPainter.restore('presentation')
  const registry = view.overlays.highlightRegistry
  if (registry) restoreRangeHighlightGroups(view, registry)
  syncStyleElementConnection(view, view.styleEl.textContent ?? '')
}

export function subscribeToForegroundHighlightRestore(view: OverlaysDomainView): () => void {
  const doc = view.scrollElement.ownerDocument
  const win = doc.defaultView
  if (!win) return () => {}

  const restore = () => restoreHighlightsAfterBrowserResume(view)
  const restoreWhenVisible = () => {
    if (doc.visibilityState === DocumentVisibility.hidden) return

    restore()
  }

  win.addEventListener('focus', restore)
  win.addEventListener('pageshow', restore)
  doc.addEventListener('visibilitychange', restoreWhenVisible)

  return () => {
    win.removeEventListener('focus', restore)
    win.removeEventListener('pageshow', restore)
    doc.removeEventListener('visibilitychange', restoreWhenVisible)
  }
}

function restoreHighlightsAfterBrowserResume(view: OverlaysDomainView): void {
  if (!view.scrollElement.isConnected) return

  const restoredTokenHighlights = view.overlays.tokenPainter.restore('resume')
  const registry = view.overlays.highlightRegistry
  const restoredRangeHighlights = registry ? restoreRangeHighlightGroups(view, registry) : false
  syncStyleElementConnection(view, view.styleEl.textContent ?? '')
  if (!registry || (!restoredTokenHighlights && !restoredRangeHighlights)) return
  if (view.overlays.tokenPainter.kind === RowTokenPainterKind.spans && !restoredRangeHighlights)
    return

  reregisterHighlights(registry)
}

function restoreRangeHighlightGroups(
  view: OverlaysDomainView,
  registry: HighlightRegistry,
): boolean {
  let restored = false
  for (const base of view.overlays.overlayBaseGroups.values())
    restored = restorePaintGroup(registry, base) || restored
  for (const group of view.overlays.rangeHighlightGroups.values()) {
    restored = restorePaintGroup(registry, group) || restored
    for (const twin of group.twins?.values() ?? [])
      restored = restorePaintGroup(registry, twin) || restored
  }
  return restored
}

function restorePaintGroup(
  registry: HighlightRegistry,
  group: VirtualizedTextHighlightGroup,
): boolean {
  if (!group.registered || !group.highlight) return false
  registry.set(group.name, group.highlight)
  return true
}

// Groups follow the palette, which is a few dozen styles however long the document is.
function syncTokenGroupsToPalette(view: OverlaysDomainView): void {
  if (!view.overlays.tokenPaletteDirty) return

  const styles = new Map<string, EditorTokenStyle>()
  for (const style of view.overlays.tokens.styles) {
    const renderStyle = tokenRenderStyle(style)
    if (renderStyle) styles.set(renderStyle.styleKey, renderStyle.style)
  }
  retainOverlayTokenStyles(view, styles)
  syncTokenGroupsToStyles(view, styles)
  view.overlays.tokenPaletteDirty = false
}

function firstStartingAtOrAfter(
  spans: readonly { readonly start: number }[],
  offset: number,
): number {
  return lowerBound(spans.length, (index) => spans[index]!.start, offset)
}

function firstEndingAfter(maxEnds: readonly number[], offset: number, endIndex: number): number {
  return upperBound(endIndex, (index) => maxEnds[index] ?? 0, offset)
}

function tokenSegmentsForRows(
  view: OverlaysDomainView,
  rows: readonly ReadonlyMountedVirtualizedTextRow[],
): Map<number, TokenRowSegment[]> {
  const segmentsByRow = new Map<number, TokenRowSegment[]>()
  const stats = createTokenSegmentBuildStats(rows)
  const startedAt = stats ? performanceNow() : 0

  syncTokenGroupsToPalette(view)
  for (const row of rows) appendTokenSegmentsForMountedRow(view, segmentsByRow, row, stats)
  recordTokenSegmentBuildStats(stats, segmentsByRow, startedAt)
  return segmentsByRow
}

export function documentPaintTokenRanges(
  view: OverlaysDomainView,
  row: ReadonlyMountedVirtualizedTextRow,
): readonly { readonly style: EditorTokenStyle; readonly range: AbstractRange }[] {
  if (view.overlays.tokens.length === 0) return []
  if (
    view.overlays.tokenPainter.kind === RowTokenPainterKind.cssHighlight &&
    !supportsCssHighlights(view.overlays.highlightRegistry)
  )
    return []
  const segments = new Map<number, TokenRowSegment[]>()
  appendTokenSegmentsForMountedRow(view, segments, row, null)
  const rowSegments = segments.get(row.tokenHighlightSlotId) ?? []
  if (view.overlays.tokenPainter.kind === RowTokenPainterKind.spans) {
    return documentPaintSpanRanges(row, rowSegments)
  }

  const styles = new Map<string, EditorTokenStyle>()
  const ranges = new Map<string, AbstractRange[]>()
  for (const segment of rowSegments) {
    const range = tokenRangeForChunk(
      row.element.ownerDocument,
      row,
      segment.chunk,
      segment.start,
      segment.end,
    )
    if (!range) continue
    styles.set(segment.styleKey, segment.style)
    appendTokenRange(ranges, segment.styleKey, range)
  }
  return Array.from(ranges, ([key, group]) =>
    group.map((range) => ({ style: styles.get(key)!, range })),
  ).flat()
}

function createTokenRangeReconcileStats(
  view: OverlaysDomainView,
  mountedRows: readonly ReadonlyMountedVirtualizedTextRow[],
): TokenRangeReconcileStats | null {
  if (!editorPerformanceDiagnosticsEnabled()) return null

  return {
    addedRangeCount: 0,
    deletedRangeCount: 0,
    liveRangeCount: 0,
    mountedRowCount: mountedRows.length,
    rebuiltRowCount: 0,
    skippedRowCount: 0,
    staticRangeCount: 0,
    tokenPaletteDirty: view.overlays.tokenPaletteDirty,
  }
}

function recordTokenRangeReconcileStats(
  stats: TokenRangeReconcileStats | null,
  startedAt: number,
): void {
  if (!stats) return

  recordEditorPerformanceDiagnostic(
    'editor.tokenHighlights.ranges',
    {
      addedRangeCount: stats.addedRangeCount,
      deletedRangeCount: stats.deletedRangeCount,
      liveRangeCount: stats.liveRangeCount,
      mountedRowCount: stats.mountedRowCount,
      rebuiltRowCount: stats.rebuiltRowCount,
      skippedRowCount: stats.skippedRowCount,
      staticRangeCount: stats.staticRangeCount,
      tokenPaletteDirty: stats.tokenPaletteDirty,
    },
    performanceNow() - startedAt,
  )
}

function addTokenSegmentsForRow(
  view: OverlaysDomainView,
  row: ReadonlyMountedVirtualizedTextRow,
  segments: readonly TokenRowSegment[],
): TokenRangeAddResult {
  return view.overlays.tokenPainter.paintRow(row, segments)
}

export function clearTokenHighlights(view: OverlaysDomainView): void {
  if (!view.overlays.tokenPainter.hasPaintedState() && view.overlays.rowTokenSignatures.size === 0)
    return

  const run = () => {
    view.overlays.tokenPainter.clearAll(getMountedRows(view))
    view.overlays.rowTokenSignatures.clear()
  }
  if (view.overlays.tokenPainter.kind === RowTokenPainterKind.spans) {
    preserveNativeSelectionAroundDomMutation(view, run)
    refreshRangeHighlightsAfterTokenDomChange(view)
  } else {
    run()
  }
  rebuildStyleRules(view)
}

function syncTokenGroupsToStyles(
  view: OverlaysDomainView,
  styles: ReadonlyMap<string, EditorTokenStyle>,
): void {
  const requiresTokenHighlightClear = [view.rows.model.textLength === 0, styles.size === 0].some(
    Boolean,
  )
  if (requiresTokenHighlightClear) {
    clearTokenHighlights(view)
    return
  }

  const changed = view.overlays.tokenPainter.syncPalette(styles, (rowSlotId) => {
    view.overlays.rowTokenSignatures.delete(rowSlotId)
  })
  if (changed) rebuildStyleRules(view)
}

function canKeepLiveTokenRanges(
  view: OverlaysDomainView,
  tokens: EditorTokenStore,
  projectionStatus: boolean | null,
): boolean {
  if (!view.overlays.sameLineTokenEdit) return false
  if (projectionStatus !== null) return projectionStatus
  return view.overlays.tokens.stylesEqual(tokens)
}

export function deleteTokenRangesForRow(
  view: OverlaysDomainView,
  row: ReadonlyMountedVirtualizedTextRow,
): number {
  view.overlays.rowTokenSignatures.delete(row.tokenHighlightSlotId)
  return view.overlays.tokenPainter.clearRow(row.tokenHighlightSlotId, row)
}

export function clearRowTokenState(view: OverlaysDomainView): void {
  const run = () => {
    view.overlays.tokenPainter.clearRows(getMountedRows(view))
    view.overlays.rowTokenSignatures.clear()
  }
  if (view.overlays.tokenPainter.kind === RowTokenPainterKind.spans) {
    preserveNativeSelectionAroundDomMutation(view, run)
    refreshRangeHighlightsAfterTokenDomChange(view)
  } else {
    run()
  }
}

export function clearRowTokenStateForRows(
  view: OverlaysDomainView,
  rows: readonly ReadonlyMountedVirtualizedTextRow[],
): void {
  if (rows.length === 0) return
  const run = () => {
    for (const row of rows) {
      view.overlays.tokenPainter.clearRow(row.tokenHighlightSlotId, row)
      view.overlays.rowTokenSignatures.delete(row.tokenHighlightSlotId)
    }
  }
  if (view.overlays.tokenPainter.kind === RowTokenPainterKind.spans) {
    preserveNativeSelectionAroundDomMutation(view, run)
    refreshRangeHighlightsAfterTokenDomChange(view)
  } else {
    run()
  }
}

function createHighlight(view: OverlaysDomainView): Highlight | null {
  return supportsCssHighlights(view.overlays.highlightRegistry) ? new Highlight() : null
}

function getOrCreateRangeHighlightGroup(
  view: OverlaysDomainView,
  name: string,
  style: VirtualizedTextHighlightStyle,
): VirtualizedTextHighlightGroup {
  const existing = view.overlays.rangeHighlightGroups.get(name)
  if (existing) return existing

  const group: VirtualizedTextHighlightGroup = {
    name,
    highlight: createHighlight(view),
    ranges: [],
    style,
    registered: false,
    signature: '',
  }
  view.overlays.rangeHighlightGroups.set(name, group)
  view.overlays.rangeHighlightRuleVersion += 1
  return group
}

function canSkipRangeHighlightUpdate(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
  ranges: readonly VirtualizedTextHighlightRange[],
  style: VirtualizedTextHighlightStyle,
): boolean {
  if (!sameRangeHighlight(group, ranges, style)) return false

  return rangeHighlightSignature(view, group) === group.signature
}

function sameRangeHighlight(
  group: VirtualizedTextHighlightGroup,
  ranges: readonly VirtualizedTextHighlightRange[],
  style: VirtualizedTextHighlightStyle,
): boolean {
  if (!sameHighlightStyle(group.style, style)) return false
  if (group.ranges.length !== ranges.length) return false

  return group.ranges.every((range, index) => {
    const next = ranges[index]
    return next ? sameHighlightRange(range, next) : false
  })
}

function sameHighlightStyle(
  left: VirtualizedTextHighlightStyle,
  right: VirtualizedTextHighlightStyle,
): boolean {
  if (left.backgroundColor !== right.backgroundColor) return false
  if (left.color !== right.color) return false
  if (left.zIndex !== right.zIndex) return false
  if (left.dimmable !== right.dimmable) return false
  if (left.overlay?.dim !== right.overlay?.dim) return false
  if (left.overlay?.textDecoration !== right.overlay?.textDecoration) return false
  if (Boolean(left.overlay) !== Boolean(right.overlay)) return false

  return left.textDecoration === right.textDecoration
}

function sameHighlightRange(
  left: VirtualizedTextHighlightRange,
  right: VirtualizedTextHighlightRange,
): boolean {
  if (left.start !== right.start) return false

  return left.end === right.end
}

/**
 * Painting seeks into this array once per mounted row, so it has to be ordered, and a caller on
 * the far side of the plugin boundary hands its ranges over in whatever order it produced them.
 * Ordering costs a sort per set rather than a scan per frame, and a set can be large: a search for
 * a common letter in a big file arrives as tens of thousands of ranges.
 */
function sortedRangeHighlights(
  view: OverlaysDomainView,
  ranges: readonly VirtualizedTextHighlightRange[],
): readonly VirtualizedTextHighlightRange[] {
  const clamped = ranges.map((range) => ({
    start: clamp(range.start, 0, view.rows.model.textLength),
    end: clamp(range.end, 0, view.rows.model.textLength),
  }))

  clamped.sort(compareRangeHighlights)
  return clamped
}

function compareRangeHighlights(
  left: VirtualizedTextHighlightRange,
  right: VirtualizedTextHighlightRange,
): number {
  return left.start - right.start || left.end - right.end
}

function rangeHighlightIndex(
  ranges: readonly VirtualizedTextHighlightRange[],
): RangeHighlightIndex {
  const cached = rangeHighlightIndexes.get(ranges)
  if (cached) return cached

  const maxEnds: number[] = []
  let maxEnd = 0
  let fingerprint = SIGNATURE_HASH_SEED
  for (const range of ranges) {
    maxEnd = Math.max(maxEnd, range.end)
    maxEnds.push(maxEnd)
    fingerprint = mixSignatureHash(mixSignatureHash(fingerprint, range.start), range.end)
  }

  const index: RangeHighlightIndex = { fingerprint, maxEnds }
  rangeHighlightIndexes.set(ranges, index)
  return index
}

function addMountedRangeHighlightRanges(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
): void {
  const ranges = group.paintRanges ?? group.ranges
  const index = rangeHighlightIndex(ranges)
  for (const row of getMountedRows(view)) {
    addMountedRangeHighlightRangesForRow(view, group, row, index, ranges)
  }
}

function addMountedRangeHighlightRangesForRow(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
  row: ReadonlyMountedVirtualizedTextRow,
  index: RangeHighlightIndex,
  ranges: readonly VirtualizedTextHighlightRange[],
): void {
  const endIndex = firstStartingAtOrAfter(ranges, row.endOffset)
  const startIndex = firstEndingAfter(index.maxEnds, row.startOffset, endIndex)
  for (let position = startIndex; position < endIndex; position += 1) {
    addMountedRangeHighlightRange(view, group, row, ranges[position]!)
  }
}

function addMountedRangeHighlightRange(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
  row: ReadonlyMountedVirtualizedTextRow,
  range: VirtualizedTextHighlightRange,
): void {
  if (range.start === range.end) return
  if (range.end <= row.startOffset || range.start >= row.endOffset) return

  for (const chunk of row.chunks) {
    addRangeHighlightToChunk(view, group, row, chunk, range)
  }
}

function addRangeHighlightToChunk(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  range: VirtualizedTextHighlightRange,
): void {
  if (!group.highlight) return
  const domRange = createDomRangeForChunkRange(
    view.scrollElement.ownerDocument,
    row,
    chunk,
    range.start,
    range.end,
    'highlight',
  )
  if (!domRange) return

  group.highlight.add(domRange)
}

function ensureRangeHighlightRegistered(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
): void {
  if (group.registered) return
  if (!view.overlays.highlightRegistry || !group.highlight) return

  view.overlays.highlightRegistry.set(group.name, group.highlight)
  group.registered = true
}

function unregisterRangeHighlight(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
): void {
  if (!group.registered) return

  view.overlays.highlightRegistry?.delete(group.name)
  group.registered = false
}

function staleRangeHighlightSignature(): string {
  return '\0'
}

/**
 * Guards the repaint, so it has to tell apart any two viewports that would paint differently
 * without costing what the repaint costs: the ranges the mounted window reaches fold into one
 * number, and the set as a whole rides along as the fingerprint the index already carries.
 */
function rangeHighlightSignature(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
): string {
  const index = rangeHighlightIndex(group.ranges)
  let hash = index.fingerprint
  for (const row of getMountedRows(view)) {
    hash = mixRangeHighlightRowSignature(hash, row, group, index)
  }

  return String(hash)
}

function mixRangeHighlightRowSignature(
  hash: number,
  row: ReadonlyMountedVirtualizedTextRow,
  group: VirtualizedTextHighlightGroup,
  index: RangeHighlightIndex,
): number {
  const endIndex = firstStartingAtOrAfter(group.ranges, row.endOffset)
  const startIndex = firstEndingAfter(index.maxEnds, row.startOffset, endIndex)
  let mixed = hash
  for (let position = startIndex; position < endIndex; position += 1) {
    mixed = mixRangeHighlightRangeSignature(mixed, row, group.ranges[position]!)
  }

  return mixed
}

function mixRangeHighlightRangeSignature(
  hash: number,
  row: ReadonlyMountedVirtualizedTextRow,
  range: VirtualizedTextHighlightRange,
): number {
  if (range.start === range.end) return hash
  if (range.end <= row.startOffset || range.start >= row.endOffset) return hash

  let mixed = hash
  for (const chunk of row.chunks) {
    mixed = mixRangeHighlightChunkSignature(mixed, row, chunk, range.start, range.end)
  }

  return mixed
}

export function rebuildStyleRules(view: OverlaysDomainView): void {
  if (view.provisional) return
  orderRangeHighlights(view)
  // Token paint rules live in the shared per-document stylesheet (highlight or span),
  // written once here per batch. The per-view style element only carries range/decoration
  // highlight rules, which are specific to this view's ranges.
  view.overlays.tokenPainter.flushStyles()

  // A range rule reads only a group's name and its style, so a call that moved ranges around cannot
  // have changed any of them. Without this, a repaint that pushes N groups rebuilds every rule N
  // times to arrive at the same string — quadratic in the live group count, on the keystroke path.
  //
  // Measured rather than assumed, because it was assumed once and the number was wrong: ablating
  // these two lines moves the semantic layer's own repaint benchmark by less than its noise at the
  // live group count of sixteen. N² template-string constructions are cheap, and 16² of them is
  // about 1% of a keystroke. It is kept because it is free and correct — not because it is
  // load-bearing, and no benchmark here can witness it.
  //
  // The element's connection is only ever toggled by the rule set going empty or non-empty, which
  // is itself a version change, so skipping the sync along with the rebuild is safe. That the
  // version moves whenever a group is added, removed or restyled is what `editor.test.ts`'s
  // "updates semantic range highlights in place" covers.
  if (view.overlays.rangeHighlightRuleVersion === view.overlays.renderedRangeHighlightRuleVersion)
    return
  view.overlays.renderedRangeHighlightRuleVersion = view.overlays.rangeHighlightRuleVersion

  const includeTokenSpans = view.overlays.tokenPainter.kind === RowTokenPainterKind.spans
  const rules: string[] = []
  for (const group of view.overlays.rangeHighlightGroups.values()) {
    const rule = rangeHighlightRule(view.highlightScope, group.name, group.style, includeTokenSpans)
    if (rule) rules.push(rule)
    for (const twin of group.twins?.values() ?? []) appendPaintRule(rules, view, twin)
  }
  for (const base of view.overlays.overlayBaseGroups.values()) appendPaintRule(rules, view, base)

  const nextRules = rules.join('\n')
  if (view.styleEl.textContent === nextRules) {
    syncStyleElementConnection(view, nextRules)
    return
  }

  view.styleEl.textContent = nextRules
  syncStyleElementConnection(view, nextRules)
}

function syncStyleElementConnection(view: OverlaysDomainView, rules: string): void {
  if (rules.length === 0) {
    view.styleEl.remove()
    return
  }

  if (view.styleEl.isConnected) return

  view.scrollElement.ownerDocument.head.appendChild(view.styleEl)
}

function rangeHighlightRule(
  scope: string,
  name: string,
  style: VirtualizedTextHighlightStyle,
  includeTokenSpans: boolean,
): string | null {
  const declarations = []
  if (style.backgroundColor) declarations.push(`background-color: ${style.backgroundColor};`)
  if (style.color) declarations.push(`color: ${style.color};`)
  if (style.textDecoration) declarations.push(`text-decoration: ${style.textDecoration};`)
  if (declarations.length === 0) return null

  // Mounting one excerpt must not invalidate highlights in every other editor.
  // In spans mode, also target `.editor-token::highlight()` so non-inherited properties
  // (`background-color`) paint over descendant token spans in Gecko as well as Blink and WebKit.
  const selector = includeTokenSpans
    ? `[data-editor-highlight-scope="${scope}"] .editor-virtualized-row::highlight(${name}), [data-editor-highlight-scope="${scope}"] .editor-token::highlight(${name})`
    : `[data-editor-highlight-scope="${scope}"] .editor-virtualized-row::highlight(${name})`
  return `${selector} { ${declarations.join(' ')} }`
}

function mixRangeHighlightChunkSignature(
  hash: number,
  row: ReadonlyMountedVirtualizedTextRow,
  chunk: VirtualizedTextChunk,
  start: number,
  end: number,
): number {
  if (end <= chunk.startOffset || start >= chunk.endOffset) return hash

  const localStart = clamp(
    rowLocalIndexForOffset(row, start, 'before') - chunk.localStart,
    0,
    chunk.text.length,
  )
  const localEnd = clamp(
    rowLocalIndexForOffset(row, end, 'after') - chunk.localStart,
    0,
    chunk.text.length,
  )
  let mixed = mixSignatureHash(hash, row.index)
  // Text replacement collapses live DOM ranges even when their source offsets stay unchanged.
  mixed = mixSignatureHash(mixed, row.textRevision)
  mixed = mixSignatureHash(mixed, row.tokenDomRevision)
  mixed = mixSignatureHash(mixed, row.tokenHighlightSlotId)
  mixed = mixSignatureHash(mixed, chunk.localStart)
  mixed = mixSignatureHash(mixed, chunk.startOffset)
  mixed = mixSignatureHash(mixed, localStart)
  return mixSignatureHash(mixed, localEnd)
}

function mixSignatureHash(hash: number, value: number): number {
  return Math.imul(hash ^ (value | 0), SIGNATURE_HASH_PRIME) >>> 0
}

function validateRangeHighlightStyle(style: VirtualizedTextHighlightStyle): void {
  if (!style.overlay) return
  if (Object.keys(style).some((key) => key !== 'overlay'))
    throw new TypeError('Highlight overlays cannot include ordinary paint fields')
  validateHighlightOverlay(style.overlay)
}

function clearPaintGroup(view: OverlaysDomainView, group: VirtualizedTextHighlightGroup): void {
  for (const twin of group.twins?.values() ?? []) {
    twin.highlight?.clear()
    unregisterRangeHighlight(view, twin)
  }
  group.twins?.clear()
  group.highlight?.clear()
  unregisterRangeHighlight(view, group)
}

function refreshHighlightOverlayMask(view: OverlaysDomainView): void {
  const ranges = [...view.overlays.rangeHighlightGroups.values()].flatMap((group) =>
    group.style.overlay
      ? group.ranges.map((range) => ({ ...range, overlay: group.style.overlay! }))
      : [],
  )
  const snapshot = view.rows.model.textSnapshot
  view.overlays.highlightOverlaySnapshot = ranges.length ? snapshot : null
  view.overlays.highlightOverlayMask = buildHighlightOverlayMask(
    ranges,
    snapshot.length,
    (offset) => snapshot.readRange(offset, offset + 1).charCodeAt(0),
  )
  syncOverlayBaseGroups(view)
  for (const group of view.overlays.rangeHighlightGroups.values()) {
    group.signature = staleRangeHighlightSignature()
    if (group.style.overlay) {
      clearPaintGroup(view, group)
      continue
    }
    prepareRangeHighlightTwins(view, group)
  }
  view.overlays.rangeHighlightRuleVersion++
  view.overlays.tokenPaletteDirty = true
  for (const group of view.overlays.rangeHighlightGroups.values())
    renderRangeHighlight(view, group.name)
  renderTokenHighlights(view)
  orderRangeHighlights(view)
  rebuildStyleRules(view)
}

// One base group per distinct overlay, reused across edits, so the registry grows with the
// overlay kinds in play and a keystroke re-fills Highlights instead of re-registering them.
function syncOverlayBaseGroups(view: OverlaysDomainView): void {
  if (view.overlays.tokenPainter.paintsOverlayBase) {
    if (view.overlays.overlayBaseGroups.size === 0) return
    for (const base of view.overlays.overlayBaseGroups.values()) clearPaintGroup(view, base)
    view.overlays.overlayBaseGroups.clear()
    view.overlays.rangeHighlightRuleVersion++
    return
  }
  const rangesByKey = new Map<string, HighlightOverlayRange[]>()
  for (const range of view.overlays.highlightOverlayMask) {
    const key = overlayKey(range.overlay)
    const ranges = rangesByKey.get(key)
    if (ranges) ranges.push(range)
    else rangesByKey.set(key, [range])
  }
  for (const [key, base] of view.overlays.overlayBaseGroups) {
    if (rangesByKey.has(key)) continue
    clearPaintGroup(view, base)
    view.overlays.overlayBaseGroups.delete(key)
    view.overlays.rangeHighlightRuleVersion++
  }
  for (const [key, ranges] of rangesByKey) {
    const existing = view.overlays.overlayBaseGroups.get(key)
    if (existing) {
      existing.ranges = ranges
      existing.signature = staleRangeHighlightSignature()
      continue
    }
    // WebKit omits text decorations from negative-priority highlights.
    const style = { ...overlayColorStyle({}, ranges[0]!.overlay), zIndex: 0 }
    view.overlays.overlayBaseGroups.set(
      key,
      createOverlayPaintGroup(view, nextOverlayBaseName(view), ranges, style),
    )
    view.overlays.rangeHighlightRuleVersion++
  }
}

function overlayKey(overlay: HighlightOverlay): string {
  return `${overlay.dim ?? 1}|${overlay.textDecoration ?? ''}`
}

function nextOverlayBaseName(view: OverlaysDomainView): string {
  const names = new Set(Array.from(view.overlays.overlayBaseGroups.values(), (group) => group.name))
  for (let index = 0; ; index++) {
    const name = `${view.highlightScope}-overlay-base-${index}`
    if (!names.has(name)) return name
  }
}

function createOverlayPaintGroup(
  view: OverlaysDomainView,
  name: string,
  ranges: readonly VirtualizedTextHighlightRange[],
  style: VirtualizedTextHighlightStyle,
): OverlayPaintGroup {
  const highlight = createHighlight(view)
  if (highlight) highlight.priority = style.zIndex ?? 0
  return {
    name,
    ranges: [...ranges],
    style,
    highlight,
    registered: false,
    signature: staleRangeHighlightSignature(),
  }
}

function prepareRangeHighlightTwins(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
): void {
  const hadTwins = Boolean(group.twins?.size)
  for (const twin of group.twins?.values() ?? []) clearPaintGroup(view, twin)
  group.twins?.clear()
  group.paintRanges = undefined
  if (hadTwins) view.overlays.rangeHighlightRuleVersion++
  if (!group.style.color || group.style.overlay || view.overlays.highlightOverlayMask.length === 0)
    return
  const ordinary: VirtualizedTextHighlightRange[] = []
  const twins = new Map<string, OverlayPaintGroup>()
  for (const range of group.ranges) {
    for (const part of splitHighlightOverlay(
      range.start,
      range.end,
      view.overlays.highlightOverlayMask,
    )) {
      appendRangeOverlayPart(view, group, part, ordinary, twins)
    }
  }
  group.paintRanges = ordinary
  group.twins = twins
  view.overlays.rangeHighlightRuleVersion++
}

function appendRangeOverlayPart(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
  part: ReturnType<typeof splitHighlightOverlay>[number],
  ordinary: VirtualizedTextHighlightRange[],
  twins: Map<string, OverlayPaintGroup>,
): void {
  if (!part.overlay) {
    ordinary.push(part)
    return
  }
  const style = overlayColorStyle(group.style, part.overlay, group.style.dimmable !== false)
  if (style.color === group.style.color && style.textDecoration === group.style.textDecoration) {
    ordinary.push(part)
    return
  }
  const key = JSON.stringify(style)
  const existing = twins.get(key)
  if (existing) {
    existing.ranges.push(part)
    return
  }
  twins.set(
    key,
    createOverlayPaintGroup(view, `${group.name}-overlay-${twins.size}`, [part], style),
  )
}

function orderRangeHighlights(view: OverlaysDomainView): void {
  if (view.overlays.highlightOverlayMask.length === 0 || !view.overlays.highlightRegistry) return
  orderOverlayBases(view)
  const groups = orderedPaintGroups(view)
  if (rangeHighlightsInOrder(view.overlays.highlightRegistry, groups)) return
  for (const group of groups) reregisterPaintGroup(view, group)
}

function orderOverlayBases(view: OverlaysDomainView): void {
  const registry = view.overlays.highlightRegistry
  if (!registry?.entries) return
  const bases = new Set(Array.from(view.overlays.overlayBaseGroups.values(), (group) => group.name))
  const producers = new Set(orderedPaintGroups(view).map((group) => group.name))
  const isProducer = (name: string) =>
    name.startsWith(SHARED_TOKEN_HIGHLIGHT_PREFIX) || producers.has(name)
  const entries = [...registry.entries()]
  const lastBase = entries.findLastIndex(([name]) => bases.has(name))
  if (lastBase < 0 || !entries.slice(0, lastBase).some(([name]) => isProducer(name))) return
  // Equal-priority syntax and semantic colors must paint above the foreground base.
  for (const [name, highlight] of entries) {
    if (!isProducer(name)) continue
    registry.delete(name)
    registry.set(name, highlight)
  }
}

function orderedPaintGroups(view: OverlaysDomainView): VirtualizedTextHighlightGroup[] {
  const groups: VirtualizedTextHighlightGroup[] = []
  for (const group of view.overlays.rangeHighlightGroups.values()) {
    if (group.style.overlay) continue
    if (group.registered) groups.push(group)
    for (const twin of group.twins?.values() ?? []) if (twin.registered) groups.push(twin)
  }
  return groups
}

// Re-registering repaints every highlight, so it only runs when a token group or a range group
// was registered out of order since the last check.
function rangeHighlightsInOrder(
  registry: HighlightRegistry,
  groups: readonly VirtualizedTextHighlightGroup[],
): boolean {
  if (!registry.entries) return false
  const positions = new Map(groups.map((group, index) => [group.name, index]))
  let next = 0
  for (const [name] of registry.entries()) {
    const position = positions.get(name)
    if (position === undefined) {
      if (next > 0 && name.startsWith(SHARED_TOKEN_HIGHLIGHT_PREFIX)) return false
      continue
    }
    if (position !== next) return false
    next++
  }
  return next === groups.length
}

function reregisterPaintGroup(
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
): void {
  if (!group.registered || !group.highlight) return
  view.overlays.highlightRegistry?.delete(group.name)
  view.overlays.highlightRegistry?.set(group.name, group.highlight)
}

function appendPaintRule(
  rules: string[],
  view: OverlaysDomainView,
  group: VirtualizedTextHighlightGroup,
): void {
  const rule = rangeHighlightRule(
    view.highlightScope,
    group.name,
    group.style,
    view.overlays.tokenPainter.kind === RowTokenPainterKind.spans,
  )
  if (rule) rules.push(rule)
}

function documentPaintSpanRanges(
  row: ReadonlyMountedVirtualizedTextRow,
  rowSegments: readonly TokenRowSegment[],
): readonly { readonly style: EditorTokenStyle; readonly range: AbstractRange }[] {
  const byChunk = new Map<VirtualizedTextChunk, TokenRowSegment[]>()
  for (const segment of rowSegments) {
    const existing = byChunk.get(segment.chunk)
    if (existing) existing.push(segment)
    else byChunk.set(segment.chunk, [segment])
  }
  const resolved: { readonly style: EditorTokenStyle; readonly range: AbstractRange }[] = []
  for (const chunk of row.chunks) {
    const chunkSegments = byChunk.get(chunk)
    if (!chunkSegments) continue
    for (const interval of resolveChunkLocalIntervals(row, chunk, chunkSegments)) {
      const range = createDomRangeForChunkLocalRange(
        row.element.ownerDocument,
        chunk,
        interval.start,
        interval.end,
      )
      if (!range) continue
      resolved.push({ style: interval.style, range })
    }
  }
  return resolved
}
