import type {
  EditorGutterContribution,
  EditorGutterRowContext,
  EditorGutterWidthContext,
} from '../../../plugins'
import type { FixedRowVirtualItem } from '../../viewport/fixedRowVirtualizer'
import { setStyleValue } from '../../virtualizedTextViewHelpers'
import type { MountedVirtualizedTextRow } from '../../virtualizedTextViewTypes'
import type {
  ReadonlyVirtualizedView,
  RowsDomainView,
  VirtualizedTextViewInternal,
} from '../../virtualizedTextViewInternals'
import { disposeResourceSnapshot } from './rowPool'
import { applySpacerWidth, positionRowElement } from './viewportRows'

const GUTTER_CELL_CLASS = 'editor-virtualized-gutter-cell'

const CURSOR_LINE_GUTTER_CLASS = 'editor-virtualized-cursor-line-gutter'

const CURSOR_LINE_GUTTER_BAND_CLASS = 'editor-virtualized-cursor-line-gutter-band'

const gutterCursorLineStates = new WeakMap<HTMLElement, boolean>()

const gutterCursorLineBandStates = new WeakMap<HTMLElement, boolean>()

export function createGutterCells(
  view: VirtualizedTextViewInternal,
  document: Document,
): Map<string, HTMLElement> {
  const cells = new Map<string, HTMLElement>()
  const contributions = view.viewport.gutterContributions
  try {
    for (const contribution of contributions) {
      const cell = createGutterCell(view, contribution, document)
      if (!cell) break
      cells.set(contribution.id, cell)
    }
  } catch (error) {
    disposeGutterCellMap(cells, contributions)
    throw error
  }

  if (view.disposed) disposeGutterCellMap(cells, contributions)
  return cells
}

function createGutterCell(
  view: VirtualizedTextViewInternal,
  contribution: EditorGutterContribution,
  document: Document,
): HTMLElement | null {
  const release = contribution.disposeCell
  const cell = contribution.createCell(document)
  if (view.disposed) {
    disposeGutterCell({ cell, release: release ? release.bind(contribution, cell) : null })
    return null
  }
  cell.classList.add(GUTTER_CELL_CLASS)
  if (contribution.className) cell.classList.add(contribution.className)
  cell.dataset.editorGutterContribution = contribution.id
  if (contribution.interactive) cell.dataset.editorGutterInteractive = ''
  setCachedGutterCellWidth(view, cell, contribution.id)
  return cell
}

export function takeGutterCells(
  view: VirtualizedTextViewInternal,
  rows: Iterable<MountedVirtualizedTextRow>,
): () => void {
  const owners = contributionMap(view.viewport.gutterContributions)
  const pending = Array.from(rows, (row) => {
    const cells = takeGutterCellMap(row.gutterCells, owners)
    setGutterCellList(row, [])
    return cells
  }).flat()
  return () => disposeResourceSnapshot(pending, disposeGutterCell)
}

export function updateGutterContributions(
  view: VirtualizedTextViewInternal,
  contributions: readonly EditorGutterContribution[],
): boolean {
  if (sameGutterContributions(view.viewport.gutterContributions, contributions)) return false

  const previousContributions = contributionMap(view.viewport.gutterContributions)
  view.viewport.gutterContributions = contributions
  syncGutterHostElement(view)
  syncGutterRows(view, previousContributions)
  view.viewport.gutterWidthDirty = true
  view.rows.lastRenderedRowsKey = ''
  return true
}

type GutterCellCleanup = {
  readonly cell: HTMLElement
  readonly release: (() => void) | null
}

export function disposeGutterCellMap(
  cells: Map<string, HTMLElement>,
  contributions: readonly EditorGutterContribution[],
): void {
  const pending = takeGutterCellMap(cells, contributionMap(contributions))
  disposeResourceSnapshot(pending, disposeGutterCell)
}

function takeGutterCellMap(
  cells: Map<string, HTMLElement>,
  owners: ReadonlyMap<string, EditorGutterContribution>,
): readonly GutterCellCleanup[] {
  const pending = Array.from(cells, ([id, cell]) => {
    const owner = owners.get(id)
    return { cell, release: owner?.disposeCell?.bind(owner, cell) ?? null }
  })
  cells.clear()
  return pending
}

function disposeGutterCell({ cell, release }: GutterCellCleanup): void {
  try {
    release?.()
  } finally {
    cell.remove()
  }
}

function sameGutterContributions(
  left: readonly EditorGutterContribution[],
  right: readonly EditorGutterContribution[],
): boolean {
  if (left.length !== right.length) return false

  return left.every((contribution, index) => contribution === right[index])
}

function contributionMap(
  contributions: readonly EditorGutterContribution[],
): ReadonlyMap<string, EditorGutterContribution> {
  return new Map(contributions.map((contribution) => [contribution.id, contribution]))
}

function syncGutterHostElement(view: VirtualizedTextViewInternal): void {
  if (!gutterHostEnabled(view)) {
    view.gutterElement.remove()
    return
  }

  if (view.gutterElement.isConnected) return

  view.viewport.scroll.gutterSpacer.appendChild(view.gutterElement)
}

function gutterHostEnabled(view: VirtualizedTextViewInternal): boolean {
  return view.viewport.gutterContributions.length > 0 || view.viewport.gutterWidthProvider !== null
}

function syncGutterRows(
  view: VirtualizedTextViewInternal,
  previousContributions: ReadonlyMap<string, EditorGutterContribution>,
): void {
  const currentContributions = contributionMap(view.viewport.gutterContributions)
  for (const row of allRows(view)) {
    syncGutterRow(view, row, previousContributions, currentContributions)
  }
}

function allRows(view: VirtualizedTextViewInternal): readonly MountedVirtualizedTextRow[] {
  return Array.from(view.rows.rowElements.values()).concat(view.rows.rowPool)
}

function syncGutterRow(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  previousContributions: ReadonlyMap<string, EditorGutterContribution>,
  currentContributions: ReadonlyMap<string, EditorGutterContribution>,
): void {
  removeStaleGutterCells(row, previousContributions, currentContributions)
  addCurrentGutterCells(view, row)
  syncGutterRowElement(view, row)
}

function removeStaleGutterCells(
  row: MountedVirtualizedTextRow,
  previousContributions: ReadonlyMap<string, EditorGutterContribution>,
  currentContributions: ReadonlyMap<string, EditorGutterContribution>,
): void {
  for (const [id, cell] of row.gutterCells) {
    if (currentContributions.get(id) === previousContributions.get(id)) continue

    previousContributions.get(id)?.disposeCell?.(cell)
    cell.remove()
    row.gutterCells.delete(id)
  }
}

function addCurrentGutterCells(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): void {
  const document = view.scrollElement.ownerDocument
  const cells: HTMLElement[] = []
  for (const contribution of view.viewport.gutterContributions) {
    const cell =
      row.gutterCells.get(contribution.id) ?? createGutterCell(view, contribution, document)
    if (!cell || view.disposed) return
    row.gutterCells.set(contribution.id, cell)
    row.gutterElement.appendChild(cell)
    cells.push(cell)
  }
  setGutterCellList(row, cells)
}

function syncGutterRowElement(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
): void {
  if (view.viewport.gutterContributions.length === 0) {
    row.gutterElement.remove()
    return
  }
  if (view.rows.rowElements.get(row.index) !== row) return
  if (row.gutterElement.parentNode === view.gutterElement) return

  // Adding the first gutter leaves the text rows in place. Their next update
  // can skip positioning, so the new lanes need the current frame on attach.
  row.gutterElement.hidden = false
  row.gutterElement.dataset.editorVirtualGutterRow = String(row.index)
  positionRowElement(view, row.gutterElement, row.top)
  view.gutterElement.appendChild(row.gutterElement)
}

export function updateGutterRowElement(
  view: VirtualizedTextViewInternal,
  row: MountedVirtualizedTextRow,
  item: FixedRowVirtualItem,
  state: EditorGutterRowContext,
): void {
  updateMountedGutterFacts(view, row, state)
  if (view.viewport.gutterContributions.length === 0) return

  if (row.index !== item.index) {
    row.gutterElement.dataset.editorVirtualGutterRow = String(item.index)
  }
  if (row.top !== item.start) {
    positionRowElement(view, row.gutterElement, item.start)
  }

  updateGutterContributionCells(view, row, state)
}

export function updateMountedGutterFacts(
  view: RowsDomainView,
  row: MountedVirtualizedTextRow,
  state: EditorGutterRowContext,
): void {
  const mutable = row as {
    gutterNumberCursorLine: boolean
    gutterCursorLineBackgroundLaneIds: readonly string[]
  }
  mutable.gutterNumberCursorLine =
    state.primaryText && state.cursorLine && view.rows.cursorLineHighlight.gutterNumber
  setCursorLineGutterBand(
    row.gutterElement,
    state.cursorLine &&
      view.viewport.currentGutterLeadingInset > 0 &&
      view.rows.cursorLineHighlight.gutterBackground === true,
  )
  if (!state.cursorLine) {
    mutable.gutterCursorLineBackgroundLaneIds = []
    return
  }

  mutable.gutterCursorLineBackgroundLaneIds = view.viewport.gutterContributions
    .filter((contribution) => cursorLineGutterBackgroundEnabled(view, contribution.id))
    .map((contribution) => contribution.id)
}

export function updateGutterContributionCells(
  view: RowsDomainView,
  row: MountedVirtualizedTextRow,
  state: EditorGutterRowContext,
): void {
  const contributions = view.viewport.gutterContributions
  const cells = row.gutterCellList

  for (let index = 0; index < contributions.length; index += 1) {
    const contribution = contributions[index]!
    const cell = cells[index] ?? row.gutterCells.get(contribution.id)
    if (!cell) continue

    contribution.updateCell(cell, state)
    if (view.disposed) return
    updateCursorLineGutterCellClass(view, cell, contribution.id, state.cursorLine)
  }
}

function setCachedGutterCellWidth(
  view: RowsDomainView,
  cell: HTMLElement,
  contributionId: string,
): void {
  const width = view.viewport.gutterContributionWidths.get(contributionId)
  if (width === undefined) return

  setStyleValue(cell, 'width', `${width}px`)
}

function updateCursorLineGutterCellClass(
  view: RowsDomainView,
  element: HTMLElement,
  contributionId: string,
  active: boolean,
): void {
  const enabled = active && cursorLineGutterBackgroundEnabled(view, contributionId)
  if ((gutterCursorLineStates.get(element) ?? false) === enabled) return

  gutterCursorLineStates.set(element, enabled)
  element.classList.toggle(CURSOR_LINE_GUTTER_CLASS, enabled)
}

export function setCursorLineGutterBand(element: HTMLElement, enabled: boolean): void {
  if ((gutterCursorLineBandStates.get(element) ?? false) === enabled) return
  gutterCursorLineBandStates.set(element, enabled)
  element.classList.toggle(CURSOR_LINE_GUTTER_BAND_CLASS, enabled)
}

/** For a pooled gutter row whose classes were reset outside `setCursorLineGutterBand`. */
export function forgetCursorLineGutterBand(element: HTMLElement): void {
  gutterCursorLineBandStates.delete(element)
}

function cursorLineGutterBackgroundEnabled(
  view: ReadonlyVirtualizedView,
  contributionId: string,
): boolean {
  const setting = view.rows.cursorLineHighlight.gutterBackground
  if (typeof setting === 'boolean') return setting

  return setting.includes(contributionId)
}

function setGutterCellList(
  row: MountedVirtualizedTextRow,
  gutterCellList: readonly HTMLElement[],
): void {
  const mutable = row as { gutterCellList: readonly HTMLElement[] }
  mutable.gutterCellList = gutterCellList
}

export function updateGutterWidthIfNeeded(view: VirtualizedTextViewInternal): void {
  if (!view.viewport.gutterWidthDirty) return

  view.viewport.gutterWidthDirty = false
  applyGutterWidth(view)
}

function applyGutterWidth(view: VirtualizedTextViewInternal): void {
  const widths = gutterContributionWidthMap(view)
  if (view.disposed) return
  const laneWidth = fixedGutterWidth(view) + totalGutterContributionWidth(widths)
  if (view.disposed) return
  const leadingInset = laneWidth > 0 ? view.viewport.gutterLeadingInset : 0
  const nextWidth = leadingInset + laneWidth
  view.viewport.currentGutterLeadingInset = leadingInset
  if (view.provisional) {
    view.viewport.gutterContributionWidths = widths
    view.viewport.currentGutterWidth = nextWidth
    return
  }
  updateGutterContributionWidths(view, widths)

  setGutterLeadingInsetProperty(view, leadingInset)
  setStyleValue(view.scrollElement, '--editor-gutter-width', `${nextWidth}px`)
  if (nextWidth === view.viewport.currentGutterWidth) return

  view.viewport.currentGutterWidth = nextWidth
  applySpacerWidth(view)
}

/** Left unset at zero, so an editor without an inset carries no trace of the option. */
export function setGutterLeadingInsetProperty(
  view: VirtualizedTextViewInternal,
  inset: number,
): void {
  if (inset > 0) {
    setStyleValue(view.scrollElement, '--editor-gutter-inset', `${inset}px`)
    return
  }
  if (view.scrollElement.style.getPropertyValue('--editor-gutter-inset') === '') return
  view.scrollElement.style.removeProperty('--editor-gutter-inset')
}

function fixedGutterWidth(view: VirtualizedTextViewInternal): number {
  const width = view.viewport.gutterWidthProvider?.(gutterWidthContext(view)) ?? 0
  if (!Number.isFinite(width) || width <= 0) return 0
  return Math.ceil(width)
}

function gutterContributionWidthMap(
  view: VirtualizedTextViewInternal,
): ReadonlyMap<string, number> {
  const widths = new Map<string, number>()
  if (view.viewport.gutterContributions.length === 0) return widths

  const context = gutterWidthContext(view)
  for (const contribution of view.viewport.gutterContributions) {
    widths.set(contribution.id, gutterContributionWidth(contribution, context))
    if (view.disposed) break
  }
  return widths
}

function updateGutterContributionWidths(
  view: VirtualizedTextViewInternal,
  widths: ReadonlyMap<string, number>,
): void {
  if (sameGutterContributionWidths(view.viewport.gutterContributionWidths, widths)) return

  view.viewport.gutterContributionWidths = widths
  applyGutterContributionWidths(view)
}

function sameGutterContributionWidths(
  left: ReadonlyMap<string, number>,
  right: ReadonlyMap<string, number>,
): boolean {
  if (left.size !== right.size) return false

  for (const [id, width] of right) {
    if (left.get(id) !== width) return false
  }
  return true
}

function applyGutterContributionWidths(view: VirtualizedTextViewInternal): void {
  for (const row of allRows(view)) {
    for (const [id, cell] of row.gutterCells) setCachedGutterCellWidth(view, cell, id)
  }
}

function totalGutterContributionWidth(widths: ReadonlyMap<string, number>): number {
  let total = 0
  for (const width of widths.values()) total += width
  return total
}

function gutterContributionWidth(
  contribution: EditorGutterContribution,
  context: ReturnType<typeof gutterWidthContext>,
): number {
  const width = contribution.width(context)
  if (!Number.isFinite(width) || width <= 0) return 0
  return Math.ceil(width)
}

function gutterWidthContext(view: VirtualizedTextViewInternal): EditorGutterWidthContext {
  return {
    lineCount: view.rows.model.lineCount,
    metrics: view.viewport.metrics,
  }
}
