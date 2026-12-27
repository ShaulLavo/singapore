import './folding.css'
import { createFoldMap, refreshFoldMap, type FoldMap } from '../../src/foldMap'
import { FoldSource, type FoldingOptions } from './foldSource'
import { FoldGutter } from './foldGutter'
import type { EditorPluginContext, EditorPlugin, EditorRowMap, EditorUpdate } from './types'

type HiddenRows = { readonly row: number; readonly display: number; readonly through: number }

function preceding(ranges: readonly HiddenRows[], target: number, field: 'row' | 'display') {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (ranges[mid]![field] <= target) low = mid + 1
    else high = mid
  }
  return ranges[low - 1]
}

class FoldedRows implements EditorRowMap {
  private map: FoldMap | null = null
  private hidden: HiddenRows[] = []
  private paintedFolds = false

  private readonly source: FoldSource
  private readonly gutter?: FoldGutter

  constructor(
    private readonly editor: EditorPluginContext,
    options: FoldingOptions,
  ) {
    this.source = new FoldSource(editor, options)
    if (options.gutter !== false) this.gutter = new FoldGutter(editor, (row) => this.toggle(row))
  }

  private toggle(row: number): void {
    this.editor.setSelection(this.editor.getTextSnapshot().lineRange(row).end)
    if (!this.unfold()) this.fold()
    this.editor.focus()
  }

  private install(map: FoldMap | null): void {
    this.map = map
    this.hidden = []
    for (const { startPoint, endPoint } of map?.ranges ?? []) {
      const previous = this.hidden.at(-1)
      // Column ranges can be disjoint while their row ranges touch, as
      // on a line containing both a closing brace and the next header.
      if (previous && startPoint.row <= previous.through) {
        this.hidden[this.hidden.length - 1] = {
          ...previous,
          through: Math.max(previous.through, endPoint.row),
        }
        continue
      }
      const skipped = previous ? previous.through - previous.display : 0
      this.hidden.push({
        row: startPoint.row,
        display: startPoint.row - skipped,
        through: endPoint.row,
      })
    }
  }

  private sync(): void {
    if (!this.map) return
    const { snapshot } = this.editor.getTextSnapshot()
    if (snapshot === this.map.snapshot) return
    if (snapshot.buffers.identity !== this.map.snapshot.buffers.identity) return this.install(null)
    this.install(refreshFoldMap(this.map, snapshot))
  }

  get count(): number {
    this.sync()
    return this.displayRow(this.editor.getTextSnapshot().lineCount - 1) + 1
  }

  displayRow(row: number): number {
    const fold = preceding(this.hidden, row, 'row')
    if (!fold) return row
    return fold.display + Math.max(0, row - fold.through)
  }

  bufferRow(index: number): number {
    const fold = preceding(this.hidden, index, 'display')
    if (!fold) return index
    if (index === fold.display) return fold.row
    return fold.through + index - fold.display
  }

  reveal(row: number): void {
    this.sync()
    const fold = preceding(this.hidden, row, 'row')
    if (fold && row > fold.row && row <= fold.through) this.remove(fold.row)
  }

  private remove(row: number): boolean {
    const map = this.map
    if (!map) return false
    const fold = preceding(this.hidden, row, 'row')
    if (fold?.row !== row) return false
    const ranges = map.ranges.filter(
      ({ startPoint }) => startPoint.row < row || startPoint.row > fold.through,
    )
    this.install({ snapshot: map.snapshot, ranges })
    return true
  }

  fold(all = false): boolean {
    const row = this.editor.getState().cursor.row
    const folds = this.source.ranges(all ? undefined : row)
    if (!folds.length) return false
    const { snapshot } = this.editor.getTextSnapshot()
    const added = createFoldMap(snapshot, folds)
    if (!added.ranges.length) return false
    const ranges = added.ranges.concat(this.map?.ranges ?? [])
    this.install(refreshFoldMap({ snapshot, ranges }, snapshot))
    const target = this.bufferRow(this.displayRow(row))
    this.editor.setSelection(this.editor.getTextSnapshot().lineRange(target).end)
    return true
  }

  unfold(all = false): boolean {
    if (!this.hidden.length) return false
    if (!all && !this.remove(this.editor.getState().cursor.row)) return false
    if (all) this.install(null)
    this.editor.requestLayout()
    return true
  }

  paint(update: EditorUpdate): void {
    this.source.update(update)
    const rows = this.editor.visibleRows
    if (this.hidden.length || this.paintedFolds) {
      for (const { row, element } of rows) {
        const fold = preceding(this.hidden, row, 'row')
        element.toggleAttribute('data-folded', fold?.row === row)
      }
      this.paintedFolds = this.hidden.length > 0
    }
    if (!this.gutter) return
    const headers = this.source.headers(rows[0]?.row ?? 0, rows.at(-1)?.row ?? -1)
    this.gutter.render(rows, headers, this.paintedFolds)
  }

  dispose(): void {
    this.source.dispose()
    this.gutter?.dispose()
    for (const { element } of this.editor.visibleRows) element.removeAttribute('data-folded')
  }
}

export function folding(options: FoldingOptions = {}): EditorPlugin {
  return {
    name: 'folding',
    activate(editor) {
      const rows = new FoldedRows(editor, options)
      return {
        rowMap: rows,
        commands: {
          fold: () => rows.fold(),
          unfold: () => rows.unfold(),
          toggleFold: () => rows.unfold() || rows.fold(),
          foldAll: () => rows.fold(true),
          unfoldAll: () => rows.unfold(true),
        },
        update: (update) => rows.paint(update),
        dispose: () => rows.dispose(),
      }
    },
  }
}
