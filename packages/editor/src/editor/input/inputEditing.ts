import { HistoryCommand } from './inputCommands'
import {
  editorLanguageConfiguration,
  resolveSelection,
  type DocumentSession,
  type DocumentSessionChange,
  type DocumentSessionSelectionRange,
  type EditorAutoClosingPair,
  type SelectionAffinity,
  type TextEdit,
  wordSeparatorsForLanguage,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'
import {
  characterDeleteStart,
  forwardDeleteRange,
  lastAddedSelectionIndex,
  selectionOffsetsWithAffinity,
  selectionRangeWithAffinity,
  nowMs,
  type ResolvedSelection,
} from '@singapore-editor/core/internals'
import {
  offsetToPoint,
  type PieceTableSnapshot,
  pointToOffset,
  readPieceTableTextRange,
} from '@singapore-editor/textbuffer'
import { splitsSurrogatePair } from '@singapore-editor/textbuffer/internals'
import { clamp } from '../../style-utils'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import type { EditorSelectionRange } from '../../plugins'
import {
  documentSelectionEditForCommand,
  isEditorDocumentSelectionEditCommand,
  type EditorDocumentSelectionEditCommandId,
} from '../editing/reindent'
import { widenOverAtomicRanges } from '../../text/atomicRanges'
import {
  atomicDeleteAction,
  editActionForCommand,
  listItemLineBreak,
  trimTrailingWhitespaceAction,
  type EditorDocumentLine,
  type EditorEditActionCommandId,
  type EditorEditActionOptions,
  type EditorEditActionResult,
} from '../editing/editActions'
import {
  indentTimingName,
  selectionsWithLastAddedAtEnd,
  type SessionChangeOptions,
} from '../editorUtils'
import type { DeducedInputEdit } from '../input'
import { eventStartMs, mergeChangeTimings } from '../timing'
import type { EditorCommandContext } from '../commands'
import {
  autoClosingPairForClose,
  autoClosingPairForOpen,
  autoClosingPairsForLanguage,
  shouldAutoClose,
  shouldDeletePair,
  shouldSurroundSelection,
  shouldTypeOverCloser,
  type AutoCloseContext,
} from '../editing/autoClose'
import { AutoCloseStore, characterAt, characterBefore } from '../editing/autoCloseStore'
import {
  LinkedEditingSession,
  linkedEditingChange,
  linkedEditingRangesAround,
  referenceRangeFor,
  type LinkedEditingRange,
} from '../editing/linkedEditing'
import {
  SnippetSession,
  type SnippetMirrorRange,
  type SnippetSessionStop,
  type SnippetStopRange,
} from '../editing/snippetSession'
import { GhostTextSession, type EditorInlineSuggestCommandId } from '../view/ghostText'
import type { InlineReplacementSpec } from '../../text/inlineMap'
import { lineBreakIndent } from '../editing/indentation'
import type { InputSelectionControllerOptions } from './inputSelectionOptions'
import {
  readLineAt,
  singleSelection,
  primaryResolvedSelection,
  primarySelectionHeadOffset,
  mappedEditSelections,
} from './inputSelectionReads'

type InputEditingOptions = Pick<
  InputSelectionControllerOptions,
  | 'getSession'
  | 'applySessionChange'
  | 'canEditDocument'
  | 'getLanguageId'
  | 'getSyntaxInjections'
  | 'tabSize'
  | 'tabMovesFocus'
  | 'autoClosingPairs'
  | 'surroundingPairs'
> & {
  readonly view: Pick<
    VirtualizedTextView,
    'atomicRanges' | 'skipHiddenInlineMarkers' | 'hasHiddenInlineMarkers'
  >
}

/** Any column past a row's end; `pointToOffset` clamps it back to that row's last character. */
const LINE_END_COLUMN = Number.MAX_SAFE_INTEGER

export class InputEditing {
  readonly #autoClose = new AutoCloseStore()
  private readonly snippet = new SnippetSession()
  readonly #ghostText = new GhostTextSession()
  readonly #linkedEditing = new LinkedEditingSession()

  constructor(
    private readonly options: InputEditingOptions,
    private readonly selection: {
      markSessionSelectionForNextInput(): void
      selectionChangeBeforeEdit(): DocumentSessionChange | null
    },
  ) {}

  resetDocument(): void {
    this.snippet.clear()
    this.#autoClose.clear()
    this.#ghostText.clear()
    this.#linkedEditing.clear()
  }

  private get session(): DocumentSession | null {
    return this.options.getSession()
  }

  applyHistoryCommand(command: HistoryCommand, context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false
    if (!this.options.canEditDocument()) return false

    const start = context.event ? eventStartMs(context.event) : nowMs()
    const change = command === HistoryCommand.undo ? session.undo() : session.redo()
    if (
      change.kind !== DocumentSessionChangeKind.none &&
      change.kind !== DocumentSessionChangeKind.synchronize
    ) {
      this.selection.markSessionSelectionForNextInput()
    }
    this.applyChange(change, command === HistoryCommand.undo ? 'input.undo' : 'input.redo', start)
    return true
  }

  /**
   * Typing path for a single plain character, with auto-closing pairs applied.
   *
   * Wrapping takes every selection at once; auto-closing takes a single collapsed caret, and several
   * carets fall through to plain insertion.
   */
  applyTypedText(session: DocumentSession, text: string): DocumentSessionChange {
    // The keydown fallback turns Enter into '\n', so it arrives here rather than as a
    // beforeinput line break; both routes must indent identically.
    if (text === '\n') return this.applyLineBreak(session, text)

    const mirrored = this.#mirrorTypedText(session, text)
    if (mirrored) return mirrored

    const decided = this.#autoCloseChange(session, text)
    if (decided) return decided

    const snapshot = session.getSnapshot()
    const change = session.applyText(text)
    // Plain typing keeps tracked pairs alive; their anchors have already shifted with the edit.
    this.#autoClose.advance(snapshot, change.snapshot)
    return change
  }

  /**
   * The one door an edit knocks on before it is written straight through the session.
   *
   * Everything a mirror is depends on the edit that moves it being the batch that rebuilds it: a
   * stop's copies are anchored on the very text a replacement takes away, and a tag pair that hears
   * only half of a rename no longer scans as a pair, so it can never re-link either. An edit written
   * without the batch does not fail — it leaves both untracked for the rest of the session, and
   * every keystroke after it goes unmirrored. So typing, deleting, cutting, pasting, dropping and a
   * suggestion being accepted all come through here rather than each remembering the rule.
   *
   * Null for an edit that is not one of those: several cursors, an edit reaching outside the stop or
   * the name, a language in which nothing is mirrored — all of which then edit as usual.
   */
  mirroredEdit(
    session: DocumentSession,
    from: number,
    to: number,
    text: string,
  ): DocumentSessionChange | null {
    // One cursor, because a mirror is written somewhere the reader is not looking: with several of
    // them there is no one range whose text the copies are supposed to be reading.
    const source = singleSelection(session, session.getSnapshot())
    if (!source) return null

    return (
      this.#mirrorSnippetEdit(session, source, from, to, text) ??
      this.#mirrorNameEdit(session, source, from, to, text)
    )
  }

  /** Typed text carried into the ranges holding what the range it lands in holds. */
  #mirrorTypedText(session: DocumentSession, text: string): DocumentSessionChange | null {
    if (text.length === 0) return null

    const target = singleSelection(session, session.getSnapshot())
    if (!target) return null

    return this.mirroredEdit(session, target.startOffset, target.endOffset, text)
  }

  /** The same, for a key or a gesture that removes exactly what is selected. */
  mirrorSelectionDelete(session: DocumentSession): DocumentSessionChange | null {
    const target = singleSelection(session, session.getSnapshot())
    if (!target || target.collapsed) return null

    return this.mirroredEdit(session, target.startOffset, target.endOffset, '')
  }

  /**
   * The same again for Backspace, which is the one delete that has to look behind itself: a
   * collapsed caret names no text, and what it takes is the character in front of it.
   */
  #mirrorBackspaceDelete(session: DocumentSession): DocumentSessionChange | null {
    const snapshot = session.getSnapshot()
    const target = singleSelection(session, snapshot)
    if (!target) return null
    if (!target.collapsed) return this.mirrorSelectionDelete(session)

    if (target.startOffset === 0) return null
    const start = characterDeleteStart(snapshot, target.startOffset)

    return this.mirroredEdit(session, start, target.startOffset, '')
  }

  /**
   * One batch that writes `text` over `[start, end)` and rewrites every copy of the active stop from
   * the text the stop is left holding, or null for an edit that is not the stop being filled in.
   *
   * A stop written twice is one value shown twice, so the copies have to read the same while the
   * word is being typed rather than once the caret leaves: text that is plainly wrong for as long
   * as it takes to type a name is the thing a reader notices. Batched for the reason a rename is:
   * the copies are not something the reader typed, so the keystroke that caused them has to be the
   * one that takes them back.
   */
  #mirrorSnippetEdit(
    session: DocumentSession,
    source: ResolvedSelection,
    start: number,
    end: number,
    text: string,
  ): DocumentSessionChange | null {
    const snapshot = session.getSnapshot()
    const stop = this.snippet.activeStop(snapshot)
    if (!stop || stop.mirrors.length === 0) return null

    // Only an edit the stop wholly contains is the stop's own text changing. One that reaches past
    // either end is the reader editing the document around the snippet, and copying that would put
    // text they never typed into the stop's copies.
    if (start < stop.range.start || end > stop.range.end) return null

    const read = (from: number, to: number) => readPieceTableTextRange(snapshot, from, to)
    const current = rangeText(read, stop.range)
    const value =
      current.slice(0, start - stop.range.start) + text + current.slice(end - stop.range.start)

    const rewrites = stop.mirrors.map((mirror) => {
      const rendered = mirror.transform ? mirror.transform(value) : value
      return { mirror, rendered, rewritten: rendered !== rangeText(read, mirror) }
    })
    // Nothing but the keystroke itself: every copy already reads the way this one will, so the
    // ordinary typing path is both shorter and better at coalescing undo. That holds only while the
    // stop outlives the keystroke, though: the stop is anchored on the characters at either end of
    // it, and an edit that takes one of them out leaves the copies untracked for the rest of the
    // session. Those go through the batch, which rewrites nothing but re-anchors.
    const survives = start === end || (start > stop.range.start && end < stop.range.end)
    if (survives && !rewrites.some((rewrite) => rewrite.rewritten)) return null

    /** What the copies before `offset` add or remove between them; a copy never moves itself. */
    const shift = (offset: number, self: number): number =>
      rewrites.reduce(
        (total, rewrite, index) =>
          index === self || !rewrite.rewritten || rewrite.mirror.end > offset
            ? total
            : total + rewrite.rendered.length - (rewrite.mirror.end - rewrite.mirror.start),
        0,
      )

    const grew = text.length - (end - start)
    const edits: TextEdit[] = [{ from: start, text, to: end }]
    const mirrors: SnippetMirrorRange[] = []
    for (const [index, rewrite] of rewrites.entries()) {
      const { mirror, rendered } = rewrite
      if (rewrite.rewritten) edits.push({ from: mirror.start, text: rendered, to: mirror.end })

      // A copy after the stop moves by what the keystroke itself added or removed; one before it
      // does not, and either moves by whatever the copies before it did.
      const at =
        mirror.start + shift(mirror.start, index) + (mirror.start >= stop.range.end ? grew : 0)
      mirrors.push(
        mirror.transform
          ? { end: at + rendered.length, start: at, transform: mirror.transform }
          : { end: at + rendered.length, start: at },
      )
    }

    const moved = stop.range.start + shift(stop.range.start, -1)
    // A copy ahead of the caret leaves it where it was; one behind moves the whole document under
    // it, and the caret is handed back in the coordinates the batch produces.
    const caret = start + text.length + shift(start, -1)
    const change = session.applyEdits(edits, {
      selections: [selectionOffsetsWithAffinity(source, caret, caret)],
    })
    this.snippet.reanchor(change.snapshot, {
      mirrors,
      range: { end: moved + value.length, start: moved },
    })
    this.#linkedEditing.advance(change.snapshot)
    this.#autoClose.advance(snapshot, change.snapshot)
    this.selection.markSessionSelectionForNextInput()
    return change
  }

  #mirrorNameEdit(
    session: DocumentSession,
    source: ResolvedSelection,
    start: number,
    end: number,
    text: string,
  ): DocumentSessionChange | null {
    const wordPattern = editorLanguageConfiguration(this.options.getLanguageId())?.wordPattern
    if (!wordPattern) return null

    const snapshot = session.getSnapshot()
    const read = (from: number, to: number) => readPieceTableTextRange(snapshot, from, to)
    const ranges = this.#linkedEditingRanges(snapshot, read, start, end)
    if (!ranges) return null

    const reference = referenceRangeFor(ranges, start, end)
    if (!reference) return null

    const mirrored = linkedEditingChange({
      end,
      ranges,
      read,
      reference,
      start,
      text,
      wordPattern,
    })
    if (!mirrored) {
      this.#linkedEditing.clear()
      return null
    }
    // Nothing but the keystroke itself: the other ranges already read the way this one will, so the
    // ordinary typing path is both shorter and better at coalescing undo.
    if (mirrored.edits.length === 1) return null

    const change = session.applyEdits(mirrored.edits, {
      selections: [
        selectionOffsetsWithAffinity(source, mirrored.caretOffset, mirrored.caretOffset),
      ],
    })
    this.#linkedEditing.advance(change.snapshot)
    this.#autoClose.advance(snapshot, change.snapshot)
    this.selection.markSessionSelectionForNextInput()
    return change
  }

  /**
   * The ranges a rename is running over: the tracked ones while the edit still falls inside one of
   * them, and otherwise whatever a scan of the text around it turns up.
   */
  #linkedEditingRanges(
    snapshot: PieceTableSnapshot,
    read: (from: number, to: number) => string,
    start: number,
    end: number,
  ): readonly LinkedEditingRange[] | null {
    const tracked = this.#linkedEditing.ranges(snapshot)
    if (tracked && referenceRangeFor(tracked, start, end)) return tracked

    this.#linkedEditing.clear()
    const scanned = linkedEditingRangesAround(read, snapshot.length, start)
    if (!scanned) return null

    this.#linkedEditing.start(snapshot, scanned)
    return scanned
  }

  /**
   * Line break with indentation continued from the current line.
   *
   * Falls back to a plain newline for anything but a single collapsed caret, for the same reason
   * auto-close does: a batch would need one edit per caret.
   */
  applyLineBreak(session: DocumentSession, text: string): DocumentSessionChange {
    if (text !== '\n') return session.applyText(text)

    const snapshot = session.getSnapshot()
    const source = singleSelection(session, snapshot)
    if (!source?.collapsed) return session.applyText(text)

    const caret = source.headOffset

    const point = offsetToPoint(snapshot, caret)
    // A list item's marker is a construct the indentation rules cannot see: they read the whitespace
    // in front of the caret, and the marker is text.
    const listBreak = listItemLineBreak({
      caretOffset: caret,
      caretRow: point.row,
      languageId: this.options.getLanguageId(),
      readLine: (row) => this.#documentLine(snapshot, row),
    })
    if (listBreak) {
      return this.#applyLineBreakEdits(session, source, listBreak.edits, listBreak.caretOffset)
    }

    const indent = lineBreakIndent({
      languageId: this.options.getLanguageId(),
      lineTextAfterCaret: readPieceTableTextRange(
        snapshot,
        caret,
        pointToOffset(snapshot, { row: point.row, column: LINE_END_COLUMN }),
      ),
      lineTextBeforeCaret: this.#lineTextBeforeCaret(snapshot, caret),
      previousLineText: point.row === 0 ? null : this.lineText(snapshot, point.row - 1),
      tabSize: this.options.tabSize,
    })

    return this.#applyLineBreakEdits(
      session,
      source,
      [{ from: caret, text: indent.insert + indent.trailing, to: caret }],
      caret + indent.insert.length,
    )
  }

  /** Commits a line break's edits, leaving the caret where the break decided it belongs. */
  #applyLineBreakEdits(
    session: DocumentSession,
    source: ResolvedSelection,
    edits: readonly TextEdit[],
    caretOffset: number,
  ): DocumentSessionChange {
    const change = session.applyEdits(edits, {
      selections: [selectionOffsetsWithAffinity(source, caretOffset, caretOffset)],
    })
    // The pair the caret was inside has been split across lines; its closer is no longer adjacent.
    this.#autoClose.clear()
    this.selection.markSessionSelectionForNextInput()
    return change
  }

  /** One row's text with the offset it starts at, or null past the last row. */
  #documentLine(snapshot: PieceTableSnapshot, row: number): EditorDocumentLine | null {
    if (row < 0 || row > offsetToPoint(snapshot, snapshot.length).row) return null

    return {
      start: pointToOffset(snapshot, { row, column: 0 }),
      text: this.lineText(snapshot, row),
    }
  }

  /** Current line's text up to the caret, read without materializing the document. */
  #lineTextBeforeCaret(snapshot: PieceTableSnapshot, caret: number): string {
    const point = offsetToPoint(snapshot, caret)
    if (point.column === 0) return ''

    return readPieceTableTextRange(snapshot, caret - point.column, caret)
  }

  /** One whole row's text, read without materializing the document. */
  private lineText(snapshot: PieceTableSnapshot, row: number): string {
    const start = pointToOffset(snapshot, { row, column: 0 })
    const end = pointToOffset(snapshot, { row, column: LINE_END_COLUMN })

    return start >= end ? '' : readPieceTableTextRange(snapshot, start, end)
  }

  /** The auto-close variant of a keystroke, or null when the keystroke is ordinary. */
  #autoCloseChange(session: DocumentSession, text: string): DocumentSessionChange | null {
    if (text.length !== 1) return null

    const surrounded = this.#surroundSelection(session, text)
    if (surrounded) return surrounded

    const snapshot = session.getSnapshot()
    const source = singleSelection(session, snapshot)
    if (!source?.collapsed) return null

    const caret = source.headOffset

    const pairs = this.autoClosingPairs()
    const closing = autoClosingPairForClose(pairs, text)
    if (
      closing &&
      shouldTypeOverCloser({
        charAfter: characterAt(snapshot, caret),
        close: closing.close,
        trackedAtCaret: this.#autoClose.hasCloserAt(snapshot, caret, closing.close),
      })
    ) {
      return this.#typeOverCloser(session, snapshot, caret)
    }

    const opening = autoClosingPairForOpen(pairs, text)
    if (!opening) return null
    if (!shouldAutoClose(opening, this.#autoCloseContext(snapshot, caret))) return null

    // One edit, not two: the renderer only takes its incremental path for a single-edit change.
    const change = session.applyEdits(
      [{ from: caret, text: opening.open + opening.close, to: caret }],
      {
        selections: [
          selectionOffsetsWithAffinity(
            source,
            caret + opening.open.length,
            caret + opening.open.length,
          ),
        ],
      },
    )
    this.#autoClose.track(snapshot, change.snapshot, caret + opening.open.length, opening.close)
    this.selection.markSessionSelectionForNextInput()
    return change
  }

  private autoClosingPairs(): readonly EditorAutoClosingPair[] {
    return (
      this.options.autoClosingPairs ?? autoClosingPairsForLanguage(this.options.getLanguageId())
    )
  }

  /** The line the caret stands on, split at the caret, read without materializing the document. */
  #autoCloseContext(snapshot: PieceTableSnapshot, caret: number): AutoCloseContext {
    const point = offsetToPoint(snapshot, caret)
    const lineEnd = pointToOffset(snapshot, { row: point.row, column: LINE_END_COLUMN })

    return {
      languageId: this.options.getLanguageId(),
      textAfter: caret >= lineEnd ? '' : readPieceTableTextRange(snapshot, caret, lineEnd),
      textBefore:
        point.column === 0 ? '' : readPieceTableTextRange(snapshot, caret - point.column, caret),
    }
  }

  /** Steps the caret over a closer this editor inserted, without touching the text. */
  #typeOverCloser(
    session: DocumentSession,
    snapshot: PieceTableSnapshot,
    caret: number,
  ): DocumentSessionChange {
    this.#autoClose.forget(snapshot, caret)
    const change = session.setSelection(caret + 1, caret + 1, { affinity: 'before' })
    this.#autoClose.advance(snapshot, change.snapshot)
    this.selection.markSessionSelectionForNextInput()
    return change
  }

  /** Backspace between the halves of a pair this editor inserted removes both, or null. */
  #deleteAutoClosedPair(session: DocumentSession): DocumentSessionChange | null {
    const snapshot = session.getSnapshot()
    const source = singleSelection(session, snapshot)
    if (!source?.collapsed) return null

    const caret = source.headOffset

    const charBefore = characterBefore(snapshot, caret)
    const pair =
      charBefore === null ? null : autoClosingPairForOpen(this.autoClosingPairs(), charBefore)
    if (
      !shouldDeletePair({
        charAfter: characterAt(snapshot, caret),
        charBefore,
        pair,
        trackedAtCaret: this.#autoClose.hasCloserAt(snapshot, caret, pair?.close ?? ''),
      })
    ) {
      return null
    }

    this.#autoClose.forget(snapshot, caret)
    const change = session.applyEdits([{ from: caret - 1, text: '', to: caret + 1 }], {
      selections: [selectionOffsetsWithAffinity(source, caret - 1, caret - 1)],
    })
    this.#autoClose.advance(snapshot, change.snapshot)
    this.selection.markSessionSelectionForNextInput()
    return change
  }

  /**
   * Typing an opener over non-empty selections wraps each of them instead of replacing them.
   *
   * One batch, so several cursors wrapping is one undo step and one change for the view. Either every
   * selection is wrapped or none is: a keystroke that wrapped one cursor and replaced the text under
   * another would destroy text the user cannot see the reason for.
   */
  #surroundSelection(session: DocumentSession, text: string): DocumentSessionChange | null {
    const languageId = this.options.getLanguageId()
    const opening = autoClosingPairForOpen(
      this.options.surroundingPairs ?? this.autoClosingPairs(),
      text,
    )
    if (!opening) return null

    const snapshot = session.getSnapshot()
    const current = session.getSelections()
    const selections = current.selections.map((selection) => resolveSelection(snapshot, selection))
    const primary = selections[lastAddedSelectionIndex(current)]
    if (!primary) return null
    selections.sort((left, right) => left.startOffset - right.startOffset)

    const wraps = selections.every((selection) => {
      if (selection.collapsed) return false

      return shouldSurroundSelection(opening, {
        languageId,
        selectedText: readPieceTableTextRange(snapshot, selection.startOffset, selection.endOffset),
      })
    })
    if (!wraps) return null

    const surrounded = selections.map((selection, index) =>
      surroundedSelection(selection, opening, index),
    )
    const change = session.applyEdits(this.#surroundEdits(selections, opening), {
      selections: selectionsWithLastAddedAtEnd(surrounded, selections.indexOf(primary)),
    })
    // The closers here are deliberate, not speculative auto-inserts: nothing to type over.
    this.#autoClose.clear()
    this.selection.markSessionSelectionForNextInput()
    return change
  }

  /**
   * The insertions that wrap each selection, in document order.
   *
   * Two selections that meet at an offset put a closer and an opener in the same place, and two
   * zero-width edits at one offset have no order between them — so they are handed over as the one
   * insertion they are, which is also the only spelling that says which of them comes first.
   */
  #surroundEdits(
    selections: readonly ResolvedSelection[],
    opening: EditorAutoClosingPair,
  ): readonly TextEdit[] {
    const edits: TextEdit[] = []

    for (const selection of selections) {
      appendSurroundingInsertion(edits, selection.startOffset, opening.open)
      appendSurroundingInsertion(edits, selection.endOffset, opening.close)
    }

    return edits
  }

  /** Begins tab-stop navigation for a snippet that was just inserted. */
  startSnippetSession(stops: readonly SnippetSessionStop[]): void {
    const session = this.session
    if (!session) return

    this.snippet.start(session.getSnapshot(), stops)
  }

  /** Moves to the next or previous snippet stop, or reports that no session owns the key. */
  #moveSnippetStop(session: DocumentSession, direction: 1 | -1): boolean {
    if (!this.snippet.active) return false

    const affinity = primaryResolvedSelection(this.session)?.affinity ?? 'after'
    const snapshot = session.getSnapshot()
    const range = this.snippet.move(snapshot, direction)
    if (!range) return false

    const change = session.setSelection(range.start, range.end, { affinity })
    this.#autoClose.advance(snapshot, change.snapshot)
    this.selection.markSessionSelectionForNextInput()
    this.applyChange(change, 'input.snippetStop')
    return true
  }

  /**
   * Offers an inline suggestion, drawn as the text the document does not already hold; null takes
   * back whatever is showing.
   *
   * Only a single collapsed caret is offered one. With a selection, or with several carets, there is
   * no one place the suggestion would be typed, so nothing about it could be drawn honestly — and a
   * document nobody may write to is offered none at all, rather than text no key of theirs can take.
   */
  setInlineSuggestion(edit: TextEdit | null): boolean {
    const session = this.session
    const snapshot = session?.getSnapshot()
    const caret = session && snapshot ? this.#collapsedCaretOffset(session, snapshot) : null
    if (!session || !snapshot || !edit || caret === null || !this.options.canEditDocument()) {
      this.#ghostText.clear()
      return false
    }

    return this.#ghostText.show(snapshot, session.getTextSnapshot(), edit, caret)
  }

  /** The runs painting the suggestion that is showing, for the map the view renders from. */
  inlineSuggestionSpecs(): readonly InlineReplacementSpec[] {
    const snapshot = this.session?.getSnapshot()

    return snapshot ? this.#ghostText.specs(snapshot, this.#inlineSuggestionCaret(snapshot)) : []
  }

  /** Whether the suggestion on screen has to be rebuilt after a change reached the document. */
  syncInlineSuggestion(snapshot: PieceTableSnapshot): boolean {
    return this.#ghostText.needsRepaint(snapshot, this.#inlineSuggestionCaret(snapshot))
  }

  /** Where a suggestion may stand, which is the same place one may be offered from. */
  #inlineSuggestionCaret(snapshot: PieceTableSnapshot): number | null {
    const session = this.session

    return session ? this.#collapsedCaretOffset(session, snapshot) : null
  }

  applyInlineSuggestCommand(
    command: EditorInlineSuggestCommandId,
    context: EditorCommandContext,
  ): boolean {
    const session = this.session
    if (!session) return false
    if (!this.options.canEditDocument()) return false

    return this.#acceptInlineSuggestion(
      session,
      context,
      command === 'editor.action.inlineSuggest.commit' ? 'all' : 'word',
    )
  }

  /**
   * Writes what is on offer into the document, whole or a word of it, or reports that nothing is.
   *
   * The sessions around it are carried across the edit rather than ended by it: taking a suggestion
   * is not the reader leaving the snippet they are filling in, nor typing over a closer this editor
   * put down. What is left of the suggestion is offered again from the text the accepted part
   * produced, so the next press reads the document instead of a plan made before the edit.
   */
  #acceptInlineSuggestion(
    session: DocumentSession,
    context: EditorCommandContext,
    scope: 'all' | 'word',
  ): boolean {
    const snapshot = session.getSnapshot()
    const source = singleSelection(session, snapshot)
    if (!source?.collapsed) return false

    const shownAt = this.#inlineSuggestionCaret(snapshot)
    const accepted =
      scope === 'all'
        ? this.#ghostText.accept(snapshot, shownAt)
        : this.#ghostText.acceptNextWord(
            snapshot,
            shownAt,
            wordSeparatorsForLanguage(this.options.getLanguageId()),
          )
    if (!accepted) return false

    const start = context.event ? eventStartMs(context.event) : nowMs()
    const selectionChange = this.selection.selectionChangeBeforeEdit()
    const { edit } = accepted
    // The suggestion is reduced to what the document does not already say, so an accept inside a
    // placeholder or a tag name lands as a range edit reaching to the end of it rather than as the
    // whole name — which is still that name changing, and still has to carry its copies with it.
    const mirrored = this.mirroredEdit(session, edit.from, edit.to, edit.text)
    const acceptedCaret = edit.from + edit.text.length
    const change =
      mirrored ??
      session.applyEdits([edit], {
        selections: [selectionOffsetsWithAffinity(source, acceptedCaret, acceptedCaret)],
      })
    if (!mirrored) this.#autoClose.advance(snapshot, change.snapshot)
    // Read back off the batch, which may have moved the whole document under the caret by rewriting
    // a copy that sits above it.
    const caret = primarySelectionHeadOffset(change) ?? acceptedCaret
    if (accepted.rest) {
      this.#ghostText.show(change.snapshot, change.textSnapshot, accepted.rest, caret)
    }
    this.selection.markSessionSelectionForNextInput()
    this.applyChange(
      mergeChangeTimings(change, selectionChange),
      scope === 'all' ? 'input.inlineSuggestCommit' : 'input.inlineSuggestWord',
      start,
      { revealOffset: caret },
    )
    return true
  }

  /** The single collapsed caret offset, or null when there is a selection or several carets. */
  #collapsedCaretOffset(session: DocumentSession, snapshot: PieceTableSnapshot): number | null {
    const selections = session.getSelections().selections
    if (selections.length !== 1) return null

    const only = selections[0]
    if (!only) return null

    const resolved = resolveSelection(snapshot, only)
    if (resolved.startOffset !== resolved.endOffset) return null

    return resolved.headOffset
  }

  applyDeleteCommand(direction: 'backward' | 'forward', context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false
    if (!this.options.canEditDocument()) return false

    const start = context.event ? eventStartMs(context.event) : nowMs()
    // Deleting at carets is typing; deleting a selection takes a block of text away.
    const atCarets = selectionsCollapsed(session)
    const selectionChange = this.selection.selectionChangeBeforeEdit()
    const change =
      this.#atomicDelete(session, direction) ??
      (direction === 'backward'
        ? (this.#deleteAutoClosedPair(session) ??
          this.#mirrorBackspaceDelete(session) ??
          session.backspace(this.options.tabSize))
        : (this.#mirrorForwardDelete(session) ?? session.deleteForward()))
    this.applyKeyboardChange(
      session,
      mergeChangeTimings(change, selectionChange),
      direction === 'backward' ? 'input.backspace' : 'input.delete',
      start,
      atCarets,
    )
    return true
  }

  applyLineBoundaryDelete(direction: 'backward' | 'forward', start: number): boolean {
    const session = this.session
    if (!session || !this.options.canEditDocument()) return false
    const selectionChange = this.selection.selectionChangeBeforeEdit()
    const snapshot = session.getSnapshot()
    const rawRanges: { from: number; to: number }[] = []
    for (const selection of session.getSelections().selections) {
      const resolved = resolveSelection(snapshot, selection)
      if (resolved.startOffset !== resolved.endOffset) {
        rawRanges.push({ from: resolved.startOffset, to: resolved.endOffset })
        continue
      }
      const line = readLineAt(session, resolved.headOffset)
      if (!line) continue
      const from = direction === 'backward' ? line.start : resolved.headOffset
      const to = direction === 'backward' ? resolved.headOffset : line.start + line.text.length
      if (from < to) rawRanges.push({ from, to })
    }
    if (rawRanges.length === 0) {
      if (selectionChange) {
        this.applyChange(selectionChange, 'input.nativeSelection', start)
      }
      return true
    }
    rawRanges.sort((left, right) => left.from - right.from || left.to - right.to)
    const edits: TextEdit[] = []
    for (const range of rawRanges) {
      const previous = edits.at(-1)
      if (previous && range.from <= previous.to) {
        edits[edits.length - 1] = {
          from: previous.from,
          to: Math.max(previous.to, range.to),
          text: '',
        }
      } else {
        edits.push({ from: range.from, to: range.to, text: '' })
      }
    }
    let removed = 0
    const nextSelections = edits.map((edit) => {
      const caret = edit.from - removed
      removed += edit.to - edit.from
      return { anchor: caret, affinity: 'after' as const, head: caret }
    })
    const change = session.applyEdits(edits, {
      selections: mappedEditSelections(session, nextSelections),
    })
    this.applyChange(
      mergeChangeTimings(change, selectionChange),
      direction === 'backward' ? 'input.deleteLineBackward' : 'input.deleteLineForward',
      start,
    )
    return true
  }

  #mirrorForwardDelete(session: DocumentSession): DocumentSessionChange | null {
    const snapshot = session.getSnapshot()
    const target = singleSelection(session, snapshot)
    if (!target) return null
    const range = forwardDeleteRange(snapshot, target)
    if (range.start === range.end) return null
    return this.mirroredEdit(session, range.start, range.end, '')
  }

  /** A delete that meets an atomic replacement takes all of it, or null to delete as usual. */
  #atomicDelete(
    session: DocumentSession,
    direction: 'backward' | 'forward',
  ): DocumentSessionChange | null {
    const atomic = this.options.view.atomicRanges()
    const hasHidden = this.options.view.hasHiddenInlineMarkers()
    if (atomic.length === 0 && !hasHidden) return null

    const snapshot = session.getSnapshot()
    const selections = session
      .getSelections()
      .selections.map((selection) => resolveSelection(snapshot, selection))
    const action = atomicDeleteAction(
      session.getTextSnapshot(),
      selections,
      direction,
      atomic,
      hasHidden
        ? (offset, motion) => this.options.view.skipHiddenInlineMarkers(offset, motion)
        : undefined,
    )
    if (!action) return null
    return session.applyEdits(action.edits, {
      selections: action.selections && mappedEditSelections(session, action.selections),
    })
  }

  applyIndentCommand(direction: 'indent' | 'outdent', context: EditorCommandContext): boolean {
    // Ahead of the suggestion and the snippet below, and of the document being editable at all:
    // once the reader has asked for the key back, nothing the editor happens to be in the middle of
    // may keep it — a state that outranked this is a state they cannot get out of. Refusing the
    // command rather than consuming it is the whole mechanism: an unhandled key is not
    // default-prevented, and the browser moves focus with it exactly as it would anywhere else.
    if (this.options.tabMovesFocus) return false

    const session = this.session
    if (!session) return false
    if (!this.options.canEditDocument()) return false

    // What is drawn at the caret is what Tab takes, ahead of everything else the key means. A
    // suggestion is gone the moment anything else happens, where the stops of a snippet around it are
    // still there to cycle through afterwards — so this order costs the reader nothing and the
    // opposite one costs them the suggestion. Only forwards: shift is how a snippet is walked back,
    // and there is no backwards through text that has not been written yet.
    if (direction === 'indent' && this.#acceptInlineSuggestion(session, context, 'all')) return true

    // Tab belongs to an active snippet next: cycling its stops is what the key means while one is
    // being filled in, and indenting there would push the placeholder around instead.
    if (this.#moveSnippetStop(session, direction === 'indent' ? 1 : -1)) return true

    const start = context.event ? eventStartMs(context.event) : nowMs()
    const selectionChange = this.selection.selectionChangeBeforeEdit()
    const change =
      direction === 'indent'
        ? this.#applyIndentToSession()
        : session.outdentSelection(this.options.tabSize)
    const merged = mergeChangeTimings(change, selectionChange)
    this.applyChange(merged, indentTimingName(direction), start, {
      revealOffset: primarySelectionHeadOffset(merged),
    })
    return true
  }

  applyEditActionCommand(
    command: EditorEditActionCommandId | EditorDocumentSelectionEditCommandId,
    context: EditorCommandContext,
  ): boolean {
    const session = this.session
    if (!session) return false
    if (!this.options.canEditDocument()) return false

    const start = context.event ? eventStartMs(context.event) : nowMs()
    const selectionChange = this.selection.selectionChangeBeforeEdit()
    const snapshot = session.getSnapshot()
    const selections = session
      .getSelections()
      .selections.map((selection) => resolveSelection(snapshot, selection))
    const action = editActionForSession(command, session, selections, {
      injections: this.options.getSyntaxInjections(),
      languageId: this.options.getLanguageId(),
      tabSize: this.options.tabSize,
      atomicRanges: this.options.view.atomicRanges(),
    })
    const change = session.applyEdits(action.edits, {
      selections: action.selections && mappedEditSelections(session, action.selections),
    })
    this.applyChange(mergeChangeTimings(change, selectionChange), action.timingName, start, {
      revealOffset:
        action.revealOffset === undefined ? undefined : primarySelectionHeadOffset(change),
    })
    return true
  }

  /** Tag this edit directly. Its publication can run other input operations before it returns. */
  applyKeyboardChange(
    session: DocumentSession,
    change: DocumentSessionChange,
    totalName: string,
    totalStart: number,
    typing = true,
  ): void {
    if (session !== this.session) return
    const revealOffset = change.edits.length > 0 ? primarySelectionHeadOffset(change) : undefined
    this.applyChange(change, totalName, totalStart, { typing, revealOffset })
  }

  /**
   * The one way out of here for a change, so that the snippet being filled in is carried onto every
   * document this controller produces.
   *
   * The stops are anchors and travel with the text on their own; what they cannot survive is being
   * left behind on the snapshot they were placed in, which is how they tell an edit made here from
   * one made anywhere else. Saying so at each edit is a rule every path has to remember, and a path
   * that forgets does not fail loudly — the reader simply finds that Tab stopped cycling and started
   * indenting, one keystroke after a Backspace. Undo and redo are the changes that must not be
   * carried: they hand back a document the stops were never placed in.
   */
  applyChange(
    change: DocumentSessionChange,
    totalName?: string,
    totalStart?: number,
    options?: SessionChangeOptions,
  ): void {
    if (
      change.kind !== DocumentSessionChangeKind.undo &&
      change.kind !== DocumentSessionChangeKind.redo
    ) {
      this.snippet.advance(change.snapshot, change.edits)
    }

    const revealOptions =
      options === undefined && change.edits.length > 0
        ? { revealOffset: primarySelectionHeadOffset(change) }
        : options
    const sessionOptions = selectionRevealOptions(change, revealOptions)
    this.options.applySessionChange(change, totalName, totalStart, sessionOptions)
  }

  replaceAroundSelections(
    session: DocumentSession,
    deduced: DeducedInputEdit,
  ): DocumentSessionChange {
    const snapshot = session.getSnapshot()
    const resolved = session
      .getSelections()
      .selections.map((selection) => resolveSelection(snapshot, selection))
    resolved.sort((left, right) => left.startOffset - right.startOffset)
    const edits: TextEdit[] = []
    const selections: DocumentSessionSelectionRange[] = []
    // Same accounting as a multi-caret paste: every range is expressed against the document as it
    // stands, and every caret against the one the batch produces.
    let shift = 0
    // A rewritten word reaches further back than the gap between two carets standing inside it, and
    // a batch holding two edits over the same characters is refused outright — which would throw the
    // correction away entirely rather than apply it imperfectly. Each caret takes only what the one
    // in front of it left, so the text is replaced once and every caret still gets the insertion.
    let replacedThrough = 0
    // A soft keyboard deletes by rewriting the text around the caret, and a chip goes whole there too.
    const atomic = deduced.text.length === 0 ? this.options.view.atomicRanges() : []
    for (const selection of resolved) {
      const reached = widenOverAtomicRanges(atomic, {
        start: selection.startOffset - deduced.replacePrevCharCnt,
        end: selection.endOffset + deduced.replaceNextCharCnt,
      })
      let from = clamp(reached.start, replacedThrough, snapshot.length)
      let to = clamp(reached.end, from, snapshot.length)
      if (from > replacedThrough && splitsSurrogatePair(snapshot, from)) from -= 1
      if (to < snapshot.length && splitsSurrogatePair(snapshot, to)) to += 1
      edits.push({ from, text: deduced.text, to })
      const caret = from + shift + deduced.text.length
      selections.push(selectionOffsetsWithAffinity(selection, caret, caret))
      shift += deduced.text.length - (to - from)
      replacedThrough = to
    }

    return session.applyEdits(edits, { selections: mappedEditSelections(session, selections) })
  }

  #applyIndentToSession(): DocumentSessionChange {
    const session = this.session
    if (!session) throw new Error('missing editor session')
    if (this.#shouldInsertLiteralTab()) return session.applyText('\t')
    return session.indentSelection('\t')
  }

  #shouldInsertLiteralTab(): boolean {
    const session = this.session
    if (!session) return false

    const snapshot = session.getSnapshot()
    const selections = session.getSelections().selections
    return selections.every((selection) => resolveSelection(snapshot, selection).collapsed)
  }
}

/**
 * Where the wrapped text ends up, `index` counting the wraps ahead of it in document order.
 *
 * Each of those has already pushed this one along by a whole pair, and its own opener pushes it along
 * by one more. The selection stops short of its own closer, so a second wrap nests inside the first
 * instead of swallowing it, and keeps its direction so shift+arrow goes on from the same end.
 */
function surroundedSelection(
  selection: ResolvedSelection,
  opening: EditorAutoClosingPair,
  index: number,
): EditorSelectionRange {
  const shift = index * (opening.open.length + opening.close.length) + opening.open.length
  const start = selection.startOffset + shift
  const end = selection.endOffset + shift

  return selectionRangeWithAffinity(selection, start, end)
}

function appendSurroundingInsertion(edits: TextEdit[], offset: number, text: string): void {
  const previous = edits.at(-1)
  if (previous && previous.from === offset) {
    edits[edits.length - 1] = { ...previous, text: previous.text + text }
    return
  }
  edits.push({ from: offset, text, to: offset })
}

function rangeText(read: (from: number, to: number) => string, range: SnippetStopRange): string {
  return range.end <= range.start ? '' : read(range.start, range.end)
}

function selectionsCollapsed(session: DocumentSession): boolean {
  const snapshot = session.getSnapshot()
  return session.getSelections().selections.every((selection) => {
    const resolved = resolveSelection(snapshot, selection)
    return resolved.startOffset === resolved.endOffset
  })
}

function selectionRevealOptions(
  change: DocumentSessionChange,
  options: SessionChangeOptions | undefined,
): SessionChangeOptions | undefined {
  if (!options) return undefined
  if (options.revealAffinity !== undefined) return options

  const revealOffset = options.revealOffset
  if (revealOffset === undefined) return options

  let affinity: SelectionAffinity | undefined
  for (const selection of change.selections.selections) {
    const resolved = resolveSelection(change.snapshot, selection)
    if (resolved.headOffset !== revealOffset) continue
    if (affinity && affinity !== resolved.affinity) return options
    affinity = resolved.affinity
  }
  if (!affinity) return options
  return { ...options, revealAffinity: affinity }
}

function editActionForSession(
  command: EditorEditActionCommandId | EditorDocumentSelectionEditCommandId,
  session: DocumentSession,
  selections: readonly ResolvedSelection[],
  options: EditorEditActionOptions,
): EditorEditActionResult {
  const snapshot = session.getTextSnapshot()
  if (isEditorDocumentSelectionEditCommand(command)) {
    return documentSelectionEditForCommand(command, snapshot, selections, options)
  }
  if (command === 'editor.action.trimTrailingWhitespace')
    return trimTrailingWhitespaceAction(snapshot)

  return editActionForCommand(command, snapshot, selections, options)
}
