import {
  offsetToPoint,
  pointToOffset,
  type PieceTableAnchor,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import {
  bufferColumnToVisualColumn,
  visualColumnLength,
  visualColumnToBufferColumn,
} from '../../text/displayTransforms'
import type {
  DocumentSession,
  DocumentSessionChange,
  DocumentSessionSelectionRange,
} from '../../document/model/documentSession'
import { lastAddedSelectionIndex, resolveSelection, type SelectionSet } from '../../text/selections'
import { clamp } from '../../style-utils'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import type { EditorCommandId } from '../commands'
import { createNavigationLineReader } from '../navigationTargets'

/**
 * A box selection, held as the two corners it spans rather than as the cursors it produces: the
 * cursors are derived again on every change, which is what lets the rectangle be pushed past the
 * end of a short line and pick that line up again on the way back.
 */
type ColumnSelectionRectangle = {
  // The text the columns were measured against. Any edit leaves them describing characters that
  // have since moved, so identity here is what expires the rectangle.
  readonly snapshot: PieceTableSnapshot
  readonly fromRow: number
  readonly fromColumn: number
  readonly toRow: number
  readonly toColumn: number
}

/** A rectangle the next gesture may still continue, with what the last one already worked out. */
type ColumnSelectionRun = {
  readonly rectangle: ColumnSelectionRectangle
  // The cursors the rectangle put down. Selection sets are replaced wholesale, so anything that
  // moves the caret in between hands back a different one and the abandoned box cannot resume.
  readonly selections: SelectionSet<PieceTableAnchor>
  // How far right the rectangle can go: the widest of the rows it covers, measured on the same
  // walk that placed the cursors, so holding the chord never re-reads those rows.
  readonly widestColumn: number
}

type ColumnSelectionChange = {
  readonly change: DocumentSessionChange
  readonly revealOffset: number
}

export const COLUMN_SELECTION_COMMANDS: ReadonlySet<EditorCommandId> = new Set([
  'cursorColumnSelectLeft',
  'cursorColumnSelectRight',
  'cursorColumnSelectUp',
  'cursorColumnSelectDown',
  'cursorColumnSelectPageUp',
  'cursorColumnSelectPageDown',
])

export class ColumnSelection {
  #run: ColumnSelectionRun | null = null

  constructor(
    private readonly tabSize: number,
    private readonly view: Pick<VirtualizedTextView, 'pageRowDelta'>,
  ) {}

  reset(): void {
    this.#run = null
  }

  moveTo(session: DocumentSession, offset: number): ColumnSelectionChange | null {
    const rectangle = this.#columnSelectionRectangle(session)
    if (!rectangle) return null

    const to = this.#columnSelectionCorner(session, offset)
    return this.#setColumnSelection(session, {
      ...rectangle,
      toRow: to.row,
      toColumn: to.column,
    })
  }

  moveByCommand(session: DocumentSession, command: EditorCommandId): ColumnSelectionChange | null {
    const rectangle = this.#columnSelectionRectangle(session)
    if (!rectangle) return null
    return this.#setColumnSelection(
      session,
      this.#movedColumnSelection(session, command, rectangle),
    )
  }

  /** Only the moving corner ever changes; the anchored one is what the rectangle is measured from. */
  #movedColumnSelection(
    session: DocumentSession,
    command: EditorCommandId,
    rectangle: ColumnSelectionRectangle,
  ): ColumnSelectionRectangle {
    if (command === 'cursorColumnSelectLeft') {
      return { ...rectangle, toColumn: Math.max(0, rectangle.toColumn - 1) }
    }

    if (command === 'cursorColumnSelectRight') {
      // The widest line in the band, so the rectangle can be pushed past the end of the short ones
      // but never off into a column no line in it reaches.
      const limit = this.#columnSelectionWidestColumn(session, rectangle)
      return { ...rectangle, toColumn: Math.min(rectangle.toColumn + 1, limit) }
    }

    const rows = columnSelectionRowDelta(command, this.view.pageRowDelta())
    const snapshot = session.getSnapshot()
    const lastRow = offsetToPoint(snapshot, snapshot.length).row
    return { ...rectangle, toRow: clamp(rectangle.toRow + rows, 0, lastRow) }
  }

  #setColumnSelection(
    session: DocumentSession,
    rectangle: ColumnSelectionRectangle,
  ): ColumnSelectionChange | null {
    const { ranges, widestColumn } = this.#columnSelectionRanges(session, rectangle)
    // The anchored row is measured from a real position on itself, so it is always inside the band
    // and always contributes: no gesture can empty this, and the guard is here for the index type.
    const moving = ranges.at(-1)
    if (!moving) return null

    const change = session.setSelections(ranges)
    this.#run = { rectangle, selections: session.getSelections(), widestColumn }
    return { change, revealOffset: moving.head ?? moving.anchor }
  }

  /**
   * One cursor per row the rectangle covers, walked from its anchored corner to its moving one,
   * with the widest of those rows picked up on the way: both readings need every line's text, and
   * the rows can number in the thousands while the chord is held down.
   */
  #columnSelectionRanges(
    session: DocumentSession,
    rectangle: ColumnSelectionRectangle,
  ): {
    readonly ranges: readonly DocumentSessionSelectionRange[]
    readonly widestColumn: number
  } {
    const snapshot = session.getSnapshot()
    const readLine = createNavigationLineReader(snapshot, session.getTextSnapshot())
    const tabSize = this.tabSize
    const step = rectangle.toRow < rectangle.fromRow ? -1 : 1
    const rows = Math.abs(rectangle.toRow - rectangle.fromRow) + 1
    const ranges: DocumentSessionSelectionRange[] = []
    let widestColumn = 0

    for (let index = 0; index < rows; index += 1) {
      const row = rectangle.fromRow + step * index
      const line = readLine(pointToOffset(snapshot, { row, column: 0 }))
      widestColumn = Math.max(widestColumn, visualColumnLength(line.text, tabSize))

      const fromColumn = visualColumnToBufferColumn(
        line.text,
        rectangle.fromColumn,
        'nearest',
        tabSize,
      )
      const toColumn = visualColumnToBufferColumn(line.text, rectangle.toColumn, 'nearest', tabSize)
      const covers = columnBandCoversLine(
        rectangle,
        bufferColumnToVisualColumn(line.text, fromColumn, tabSize),
        bufferColumnToVisualColumn(line.text, toColumn, tabSize),
      )
      // A line that stops short of the band contributes no cursor at all. Clamping it to its own
      // end instead would put a caret outside the rectangle, editing text it never covered.
      if (!covers) continue

      ranges.push({
        anchor: line.start + fromColumn,
        affinity: 'after',
        head: line.start + toColumn,
      })
    }

    return { ranges, widestColumn }
  }

  #columnSelectionWidestColumn(
    session: DocumentSession,
    rectangle: ColumnSelectionRectangle,
  ): number {
    // A rectangle that is still the stored one covers the rows the stored width was measured over.
    const run = this.#run
    if (run?.rectangle === rectangle) return run.widestColumn

    return this.#columnSelectionRanges(session, rectangle).widestColumn
  }

  /** The rectangle the next column gesture continues, or one synthesised from the caret. */
  #columnSelectionRectangle(session: DocumentSession): ColumnSelectionRectangle | null {
    const snapshot = session.getSnapshot()
    const run = this.#run
    if (run?.rectangle.snapshot === snapshot && run.selections === session.getSelections()) {
      return run.rectangle
    }

    this.#run = null
    const selections = session.getSelections()
    const primary =
      selections.selections[lastAddedSelectionIndex(selections)] ?? selections.selections[0]
    if (!primary) return null

    const resolved = resolveSelection(snapshot, primary)
    const from = this.#columnSelectionCorner(session, resolved.anchorOffset)
    const to = this.#columnSelectionCorner(session, resolved.headOffset)
    return {
      snapshot,
      fromRow: from.row,
      fromColumn: from.column,
      toRow: to.row,
      toColumn: to.column,
    }
  }

  #columnSelectionCorner(
    session: DocumentSession,
    offset: number,
  ): { readonly row: number; readonly column: number } {
    const snapshot = session.getSnapshot()
    const point = offsetToPoint(snapshot, offset)
    const line = createNavigationLineReader(snapshot, session.getTextSnapshot())(offset)
    return {
      row: point.row,
      column: bufferColumnToVisualColumn(line.text, point.column, this.tabSize),
    }
  }
}

/**
 * Whether any of a line falls inside the rectangle's band of columns, given where the band's two
 * edges land once that line's tabs have been accounted for.
 */
function columnBandCoversLine(
  rectangle: ColumnSelectionRectangle,
  fromColumn: number,
  toColumn: number,
): boolean {
  if (rectangle.fromColumn < rectangle.toColumn) {
    return fromColumn <= rectangle.toColumn && toColumn >= rectangle.fromColumn
  }
  if (rectangle.fromColumn > rectangle.toColumn) {
    return toColumn <= rectangle.fromColumn && fromColumn >= rectangle.toColumn
  }

  // A band with no width is a click, not a drag, and every line it passes through takes a caret.
  return true
}

function columnSelectionRowDelta(command: EditorCommandId, pageRows: number): number {
  if (command === 'cursorColumnSelectUp') return -1
  if (command === 'cursorColumnSelectDown') return 1
  if (command === 'cursorColumnSelectPageUp') return -pageRows
  return pageRows
}
