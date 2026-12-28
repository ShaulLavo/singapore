import type { HistoryCommand } from './inputCommands'
import {
  EditorWorkScheduler,
  resolveSelection,
  type DocumentSession,
  type DocumentSessionChange,
  type DocumentSessionApplyEditsOptions,
  type DocumentSessionSelectionRange,
  type SelectionAffinity,
  type TextEdit,
  wordSeparatorsForLanguage,
} from '@singapore-editor/core'
import {
  SelectionGoal,
  lastAddedSelectionIndex,
  selectionOffsetsWithAffinity,
  nowMs,
  type ResolvedSelection,
  type SelectionGoal as SelectionGoalValue,
} from '@singapore-editor/core/internals'
import { offsetToPoint, type PieceTableSnapshot } from '@singapore-editor/textbuffer'
import type { EditorResolvedSelection, EditorSelectionRange } from '../../plugins'
import { COLUMN_SELECTION_COMMANDS } from './columnSelection'
import type { EditorDocumentSelectionEditCommandId } from '../editing/reindent'
import type { EditorEditActionCommandId } from '../editing/editActions'
import { capitalize, type SessionChangeOptions } from '../editorUtils'
import {
  createNavigationLineReader,
  navigationTargetForCommand,
  renderedRowCaretOffset,
  verticalMoveGoal,
} from '../navigationTargets'
import {
  OccurrenceSelectionRun,
  moveToNextOccurrence,
  occurrenceSelectTimingName,
  selectExactOccurrences,
} from '../editing/occurrences'
import { eventStartMs } from '../timing'
import type { EditorCommandContext, EditorCommandId } from '../commands'
import type { SnippetSessionStop } from '../editing/snippetSession'
import type { EditorInlineSuggestCommandId } from '../view/ghostText'
import type { InlineReplacementSpec } from '../../text/inlineMap'
import { BrowserInput, canTypeText } from './browserInput'
import { PointerSelection } from './pointerSelection'
import { InputEditing } from './inputEditing'
import { InputClipboard } from './inputClipboard'
import {
  TouchSelectionActions,
  TouchInputCommand,
  type TouchInputCommandState,
} from './touchSelectionActions'
import {
  primaryResolvedSelection,
  resolvedSelections,
  primarySelectionHeadOffset,
  resolveViewSelections,
} from './inputSelectionReads'

import type { InputSelectionControllerOptions } from './inputSelectionOptions'

export class InputSelectionController {
  readonly #occurrenceRun = new OccurrenceSelectionRun()

  readonly #scheduler: EditorWorkScheduler
  readonly #ownsScheduler: boolean
  readonly #browser: BrowserInput
  readonly #editing: InputEditing
  readonly #pointer: PointerSelection
  readonly #clipboard: InputClipboard
  readonly #touchActions: TouchSelectionActions | null

  constructor(private readonly options: InputSelectionControllerOptions) {
    this.#scheduler = options.workScheduler ?? new EditorWorkScheduler()
    this.#ownsScheduler = !options.workScheduler
    this.#editing = new InputEditing(options, {
      selectionChangeBeforeEdit: () => this.#browser.selectionChangeBeforeEdit(),
      markSessionSelectionForNextInput: () => this.#browser.markSessionSelectionForNextInput(),
    })
    this.#browser = new BrowserInput(
      options,
      this.#scheduler,
      this.#editing,
      (session, snapshot, selections) =>
        this.#pointer.selectionChanged(session, snapshot, selections),
    )
    this.#clipboard = new InputClipboard(options, this.#browser, this.#editing)
    const touchOptions = options.touchSelection
    this.#touchActions =
      touchOptions === false
        ? null
        : new TouchSelectionActions(
            {
              element: options.el,
              selectionAnchor: () => this.#pointer.touchSelectionAnchor(),
              selectionOffsets: () => primaryResolvedSelection(this.session),
              selectedText: () => this.#clipboard.selectedText(),
              inputCommandState: () => this.#touchInputCommandState(),
              runInputCommand: (command) => this.#runTouchInputCommand(command),
            },
            typeof touchOptions === 'object' ? touchOptions : undefined,
          )
    this.#pointer = new PointerSelection(
      options,
      this.#scheduler,
      this.#browser,
      this.#editing,
      (phase, point) => this.#touchActions?.gesture(phase, point),
    )
  }

  install(): void {
    this.#pointer.install()
    this.#browser.install()
    this.#clipboard.install()
  }

  dispose(): void {
    this.#pointer.dispose()
    this.#touchActions?.dispose()
    this.#browser.dispose()
    this.#clipboard.dispose()
    if (this.#ownsScheduler) this.#scheduler.dispose()
  }

  private get session(): DocumentSession | null {
    return this.options.getSession()
  }

  runWhenCompositionEnds(run: () => void, discard?: () => void): void {
    this.#browser.runWhenCompositionEnds(run, discard)
  }

  releaseDocument(): void {
    this.#pointer.releaseDocument()
    this.#browser.releaseDocument()
    this.#editing.resetDocument()
  }

  resetMouseSelection(): void {
    this.#pointer.resetMouseSelection()
  }

  syncNativeInputHandlers(editable: boolean): void {
    this.#browser.syncNativeInputHandlers(editable)
  }

  setHasPressParticipants(hasParticipants: boolean): void {
    this.#pointer.setHasPressParticipants(hasParticipants)
  }

  applyNewlineCommand(context: EditorCommandContext): boolean {
    return this.#browser.applyNewlineCommand(context)
  }

  applyClipboardCommand(command: 'copy' | 'cut' | 'paste', context: EditorCommandContext): boolean {
    return this.#clipboard.applyClipboardCommand(command, context)
  }

  applyHistoryCommand(command: HistoryCommand, context: EditorCommandContext): boolean {
    return this.#editing.applyHistoryCommand(command, context)
  }

  startSnippetSession(stops: readonly SnippetSessionStop[]): void {
    this.#editing.startSnippetSession(stops)
  }

  setInlineSuggestion(edit: TextEdit | null): boolean {
    return this.#editing.setInlineSuggestion(edit)
  }

  inlineSuggestionSpecs(): readonly InlineReplacementSpec[] {
    return this.#editing.inlineSuggestionSpecs()
  }

  syncInlineSuggestion(snapshot: PieceTableSnapshot): boolean {
    return this.#editing.syncInlineSuggestion(snapshot)
  }

  applyInlineSuggestCommand(
    command: EditorInlineSuggestCommandId,
    context: EditorCommandContext,
  ): boolean {
    return this.#editing.applyInlineSuggestCommand(command, context)
  }

  applyDeleteCommand(direction: 'backward' | 'forward', context: EditorCommandContext): boolean {
    return this.#editing.applyDeleteCommand(direction, context)
  }

  applyIndentCommand(direction: 'indent' | 'outdent', context: EditorCommandContext): boolean {
    return this.#editing.applyIndentCommand(direction, context)
  }

  applyEditActionCommand(
    command: EditorEditActionCommandId | EditorDocumentSelectionEditCommandId,
    context: EditorCommandContext,
  ): boolean {
    return this.#editing.applyEditActionCommand(command, context)
  }

  syncDomSelection(options: { readonly notify?: boolean } = {}): void {
    this.#browser.syncDomSelection(options)
  }

  /** Refresh the caret and input window without writing the page's native selection. */
  syncSessionSelectionHighlight(): void {
    this.#browser.syncSessionSelectionHighlight()
  }

  acceptReconcile(): void {
    this.#browser.acceptReconcile()
  }

  clearSelectionHighlight(): void {
    this.options.view.clearSelection()
  }

  resolveViewSelections(): readonly EditorResolvedSelection[] {
    return resolveViewSelections(this.session)
  }

  applySelectAllCommand(context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false

    const start = context.event ? eventStartMs(context.event) : nowMs()
    const change = session.setSelection(0, session.getSnapshot().length, { affinity: 'after' })
    this.#browser.syncCustomSelectionHighlight(0, session.getSnapshot().length, 'after')
    this.#browser.markSessionSelectionForNextInput()
    this.#editing.applyChange(change, 'input.selectAll', start, { syncDomSelection: false })
    return true
  }

  applyClearSecondarySelections(context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false

    const resolved = resolvedSelections(this.session)
    if (resolved.length <= 1) return false

    // Dropping the extras leaves the user at the cursor they last reached for — the one the editor
    // scrolled to when it was added. Keeping whichever cursor sorts first instead would throw the
    // caret to the top of the run they just built.
    const kept = resolved[lastAddedSelectionIndex(session.getSelections())] ?? resolved[0]
    if (!kept) return false

    const start = context.event ? eventStartMs(context.event) : nowMs()
    const change = session.setSelections([
      {
        ...selectionOffsetsWithAffinity(kept, kept.anchorOffset, kept.headOffset),
        goal: kept.goal,
      },
    ])
    this.#browser.syncSessionSelectionHighlight()
    this.#browser.markSessionSelectionForNextInput()
    this.#editing.applyChange(change, 'input.clearSecondarySelections', start, {
      revealOffset: kept.headOffset,
      syncDomSelection: false,
    })
    return true
  }

  applyInsertCursorCommand(direction: 'above' | 'below', context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false

    const resolved = resolvedSelections(this.session)
    const rowDelta = direction === 'above' ? -1 : 1
    const inserted = resolved
      .map((selection) => this.#cursorSelectionByDisplayRows(selection, rowDelta))
      .filter(
        (selection) =>
          selection.anchor !== selection.sourceHead ||
          selection.affinity !== selection.sourceAffinity,
      )
    const firstInserted = inserted[0]
    if (!firstInserted) return false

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
    this.#browser.syncSessionSelectionHighlight()
    this.#browser.markSessionSelectionForNextInput()
    this.options.view.revealCaret(firstInserted.anchor, firstInserted.affinity)
    this.#editing.applyChange(change, `input.insertCursor${capitalize(direction)}`, start, {
      syncDomSelection: false,
    })
    // Counted off the session after the change rather than off the cursors the press asked for, the
    // way the occurrence keys are: a cursor a neighbour already reaches is merged away on the way
    // in, so the request overcounts — and a press whose every cursor was absorbed changed nothing
    // at all, which is a sentence the reader should not hear.
    const before = new Set(resolved.map(selectionKey))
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

    const plan = selectExactOccurrences(session.getTextSnapshot(), resolvedSelections(this.session))
    if (!plan) return false

    const { selections, primary } = plan
    const start = context.event ? eventStartMs(context.event) : nowMs()
    const change = session.setSelections(selections)
    this.#browser.syncSessionSelectionHighlight()
    this.#browser.markSessionSelectionForNextInput()
    this.#editing.applyChange(change, occurrenceSelectTimingName(command), start, {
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
    this.#browser.syncSessionSelectionHighlight()
    this.#browser.markSessionSelectionForNextInput()
    this.#editing.applyChange(change, 'input.moveSelectionToNextFindMatch', start, {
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

    this.#browser.syncSessionSelectionHighlight()
    this.#browser.markSessionSelectionForNextInput()
    this.#editing.applyChange(result.change, 'input.addNextOccurrence', start, {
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

  applyNavigationCommand(command: EditorCommandId, context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false
    if (COLUMN_SELECTION_COMMANDS.has(command)) {
      return this.#pointer.applyColumnSelectionCommand(command, context)
    }

    const snapshot = session.getSnapshot()
    const resolvedSelections = session
      .getSelections()
      .selections.map((selection) => resolveSelection(snapshot, selection))
    if (resolvedSelections.length === 0) return false

    const readLine = createNavigationLineReader(snapshot, session.getTextSnapshot())
    const wordSeparators = wordSeparatorsForLanguage(this.options.getLanguageId())
    const navigation = resolvedSelections.map((resolved) => ({
      resolved,
      target: navigationTargetForCommand({
        command,
        resolved,
        readLine,
        documentLength: snapshot.length,
        rtlMoveVisually: this.options.rtlMoveVisually,
        wordSeparators,
        view: this.options.view,
        nonCaretOffset: this.options.nonCaretOffset,
        atomicRanges: this.options.view.atomicRanges(),
      }),
    }))
    const primary = navigation[0]
    if (!primary?.target) return false

    const start = context.event ? eventStartMs(context.event) : nowMs()
    const selections: DocumentSessionSelectionRange[] = []
    for (const { resolved, target } of navigation) {
      if (!target) return false
      selections.push({
        anchor: target.extend ? resolved.anchorOffset : target.offset,
        affinity: target.affinity,
        head: target.offset,
        goal: target.goal ?? SelectionGoal.none(),
      })
    }
    const change = session.setSelections(selections)
    this.#browser.markSessionSelectionForNextInput()
    this.options.view.revealCaret(primary.target.offset, primary.target.affinity)
    this.#editing.applyChange(change, primary.target.timingName, start)
    return true
  }

  applyFindSelection(
    anchorOffset: number,
    headOffset: number,
    timingName: string,
    options: {
      readonly affinity?: SelectionAffinity
      readonly revealBlock?: SessionChangeOptions['revealBlock']
      readonly revealOffset?: number
    } = {},
  ): void {
    const session = this.session
    if (!session) return

    const start = nowMs()
    // The empty input can only represent the caret at zero. Document offsets
    // from the host have no target until text is supplied.
    if (this.options.isPristine() && (anchorOffset !== 0 || headOffset !== 0)) return
    // A caret carries no range of its own, so it is the landing that can be pulled onto the header
    // of a collapsed region instead of into the rows it hides. A range is left exactly where it was
    // asked for: the feature that built it addresses its own text through it, and find in particular
    // recognizes the match it is sitting on by the selection it left behind.
    const caret =
      anchorOffset === headOffset ? renderedRowCaretOffset(this.options.view, headOffset) : null
    const affinity = options.affinity ?? 'after'
    const change = session.setSelection(caret ?? anchorOffset, caret ?? headOffset, {
      affinity,
    })
    this.#browser.syncSessionSelectionHighlight()
    this.#browser.markSessionSelectionForNextInput()
    this.#editing.applyChange(change, timingName, start, {
      revealBlock: options.revealBlock,
      revealOffset: options.revealOffset,
      syncDomSelection: false,
    })
  }

  applyFindSelections(
    selections: readonly EditorSelectionRange[],
    timingName: string,
    revealOffset?: number,
    lastAddedIndex?: number,
  ): void {
    const session = this.session
    if (!session) return
    if (selections.length === 0) return
    if (
      this.options.isPristine() &&
      selections.some(({ anchor, head }) => anchor !== 0 || head !== 0)
    )
      return

    const start = nowMs()
    const orderedSelections = selectionsWithLastAddedAtEnd(selections, lastAddedIndex)
    const change = session.setSelections(orderedSelections)
    this.#browser.syncSessionSelectionHighlight()
    this.#browser.markSessionSelectionForNextInput()
    this.#editing.applyChange(change, timingName, start, {
      revealAffinity: survivingPrimarySelectionAffinity(change, selections[0], revealOffset),
      revealOffset,
      syncDomSelection: false,
    })
  }

  applyFindEdits(
    edits: readonly TextEdit[],
    timingName: string,
    selection?: EditorSelectionRange | readonly EditorSelectionRange[],
    options: DocumentSessionApplyEditsOptions = {},
  ): boolean {
    // Report success only for edits that landed. Read-only, provisional and detached views
    // refuse edits.
    return this.options.runInOperation(() => {
      const session = this.session
      if (!session) return false
      if (!this.options.canEditDocument()) return false
      if (edits.length === 0) return false

      const start = nowMs()
      let editOptions = options
      if (selection !== undefined) {
        editOptions = isSelectionList(selection)
          ? { ...options, selections: selection }
          : { ...options, selection }
      }
      const change = session.applyEdits(edits, editOptions)
      this.#browser.syncSessionSelectionHighlight()
      this.#browser.markSessionSelectionForNextInput()
      this.#editing.applyChange(change, timingName, start, {
        revealOffset: primarySelectionHeadOffset(change),
        syncDomSelection: false,
      })
      return true
    })
  }

  textOffsetFromPoint(clientX: number, clientY: number): number | null {
    return this.options.view.textOffsetFromPoint(clientX, clientY)
  }

  rangeClientRect(start: number, end: number): DOMRect | null {
    const range = this.options.view.createRange(start, Math.max(start, end), {
      scrollIntoView: false,
    })
    if (!range) return null

    const firstRect = range.getClientRects()[0]
    if (firstRect) return firstRect

    const rect = range.getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0) return rect
    return null
  }

  #touchInputCommandState(): TouchInputCommandState {
    return {
      editable: canTypeText(this.options),
      canUndo: this.session?.canUndo() ?? false,
      canRedo: this.session?.canRedo() ?? false,
    }
  }

  #runTouchInputCommand(command: TouchInputCommand): void | Promise<void> {
    if (
      command === TouchInputCommand.copy ||
      command === TouchInputCommand.cut ||
      command === TouchInputCommand.paste
    )
      return this.#clipboard.applyClipboardAction(command)
    this.options.runInOperation(() => {
      if (command === TouchInputCommand.selectAll) this.applySelectAllCommand({})
      else this.#editing.applyHistoryCommand(command, {})
    })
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

function selectionsWithLastAddedAtEnd(
  selections: readonly EditorSelectionRange[],
  lastAddedIndex: number | undefined,
): readonly EditorSelectionRange[] {
  // Session selection ids encode creation order. Replaying the saved last-added range last restores
  // that identity; callers still use the untouched array's first item for primary reveal semantics.
  if (lastAddedIndex === undefined || lastAddedIndex === selections.length - 1) return selections
  if (lastAddedIndex < 0 || lastAddedIndex >= selections.length) return selections

  const lastAdded = selections[lastAddedIndex]
  if (!lastAdded) return selections
  return selections.filter((_selection, index) => index !== lastAddedIndex).concat(lastAdded)
}

/** What tells one cursor from another when a set of them is compared across a change. */
function selectionKey(selection: ResolvedSelection): string {
  return `${selection.anchorOffset}:${selection.headOffset}:${selection.affinity}`
}

function survivingPrimarySelectionAffinity(
  change: DocumentSessionChange,
  primary: DocumentSessionSelectionRange | undefined,
  revealOffset: number | undefined,
): SelectionAffinity | undefined {
  if (!primary) return undefined

  const head = primary.head ?? primary.anchor
  if (head !== revealOffset) return undefined

  const affinity = primary.affinity ?? 'after'
  for (const selection of change.selections.selections) {
    const resolved = resolveSelection(change.snapshot, selection)
    if (resolved.anchorOffset !== primary.anchor) continue
    if (resolved.headOffset !== head) continue
    if (resolved.affinity === affinity) return affinity
  }
  return undefined
}

function isSelectionList(
  selection: EditorSelectionRange | readonly EditorSelectionRange[] | undefined,
): selection is readonly EditorSelectionRange[] {
  return Array.isArray(selection)
}
