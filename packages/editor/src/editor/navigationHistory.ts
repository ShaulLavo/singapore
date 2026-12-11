import { lastAddedSelectionIndex } from '@singapore-editor/core/internals'
import { captureJumpLocation, JumpHistory, type JumpLocation } from './jumpHistory'
import type { DocumentSession } from '@singapore-editor/core'
import type { InputSelectionController } from './input/inputSelectionController'
import type { EditorOperationFlush } from './operation'
import { CursorHistory, sameCursorSelections, type CursorHistoryEntry } from './cursorHistory'
import type { EditorDocumentController } from './documentController'
import type { EditorScrollPosition } from './types'
import type { EditorSelectionRange } from '../plugins'
import type { VirtualizedTextView } from '../virtualization/virtualizedTextView'
import { DocumentSessionChangeKind } from '@singapore-editor/core'

type SetHistorySelections = (
  selections: readonly EditorSelectionRange[],
  timingName: string,
  revealOffset?: number,
  lastAddedIndex?: number,
) => void

export class EditorNavigationHistory {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly input: InputSelectionController,
    private readonly runInOperation: <T>(run: () => T) => T,
    private readonly setSelections: SetHistorySelections,
    private readonly getScrollPosition: () => Required<EditorScrollPosition>,
    private readonly applyScrollPosition: (position: EditorScrollPosition) => void,
  ) {}

  beginPointerJump(): void {
    this.cursorHistoryForSession()
    const location = this.captureJump()
    const session = this.document.session
    this.pendingPointerJump = location && session ? { session, location } : null
  }

  cancelPointerJump(): void {
    this.pendingPointerJump = null
  }

  finishPointerJump(): void {
    this.pendingJump = this.pendingPointerJump
    this.pendingPointerJump = null
    this.recordJumpHistory()
  }

  clearJumps(): void {
    this.jumpHistory.clear()
    this.pendingJump = null
    this.pendingPointerJump = null
  }

  beginOperation(): void {
    // Capture the view before the pass reveals a different caret.
    this.cursorHistoryBefore = this.captureCursorHistoryBefore()
  }

  finishOperation(): void {
    this.cursorHistoryBefore = null
  }

  private readonly jumpHistory = new JumpHistory()

  private pendingJump: {
    readonly session: DocumentSession
    readonly location: JumpLocation
  } | null = null

  private pendingPointerJump: {
    readonly session: DocumentSession
    readonly location: JumpLocation
  } | null = null

  private readonly cursorHistory = new CursorHistory()

  private cursorHistorySession: DocumentSession | null = null

  private cursorHistoryBefore: {
    readonly session: DocumentSession
    readonly entry: CursorHistoryEntry
  } | null = null

  private restoringCursorHistory = false

  /**
   * A pass either moved the carets or changed the text; only the first is a
   * place worth being able to return to, and the second makes every place
   * already recorded meaningless.
   */
  recordCursorHistory(flush: EditorOperationFlush): void {
    // A restore is itself a pass of caret moves. Recording it would make going
    // back and forward the same single step.
    if (this.restoringCursorHistory) return

    const before = this.cursorHistoryBefore
    const history = this.cursorHistoryForSession()
    if (flush.changes.some((pending) => pending.change.edits.length > 0)) {
      history.clear()
      return
    }
    // A pass that swapped the document leaves a reading of the one before it,
    // which addresses nothing here.
    if (!before || before.session !== this.cursorHistorySession) return
    // Plenty of passes flush without moving a caret — a decoration update, a
    // theme change, an arrow key at the end of the document. Recording those
    // spends a step of history that then walks back to where the user already
    // is, and fills the stack with steps that look broken when taken.
    if (sameCursorSelections(before.entry, this.captureCursorHistoryEntry())) return

    history.record(before.entry)
  }

  private cursorHistoryForSession(): CursorHistory {
    // Entries are offsets into one document; against another they address text
    // that has nothing to do with them.
    if (this.cursorHistorySession !== this.document.session) {
      this.cursorHistorySession = this.document.session
      this.cursorHistory.clear()
      this.clearJumps()
    }

    return this.cursorHistory
  }

  private captureCursorHistoryBefore(): {
    readonly session: DocumentSession
    readonly entry: CursorHistoryEntry
  } | null {
    const session = this.document.session
    if (!session) return null

    return { entry: this.captureCursorHistoryEntry(), session }
  }

  private captureCursorHistoryEntry(): CursorHistoryEntry {
    const scrollPosition = this.getScrollPosition()
    const selectionSet = this.document.session?.getSelections()
    return {
      lastAddedIndex: selectionSet ? lastAddedSelectionIndex(selectionSet) : 0,
      scrollLeft: scrollPosition.left,
      scrollTop: scrollPosition.top,
      selections: this.input.resolveViewSelections().map((selection) => ({
        anchor: selection.anchorOffset,
        head: selection.headOffset,
        affinity: selection.affinity,
      })),
    }
  }

  private captureJump(): JumpLocation | null {
    const session = this.document.session
    if (!session) return null
    const cursor = this.captureCursorHistoryEntry()
    const rows = this.view.getState().mountedRows
    const first = rows.find((row) => row.top + row.height > cursor.scrollTop)
    return captureJumpLocation(
      session.getSnapshot(),
      cursor,
      first?.startOffset ?? 0,
      cursor.scrollTop - (first?.top ?? 0),
    )
  }

  beginJump(): void {
    this.cursorHistoryForSession()
    if (this.pendingJump) return
    const location = this.captureJump()
    if (!location || !this.document.session) return
    this.pendingJump = { session: this.document.session, location }
  }

  recordJumpHistory(): void {
    const pending = this.pendingJump
    this.pendingJump = null
    if (!pending || pending.session !== this.document.session) return
    const destination = this.captureJump()
    if (!destination) return
    this.jumpHistory.record(pending.session.getSnapshot(), pending.location, destination)
  }

  applyJumpHistory(direction: 'back' | 'forward'): boolean {
    this.cursorHistoryForSession()
    const current = this.captureJump()
    if (!current || !this.document.session) return false
    const entry = this.jumpHistory.move(this.document.session.getSnapshot(), direction, current)
    if (!entry) return false
    this.runInOperation(() =>
      this.setSelections(entry.selections, 'editor.jumpHistory', undefined, entry.lastAddedIndex),
    )
    this.applyScrollPosition({
      top: this.view.topForOffset(entry.viewportOffset) + entry.topDelta,
      left: entry.scrollLeft,
    })
    return true
  }

  applyCursorHistory(direction: 'undo' | 'redo'): boolean {
    if (!this.document.session) return false

    const current = this.captureCursorHistoryEntry()
    const history = this.cursorHistoryForSession()
    const entry =
      direction === DocumentSessionChangeKind.undo ? history.undo(current) : history.redo(current)
    if (!entry) return false

    const timingName =
      direction === DocumentSessionChangeKind.undo ? 'editor.cursorUndo' : 'editor.cursorRedo'
    this.restoringCursorHistory = true
    try {
      this.runInOperation(() => {
        this.setSelections(entry.selections, timingName, undefined, entry.lastAddedIndex)
      })
    } finally {
      this.restoringCursorHistory = false
      // An enclosing pass has now walked the stack rather than moved the caret
      // once, so where it started is not a place to be handed back to.
      this.cursorHistoryBefore = null
    }
    // After the pass, so the recorded position is the one that survives rather
    // than whatever settling the restored carets scrolled the view to.
    this.applyScrollPosition({ top: entry.scrollTop, left: entry.scrollLeft })
    return true
  }
}
