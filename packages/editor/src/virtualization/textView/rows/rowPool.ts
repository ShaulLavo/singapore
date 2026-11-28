import { invalidateRowPresentations } from '../../../rowPresentation'
import type { FixedRowVirtualItem } from '../../viewport/fixedRowVirtualizer'
import { markRowRetired, retireRowElements } from '../../virtualizedTextViewHelpers'
import type { MountedVirtualizedTextRow } from '../../virtualizedTextViewTypes'
import type { VirtualizedTextViewInternal } from '../../virtualizedTextViewInternals'
import { releaseNativeRowGeometry } from '../../virtualizedTextViewGeometry'
import { clearHiddenCharactersForRow } from '../../virtualizedTextViewHiddenCharacters'

export function disposeResourceSnapshot<T>(
  resources: readonly T[],
  release: (resource: T) => void,
): void {
  let failure: { readonly error: unknown } | null = null
  for (const resource of resources) {
    try {
      release(resource)
    } catch (error) {
      failure ??= { error }
    }
  }
  if (failure) throw failure.error
}

export function releaseRowsOutside(
  view: VirtualizedTextViewInternal,
  items: readonly FixedRowVirtualItem[],
): MountedVirtualizedTextRow[] {
  const start = items[0]?.index ?? 0
  const end = (items[items.length - 1]?.index ?? -1) + 1
  const reusableRows: MountedVirtualizedTextRow[] = []
  for (const [index, row] of view.rowElements) {
    if (index >= start && index < end) continue
    invalidateRowPresentations(row.element)
    view.rowElements.delete(index)
    releaseNativeRowGeometry(row)
    markRowRetired(row)
    reusableRows.push(row)
  }

  return reusableRows
}

export function removeReusableRows(
  view: VirtualizedTextViewInternal,
  rows: readonly MountedVirtualizedTextRow[],
  onRemoveSlot: (row: MountedVirtualizedTextRow) => void,
): void {
  if (rows.length === 0) return

  for (const row of rows) {
    onRemoveSlot(row)
    view.rowTokenSignatures.delete(row.tokenHighlightSlotId)
    clearHiddenCharactersForRow(row)
  }

  retireRowElements(rows)
  view.rowPool.push(...rows)
}
