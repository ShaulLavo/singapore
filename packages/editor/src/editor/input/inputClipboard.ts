import type { DocumentSession, DocumentSessionChange } from '@singapore-editor/core'
import { nowMs } from '@singapore-editor/core/internals'
import { normalizeLineEndings, readPieceTableTextRange } from '@singapore-editor/textbuffer'
import type { EditorPasteContext, EditorPasteTarget } from '../../plugins'
import { pasteHandlerMatchesTypes } from './pasteHandlers'
import {
  applyDistributedPaste,
  applyMetadataPaste,
  applyPasteText,
  selectionClipboardPayload,
  type ClipboardPayload,
} from './clipboardEdits'
import { asyncClipboard, readAsyncClipboard, writeAsyncClipboard } from './asyncClipboard'
import { readRichTextFont, richTextForCopy } from '../editing/richText'
import {
  readClipboardPayload,
  writeClipboardPayload,
  type ClipboardMetadata,
  type ClipboardReadPayload,
} from '../editing/clipboardMetadata'
import { editActionForCommand } from '../editing/editActions'
import type { SessionChangeOptions } from '../editorUtils'
import { eventStartMs, mergeChangeTimings } from '../timing'
import type { EditorCommandContext } from '../commands'
import type { InputEditing } from './inputEditing'
import { type BrowserInput, canTypeText, traceInput } from './browserInput'
import type { InputSelectionControllerOptions } from './inputSelectionOptions'
import {
  mappedEditSelections,
  resolvedSelections,
  primarySelectionHeadOffset,
} from './inputSelectionReads'
import { ClipboardCommand } from './inputCommands'

const CANCELLED_TRANSFER = Symbol('paste target changed')

type InputClipboardOptions = Pick<
  InputSelectionControllerOptions,
  | 'el'
  | 'getSession'
  | 'trackInputTarget'
  | 'view'
  | 'getSyntaxTokens'
  | 'getEditorTheme'
  | 'getPasteHandlers'
  | 'getLanguageId'
  | 'tabSize'
  | 'canEditDocument'
  | 'acceptsText'
  | 'runInOperation'
>

export class InputClipboard {
  readonly #nodeConstructor: typeof Node | undefined

  constructor(
    private readonly options: InputClipboardOptions,
    private readonly browser: Pick<
      BrowserInput,
      | 'flushHiddenInputIfStale'
      | 'isInputFocused'
      | 'markSessionSelectionForNextInput'
      | 'selectionChangeBeforeEdit'
      | 'selectionLeavesEditor'
      | 'syncCustomSelectionHighlight'
      | 'syncSessionSelectionHighlight'
      | 'transitionInputState'
    >,
    private readonly editing: Pick<
      InputEditing,
      'applyChange' | 'mirrorSelectionDelete' | 'mirroredEdit'
    >,
  ) {
    this.#nodeConstructor = options.el.ownerDocument.defaultView?.Node
  }

  install(): void {
    const { el } = this.options
    el.addEventListener('beforecopy', this.#handleBeforeCopy)
    el.addEventListener('copy', this.#handleCopy)
    el.addEventListener('cut', this.#handleCut)
    el.addEventListener('dragover', this.#handleDragOver)
    el.addEventListener('dragleave', this.#handleDragLeave)
    el.addEventListener('drop', this.#handleDrop)
    el.addEventListener('paste', this.#handlePaste)
  }

  dispose(): void {
    const { el } = this.options
    el.removeEventListener('beforecopy', this.#handleBeforeCopy)
    el.removeEventListener('copy', this.#handleCopy)
    el.removeEventListener('cut', this.#handleCut)
    el.removeEventListener('dragover', this.#handleDragOver)
    el.removeEventListener('dragleave', this.#handleDragLeave)
    el.removeEventListener('drop', this.#handleDrop)
    el.removeEventListener('paste', this.#handlePaste)
  }

  private get session(): DocumentSession | null {
    return this.options.getSession()
  }

  applyClipboardCommand(command: 'copy' | 'cut' | 'paste', context: EditorCommandContext): boolean {
    if (!this.session) return false
    // The browser owns native shortcuts. Only the cut or paste event may ask a text gate.
    const event = context.event
    const nativeKeys = { copy: 'c', cut: 'x', paste: 'v' } as const
    const nativeKey = nativeKeys[command]
    if (
      event?.key.toLowerCase() === nativeKey &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey
    )
      return true
    if (command !== ClipboardCommand.copy && !canTypeText(this.options)) return false
    if (command !== ClipboardCommand.paste && !this.#clipboardPayload()) return false
    if (asyncClipboard(this.options.el.ownerDocument.defaultView, command)) {
      void this.#runClipboardAction(command)
      return true
    }
    return this.#execDocumentClipboardCommand(command)
  }

  selectedText(): string {
    return this.#clipboardPayload()?.text ?? ''
  }

  async applyClipboardAction(action: 'copy' | 'cut' | 'paste'): Promise<void> {
    if (action !== ClipboardCommand.copy && !canTypeText(this.options)) return
    await this.#runClipboardAction(action)
  }

  #execDocumentClipboardCommand(command: 'copy' | 'cut' | 'paste'): boolean {
    this.options.view.focusInput()
    const document = this.options.el.ownerDocument
    return typeof document.execCommand === 'function' && document.execCommand(command)
  }

  async #runClipboardAction(action: 'copy' | 'cut' | 'paste'): Promise<boolean> {
    const session = this.session
    if (!session) return false
    const payload = action === ClipboardCommand.paste ? null : this.#clipboardPayload()
    if (action !== ClipboardCommand.paste && !payload) return false

    const window = this.options.el.ownerDocument.defaultView
    const clipboard = asyncClipboard(window, action)
    if (!clipboard) return this.#execDocumentClipboardCommand(action)

    const current = this.options.trackInputTarget(session)
    try {
      const pasted =
        action === ClipboardCommand.paste ? await readAsyncClipboard(window, clipboard) : null
      if (payload && action !== ClipboardCommand.paste) {
        await writeAsyncClipboard(window, clipboard, action, payload, () =>
          this.#richTextHtml(payload),
        )
      }
      if (!current()) return false
      if (action === ClipboardCommand.copy) return true
      if (!canTypeText(this.options)) return false
      if (pasted)
        return this.options.runInOperation(() => this.#commitPaste(session, pasted, nowMs()))
      if (action === ClipboardCommand.paste) return this.#execDocumentClipboardCommand(action)
      this.options.runInOperation(() => {
        let change: DocumentSessionChange
        if (payload?.metadata.pasteOnNewLine) change = this.#deleteCaretLines(session)
        else change = this.editing.mirrorSelectionDelete(session) ?? session.deleteSelection()
        this.browser.markSessionSelectionForNextInput()
        this.editing.applyChange(change, `input.clipboard.${action}`, nowMs())
      })
      return true
    } catch {
      // Fall back to execCommand when Async Clipboard is unavailable or denied, if state still matches.
      if (!current()) return false
    }

    return this.#execDocumentClipboardCommand(action)
  }

  #handlePaste = traceInput(
    (run) => this.options.runInOperation(run),
    'input.paste',
    (event: ClipboardEvent): void => {
      const session = this.session
      if (!session) return
      if (!canTypeText(this.options)) {
        event.preventDefault()
        return
      }

      if (!event.clipboardData) return
      if (
        this.#commitPaste(session, readClipboardPayload(event.clipboardData), eventStartMs(event))
      )
        event.preventDefault()
    },
  )

  #commitPaste(session: DocumentSession, payload: ClipboardReadPayload, start: number): boolean {
    const { data, text, metadata } = payload
    if (text.length === 0 && !this.#hasPasteHandlerForTransfer(data)) return false

    const selectionChange = this.browser.selectionChangeBeforeEdit()
    // After the selection sync above, so a handler reads the carets the paste is actually landing
    // on rather than the ones the last gesture left in the session.
    const handled = this.#handledPasteFragments(session, data, text, metadata !== null, 'paste')
    // Consume a cancelled gesture too. A native fallback would paste into the replacement.
    if (handled === CANCELLED_TRANSFER) return true
    this.browser.transitionInputState({ text, type: 'paste-pending' })
    const pasted = handled?.join('') ?? text
    const fallbackTextChange =
      !handled && text.length > 0 ? this.#applyPaste(session, text, metadata) : null
    const textChange = handled
      ? applyDistributedPaste(session, handled, resolvedSelections(session))
      : fallbackTextChange
    this.browser.transitionInputState({ type: 'transaction-committed' })
    // Every handler passed on a payload that had no text of its own, so the gesture inserts
    // nothing; the selection the sync above corrected is still worth announcing.
    const change = textChange ? mergeChangeTimings(textChange, selectionChange) : selectionChange
    if (change) {
      this.editing.applyChange(change, 'input.paste', start, {
        revealBlock: pasteRevealBlock(pasted),
        revealOffset: primarySelectionHeadOffset(change),
      })
    }
    return true
  }

  /**
   * Whether anything registered would even look at this transfer.
   *
   * Asked before the paste is committed to, because the alternative to a handler here is doing
   * nothing at all: a transfer with no text is not a paste unless someone can read it.
   */
  #hasPasteHandlerForTransfer(transfer: EditorPasteContext['dataTransfer'] | null): boolean {
    if (!transfer) return false
    const types = transfer.types ?? []
    return this.options
      .getPasteHandlers()
      .some((handler) => pasteHandlerMatchesTypes(handler, types))
  }

  /**
   * The text each caret takes according to whoever claimed the paste, or null for the plain path.
   *
   * The first handler to answer takes it: a claim says this payload means something other than its
   * text, and the order the handlers arrive in already says whose reading of it wins. A list that
   * does not have one entry per caret is not describing these carets, which is the same reading a
   * carried payload gets refused for in applyPaste.
   */
  #handledPasteFragments(
    session: DocumentSession,
    transfer: EditorPasteContext['dataTransfer'] | null,
    text: string,
    internal: boolean,
    source: EditorPasteContext['source'],
    targets: readonly EditorPasteTarget[] = this.#pasteTargets(session),
  ): readonly string[] | null | typeof CANCELLED_TRANSFER {
    if (this.session !== session) return CANCELLED_TRANSFER
    if (!transfer) return null

    const handlers = this.options.getPasteHandlers()
    if (handlers.length === 0) return null

    const types = transfer.types ?? []
    const context: EditorPasteContext = {
      dataTransfer: transfer,
      files: Array.from(transfer.files ?? []),
      internal,
      languageId: this.options.getLanguageId(),
      source,
      targets,
      text,
      types,
    }
    const current = this.options.trackInputTarget(session)
    for (const handler of handlers) {
      if (!pasteHandlerMatchesTypes(handler, types)) continue

      const fragments = handler.handlePaste(context)
      if (!current() || !canTypeText(this.options)) return CANCELLED_TRANSFER
      if (fragments && fragments.length === targets.length) return fragments
    }

    return null
  }

  #pasteTargets(session: DocumentSession): readonly EditorPasteTarget[] {
    const snapshot = session.getSnapshot()
    return resolvedSelections(session).map((selection) => ({
      end: selection.endOffset,
      start: selection.startOffset,
      text: readPieceTableTextRange(snapshot, selection.startOffset, selection.endOffset),
    }))
  }

  /**
   * Claims a drag while it is over the text.
   *
   * A browser delivers a drop only to an element that has claimed the drag on its way past, and
   * nothing here is natively a drop target — so without this the handler below never runs at all,
   * and the pointer reads as "no drop" the whole way across the editor. A document that cannot be
   * edited leaves the drag unclaimed rather than accepting one it would then have to discard.
   */
  #handleDragOver = (event: DragEvent): void => {
    if (!this.session) return
    // Hover only places a cursor. A text gate belongs to the drop itself.
    if (!this.options.canEditDocument()) return

    event.preventDefault()
    // Text arriving from outside brings no cursor of its own, so the editor lends it one: without a
    // mark on the spot the pointer has picked out, a drop is aimed by guesswork.
    const position = this.options.view.textPositionFromPoint(event.clientX, event.clientY)
    if (position) {
      this.browser.syncCustomSelectionHighlight(position.offset, position.offset, position.affinity)
    }
    // Never `move`: the text belongs to whatever the drag came from, and telling that source to take
    // it away is a deletion in a document this editor does not own.
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }

  /** Gives the caret back to the selection once a drag the editor was aiming for goes elsewhere. */
  #handleDragLeave = (event: DragEvent): void => {
    if (!this.session) return
    // Crossing between the rows inside the editor leaves each of them in turn, and the drag has not
    // gone anywhere.
    if (
      this.#nodeConstructor &&
      event.relatedTarget instanceof this.#nodeConstructor &&
      this.options.el.contains(event.relatedTarget)
    )
      return

    this.browser.syncSessionSelectionHighlight()
  }

  #handleDrop = traceInput(
    (run) => this.options.runInOperation(run),
    'input.handleDrop',
    (event: DragEvent): void => {
      const session = this.session
      if (!session) return

      event.preventDefault()
      if (!canTypeText(this.options)) {
        if (session === this.session) this.browser.syncSessionSelectionHighlight()
        return
      }

      // Normalized for the same reason as the pasted payload above.
      const transfer = event.dataTransfer ?? null
      const text = normalizeLineEndings(dropPlainText(event))
      if (text.length === 0 && !this.#hasPasteHandlerForTransfer(transfer)) {
        // The drag was claimed on its way across the text, whatever it turned out to be carrying, and
        // claiming it put a caret under the pointer to aim the drop with. Nothing else takes that
        // caret back down: the drop element is the one element a browser never fires dragleave at,
        // so a drop that inserts nothing would leave the caret standing where the pointer left it
        // while the selection it is drawn instead of is somewhere else entirely.
        this.browser.syncSessionSelectionHighlight()
        return
      }

      const position = this.options.view.textPositionFromPoint(event.clientX, event.clientY)
      if (!position) {
        this.browser.syncSessionSelectionHighlight()
        return
      }

      const { offset } = position
      // Handlers read a drop as they read a paste, so a dragged file row can land as a mention.
      const handled = this.#handledPasteFragments(session, transfer, text, false, 'drop', [
        { start: offset, end: offset, text: '' },
      ])
      if (handled === CANCELLED_TRANSFER) {
        if (session === this.session) this.browser.syncSessionSelectionHighlight()
        return
      }
      if (!handled && text.length === 0) {
        this.browser.syncSessionSelectionHighlight()
        return
      }

      this.browser.transitionInputState({ text, type: 'drop-pending' })
      const start = eventStartMs(event)
      const selectionChange = session.setSelection(offset, offset, { affinity: position.affinity })
      this.browser.markSessionSelectionForNextInput()
      // After the caret has been put where the text landed, which is the range this insertion runs
      // over: text dropped into a placeholder or a tag name is that name changing like any other.
      const textChange = handled
        ? applyDistributedPaste(session, handled, resolvedSelections(session))
        : (this.editing.mirroredEdit(session, offset, offset, text) ?? session.applyText(text))
      const change = mergeChangeTimings(textChange, selectionChange)
      this.browser.transitionInputState({ type: 'transaction-committed' })
      this.editing.applyChange(change, 'input.drop', start, {
        revealBlock: pasteRevealBlock(text),
        revealOffset: primarySelectionHeadOffset(change),
      })
    },
  )

  #handleBeforeCopy = (event: Event): void => {
    if (this.browser.selectionLeavesEditor()) return
    const selectionChange = this.browser.isInputFocused()
      ? this.browser.selectionChangeBeforeEdit()
      : null
    if (selectionChange) {
      this.editing.applyChange(selectionChange, 'input.nativeSelection', eventStartMs(event))
    }
    this.browser.flushHiddenInputIfStale()
  }

  #handleCopy = (event: ClipboardEvent): void => {
    // A page selection that reaches past the editor is copied whole by the document's handler.
    if (this.browser.selectionLeavesEditor()) return
    const selectionChange = this.browser.isInputFocused()
      ? this.browser.selectionChangeBeforeEdit()
      : null
    if (selectionChange) {
      this.editing.applyChange(selectionChange, 'input.nativeSelection', eventStartMs(event))
    }
    this.browser.flushHiddenInputIfStale()
    const payload = this.#clipboardPayload()
    if (!payload) return
    if (!event.clipboardData) return

    writeClipboardPayload(
      event.clipboardData,
      payload.text,
      payload.metadata,
      this.#richTextHtml(payload),
    )
    event.preventDefault()
  }

  #richTextHtml(payload: ClipboardPayload): string | null {
    return richTextForCopy({
      font: readRichTextFont(this.options.el),
      fragments: payload.fragments,
      theme: this.options.getEditorTheme(),
      tokens: this.options.getSyntaxTokens(),
    })
  }

  /**
   * Cut, which the browser cannot do for us: the element the keystroke lands on holds no document
   * text, so the native gesture has nothing to take away and nothing to remove.
   */
  #handleCut = traceInput(
    (run) => this.options.runInOperation(run),
    'input.handleCut',
    (event: ClipboardEvent): void => {
      const session = this.session
      if (!session) return
      if (!event.clipboardData) return
      if (this.browser.selectionLeavesEditor()) return
      if (!canTypeText(this.options)) {
        event.preventDefault()
        return
      }

      const start = eventStartMs(event)
      const selectionChange = this.browser.selectionChangeBeforeEdit()
      this.browser.flushHiddenInputIfStale()
      const payload = this.#clipboardPayload()
      if (!payload) return

      writeClipboardPayload(event.clipboardData, payload.text, payload.metadata)
      event.preventDefault()
      const change = payload.metadata.pasteOnNewLine
        ? this.#deleteCaretLines(session)
        : (this.editing.mirrorSelectionDelete(session) ?? session.deleteSelection())
      this.editing.applyChange(mergeChangeTimings(change, selectionChange), 'input.cut', start)
    },
  )

  /** Removal half of a cut that took whole lines, including the line-joining terminators. */
  #deleteCaretLines(session: DocumentSession): DocumentSessionChange {
    const action = editActionForCommand(
      'editor.action.deleteLines',
      session.getTextSnapshot(),
      resolvedSelections(this.session),
      { languageId: this.options.getLanguageId(), tabSize: this.options.tabSize },
    )
    return session.applyEdits(action.edits, {
      selections:
        action.selections && mappedEditSelections(session, action.selections, action.edits),
    })
  }

  #applyPaste(
    session: DocumentSession,
    text: string,
    metadata: ClipboardMetadata | null,
  ): DocumentSessionChange {
    const resolved = resolvedSelections(session)
    const distributed = applyMetadataPaste(session, text, metadata, resolved)
    if (distributed) return distributed

    // A payload pasted over a placeholder is that placeholder being filled in, by a gesture rather
    // than a keystroke; the copies of it have to be rewritten from the text it leaves behind either
    // way, and an unmirrored paste takes their anchors with it.
    const only = resolved.length === 1 ? resolved[0] : null
    const mirrored = only
      ? this.editing.mirroredEdit(session, only.startOffset, only.endOffset, text)
      : null

    return mirrored ?? applyPasteText(session, text)
  }

  #clipboardPayload(): ClipboardPayload | null {
    const session = this.session
    if (!session) return null
    return selectionClipboardPayload(session, resolvedSelections(this.session))
  }
}

function pasteRevealBlock(text: string): SessionChangeOptions['revealBlock'] {
  if (text.includes('\n') || text.includes('\r')) return 'end'
  return 'nearest'
}

function dropPlainText(event: DragEvent): string {
  const transfer = event.dataTransfer
  if (!transfer) return ''

  const plainText = transfer.getData('text/plain')
  if (plainText.length > 0) return plainText
  return transfer.getData('text')
}
