import type { DocumentSession, SelectionAffinity } from '@singapore-editor/core'
import {
  lastAddedSelectionIndex,
  nowMs,
  type ResolvedSelection,
  type SelectionGoal as SelectionGoalValue,
} from '@singapore-editor/core/internals'
import { offsetToPoint } from '@singapore-editor/textbuffer'
import { eventStartMs } from '../timing'
import type { EditorCommandContext } from '../commands'
import { capitalize, selectionsWithLastAddedAtEnd } from '../editorUtils'
import { verticalMoveGoal } from '../navigationTargets'
import type { BrowserInput } from './browserInput'
import { ColumnSelection } from './columnSelection'
import type { InputEditing } from './inputEditing'
import type { InputSelectionControllerOptions } from './inputSelectionOptions'
import { resolvedSelections, survivingPrimarySelectionAffinity } from './inputSelectionReads'
import {
  OccurrenceSelectionRun,
  moveToNextOccurrence,
  occurrenceSelectTimingName,
  selectExactOccurrences,
} from '../editing/occurrences'

export class MultiCursorController {
  readonly columns: ColumnSelection
  readonly #occurrenceRun = new OccurrenceSelectionRun()

  constructor(
    private readonly options: InputSelectionControllerOptions,
    private readonly browser: BrowserInput,
    private readonly editing: InputEditing,
  ) {
    this.columns = new ColumnSelection(options.view)
  }

  private get session(): DocumentSession | null {
    return this.options.getSession()
  }

  applyInsertCursorCommand(direction: 'above' | 'below', context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false

    const resolved = resolvedSelections(this.session)
    const rowDelta = direction === 'above' ? -1 : 1
    const primary = lastAddedSelectionIndex(session.getSelections())
    const candidates = selectionsWithLastAddedAtEnd(resolved, primary)
      .map((selection) => this.#cursorSelectionByDisplayRows(selection, rowDelta))
      .filter(
        (selection) =>
          selection.anchor !== selection.sourceHead ||
          selection.affinity !== selection.sourceAffinity,
      )
    if (!candidates.length) return false
    const before = new Set(resolved.map(selectionKey))
    const inserted = candidates.filter(
      ({ anchor, affinity }) => !before.has(`${anchor}:${anchor}:${affinity}`),
    )
    const target = inserted.at(-1)
    if (!target) return true

    const selections = resolved
      .map((selection) => ({
        anchor: selection.anchorOffset,
        affinity: selection.affinity,
        head: selection.headOffset,
        goal: selection.goal,
      }))
      .concat(
        inserted.map((selection) => ({
          anchor: selection.anchor,
          affinity: selection.affinity,
          head: selection.anchor,
          goal: selection.goal,
        })),
      )
    const start = context.event ? eventStartMs(context.event) : nowMs()
    const change = session.setSelections(selections)
    this.browser.syncSessionSelectionHighlight()
    this.browser.markSessionSelectionForNextInput()
    this.options.view.revealCaret(target.anchor, target.affinity)
    this.editing.applyChange(change, `input.insertCursor${capitalize(direction)}`, start, {
      syncDomSelection: false,
    })
    // Counted off the session after the change rather than off the cursors the press asked for, the
    // way the occurrence keys are: a cursor a neighbour already reaches is merged away on the way
    // in, so the request overcounts — and a press whose every cursor was absorbed changed nothing
    // at all, which is a sentence the reader should not hear.
    const settled = resolvedSelections(this.session)
    const added = settled.filter((selection) => !before.has(selectionKey(selection)))
    const landed = added[0]
    if (!landed) return true

    // Where it landed, not only that it landed: one press puts a cursor on a row that may be off
    // screen, and a count on its own leaves the reader to go looking for it with the arrow keys.
    const point = offsetToPoint(session.getSnapshot(), landed.headOffset)
    this.options.announcer.status(
      added.length === 1
        ? `Cursor added at line ${point.row + 1}, column ${point.column + 1}`
        : `${added.length} cursors added, ${settled.length} in total`,
    )
    return true
  }

  applySelectExactOccurrencesCommand(
    command: 'editor.action.selectHighlights' | 'editor.action.changeAll',
    context: EditorCommandContext,
  ): boolean {
    const session = this.session
    if (!session) return false

    const plan = selectExactOccurrences(
      session.getTextSnapshot(),
      resolvedSelections(session),
      lastAddedSelectionIndex(session.getSelections()),
    )
    if (!plan) return false

    const { selections, primary } = plan
    const start = context.event ? eventStartMs(context.event) : nowMs()
    const change = session.setSelections(selections)
    this.browser.syncSessionSelectionHighlight()
    this.browser.markSessionSelectionForNextInput()
    this.editing.applyChange(change, occurrenceSelectTimingName(command), start, {
      revealAffinity: survivingPrimarySelectionAffinity(change, primary, primary.head),
      revealOffset: primary.head,
      syncDomSelection: false,
    })
    this.#announceOccurrenceSelection(selections.length)
    return true
  }

  applyMoveSelectionToNextOccurrenceCommand(context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false

    const plan = moveToNextOccurrence(
      session.getTextSnapshot(),
      resolvedSelections(this.session),
      lastAddedSelectionIndex(session.getSelections()),
    )
    if (!plan) return false

    const { selections, primary } = plan
    const start = context.event ? eventStartMs(context.event) : nowMs()
    const change = session.setSelections(selections)
    this.browser.syncSessionSelectionHighlight()
    this.browser.markSessionSelectionForNextInput()
    this.editing.applyChange(change, 'input.moveSelectionToNextFindMatch', start, {
      revealAffinity: survivingPrimarySelectionAffinity(change, primary, primary.head),
      revealOffset: primary.head,
      syncDomSelection: false,
    })
    return true
  }

  applyAddNextOccurrenceCommand(context: EditorCommandContext): boolean {
    const start = context.event ? eventStartMs(context.event) : nowMs()
    const session = this.session
    if (!session) return false

    const result = this.#occurrenceRun.addNext(session, resolvedSelections(this.session))
    if (!result) return false

    this.browser.syncSessionSelectionHighlight()
    this.browser.markSessionSelectionForNextInput()
    this.editing.applyChange(result.change, 'input.addNextOccurrence', start, {
      revealOffset: result.revealOffset,
      syncDomSelection: false,
    })
    // Counted off the session after the change rather than worked out from the press: the first one
    // on a bare caret selects the word and adds nothing, and a press with nothing left to add has
    // already returned, so the count is the only thing that describes all three.
    this.#announceOccurrenceSelection(resolvedSelections(this.session).length)
    return true
  }

  /**
   * What both occurrence keys leave behind, said the same way by each of them, because the number is
   * the part that decides what the next keystroke will do — and typing over four selections when you
   * meant three is not something the reader can see coming.
   *
   * This is also the channel's duplicate case in the flesh: a second press that finds no further
   * occurrence returns before here, but selecting the same word again answers with the same
   * sentence, and a reader who hears nothing reads that as the key having done nothing.
   */
  #announceOccurrenceSelection(count: number): void {
    this.options.announcer.status(
      count === 1 ? '1 occurrence selected' : `${count} occurrences selected`,
    )
  }

  #cursorSelectionByDisplayRows(
    selection: ResolvedSelection,
    rowDelta: -1 | 1,
  ): {
    readonly anchor: number
    readonly affinity: SelectionAffinity
    readonly goal: SelectionGoalValue
    readonly sourceAffinity: SelectionAffinity
    readonly sourceHead: number
  } {
    const goal = verticalMoveGoal(
      selection.goal,
      selection.headOffset,
      selection.affinity,
      this.options.view,
    )
    const target = this.options.view.verticalCaretTarget(
      selection.headOffset,
      selection.affinity,
      rowDelta,
      goal,
    )
    return {
      anchor: target.offset,
      affinity: target.affinity,
      goal,
      sourceAffinity: selection.affinity,
      sourceHead: selection.headOffset,
    }
  }
}

/** What tells one cursor from another when a set of them is compared across a change. */
function selectionKey(selection: ResolvedSelection): string {
  return `${selection.anchorOffset}:${selection.headOffset}:${selection.affinity}`
}
