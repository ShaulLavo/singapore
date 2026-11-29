import { scheduleFrame, type ScheduledFrame } from '../../runtime/scheduleFrame'
import type { EditorWorkScheduler } from '../../runtime/workScheduler'
import {
  TouchSelectionController,
  type TouchSelectionGranularity,
  type TouchSelectionPhase,
} from './touchSelection'
import type { EditorTouchSelectionAnchor, EditorTouchSelectionEvent } from '../types'
import type { DocumentSession } from '../../document/model/documentSession'
import {
  type PieceTableAnchor,
  type PieceTableSnapshot,
  readPieceTableTextRange,
} from '@singapore-editor/textbuffer'
import type {
  SelectionAffinity,
  SelectionOffsetsWithAffinity,
  SelectionSet,
} from '../../text/selections'
import { clamp } from '../../style-utils'
import { ColumnSelection } from './columnSelection'
import {
  NO_MOUSE_SELECTION_AUTO_SCROLL,
  mouseSelectionAutoScrollDelta,
  mouseSelectionEnds,
  mouseTextMove,
  type MouseSelectionAnchor,
  type MouseSelectionAutoScrollDelta,
  type MouseSelectionDrag,
  type MouseSelectionEnds,
  type MouseSelectionGranularity,
  type MouseTextMoveDrag,
} from './mouseSelection'
import type { VirtualizedTextHitPosition } from '../../virtualization/virtualizedTextViewTypes'
import { wordRangeAtOffset, type TextOffsetRange } from '../../text/textRanges'
import { nowMs } from '../../runtime/clock'
import { eventStartMs } from '../timing'
import type { EditorCommandContext, EditorCommandId } from '../commands'
import type { InputEditing } from './inputEditing'
import { type BrowserInput, traceInput } from './browserInput'
import type { InputSelectionControllerOptions } from './inputSelectionOptions'
import {
  readLineAt,
  resolvedSelections,
  primaryResolvedSelection,
  resolveViewSelections,
} from './inputSelectionReads'

type PointerSelectionOptions = Pick<
  InputSelectionControllerOptions,
  | 'el'
  | 'getSession'
  | 'view'
  | 'getLanguageId'
  | 'tabSize'
  | 'notifyViewContributions'
  | 'canEditDocument'
  | 'claimPress'
  | 'beginPointerJump'
  | 'finishPointerJump'
  | 'cancelPointerJump'
  | 'runInOperation'
>

export class PointerSelection {
  private readonly touchSelection: TouchSelectionController
  #pressClaimed = false
  #mouseSelectionDrag: MouseSelectionDrag | null = null
  #mouseTextMoveDrag: MouseTextMoveDrag | null = null
  #mouseSelectionAnchor: MouseSelectionAnchor | null = null
  readonly #columnSelection: ColumnSelection
  #mouseSelectionAutoScrollFrame: ScheduledFrame | null = null

  constructor(
    private readonly options: PointerSelectionOptions,
    scheduler: EditorWorkScheduler,
    private readonly browser: Pick<
      BrowserInput,
      | 'extendsPageSelection'
      | 'flushHiddenInputIfStale'
      | 'focusInputPreservingSelection'
      | 'markDomSelectionForNextInput'
      | 'markSessionSelectionForNextInput'
      | 'syncCustomSelectionHighlight'
      | 'syncSessionSelectionHighlight'
      | 'transitionInputState'
      | 'withDragHiddenInputSuppressed'
    >,
    private readonly editing: Pick<InputEditing, 'applyChange'>,
  ) {
    this.#columnSelection = new ColumnSelection(options.tabSize, options.view)
    this.touchSelection = new TouchSelectionController({
      element: options.el,
      scheduler,
      positionAt: (x, y) => options.view.textPositionFromPoint(x, y),
      claimPress: (event) => {
        this.#pressClaimed = event.defaultPrevented || options.claimPress(event)
        return this.#pressClaimed
      },
      begin: () => this.browser.markSessionSelectionForNextInput(),
      tap: (position) => this.#placeTouchCaret(position),
      select: (position, granularity) => this.#selectTouchUnit(position, granularity),
      extend: (anchor, position, granularity) =>
        this.#extendTouchSelection(anchor, position, granularity),
      scroll: (x, y) =>
        this.#scrollMouseSelection(
          mouseSelectionAutoScrollDelta(
            x,
            y,
            options.el.getBoundingClientRect(),
            options.view.textViewportInsets(),
          ),
        ),
      focus: () => this.browser.focusInputPreservingSelection(),
      notify: (phase, kind, point) => this.#notifyTouchSelection(phase, kind, point),
    })
  }

  install(): void {
    this.touchSelection.install()
    this.options.el.addEventListener('mousedown', this.handleMouseDown)
  }

  dispose(): void {
    this.touchSelection.dispose()
    this.#touchSelectionListeners.clear()
    this.options.el.removeEventListener('mousedown', this.handleMouseDown)
    this.#stopMouseSelectionDrag('cancel', false)
    this.#stopMouseTextMoveDrag('cancel', false)
  }

  selectionChanged(
    session: DocumentSession,
    snapshot: PieceTableSnapshot,
    selections: SelectionSet<PieceTableAnchor>,
  ): void {
    this.touchSelection.selectionChanged(session, snapshot, selections)
  }

  private get session(): DocumentSession | null {
    return this.options.getSession()
  }

  setHasPressParticipants(hasParticipants: boolean): void {
    this.touchSelection.setHasPressParticipants(hasParticipants)
  }

  clearSelectionHighlight(): void {
    this.touchSelection.clearSelection()
    this.options.view.clearSelection()
  }

  #placeTouchCaret(position: VirtualizedTextHitPosition): void {
    const session = this.session
    if (!session) return
    this.options.el.ownerDocument.getSelection()?.removeAllRanges()
    this.#applyPointerSelection(
      session,
      {
        anchorOffset: position.offset,
        headOffset: position.offset,
      },
      'input.touchTap',
      nowMs(),
      position.affinity,
      'touch',
    )
    this.browser.focusInputPreservingSelection()
  }

  #touchSelectionRangeAt(offset: number, granularity: TouchSelectionGranularity): TextOffsetRange {
    if (granularity === 'document')
      return { start: 0, end: this.session?.getSnapshot().length ?? 0 }
    return this.#offsetRangeAt(offset, granularity)
  }

  #selectTouchUnit(
    position: VirtualizedTextHitPosition,
    granularity: TouchSelectionGranularity,
  ): TextOffsetRange {
    const range = this.#touchSelectionRangeAt(position.offset, granularity)
    this.#selectTouchRange({ anchorOffset: range.start, headOffset: range.end }, 'before')
    return range
  }

  #extendTouchSelection(
    anchor: TextOffsetRange,
    position: VirtualizedTextHitPosition,
    granularity: TouchSelectionGranularity,
  ): void {
    const head = this.#touchSelectionRangeAt(position.offset, granularity)
    const ends = mouseSelectionEnds(anchor, head)
    this.#selectTouchRange(ends, ends.headOffset < ends.anchorOffset ? 'after' : 'before')
  }

  #selectTouchRange(ends: MouseSelectionEnds, affinity: SelectionAffinity): void {
    const session = this.session
    if (!session) return
    this.options.el.ownerDocument.getSelection()?.removeAllRanges()
    this.#applyPointerSelection(session, ends, 'input.touchSelection', nowMs(), affinity, 'touch')
  }

  readonly #touchSelectionListeners = new Set<(event: EditorTouchSelectionEvent) => void>()

  onDidTouchSelection(listener: (event: EditorTouchSelectionEvent) => void): { dispose(): void } {
    this.#touchSelectionListeners.add(listener)
    return {
      dispose: () => {
        this.#touchSelectionListeners.delete(listener)
      },
    }
  }

  #notifyTouchSelection(
    phase: TouchSelectionPhase,
    kind: TouchSelectionGranularity | null,
    point?: EditorTouchSelectionAnchor,
  ): void {
    if (this.#touchSelectionListeners.size === 0) return
    const event: EditorTouchSelectionEvent = {
      phase,
      kind,
      selections: resolveViewSelections(this.session),
      anchor: phase === 'cancel' ? null : (this.touchSelectionAnchor() ?? point ?? null),
    }
    for (const listener of this.#touchSelectionListeners) listener(event)
  }

  touchSelectionAnchor(): EditorTouchSelectionAnchor | null {
    const selection = primaryResolvedSelection(this.session)
    if (!selection) return null
    const range = this.options.view.createRange(selection.startOffset, selection.endOffset, {
      scrollIntoView: false,
    })
    const rect = range?.getBoundingClientRect()
    if (!rect) return null
    return { x: (rect.left + rect.right) / 2, y: rect.top, bottom: rect.bottom }
  }

  private handleMouseDown = (event: MouseEvent): void => {
    if (!this.session) return
    const touchPressClaimed = this.touchSelection.consumeMousePress()
    this.#pressClaimed = event.defaultPrevented
    if (this.#pressClaimed) return
    this.#pressClaimed = touchPressClaimed ?? this.options.claimPress(event)
    if (this.#pressClaimed) {
      event.preventDefault()
      return
    }
    if (this.touchSelection.ownsMouseEvent) {
      event.preventDefault()
      return
    }

    if (this.browser.extendsPageSelection(event)) return
    this.options.view.focusInput()
    if (event.detail >= 4) {
      this.#selectFullDocument(event, 'input.quadClick')
      return
    }

    const position = this.options.view.textPositionFromPoint(event.clientX, event.clientY)
    if (!position) return
    this.options.beginPointerJump?.()

    // Alt on its own already means "another cursor here", so the rectangle takes the pair.
    if (event.altKey && event.shiftKey) {
      this.#startMouseSelectionDrag(event, position, 'column')
      return
    }

    if (event.detail === 3) {
      this.#startMouseSelectionDrag(event, position, 'line')
      return
    }

    if (event.detail === 2) {
      this.#startMouseSelectionDrag(event, position, 'word')
      return
    }

    if (event.altKey) {
      this.#addCursorAtPosition(event, position)
      return
    }

    if (this.#startMouseTextMoveDrag(event, position)) return

    this.#startMouseSelectionDrag(event, position, 'char')
  }

  #addCursorAtPosition(event: MouseEvent, position: VirtualizedTextHitPosition): void {
    const session = this.session
    if (!session) return
    if (event.button !== 0) return
    if (event.detail !== 1) return

    const start = eventStartMs(event)
    event.preventDefault()
    const change = session.addSelection(position.offset, position.offset, {
      affinity: position.affinity,
    })
    this.browser.syncSessionSelectionHighlight()
    this.browser.markSessionSelectionForNextInput()
    this.editing.applyChange(change, 'input.addCursor', start, {
      syncDomSelection: false,
    })
  }

  /**
   * Arms a drag over the pressed point.
   *
   * Shift keeps the anchor the previous press laid down instead of laying down a new one, which is
   * the whole of extending by click: only the head moves, and a run begun on a word or a line goes
   * on selecting whole words or lines in either direction.
   */
  #startMouseSelectionDrag(
    event: MouseEvent,
    position: VirtualizedTextHitPosition,
    granularity: MouseSelectionGranularity,
  ): void {
    const session = this.session
    if (!session) return
    if (event.button !== 0) return

    const { offset } = position
    const head = this.#offsetRangeAt(offset, granularity)
    const anchor = event.shiftKey
      ? this.#mouseSelectionExtendAnchor()
      : this.#mouseSelectionAnchorAt(position, head, granularity)
    if (!anchor) return

    const start = eventStartMs(event)
    event.preventDefault()
    this.options.view.focusInput()
    this.#mouseSelectionAnchor = anchor
    const drag: MouseSelectionDrag = {
      anchor,
      granularity,
      head: position,
      clientX: event.clientX,
      clientY: event.clientY,
    }
    this.#mouseSelectionDrag = drag
    this.browser.transitionInputState({ type: 'mouse-selection-start' })
    this.options.el.ownerDocument.addEventListener('mousemove', this.#updateMouseSelectionDrag)
    this.options.el.ownerDocument.addEventListener('mouseup', this.#finishMouseSelectionDrag)
    if (granularity === 'column') {
      this.#startColumnSelection(session, offset, start)
      return
    }

    // A press that only drops the caret somewhere has nothing to show until it moves or lifts, and
    // committing here would spend a selection change on every click.
    if (granularity === 'char' && !event.shiftKey) {
      this.browser.syncCustomSelectionHighlight(offset, offset, position.affinity)
      return
    }

    const ends = this.#mouseSelectionEndsForDrag(drag)
    this.#applyPointerSelection(
      session,
      ends,
      mouseSelectionTimingName(granularity),
      start,
      this.#mouseSelectionAffinity(drag, ends),
      'mouse',
    )
  }

  #mouseSelectionAnchorAt(
    position: VirtualizedTextHitPosition,
    range: TextOffsetRange,
    granularity: MouseSelectionGranularity,
  ): MouseSelectionAnchor {
    const bidi =
      granularity === 'char' ? this.options.view.createBidiSelectionAnchor(position) : null
    return { range, bidi }
  }

  #offsetRangeAt(offset: number, granularity: MouseSelectionGranularity): TextOffsetRange {
    if (granularity === 'char' || granularity === 'column') return { start: offset, end: offset }

    const line = readLineAt(this.session, offset)
    if (!line) return { start: offset, end: offset }
    if (granularity === 'line') return { start: line.start, end: line.start + line.text.length }

    const word = wordRangeAtOffset(line.text, offset - line.start)
    return { start: line.start + word.start, end: line.start + word.end }
  }

  /**
   * What a shift-click pivots on. The range the last press anchored to holds only while the live
   * selection is still anchored there: Select All or a Shift+Arrow run has re-anchored it since and
   * owes that press nothing, so extending falls back to the end the selection is anchored by —
   * never the end the caret happens to sit at.
   */
  #mouseSelectionExtendAnchor(): MouseSelectionAnchor | null {
    const primary = primaryResolvedSelection(this.session)
    if (!primary) return null

    const remembered = this.#mouseSelectionAnchor
    if (
      remembered &&
      (primary.anchorOffset === remembered.range.start ||
        primary.anchorOffset === remembered.range.end)
    ) {
      return remembered
    }

    return {
      range: { start: primary.anchorOffset, end: primary.anchorOffset },
      bidi: null,
    }
  }

  #applyPointerSelection(
    session: DocumentSession,
    ends: MouseSelectionEnds,
    timingName: string,
    start: number,
    affinity: SelectionAffinity,
    owner: 'touch' | 'mouse',
  ): void {
    const change = session.setSelection(ends.anchorOffset, ends.headOffset, { affinity })
    if (owner === 'touch')
      this.touchSelection.acceptSelection(session, session.getSnapshot(), session.getSelections())
    this.browser.syncCustomSelectionHighlight(ends.anchorOffset, ends.headOffset, affinity)
    this.browser.markSessionSelectionForNextInput()
    this.editing.applyChange(change, timingName, start, { syncDomSelection: false })
  }

  #mouseSelectionAffinity(drag: MouseSelectionDrag, ends: MouseSelectionEnds): SelectionAffinity {
    if (drag.granularity === 'char') return drag.head.affinity
    if (ends.headOffset < ends.anchorOffset) return 'after'
    if (ends.headOffset > ends.anchorOffset) return 'before'
    return drag.head.affinity
  }

  #startColumnSelection(session: DocumentSession, offset: number, start: number): void {
    // A press lays down a rectangle of its own rather than continuing the one the keyboard was
    // pushing around: it is anchored where the caret already is and spans out to the pointer.
    this.#columnSelection.reset()
    this.#commitColumnSelection(session, offset, start)
  }

  #updateColumnSelection(session: DocumentSession, offset: number): void {
    if (!this.#columnSelection.moveTo(session, offset)) return

    this.browser.syncSessionSelectionHighlight()
    this.browser.markSessionSelectionForNextInput()
    this.options.notifyViewContributions('selection', null)
  }

  #commitColumnSelection(session: DocumentSession, offset: number, start: number): void {
    const applied = this.#columnSelection.moveTo(session, offset)
    if (!applied) return

    this.browser.syncSessionSelectionHighlight()
    this.browser.markSessionSelectionForNextInput()
    // No reveal: the corner the pointer is holding is already the part of the document the user is
    // looking at, and scrolling to it would drag the text out from under the drag.
    this.editing.applyChange(applied.change, 'input.columnSelection', start, {
      syncDomSelection: false,
    })
  }

  applyColumnSelectionCommand(command: EditorCommandId, context: EditorCommandContext): boolean {
    const session = this.session
    if (!session) return false

    const applied = this.#columnSelection.moveByCommand(session, command)
    if (!applied) return false

    this.browser.syncSessionSelectionHighlight()
    this.browser.markSessionSelectionForNextInput()
    const start = context.event ? eventStartMs(context.event) : nowMs()
    this.editing.applyChange(applied.change, 'input.columnSelection', start, {
      revealOffset: applied.revealOffset,
      syncDomSelection: false,
    })
    return true
  }

  #updateMouseSelectionDrag = (event: MouseEvent): void => {
    if (!this.#mouseSelectionDrag) return
    if (!this.session) return

    event.preventDefault()
    this.#mouseSelectionDrag.clientX = event.clientX
    this.#mouseSelectionDrag.clientY = event.clientY
    this.browser.withDragHiddenInputSuppressed(() => {
      this.#updateMouseSelectionFromDragPoint()
      this.#updateMouseSelectionAutoScroll()
    })
  }

  #finishMouseSelectionDrag = (event: MouseEvent): void => {
    const drag = this.#mouseSelectionDrag
    const session = this.session
    if (!drag || !session) {
      this.#stopMouseSelectionDrag()
      return
    }

    // A release can arrive from over the gutter, a scrollbar, or past the last line, where a hit
    // test answers with an offset the pointer never visited.
    const { granularity, head } = drag
    event.preventDefault()
    this.#stopMouseSelectionDrag('finish')

    const start = nowMs()
    if (granularity === 'column') {
      this.#commitColumnSelection(session, head.offset, start)
      this.browser.flushHiddenInputIfStale()
      this.options.finishPointerJump?.()
      return
    }

    const ends = this.#mouseSelectionEndsForDrag(drag)
    const affinity = this.#mouseSelectionAffinity(drag, ends)
    this.#rememberMouseSelectionAnchor(drag, ends.anchorOffset)
    const change = session.setSelection(ends.anchorOffset, ends.headOffset, {
      affinity,
    })
    const syncDomSelection = ends.anchorOffset === ends.headOffset
    this.browser.syncCustomSelectionHighlight(ends.anchorOffset, ends.headOffset, affinity)
    this.browser.markSessionSelectionForNextInput()
    this.editing.applyChange(change, 'input.selection', start, { syncDomSelection })
    this.options.finishPointerJump?.()
  }

  /**
   * Takes a press that landed inside the selection, so that dragging carries the selected text
   * instead of throwing the selection away and starting a new one.
   *
   * Only the interior counts: a press on either edge is how a selection is grown by dragging, and
   * text that is only one character wide has no interior to grab. Several cursors have no one run to
   * carry, and a read-only document cannot take the text back out again.
   */
  #startMouseTextMoveDrag(event: MouseEvent, position: VirtualizedTextHitPosition): boolean {
    if (event.button !== 0) return false
    if (event.detail !== 1) return false
    if (event.shiftKey) return false
    if (!this.options.canEditDocument()) return false

    const resolved = resolvedSelections(this.session)
    const primary = resolved.length === 1 ? resolved[0] : undefined
    if (!primary) return false
    const { offset } = position
    if (offset <= primary.startOffset || offset >= primary.endOffset) return false

    event.preventDefault()
    this.options.view.focusInput()
    this.#mouseTextMoveDrag = {
      drop: null,
      moved: false,
      press: position,
      source: { start: primary.startOffset, end: primary.endOffset },
      sourceAffinity: primary.affinity,
      sourceReversed: primary.reversed,
    }
    this.browser.transitionInputState({ type: 'mouse-selection-start' })
    this.options.el.ownerDocument.addEventListener('mousemove', this.#updateMouseTextMoveDrag)
    this.options.el.ownerDocument.addEventListener('mouseup', this.#finishMouseTextMoveDrag)
    return true
  }

  #updateMouseTextMoveDrag = (event: MouseEvent): void => {
    const drag = this.#mouseTextMoveDrag
    if (!drag) return

    event.preventDefault()
    const position = this.options.view.textPositionFromPoint(event.clientX, event.clientY)
    if (!position) return

    drag.moved =
      drag.moved ||
      position.offset !== drag.press.offset ||
      position.affinity !== drag.press.affinity
    drag.drop =
      position.offset > drag.source.start && position.offset < drag.source.end ? null : position
    this.browser.withDragHiddenInputSuppressed(() => {
      this.#showTextMoveDropCaret(drag)
    })
  }

  #finishMouseTextMoveDrag = traceInput(
    (run) => this.options.runInOperation(run),
    'input.finishMouseTextMoveDrag',
    (event: MouseEvent): void => {
      const drag = this.#mouseTextMoveDrag
      const session = this.session
      if (!drag || !session) {
        this.#stopMouseTextMoveDrag()
        return
      }

      event.preventDefault()
      this.#stopMouseTextMoveDrag('finish')
      const start = eventStartMs(event)
      if (!drag.moved) {
        this.#collapseSelectionToPosition(session, drag.press, start)
        this.options.finishPointerJump?.()
        return
      }

      this.options.cancelPointerJump?.()

      // The modifier is read here rather than at the press, because it can be taken up or let go at
      // any point while the text is in flight and what it says at the release is the user's answer.
      const move =
        drag.drop === null
          ? null
          : mouseTextMove(
              drag.source,
              readPieceTableTextRange(session.getSnapshot(), drag.source.start, drag.source.end),
              drag.drop.offset,
              event.altKey || event.ctrlKey,
            )
      if (!move) {
        this.browser.syncSessionSelectionHighlight()
        return
      }

      const selection = mouseTextMoveSelection(drag, move.selection)
      const change = session.applyEdits(move.edits, { selections: [selection] })
      this.browser.syncCustomSelectionHighlight(
        selection.anchor,
        selection.head,
        selection.affinity,
      )
      this.browser.markSessionSelectionForNextInput()
      this.editing.applyChange(change, 'input.dragText', start, {
        revealOffset: selection.head,
        syncDomSelection: false,
      })
    },
  )

  #showTextMoveDropCaret(drag: MouseTextMoveDrag): void {
    // With nowhere to drop, the selection comes back: the run is still where it was, and a caret
    // sitting inside it would claim otherwise.
    if (drag.drop === null) {
      this.browser.syncSessionSelectionHighlight()
      return
    }

    this.browser.syncCustomSelectionHighlight(
      drag.drop.offset,
      drag.drop.offset,
      drag.drop.affinity,
    )
  }

  #collapseSelectionToPosition(
    session: DocumentSession,
    position: VirtualizedTextHitPosition,
    start: number,
  ): void {
    const change = session.setSelection(position.offset, position.offset, {
      affinity: position.affinity,
    })
    this.browser.syncCustomSelectionHighlight(position.offset, position.offset, position.affinity)
    this.browser.markSessionSelectionForNextInput()
    this.editing.applyChange(change, 'input.selection', start, { syncDomSelection: true })
  }

  #stopMouseTextMoveDrag(reason: 'cancel' | 'finish' = 'cancel', flush = true): void {
    const hadDrag = this.#mouseTextMoveDrag !== null
    this.#mouseTextMoveDrag = null
    this.options.el.ownerDocument.removeEventListener('mousemove', this.#updateMouseTextMoveDrag)
    this.options.el.ownerDocument.removeEventListener('mouseup', this.#finishMouseTextMoveDrag)
    if (!hadDrag) return

    if (reason === 'cancel') this.options.cancelPointerJump?.()
    this.browser.transitionInputState({ type: 'mouse-selection-finish' })
    if (flush && reason === 'cancel') this.browser.flushHiddenInputIfStale()
  }

  #stopMouseSelectionDrag(reason: 'cancel' | 'finish' = 'cancel', flush = true): void {
    const hadDrag = this.#mouseSelectionDrag !== null
    this.#mouseSelectionDrag = null
    this.#stopMouseSelectionAutoScroll()
    this.options.el.ownerDocument.removeEventListener('mousemove', this.#updateMouseSelectionDrag)
    this.options.el.ownerDocument.removeEventListener('mouseup', this.#finishMouseSelectionDrag)
    if (!hadDrag) return

    if (reason === 'cancel') this.options.cancelPointerJump?.()
    this.browser.transitionInputState({
      type: reason === 'finish' ? 'mouse-selection-finish' : 'mouse-selection-cancel',
    })
    if (flush && reason === 'cancel') this.browser.flushHiddenInputIfStale()
  }

  #updateMouseSelectionFromDragPoint(): void {
    const drag = this.#mouseSelectionDrag
    const session = this.session
    if (!drag || !session) return

    const position = this.#mouseSelectionPositionFromPoint(drag.clientX, drag.clientY, drag.head)
    drag.head = position
    const { offset } = position
    if (drag.granularity === 'column') {
      this.#updateColumnSelection(session, offset)
      return
    }

    const ends = this.#mouseSelectionEndsForDrag(drag)
    const affinity = this.#mouseSelectionAffinity(drag, ends)
    this.browser.syncCustomSelectionHighlight(ends.anchorOffset, ends.headOffset, affinity)
    session.setSelection(ends.anchorOffset, ends.headOffset, { affinity })
    this.options.notifyViewContributions('selection', null)
    if (ends.anchorOffset === ends.headOffset) {
      this.browser.markDomSelectionForNextInput()
      return
    }

    this.browser.markSessionSelectionForNextInput()
  }

  #mouseSelectionEndsForDrag(drag: MouseSelectionDrag): MouseSelectionEnds {
    const head = this.#offsetRangeAt(drag.head.offset, drag.granularity)
    const bidi = drag.granularity === 'char' ? drag.anchor.bidi : null
    if (!bidi) return mouseSelectionEnds(drag.anchor.range, head)

    const anchorOffset = this.options.view.resolveBidiSelectionAnchor(bidi, drag.head)
    return mouseSelectionEnds({ start: anchorOffset, end: anchorOffset }, head)
  }

  #rememberMouseSelectionAnchor(drag: MouseSelectionDrag, anchorOffset: number): void {
    if (drag.granularity !== 'char') return
    const bidi = drag.anchor.bidi
    // A committed alternate twin must not fall back to the raw press after geometry changes.
    const reusableBidi = bidi?.rawOffset === anchorOffset ? bidi : null
    this.#mouseSelectionAnchor = {
      range: { start: anchorOffset, end: anchorOffset },
      bidi: reusableBidi,
    }
  }

  #mouseSelectionPositionFromPoint(
    clientX: number,
    clientY: number,
    fallback: VirtualizedTextHitPosition,
  ): VirtualizedTextHitPosition {
    const position = this.options.view.textPositionFromPoint(clientX, clientY)
    if (position) return position
    return fallback
  }

  #updateMouseSelectionAutoScroll(): void {
    if (!this.#scrollMouseSelection(this.#mouseSelectionAutoScrollDelta())) {
      this.#stopMouseSelectionAutoScroll()
      return
    }

    this.#scheduleMouseSelectionAutoScroll()
  }

  #mouseSelectionAutoScrollDelta(): MouseSelectionAutoScrollDelta {
    const drag = this.#mouseSelectionDrag
    if (!drag) return NO_MOUSE_SELECTION_AUTO_SCROLL

    const rect = this.options.el.getBoundingClientRect()
    return mouseSelectionAutoScrollDelta(
      drag.clientX,
      drag.clientY,
      rect,
      this.options.view.textViewportInsets(),
    )
  }

  /** Answers whether the viewport moved, so a drag held against an edge stops the frame loop. */
  #scrollMouseSelection(delta: MouseSelectionAutoScrollDelta): boolean {
    const { el } = this.options
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
    const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth)
    const nextScrollTop = clamp(el.scrollTop + delta.y, 0, maxScrollTop)
    const nextScrollLeft = clamp(el.scrollLeft + delta.x, 0, maxScrollLeft)
    if (nextScrollTop === el.scrollTop && nextScrollLeft === el.scrollLeft) return false

    el.scrollTop = nextScrollTop
    el.scrollLeft = nextScrollLeft
    this.options.view.setScrollMetrics(el.scrollTop, el.clientHeight, undefined, el.scrollLeft)
    this.#updateMouseSelectionFromDragPoint()
    return true
  }

  #scheduleMouseSelectionAutoScroll(): void {
    if (this.#mouseSelectionAutoScrollFrame !== null) return

    this.#mouseSelectionAutoScrollFrame = scheduleFrame(() => {
      this.#mouseSelectionAutoScrollFrame = null
      if (!this.#mouseSelectionDrag) return
      this.browser.withDragHiddenInputSuppressed(() => {
        this.#updateMouseSelectionAutoScroll()
      })
    })
  }

  #stopMouseSelectionAutoScroll(): void {
    if (this.#mouseSelectionAutoScrollFrame === null) return

    this.#mouseSelectionAutoScrollFrame.cancel()
    this.#mouseSelectionAutoScrollFrame = null
  }

  #selectFullDocument(event: MouseEvent, timingName: string): void {
    const session = this.session
    if (!session) return

    const start = eventStartMs(event)
    event.preventDefault()
    const change = session.setSelection(0, session.getSnapshot().length, { affinity: 'after' })
    this.browser.syncCustomSelectionHighlight(0, session.getSnapshot().length, 'after')
    this.browser.markSessionSelectionForNextInput()
    this.editing.applyChange(change, timingName, start, { syncDomSelection: false })
  }
}

function mouseTextMoveSelection(
  drag: MouseTextMoveDrag,
  range: TextOffsetRange,
): SelectionOffsetsWithAffinity {
  if (drag.sourceReversed) {
    return { anchor: range.end, affinity: drag.sourceAffinity, head: range.start }
  }

  return { anchor: range.start, affinity: drag.sourceAffinity, head: range.end }
}

function mouseSelectionTimingName(granularity: MouseSelectionGranularity): string {
  if (granularity === 'line') return 'input.tripleClick'
  if (granularity === 'word') return 'input.doubleClick'
  return 'input.selection'
}
