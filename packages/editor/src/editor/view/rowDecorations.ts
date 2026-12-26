import type { TextSnapshot, TextEdit } from '@singapore-editor/core'
import type { TextEditBatch } from '../../syntax/textEditBatch'

import type { LineStartsView } from '../../virtualization/lineStartIndex'
import { projectRowDecorationMapThroughEdits } from '../../virtualization/rowDecorationProjection'
import type { VirtualizedTextRowDecoration } from '../../virtualization/virtualizedTextViewTypes'
import {
  FULL_DISPLAY_PROJECTION_INVALIDATION,
  NO_DISPLAY_PROJECTION_DISPOSAL,
  type EditorDisplayProjectionRegistry,
  type EditorDisplayProjectionSource,
} from './displayProjectionRegistry'
import { RowSnapshotStyle } from '../../virtualization/virtualizedTextViewTypes'

const DIRECT_ROW_DECORATION_OWNER = 'editor.rowDecorations.direct'
const FEATURE_ROW_DECORATION_OWNER_PREFIX = 'editor.rowDecorations.feature:'

export class EditorRowDecorations {
  private readonly rowDecorationSourceOwners = new Map<string, symbol>()
  private readonly rowDecorationSourcesByOwner = new Map<symbol, Set<string>>()

  constructor(
    private readonly displayProjections: EditorDisplayProjectionRegistry,
    private readonly getSource: () => EditorDisplayProjectionSource,
    private readonly onChange: (
      decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>,
    ) => void,
  ) {}

  setDirect(decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>): void {
    this.set(DIRECT_ROW_DECORATION_OWNER, decorations, 0)
  }

  setSource(
    sourceId: string,
    decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>,
    owner: symbol,
  ): void {
    if (sourceId.length === 0) return
    this.claimRowDecorationSource(sourceId, owner)
    this.set(sourceRowDecorationOwner(sourceId), decorations, 10)
  }

  private set(
    owner: string,
    decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>,
    layer: number,
  ): void {
    this.displayProjections.set({
      kind: 'rowDecorations',
      owner,
      source: this.getSource(),
      invalidationRange: FULL_DISPLAY_PROJECTION_INVALIDATION,
      layer,
      priority: 0,
      disposal: NO_DISPLAY_PROJECTION_DISPOSAL,
      value: new Map(decorations),
    })
    this.onChange(this.compose())
  }

  clearSource(sourceId: string, owner: symbol): void {
    if (this.rowDecorationSourceOwners.get(sourceId) !== owner) return

    this.releaseRowDecorationSource(sourceId, owner)
    if (!this.displayProjections.delete('rowDecorations', sourceRowDecorationOwner(sourceId)))
      return

    this.onChange(this.compose())
  }

  private claimRowDecorationSource(sourceId: string, owner: symbol): void {
    const currentOwner = this.rowDecorationSourceOwners.get(sourceId)
    if (currentOwner === owner) return
    if (currentOwner)
      throw new Error(`Editor row decoration source already registered: ${sourceId}`)

    this.rowDecorationSourceOwners.set(sourceId, owner)
    let sources = this.rowDecorationSourcesByOwner.get(owner)
    if (!sources) {
      sources = new Set()
      this.rowDecorationSourcesByOwner.set(owner, sources)
    }
    sources.add(sourceId)
  }

  private releaseRowDecorationSource(sourceId: string, owner: symbol): void {
    this.rowDecorationSourceOwners.delete(sourceId)
    const sources = this.rowDecorationSourcesByOwner.get(owner)
    if (!sources) return

    sources.delete(sourceId)
    if (sources.size === 0) this.rowDecorationSourcesByOwner.delete(owner)
  }

  clearOwner(owner: symbol): void {
    const sources = this.rowDecorationSourcesByOwner.get(owner)
    if (!sources) return

    for (const sourceId of Array.from(sources)) this.clearSource(sourceId, owner)
  }

  compose(): ReadonlyMap<number, VirtualizedTextRowDecoration> {
    const composed = new Map<number, VirtualizedTextRowDecoration>()
    for (const projection of this.displayProjections.values('rowDecorations')) {
      mergeRowDecorationMap(composed, projection.value)
    }

    return composed
  }

  projectLineEdit(edit: TextEdit, previousText: TextSnapshot, lineStarts: LineStartsView): boolean {
    const rowDelta = editLineDelta(edit, previousText)
    if (rowDelta === 0) return false

    const projections = this.displayProjections.values('rowDecorations')
    if (projections.length === 0) return false

    const startRow = lineStarts.indexForOffset(edit.from)
    const endRow = lineStarts.indexForOffset(edit.to)
    const source = this.getSource()
    const invalidationRange = { kind: 'rows' as const, startRow, endRow }
    for (const projection of projections) {
      this.displayProjections.replaceValue(
        'rowDecorations',
        projection.owner,
        projectRowDecorationMapThroughLineEdit(projection.value, startRow, endRow, rowDelta),
        { source, invalidationRange },
      )
    }

    return true
  }

  projectBatch(batch: TextEditBatch): boolean {
    if (!batch.changes.some((change) => change.lineDelta !== 0)) return false

    const projections = this.displayProjections.values('rowDecorations')
    const source = this.getSource()
    for (const projection of projections) {
      this.displayProjections.replaceValue(
        'rowDecorations',
        projection.owner,
        projectRowDecorationMapThroughEdits(projection.value, batch),
        { source, invalidationRange: FULL_DISPLAY_PROJECTION_INVALIDATION },
      )
    }
    return projections.length > 0
  }
}

function mergeRowDecorationMap(
  target: Map<number, VirtualizedTextRowDecoration>,
  source: ReadonlyMap<number, VirtualizedTextRowDecoration>,
): void {
  for (const [row, decoration] of source) {
    target.set(row, mergeRowDecoration(target.get(row), decoration))
  }
}

function sourceRowDecorationOwner(sourceId: string): string {
  return `${FEATURE_ROW_DECORATION_OWNER_PREFIX}${sourceId}`
}

function projectRowDecorationMapThroughLineEdit(
  source: ReadonlyMap<number, VirtualizedTextRowDecoration>,
  startRow: number,
  endRow: number,
  rowDelta: number,
): Map<number, VirtualizedTextRowDecoration> {
  const projected = new Map<number, VirtualizedTextRowDecoration>()
  for (const [row, decoration] of source) {
    if (row <= startRow) {
      projected.set(row, decoration)
      continue
    }

    if (row > endRow) projected.set(Math.max(0, row + rowDelta), decoration)
  }

  return projected
}

function editLineDelta(edit: TextEdit, previousText: TextSnapshot): number {
  return countLineBreaks(edit.text) - countLineBreaks(previousText.readRange(edit.from, edit.to))
}

function countLineBreaks(text: string): number {
  let count = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') count += 1
  }
  return count
}

function mergeRowDecoration(
  base: VirtualizedTextRowDecoration | undefined,
  next: VirtualizedTextRowDecoration,
): VirtualizedTextRowDecoration {
  if (!base) return next

  return {
    affectsMetrics: Boolean(base.affectsMetrics) || Boolean(next.affectsMetrics),
    snapshotStyle: mergeSnapshotStyle(base, next),
    className: joinClassNames(base.className, next.className),
    gutterClassName: joinClassNames(base.gutterClassName, next.gutterClassName),
  }
}

function validSnapshotStyle(
  decoration: VirtualizedTextRowDecoration,
): VirtualizedTextRowDecoration['snapshotStyle'] {
  if (decoration.snapshotStyle === RowSnapshotStyle.colors)
    return decoration.affectsMetrics ? undefined : 'colors'
  if (decoration.snapshotStyle === RowSnapshotStyle.typography) return 'typography'
  return undefined
}

function mergeSnapshotStyle(
  base: VirtualizedTextRowDecoration,
  next: VirtualizedTextRowDecoration,
): VirtualizedTextRowDecoration['snapshotStyle'] {
  const left = validSnapshotStyle(base)
  const right = validSnapshotStyle(next)
  if (!left || !right) return undefined
  if (left === RowSnapshotStyle.colors && right === RowSnapshotStyle.colors) return 'colors'
  return 'typography'
}

function joinClassNames(left: string | undefined, right: string | undefined): string | undefined {
  if (!left) return right
  if (!right) return left
  return `${left} ${right}`
}
