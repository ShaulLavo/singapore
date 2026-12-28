import { beforeInputText, DeleteInput, isCompositionInput } from './domInput'
import {
  recordCompositionCommit,
  trackCompositionTarget,
  type CompositionTarget,
} from './compositionTarget'
import { isTextareaElement } from '../../dom'
import { registerSelectionCopySource, selectionLeavesElement } from '../editing/selectionCopy'
import {
  resolveSelection,
  type DocumentSession,
  type DocumentSessionChange,
  type EditorWorkScheduler,
  type SelectionAffinity,
  type SelectionSet,
  measureEditorPerformance,
  traceEditorInput,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'
import { nextWorkSchedulerScopeId, nowMs } from '@singapore-editor/core/internals'
import {
  type PieceTableAnchor,
  type PieceTableSnapshot,
  readPieceTableTextRange,
} from '@singapore-editor/textbuffer'
import { clamp } from '../../style-utils'
import { childContainingNode, childNodeIndex, elementBoundaryToTextOffset } from './domBoundary'
import {
  EMPTY_HIDDEN_INPUT_STATE,
  deduceHiddenInputEdit,
  hiddenInputOffsetToDocument,
  isEmptyDeducedInput,
  isIncompleteDeducedInput,
  keyboardFallbackText,
  pagedHiddenInputContent,
  readHiddenInputState,
  textUpdateEdit,
  type DeducedInputEdit,
  type HiddenInputContent,
  type HiddenInputState,
} from '../input'
import type {
  EditorCharacterBoundsUpdateEvent,
  EditorTextUpdateEvent,
} from '../../virtualization/editContext'
import { appendTiming, eventStartMs, mergeChangeTimings } from '../timing'
import {
  createEditorInputState,
  selectionBeforeEditSource,
  shouldCommitCompositionEnd,
  shouldSyncCustomSelectionFromDom,
  shouldSyncSessionSelectionFromDom,
  transitionEditorInputState,
  type EditorInputState,
  type EditorInputStateTransition,
} from './inputState'
import type { EditorCommandContext } from '../commands'
import type { InputEditing } from './inputEditing'
import type { InputSelectionControllerOptions } from './inputSelectionOptions'
import { singleSelection, primaryResolvedSelection } from './inputSelectionReads'
import { EditorSelectionSyncMode } from '../types'

type BrowserInputOptions = Pick<
  InputSelectionControllerOptions,
  | 'el'
  | 'getSession'
  | 'trackInputTarget'
  | 'isPristine'
  | 'view'
  | 'selectionSyncMode'
  | 'getTextSnapshot'
  | 'getSessionOptions'
  | 'notifyChangeWithTiming'
  | 'notifyViewContributions'
  | 'onDidType'
  | 'canEditDocument'
  | 'acceptsText'
  | 'runInOperation'
  | 'workScheduler'
>

/**
 * Maximum sequentially typed UTF-16 code units deferred before rewriting the hidden textarea.
 * Keeps sequential typing bursts off the synchronous textarea DOM mutation path while bounding
 * how far the accessible window can lag behind the document.
 */
const LAZY_HIDDEN_INPUT_MAX_CHARS = 128

/** Delay after sequential typing stops before syncing the deferred hidden textarea window. */
const LAZY_HIDDEN_INPUT_IDLE_FLUSH_MS = 500

const IME_PROCESS_KEY_CODE = 229

type LazyHiddenInputState = {
  /** Collapsed document offset where `#hiddenInputContent` was last written. */
  readonly baseOffset: number
  /** Collapsed document offset after the deferred sequential inserts. */
  readonly expectedOffset: number
  /** Cumulative UTF-16 code units deferred since the last DOM write. */
  readonly drift: number
}

type PendingLazyTypingState = LazyHiddenInputState & {
  readonly snapshot: PieceTableSnapshot
  readonly selections: SelectionSet<PieceTableAnchor>
}

export class BrowserInput {
  readonly #elementConstructor: typeof Element | undefined
  #releaseSelectionCopy: (() => void) | null = null
  #inputState: EditorInputState = createEditorInputState()
  #nativeInputHandlersInstalled = false
  #pendingDocumentSync: { run: () => void; discard: (() => void) | undefined } | null = null
  // What the editor last wrote into the hidden input, which is the other half of every diff: an
  // input event only says the element changed, never what it changed from. Nothing but a write
  // advances it — an event the editor decides not to act on leaves the element holding text it can
  // still be diffed against next time.
  #hiddenInputContent: HiddenInputState = EMPTY_HIDDEN_INPUT_STATE
  #writingInputWindowDepth = 0
  #suppressHiddenInputDuringDrag = false
  #hiddenInputDirty = false
  #hiddenInputLazy: LazyHiddenInputState | null = null
  #pendingLazyTyping: PendingLazyTypingState | null = null
  readonly #hiddenInputKey: string
  /** What a textarea composition replaces in the written window, read when it starts. */
  #compositionRange: { readonly start: number; readonly end: number } | null = null
  #compositionTarget: CompositionTarget | null = null
  #discardedComposition: 'attached' | 'paused' | 'detached' | null = null
  /** The window range an EditContext composition replaces, and where its candidate now ends. */
  #editContextComposition: {
    readonly rangeStart: number
    readonly rangeEnd: number
    readonly spanEnd: number
  } | null = null

  constructor(
    private readonly options: BrowserInputOptions,
    private readonly scheduler: EditorWorkScheduler,
    private readonly editing: Pick<
      InputEditing,
      | 'applyChange'
      | 'applyDeleteCommand'
      | 'applyEditActionCommand'
      | 'applyLineBoundaryDelete'
      | 'applyLineBreak'
      | 'applyTypedText'
      | 'applyKeyboardChange'
      | 'replaceAroundSelections'
    >,
    private readonly onSelectionChanged: (
      session: DocumentSession,
      snapshot: PieceTableSnapshot,
      selections: SelectionSet<PieceTableAnchor>,
    ) => void,
  ) {
    this.#elementConstructor = options.el.ownerDocument.defaultView?.Element
    this.#hiddenInputKey = options.workScheduler
      ? `lazy-hidden-input-flush:${nextWorkSchedulerScopeId(scheduler)}`
      : 'lazy-hidden-input-flush'
  }

  install(): void {
    const { el } = this.options
    this.#releaseSelectionCopy = registerSelectionCopySource(el, (range) =>
      this.#selectionCopyText(range),
    )
    el.addEventListener('beforeinput', this.#handleBeforeInput)
    el.addEventListener('select', this.#syncHiddenInputSelection)
    el.addEventListener('focusin', this.#syncInputOnFocus)
    el.addEventListener('focusout', this.#flushHiddenInputOnBlur)
    el.addEventListener('keydown', this.#holdKeyForComposition, { capture: true })
    el.ownerDocument.addEventListener('keydown', this.#handleKeyDown)
    el.addEventListener('compositionstart', this.#handleCompositionStart)
    el.addEventListener('compositionupdate', this.#handleCompositionUpdate)
    el.addEventListener('compositionend', this.#handleCompositionEnd)
    // A discarded composition may end while the context is detached from the input.
    this.options.view.editContext?.addEventListener(
      'compositionend',
      this.#handleEditContextCompositionEnd,
    )
    el.addEventListener('keyup', this.#syncSessionSelectionFromDom)
    el.addEventListener('mouseup', this.#syncSessionSelectionFromDom)
    el.ownerDocument.addEventListener('selectionchange', this.#syncCustomSelectionFromDom)
  }

  dispose(): void {
    this.releaseDocument()
    const { el } = this.options
    this.#releaseSelectionCopy?.()
    this.#releaseSelectionCopy = null
    this.#uninstallNativeInputHandlers()
    el.removeEventListener('beforeinput', this.#handleBeforeInput)
    el.removeEventListener('select', this.#syncHiddenInputSelection)
    el.removeEventListener('focusin', this.#syncInputOnFocus)
    el.removeEventListener('focusout', this.#flushHiddenInputOnBlur)
    el.removeEventListener('keydown', this.#holdKeyForComposition, { capture: true })
    el.ownerDocument.removeEventListener('keydown', this.#handleKeyDown)
    el.removeEventListener('compositionstart', this.#handleCompositionStart)
    el.removeEventListener('compositionupdate', this.#handleCompositionUpdate)
    el.removeEventListener('compositionend', this.#handleCompositionEnd)
    this.options.view.editContext?.removeEventListener(
      'compositionend',
      this.#handleEditContextCompositionEnd,
    )
    el.removeEventListener('keyup', this.#syncSessionSelectionFromDom)
    el.removeEventListener('mouseup', this.#syncSessionSelectionFromDom)
    el.ownerDocument.removeEventListener('selectionchange', this.#syncCustomSelectionFromDom)
  }

  private get session(): DocumentSession | null {
    return this.options.getSession()
  }

  syncNativeInputHandlers(editable: boolean): void {
    if (editable) {
      this.#installNativeInputHandlers()
      return
    }

    // A read-only textarea can keep its native candidate. Only a detached
    // view or EditContext needs to resume without seeing compositionend.
    if (this.#inputState.compositionActive) this.#discardComposition('paused')
    if (this.#discardedComposition && (this.options.view.editContext || !this.session))
      this.#discardedComposition = 'detached'
    this.#uninstallNativeInputHandlers()
  }

  acceptsTextCommand(): boolean {
    return !this.#nativeCompositionActive && canTypeText(this.options)
  }

  applyNewlineCommand(context: EditorCommandContext): boolean {
    const session = this.session
    if (!session || this.#nativeCompositionActive) return false
    // Consume a cancelled Enter so the browser cannot retry it against a different document.
    if (!canTypeText(this.options)) return context.event !== undefined
    this.#applyKeyboardText(session, '\n', context.event ? eventStartMs(context.event) : nowMs())
    return true
  }

  syncDomSelection(options: { readonly notify?: boolean } = {}): void {
    const session = this.session
    if (!session) return

    const selection = session.getSelections().selections[0]
    if (!selection) return

    const snapshot = session.getSnapshot()
    const resolved = resolveSelection(snapshot, selection)
    const start = clamp(resolved.startOffset, 0, snapshot.length)
    const end = clamp(resolved.endOffset, start, snapshot.length)

    if (this.#hasFocusedExternalElement()) {
      this.syncSessionSelectionHighlight()
      this.#notifySelection(options.notify ?? true)
      return
    }

    if (this.isInputFocused()) {
      this.syncSessionSelectionHighlight()
      this.#notifySelection(options.notify ?? true)
      return
    }

    if (this.options.selectionSyncMode === EditorSelectionSyncMode.none) {
      this.syncSessionSelectionHighlight()
      this.#notifySelection(options.notify ?? true)
      return
    }

    const range = this.options.view.createRange(start, end, { scrollIntoView: false })
    this.#setDomSelectionRange(range, resolved.anchorOffset > resolved.headOffset)
    this.syncSessionSelectionHighlight()
    this.#notifySelection(options.notify ?? true)
  }

  #notifySelection(notify: boolean): void {
    if (notify) this.options.notifyViewContributions('selection', null)
  }

  acceptReconcile(): void {
    if (this.#inputState.compositionActive) {
      this.#discardComposition()
      const input = this.options.view.inputElement
      const focused = input.ownerDocument.activeElement === input
      input.blur()
      if (focused) input.focus({ preventScroll: true })
    }
    this.markSessionSelectionForNextInput()
  }

  // Discarding the edit does not end the native gesture. Its keys still belong to the IME.
  get #nativeCompositionActive(): boolean {
    return (
      this.#inputState.compositionActive ||
      (this.#discardedComposition !== null && this.#discardedComposition !== 'detached')
    )
  }

  #discardComposition(mode: 'attached' | 'paused' = 'attached'): void {
    this.#compositionTarget?.dispose()
    this.#compositionTarget = null
    this.#discardedComposition = this.#nativeInputHandlersInstalled ? mode : 'detached'
    this.#compositionRange = null
    this.#editContextComposition = null
    this.transitionInputState({ type: 'composition-end' })
    this.options.view.setCompositionPreedit('')
  }

  #acceptNativeText(): boolean {
    if (this.#compositionTarget?.current() !== false && canTypeText(this.options)) return true
    // A rejected candidate can still be delivered again at compositionend. For ordinary
    // native edits the browser has already changed its window, so discard that diff now.
    if (this.#inputState.compositionActive) this.#discardComposition()
    else this.#refreshHiddenInputContent({ force: true })
    return false
  }

  #takeCompositionTarget(): CompositionTarget | null {
    const target = this.#compositionTarget
    this.#compositionTarget = null
    this.#discardedComposition = null
    target?.dispose()
    return target?.current() ? target : null
  }

  // A correction may replace text outside the original selection on either input route.
  #compositionReach() {
    const from = this.#editContextComposition?.rangeStart ?? this.#compositionRange?.start
    const to = this.#editContextComposition?.rangeEnd ?? this.#compositionRange?.end
    if (from === undefined || to === undefined) return null
    return {
      before: Math.max(0, this.#hiddenInputContent.selectionStart - from),
      after: Math.max(0, to - this.#hiddenInputContent.selectionEnd),
    }
  }

  syncSessionSelectionHighlight(): void {
    const session = this.session
    if (!session) return

    this.#compositionTarget?.observeSelection()
    const snapshot = session.getSnapshot()
    this.onSelectionChanged(session, snapshot, session.getSelections())
    const selections = session.getSelections().selections.map((selection) => {
      const resolved = resolveSelection(snapshot, selection)
      return {
        anchorOffset: resolved.anchorOffset,
        headOffset: resolved.headOffset,
        affinity: resolved.affinity,
      }
    })
    // Focused textarea writes flush layout; include them before measuring the caret.
    this.#refreshHiddenInputContent()
    this.options.view.setSelections(selections)
  }

  /**
   * Puts the document around the caret into the hidden input, and the caret with it.
   *
   * The element a screen reader is actually pointed at is this one, so an empty element is an
   * editor with nothing to read: no line, no position, no idea what was just selected. Writing the
   * window here — on the one call every selection and every change already funnels through — is
   * also what gives the diff its other half, since the text it compares against has to be the text
   * the browser was handed.
   *
   * Never during a composition, whatever moved: the element is where the candidate being assembled
   * lives, and writing a value or a selection into it takes that candidate away from the reader
   * mid-word — or, worse, leaves it and commits it wherever the write moved the caret to.
   */
  #refreshHiddenInputContent(options: { readonly force?: boolean } = {}): void {
    const session = this.session
    if (!session) return
    if (this.#nativeCompositionActive) return

    if (!options.force && this.#suppressHiddenInputDuringDrag) {
      this.#hiddenInputDirty = true
      this.#clearLazyHiddenInput()
      return
    }

    const snapshot = session.getSnapshot()
    const selectionSet = session.getSelections()
    const selection = selectionSet.selections[0]
    if (!selection) return

    const resolved = resolveSelection(snapshot, selection)
    const pending = this.#pendingLazyTyping
    if (
      !options.force &&
      pending !== null &&
      snapshot === pending.snapshot &&
      selectionSet === pending.selections &&
      selectionSet.selections.length === 1 &&
      resolved.collapsed &&
      resolved.startOffset === pending.expectedOffset
    ) {
      this.#hiddenInputLazy = {
        baseOffset: pending.baseOffset,
        expectedOffset: pending.expectedOffset,
        drift: pending.drift,
      }
      this.#hiddenInputDirty = false
      this.#scheduleLazyHiddenInputFlush()
      return
    }

    this.#clearLazyHiddenInput()
    this.#hiddenInputDirty = false

    const content = pagedHiddenInputContent(snapshot, resolved)
    // Selection setters may synchronously dispatch select while the window is being written.
    this.#writingInputWindowDepth += 1
    try {
      this.#writeInputWindow(content)
    } finally {
      this.#writingInputWindowDepth -= 1
    }
    this.#hiddenInputContent = {
      selectionEnd: content.selectionEnd,
      selectionStart: content.selectionStart,
      value: content.value,
    }
    this.transitionInputState({ type: 'hidden-input-written' })
  }

  #clearLazyHiddenInput(): void {
    this.#hiddenInputLazy = null
    this.#pendingLazyTyping = null
    this.scheduler.cancel(this.#hiddenInputKey)
  }

  #scheduleLazyHiddenInputFlush(): void {
    this.scheduler.schedule({
      key: this.#hiddenInputKey,
      taskClass: 'visible-render',
      delayMs: LAZY_HIDDEN_INPUT_IDLE_FLUSH_MS,
      run: () => {
        if (this.#hiddenInputLazy === null && !this.#hiddenInputDirty) return
        this.#refreshHiddenInputContent({ force: true })
      },
    })
  }

  flushHiddenInputIfStale(): void {
    if (this.#hiddenInputLazy === null && !this.#hiddenInputDirty) return
    this.#refreshHiddenInputContent({ force: true })
  }

  #lazyTypingCaretBefore(session: DocumentSession, inserted: string): number | null {
    if (this.options.view.editContext) return null
    if (!isTextareaElement(this.options.view.inputElement) || !this.isInputFocused()) return null
    if (this.#hiddenInputDirty) return null
    // Only defer single printable ASCII characters while the character immediately before the
    // textarea caret is also single-unit ASCII. Emoji, surrogates, combining sequences, and
    // multi-code-unit runs sync immediately so native delete/autocorrect counts stay aligned.
    if (inserted.length !== 1 || !isPlainAsciiCode(inserted.charCodeAt(0))) return null
    const writtenStart = this.#hiddenInputContent.selectionStart
    if (writtenStart <= 0 || writtenStart !== this.#hiddenInputContent.selectionEnd) {
      return null
    }
    if (!isPlainAsciiCode(this.#hiddenInputContent.value.charCodeAt(writtenStart - 1))) {
      return null
    }

    const primary = singleSelection(session, session.getSnapshot())
    if (!primary?.collapsed) return null
    const lazy = this.#hiddenInputLazy
    if (lazy !== null && lazy.expectedOffset !== primary.startOffset) return null
    if ((lazy?.drift ?? 0) + inserted.length > LAZY_HIDDEN_INPUT_MAX_CHARS) return null

    return primary.startOffset
  }

  #pendingLazyTypingAfterInsert(
    caretBefore: number | null,
    inserted: string,
    change: DocumentSessionChange,
  ): PendingLazyTypingState | null {
    if (caretBefore === null) return null
    if (change.kind !== DocumentSessionChangeKind.edit || change.edits.length !== 1) return null
    const edit = change.edits[0]
    if (!edit || edit.from !== caretBefore || edit.to !== caretBefore || edit.text !== inserted) {
      return null
    }
    if (change.selections.selections.length !== 1) return null
    const only = change.selections.selections[0]
    if (!only) return null
    const resolved = resolveSelection(change.snapshot, only)
    const caretAfter = caretBefore + inserted.length
    if (!resolved.collapsed || resolved.startOffset !== caretAfter) return null

    const lazy = this.#hiddenInputLazy
    return {
      baseOffset: lazy?.baseOffset ?? caretBefore,
      drift: (lazy?.drift ?? 0) + inserted.length,
      expectedOffset: caretAfter,
      selections: change.selections,
      snapshot: change.snapshot,
    }
  }

  runWhenCompositionEnds(run: () => void, discard?: () => void): void {
    const previous = this.#pendingDocumentSync
    this.#pendingDocumentSync = { run, discard }
    previous?.discard?.()
    this.#flushDocumentSync()
  }

  releaseDocument(): void {
    if (this.#discardedComposition === 'paused') this.#discardedComposition = 'attached'
    const pending = this.#pendingDocumentSync
    this.#pendingDocumentSync = null
    this.#clearLazyHiddenInput()
    this.#hiddenInputDirty = false
    // A late compositionend belongs to the session that was released.
    if (this.#inputState.compositionActive) this.#discardComposition()
    pending?.discard?.()
  }

  #flushDocumentSync = (): void => {
    if (this.#inputState.compositionActive) return
    const pending = this.#pendingDocumentSync
    this.#pendingDocumentSync = null
    pending?.run()
  }

  transitionInputState(transition: EditorInputStateTransition): void {
    this.#inputState = transitionEditorInputState(this.#inputState, transition)
    if (transition.type !== 'composition-end' || !this.#pendingDocumentSync) return
    // @justification The current input operation publishes the IME edit. The next microtask
    // applies the parent value after that publication.
    queueMicrotask(this.#flushDocumentSync)
  }

  markSessionSelectionForNextInput(): void {
    this.transitionInputState({ type: 'selection-owned-by-session' })
  }

  markDomSelectionForNextInput(): void {
    this.transitionInputState({ type: 'selection-owned-by-dom' })
  }

  #markHiddenInputSelectionForNextInput(): void {
    this.transitionInputState({ type: 'selection-owned-by-hidden-input' })
  }

  /** The textarea holds the window as its value; an EditContext holds it as its text model. */
  #writeInputWindow(content: HiddenInputContent): void {
    const { editContext, inputElement: input } = this.options.view
    if (editContext) {
      if (editContext.text !== content.value) {
        editContext.updateText(0, editContext.text.length, content.value)
      }
      // A backward selection is given end first, as EditContext takes one.
      const backward = content.direction === 'backward'
      editContext.updateSelection(
        backward ? content.selectionEnd : content.selectionStart,
        backward ? content.selectionStart : content.selectionEnd,
      )
      writeAccessibleWindow(input, content)
      return
    }
    if (!isTextareaElement(input)) return

    const valueChanged = input.value !== content.value
    if (valueChanged) input.value = content.value
    if (
      valueChanged ||
      input.selectionStart !== content.selectionStart ||
      input.selectionEnd !== content.selectionEnd ||
      (content.selectionStart !== content.selectionEnd &&
        input.selectionDirection !== content.direction)
    ) {
      input.setSelectionRange(content.selectionStart, content.selectionEnd, content.direction)
    }
  }

  #installNativeInputHandlers(): void {
    if (this.#nativeInputHandlersInstalled) return

    const editContext = this.options.view.editContext
    if (editContext) {
      this.options.view.inputElement.addEventListener('focus', this.#handleEditContextFocus)
      editContext.addEventListener('textupdate', this.#handleTextUpdate)
      editContext.addEventListener(
        'compositionstart',
        this.#handleCompositionStart as EventListener,
      )
      editContext.addEventListener('characterboundsupdate', this.#handleCharacterBoundsUpdate)
    } else {
      this.options.view.inputElement.addEventListener('input', this.#handleHiddenInputChange, {
        capture: true,
      })
    }
    this.#nativeInputHandlersInstalled = true
  }

  #uninstallNativeInputHandlers(): void {
    if (!this.#nativeInputHandlersInstalled) return

    const editContext = this.options.view.editContext
    if (editContext) {
      this.options.view.inputElement.removeEventListener('focus', this.#handleEditContextFocus)
      editContext.removeEventListener('textupdate', this.#handleTextUpdate)
      editContext.removeEventListener(
        'compositionstart',
        this.#handleCompositionStart as EventListener,
      )
      editContext.removeEventListener('characterboundsupdate', this.#handleCharacterBoundsUpdate)
    } else {
      this.options.view.inputElement.removeEventListener('input', this.#handleHiddenInputChange, {
        capture: true,
      })
    }
    this.#nativeInputHandlersInstalled = false
  }

  /** The caret only goes into the document selection while the element has focus; this puts it there. */
  #handleEditContextFocus = (): void => {
    writeAccessibleWindow(this.options.view.inputElement, this.#hiddenInputContent)
  }

  /**
   * Every edit EditContext makes to the window, with the range it replaced: the edits the textarea
   * route has to diff back out of its value arrive here already named. Typed characters the
   * beforeinput handler takes never reach it, because preventing that event withholds the update.
   */
  #handleTextUpdate = traceInput(
    (run) => this.options.runInOperation(run),
    'input.textupdate',
    (event: Event): void => {
      if (this.#discardedComposition) return
      const update = event as EditorTextUpdateEvent
      this.transitionInputState({ type: 'native-input-observed' })
      const session = this.session
      if (!session) return
      if (this.#inputState.compositionActive) {
        this.#editContextComposition ??= {
          rangeStart: update.updateRangeStart,
          rangeEnd: update.updateRangeEnd,
          spanEnd: update.updateRangeEnd,
        }
      }
      if (!this.#acceptNativeText()) return
      if (this.#inputState.compositionActive) {
        this.#updateEditContextComposition(update)
        return
      }

      const edit = textUpdateEdit(this.#hiddenInputContent, {
        text: update.text,
        rangeStart: update.updateRangeStart,
        rangeEnd: update.updateRangeEnd,
      })
      this.#applyDeducedInput(session, edit, eventStartMs(event))
    },
  )

  /**
   * A candidate replaces the range the composition started over, and each later candidate replaces
   * the one before it; tracking the span is what lets the commit name the original range.
   */
  #updateEditContextComposition(update: EditorTextUpdateEvent): void {
    const current = this.#editContextComposition
    if (!current) return
    const spanEnd =
      current.spanEnd + update.text.length - (update.updateRangeEnd - update.updateRangeStart)
    this.#editContextComposition = { ...current, spanEnd }
    const candidate = this.options.view.editContext?.text.slice(current.rangeStart, spanEnd) ?? ''
    this.transitionInputState({ text: candidate, type: 'composition-update' })
    this.options.view.setCompositionPreedit(candidate)
  }

  #handleEditContextCompositionEnd = traceInput(
    (run) => this.options.runInOperation(run),
    'input.compositionend',
    (event: Event): void => {
      const current = this.#takeCompositionTarget()
      if (!this.#nativeInputHandlersInstalled) return
      const composition = this.#editContextComposition
      this.#editContextComposition = null
      const text = (event as CompositionEvent).data ?? ''
      this.options.view.setCompositionPreedit('')
      this.transitionInputState({ type: 'composition-end' })
      const session = this.session
      const replaces = composition && composition.rangeEnd > composition.rangeStart
      if (!current || !session || !composition || (text.length === 0 && !replaces)) {
        this.#refreshHiddenInputContent()
        return
      }

      if (!this.#acceptNativeText()) return
      this.#commitComposition(
        session,
        text,
        { start: composition.rangeStart, end: composition.rangeEnd },
        eventStartMs(event),
        current,
      )
    },
  )

  /** The IME asks where the candidate is drawn, so its window opens beside it rather than guessing. */
  #handleCharacterBoundsUpdate = (event: Event): void => {
    const editContext = this.options.view.editContext
    if (!editContext) return

    const { rangeStart } = event as EditorCharacterBoundsUpdateEvent
    const caret = this.options.view.inputElement.getBoundingClientRect()
    editContext.updateControlBounds(this.options.el.getBoundingClientRect())
    editContext.updateSelectionBounds(caret)
    const drawn = this.options.view.compositionCharacterRects()
    editContext.updateCharacterBounds(rangeStart, drawn.length > 0 ? drawn : [caret])
  }

  /**
   * An edit the browser made to the hidden input itself, read back as an edit to the document.
   *
   * This is where every input event the editor cannot name arrives: an autocorrection, a dead key
   * resolving, a dictated phrase, a soft keyboard rewriting the word around the caret. None of them
   * carries usable data on the event, and all of them leave the answer in the element's value.
   */
  #handleHiddenInputChange = traceInput(
    (run) => this.options.runInOperation(run),
    'input.deducedText',
    (event: Event): void => {
      // Rewriting a native candidate here restarts composition in Chromium, losing the
      // cancellation. The end handler restores the current session's input window.
      if (this.#consumeCanceledInput(event as InputEvent)) return
      this.transitionInputState({ type: 'native-input-observed' })
      const session = this.session
      if (!session) return
      if (!this.#acceptNativeText()) return
      // A composition writes each intermediate candidate into the input on its way to the text it
      // finally commits. Diffing those would type every candidate the reader passed through.
      if (this.#inputState.compositionActive) return

      const input = this.options.view.inputElement
      if (!isTextareaElement(input)) return
      const current = readHiddenInputState(input)
      const deduced = deduceHiddenInputEdit(this.#hiddenInputContent, current)
      // Nothing is written back for either of these, so the element keeps whatever the browser put
      // there and the editor keeps the older text to measure the next event against.
      if (isIncompleteDeducedInput(deduced)) return
      if (isEmptyDeducedInput(deduced, this.#hiddenInputContent)) return

      this.#applyDeducedInput(session, deduced, eventStartMs(event))
    },
  )

  #handleCompositionStart = traceInput(
    (run) => this.options.runInOperation(run),
    'input.compositionstart',
    (event: CompositionEvent): void => {
      const session = this.session
      if (!session || !canTypeText(this.options)) return this.#discardComposition()
      const input = this.options.view.inputElement
      // An interrupted composition can restart directly, without a keydown.
      // A reset textarea no longer maps offsets into the previous window.
      const reset =
        isTextareaElement(input) &&
        (this.#nativeCompositionActive || input.value !== this.#hiddenInputContent.value)
      this.#discardedComposition = null
      const selectionChange =
        !reset && this.isInputFocused() ? this.selectionChangeBeforeEdit() : null
      this.#compositionTarget?.dispose()
      this.#compositionTarget = trackCompositionTarget(session, this.options, () =>
        this.#compositionReach(),
      )
      this.#clearLazyHiddenInput()
      // Keep the browser's window intact as composition begins, but measure its replacement
      // against the mapped native selection so omitted display text cannot enter the document.
      if ((selectionChange || reset) && isTextareaElement(input)) {
        this.#hiddenInputContent = readHiddenInputState(input)
      }
      this.transitionInputState({ type: 'composition-start' })
      this.#editContextComposition = null
      // A textarea selects what the composition is about to replace, which is how a correction
      // reaching back over a word says so: the event itself carries only the new text.
      this.#compositionRange = isTextareaElement(input)
        ? { start: input.selectionStart, end: input.selectionEnd }
        : null
      if (selectionChange) {
        this.editing.applyChange(selectionChange, 'input.compositionstart', eventStartMs(event))
      }
    },
  )

  #handleCompositionUpdate = traceInput(
    (run) => this.options.runInOperation(run),
    'input.compositionupdate',
    (event: CompositionEvent): void => {
      if (!this.#inputState.compositionActive) return
      this.transitionInputState({ text: event.data, type: 'composition-update' })
      // Every candidate a reader passes through on the way to the one they want is here and nowhere
      // else: the hidden input holds it, and the document does not hear about any of them.
      this.options.view.setCompositionPreedit(event.data)
    },
  )

  #handleCompositionEnd = traceInput(
    (run) => this.options.runInOperation(run),
    'input.compositionend',
    (event: CompositionEvent): void => {
      const current = this.#takeCompositionTarget()
      const text = event.data || this.#inputState.compositionText
      const shouldCommit = shouldCommitCompositionEnd(this.#inputState, text)
      const range = this.#compositionRange
      this.#compositionRange = null
      // Taken down for every way a composition can end, including the ones below that return: text
      // already committed through beforeinput is the document's to draw, and text abandoned mid-word
      // was never the document's at all.
      this.options.view.setCompositionPreedit('')
      this.transitionInputState({ type: 'composition-end' })
      if (!current || !shouldCommit) {
        // The document is already right — the text arrived as a beforeinput and was written from
        // there — but the hidden input is not: every refresh between the compositionstart and here
        // returned rather than write over a candidate the reader was still assembling. Nothing else
        // writes that baseline, so leaving it a composition behind makes the next edit the editor
        // cannot name diff against text the browser stopped holding, and type the composition again.
        this.#refreshHiddenInputContent()
        return
      }

      const session = this.session
      if (session && this.#acceptNativeText())
        this.#commitComposition(session, text, range, eventStartMs(event), current)
    },
  )

  focusInputPreservingSelection(): void {
    // See browser-quirks.md#ios-focus-selection-collapse for protected focus writes.
    this.#writingInputWindowDepth += 1
    try {
      this.options.view.focusInput()
    } finally {
      this.#writingInputWindowDepth -= 1
    }
    this.#refreshHiddenInputContent({ force: true })
  }

  #setDomSelectionRange(range: Range | null, backward: boolean): void {
    const selection = this.options.el.ownerDocument.getSelection()
    if (!range) {
      selection?.removeAllRanges()
      return
    }
    if (!backward) {
      selection?.setBaseAndExtent(
        range.startContainer,
        range.startOffset,
        range.endContainer,
        range.endOffset,
      )
      return
    }
    selection?.setBaseAndExtent(
      range.endContainer,
      range.endOffset,
      range.startContainer,
      range.startOffset,
    )
  }

  withDragHiddenInputSuppressed(run: () => void): void {
    const previous = this.#suppressHiddenInputDuringDrag
    this.#suppressHiddenInputDuringDrag = true
    try {
      run()
    } finally {
      this.#suppressHiddenInputDuringDrag = previous
    }
  }

  #applyStaleBeforeInputDelete(event: InputEvent): boolean {
    switch (event.inputType) {
      case DeleteInput.backward:
        event.preventDefault()
        return this.editing.applyDeleteCommand('backward', {})
      case DeleteInput.forward:
        event.preventDefault()
        return this.editing.applyDeleteCommand('forward', {})
      case DeleteInput.wordBackward:
        event.preventDefault()
        return this.editing.applyEditActionCommand('deleteWordLeft', {})
      case DeleteInput.wordForward:
        event.preventDefault()
        return this.editing.applyEditActionCommand('deleteWordRight', {})
      case DeleteInput.softLineBackward:
      case DeleteInput.hardLineBackward:
        event.preventDefault()
        return this.editing.applyLineBoundaryDelete('backward', eventStartMs(event))
      case DeleteInput.softLineForward:
      case DeleteInput.hardLineForward:
        event.preventDefault()
        return this.editing.applyLineBoundaryDelete('forward', eventStartMs(event))
      default:
        return false
    }
  }

  #prepareNativeBeforeInput(event: InputEvent): void {
    if (this.#inputState.compositionActive) return
    if (this.#hiddenInputLazy === null && !this.#hiddenInputDirty) return

    // See browser-quirks.md#firefox-beforeinput-textarea-rewrite: rewriting textarea.value
    // inside a trusted delete beforeinput aborts Firefox's native input event, so apply
    // cancelable native deletions directly in the editor while the textarea is stale.
    if (event.cancelable && this.#applyStaleBeforeInputDelete(event)) {
      this.flushHiddenInputIfStale()
      return
    }
    const selectionChange = this.isInputFocused() ? this.selectionChangeBeforeEdit() : null
    if (selectionChange) {
      this.editing.applyChange(selectionChange, 'input.nativeSelection', eventStartMs(event))
    }
    this.flushHiddenInputIfStale()
  }

  #consumeCanceledInput(event: InputEvent): boolean {
    const canceled = this.#discardedComposition
    if (!canceled) return false
    if (canceled === 'attached' || isCompositionInput(event)) return true
    if (canceled === 'detached') return false
    // Chromium can mark a deletion inside the old candidate as non-composing.
    // Only a distinct text insertion can resume this same document early.
    if (!this.#nativeInputHandlersInstalled || event.inputType !== 'insertText' || !event.data)
      return true
    const session = this.session
    this.#resumeInputWindow()
    if (!session || session !== this.session) return true
    if (event.type === 'beforeinput') return false
    // Input without beforeinput has already changed the textarea. Use just
    // the new text, never a diff that also includes the canceled preedit.
    this.transitionInputState({ type: 'native-input-observed' })
    if (!this.#acceptNativeText()) return true
    const edit = { text: event.data, replacePrevCharCnt: 0, replaceNextCharCnt: 0 }
    this.#applyDeducedInput(session, edit, eventStartMs(event))
    return true
  }

  #resumeInputWindow(): void {
    if (this.#inputState.compositionActive) this.#discardComposition()
    this.#discardedComposition = 'detached'
    this.#refreshHiddenInputContent({ force: true })
  }

  #handleBeforeInput = traceInput(
    (run) => this.options.runInOperation(run),
    'input.beforeinput',
    (event: InputEvent): void => {
      if (this.#consumeCanceledInput(event)) {
        event.preventDefault()
        return
      }
      const session = this.session
      if (!session) return
      if (!this.#acceptNativeText()) {
        event.preventDefault()
        return
      }

      const inserted = beforeInputText(event)
      if (inserted === null) {
        this.#prepareNativeBeforeInput(event)
        return
      }

      const start = eventStartMs(event)
      if (this.#inputState.compositionActive) {
        event.preventDefault()
        this.#commitComposition(session, inserted, this.#compositionRange, start)
        return
      }
      const selectionChange = measureEditorPerformance('input.selectionChangeBeforeEdit', () =>
        this.selectionChangeBeforeEdit(),
      )
      event.preventDefault()
      this.transitionInputState({ text: inserted, type: 'beforeinput-pending' })
      const lazyCaretBefore =
        event.inputType === 'insertText' ? this.#lazyTypingCaretBefore(session, inserted) : null
      // Only a plain typed character can auto-close; insertLineBreak also yields a 1-character
      // string, and composition results must never be rewritten.
      const textChange = measureEditorPerformance('session.applyText', () =>
        event.inputType === 'insertText'
          ? this.editing.applyTypedText(session, inserted)
          : this.editing.applyLineBreak(session, inserted),
      )
      this.#pendingLazyTyping = this.#pendingLazyTypingAfterInsert(
        lazyCaretBefore,
        inserted,
        textChange,
      )
      this.transitionInputState({ type: 'transaction-committed' })
      this.editing.applyKeyboardChange(
        session,
        mergeChangeTimings(textChange, selectionChange),
        'input.beforeinput',
        start,
      )
      if (event.inputType === 'insertText') this.options.onDidType(session, inserted)
    },
  )

  /**
   * Holds back a keystroke an input method is in the middle of, before anything bound to keys sees
   * it.
   *
   * While a candidate is being assembled the key is the IME's: Backspace takes a character off the
   * candidate, the arrows walk the candidate list, Enter accepts one. None of that is the document's,
   * and a chord that fires anyway edits text the reader is not even looking at. The chords are
   * registered on this element with the element being composed in underneath it, so the capture
   * phase here is the last point where one decision can still hold the key back from all of them —
   * a check inside each command would be a rule every command ever added has to remember. The
   * default action is deliberately untouched, since the IME's own handling of the key is the whole
   * reason for holding it.
   */
  #holdKeyForComposition = (event: KeyboardEvent): void => {
    if (event.isComposing) return event.stopPropagation()
    if (!this.#nativeCompositionActive) return
    // A form reset or setRangeText can end composition with no events.
    // Only a browser key outside the IME can resume input after that.
    const input = this.options.view.inputElement
    if (
      !event.isTrusted ||
      event.keyCode === IME_PROCESS_KEY_CODE ||
      event.target !== input ||
      !isTextareaElement(input)
    )
      return event.stopPropagation()
    this.#resumeInputWindow()
  }

  /**
   * A key pressed somewhere that will never produce an input event of its own.
   *
   * The hidden input is left alone here: a key that lands on it reaches the document either as a
   * `beforeinput` the editor can read, or as a change to the element's value that the diff reads
   * back. Both routes describe what happened; `event.key` only describes what was pressed, which is
   * why waiting on one to decide about the other was a race worth deleting rather than tuning.
   */
  #handleKeyDown = traceInput(
    (run) => this.options.runInOperation(run),
    'input.keydownFallback',
    (event: KeyboardEvent): void => {
      if (event.defaultPrevented || !event.composedPath().includes(this.options.el)) return
      if (event.target === this.options.view.inputElement) return
      if (
        this.#elementConstructor &&
        event.target instanceof this.#elementConstructor &&
        event.target.closest('input, textarea, button, a, [contenteditable]')
      )
        return

      const typedText = keyboardFallbackText(event)
      if (typedText === null) return
      if (this.#nativeCompositionActive) return
      const session = this.session
      if (!session || !canTypeText(this.options)) return

      event.preventDefault()
      this.#applyKeyboardText(session, typedText, eventStartMs(event))
      // The next keystroke belongs on the input, where the browser can describe it properly.
      this.options.view.focusInput()
    },
  )

  #applyKeyboardText(session: DocumentSession, text: string, start: number): void {
    const selectionChange = measureEditorPerformance('input.selectionChangeBeforeEdit', () =>
      this.selectionChangeBeforeEdit(),
    )
    const textChange = measureEditorPerformance('session.applyText', () =>
      this.editing.applyTypedText(session, text),
    )
    this.transitionInputState({ type: 'transaction-committed' })
    this.editing.applyKeyboardChange(
      session,
      mergeChangeTimings(textChange, selectionChange),
      'input.keydownFallback',
      start,
    )
    this.options.onDidType(session, text)
  }

  /**
   * Writes a deduced edit into the document, around every caret rather than only the one the diff
   * was measured at: the counts say how far either side of a selection the replacement reaches, and
   * a document with several carets is holding several of them.
   */
  #applyDeducedInput(session: DocumentSession, deduced: DeducedInputEdit, start: number): void {
    this.transitionInputState({ text: deduced.text, type: 'deduced-input-pending' })
    const selectionChange = measureEditorPerformance('input.selectionChangeBeforeEdit', () =>
      this.selectionChangeBeforeEdit(),
    )
    // Plain insertion is left to the typing path, so text that arrived without a readable event
    // still closes a bracket, fills a snippet stop and carries a rename the way typing it would.
    // Anything reaching past the selection is a range edit instead, including the empty text that
    // means the selection itself was taken away.
    const insertion =
      deduced.text.length > 0 &&
      deduced.replacePrevCharCnt === 0 &&
      deduced.replaceNextCharCnt === 0
    const textChange = insertion
      ? measureEditorPerformance('session.applyText', () =>
          this.editing.applyTypedText(session, deduced.text),
        )
      : this.editing.replaceAroundSelections(session, deduced)
    this.transitionInputState({ type: 'transaction-committed' })
    this.editing.applyKeyboardChange(
      session,
      mergeChangeTimings(textChange, selectionChange),
      'input.deducedText',
      start,
    )
    if (insertion) this.options.onDidType(session, deduced.text)
  }

  /**
   * A composition commits over the range it started from. Only the written selection is plain
   * composed text; a range behind the caret is a correction, rewritten around every caret, and
   * neither is typed text, so neither closes a bracket.
   */
  #commitComposition(
    session: DocumentSession,
    text: string,
    range: { readonly start: number; readonly end: number } | null,
    start: number,
    target = this.#compositionTarget,
  ): void {
    const written = this.#hiddenInputContent
    const plain =
      !range || (range.start === written.selectionStart && range.end === written.selectionEnd)
    // Nothing to write, but the input may no longer hold what the document does: an abandoned
    // composition over a selection took that selection out of the EditContext's text.
    if (plain && text.length === 0) {
      this.#refreshHiddenInputContent()
      return
    }
    // The next undo belongs to this candidate, even if a peer typed at the same caret.
    if (target?.followedEdit) session.breakTypingRun()
    if (plain) {
      this.#applyCompositionText(session, text, start)
      return
    }

    this.transitionInputState({ text, type: 'composition-pending' })
    const selectionChange = this.selectionChangeBeforeEdit()
    const edit = textUpdateEdit(written, { text, rangeStart: range.start, rangeEnd: range.end })
    const textChange = this.editing.replaceAroundSelections(session, edit)
    recordCompositionCommit(textChange)
    this.transitionInputState({ type: 'transaction-committed' })
    this.editing.applyKeyboardChange(
      session,
      mergeChangeTimings(textChange, selectionChange),
      'input.composition',
      start,
    )
  }

  #applyCompositionText(session: DocumentSession, text: string, start: number): void {
    this.transitionInputState({ text, type: 'composition-pending' })
    const selectionChange = measureEditorPerformance('input.selectionChangeBeforeEdit', () =>
      this.selectionChangeBeforeEdit(),
    )
    const textChange = measureEditorPerformance('session.applyText', () => session.applyText(text))
    recordCompositionCommit(textChange)
    this.transitionInputState({ type: 'transaction-committed' })
    this.editing.applyKeyboardChange(
      session,
      mergeChangeTimings(textChange, selectionChange),
      'input.composition',
      start,
    )
  }

  #syncSessionSelectionFromDom = (_event: Event): void => {
    if (!this.session) return
    if (!shouldSyncSessionSelectionFromDom(this.#inputState, this.#domSelectionContext())) return

    const start = nowMs()
    const change = this.#updateSessionSelectionFromDom()
    if (!change) return

    this.markDomSelectionForNextInput()
    const timedChange = appendTiming(change, 'input.selection', start)
    this.options.getSessionOptions().onChange?.(timedChange)
    this.options.notifyViewContributions('selection', null)
    this.options.notifyChangeWithTiming(timedChange)
  }

  #updateSessionSelectionFromDom(): DocumentSessionChange | null {
    const session = this.session
    if (!session) return null

    const readStart = nowMs()
    const offsets = this.#readDomSelectionOffsets()
    if (!offsets) return null

    this.syncCustomSelectionHighlight(offsets.anchorOffset, offsets.headOffset)
    const current = primaryResolvedSelection(this.session)
    if (
      current?.anchorOffset === offsets.anchorOffset &&
      current.headOffset === offsets.headOffset &&
      session.getSelections().selections.length === 1
    )
      return null
    return appendTiming(
      session.setSelection(offsets.anchorOffset, offsets.headOffset),
      'editor.readDomSelection',
      readStart,
    )
  }

  selectionChangeBeforeEdit(): DocumentSessionChange | null {
    const source = selectionBeforeEditSource(this.#inputState, this.#domSelectionContext())
    if (source === 'hidden-input') {
      this.#markHiddenInputSelectionForNextInput()
      return this.#updateSessionSelectionFromHiddenInput()
    }
    if (source === 'dom') return this.#updateSessionSelectionFromDom()

    this.markDomSelectionForNextInput()
    return null
  }

  // See browser-quirks.md#ios-focus-selection-collapse for focusin range restoration.
  #syncInputOnFocus = (event: FocusEvent): void => {
    if (event.target !== this.options.view.inputElement) return
    if (this.options.isPristine()) this.options.view.setSelection(0, 0)
    // Reparenting a focused textarea can omit both blur and compositionend.
    // New focus ends the old gesture even if the editor kept its document.
    if (isTextareaElement(this.options.view.inputElement) && this.#nativeCompositionActive)
      return this.#resumeInputWindow()
    this.#refreshHiddenInputContent({ force: true })
  }

  #flushHiddenInputOnBlur = (event: FocusEvent): void => {
    if (event.target !== this.options.view.inputElement) return
    if (this.#discardedComposition) this.#discardedComposition = 'detached'
    this.flushHiddenInputIfStale()
  }

  #syncHiddenInputSelection = (event: Event): void => {
    if (this.#writingInputWindowDepth > 0 || !this.isInputFocused()) return
    this.#handleHiddenInputSelection(event)
  }

  #handleHiddenInputSelection = traceInput(
    (run) => this.options.runInOperation(run),
    'input.nativeSelection',
    (): void => {
      const change = this.#updateSessionSelectionFromHiddenInput()
      if (!change) return

      this.#markHiddenInputSelectionForNextInput()
      this.editing.applyChange(change, 'input.nativeSelection', nowMs())
    },
  )

  #updateSessionSelectionFromHiddenInput(): DocumentSessionChange | null {
    if (this.#writingInputWindowDepth > 0) return null
    const session = this.session
    const input = this.options.view.inputElement
    if (!session || !isTextareaElement(input)) return null
    // These paths already read the replacement from the old window. The element now holds
    // the candidate or edited text, so its current caret belongs to the result of that edit.
    if (this.#nativeCompositionActive || this.#inputState.pendingTextSource === 'composition')
      return null
    const written = this.#hiddenInputContent
    if (input.value !== written.value) return null
    const primary = session.getSelections().selections[0]
    if (!primary) return null
    const snapshot = session.getSnapshot()
    const selection = resolveSelection(snapshot, primary)
    const backward = input.selectionDirection === 'backward'
    if (
      input.selectionStart === written.selectionStart &&
      input.selectionEnd === written.selectionEnd &&
      (input.selectionStart === input.selectionEnd || backward === selection.reversed)
    )
      return null

    const lazy = this.#hiddenInputLazy
    const { start, end } = lazy
      ? lazyHiddenInputRangeToDocument(
          snapshot,
          lazy,
          written,
          input.selectionStart,
          input.selectionEnd,
        )
      : {
          start: hiddenInputOffsetToDocument(snapshot, selection, written, input.selectionStart),
          end: hiddenInputOffsetToDocument(snapshot, selection, written, input.selectionEnd),
        }
    return session.setSelection(backward ? end : start, backward ? start : end)
  }

  #readDomSelectionOffsets(): { anchorOffset: number; headOffset: number } | null {
    const selection = this.options.el.ownerDocument.getSelection()
    if (!selection?.anchorNode || !selection.focusNode) return null

    const anchorOffset = this.#domBoundaryToTextOffset(selection.anchorNode, selection.anchorOffset)
    const headOffset = this.#domBoundaryToTextOffset(selection.focusNode, selection.focusOffset)
    if (anchorOffset === null || headOffset === null) return null

    return { anchorOffset, headOffset }
  }

  #syncCustomSelectionFromDom = (event: Event): void => {
    if (!this.session) return
    if (this.isInputFocused()) {
      this.#syncHiddenInputSelection(event)
      return
    }
    if (!shouldSyncCustomSelectionFromDom(this.#inputState, this.#domSelectionContext())) return

    const offsets = this.#readDomSelectionOffsets()
    if (!offsets) return

    this.syncCustomSelectionHighlight(offsets.anchorOffset, offsets.headOffset)
  }

  syncCustomSelectionHighlight(
    anchorOffset: number,
    headOffset: number,
    affinity: SelectionAffinity = 'after',
  ): void {
    this.#compositionTarget?.observeSelection()
    this.options.view.setSelection(anchorOffset, headOffset, affinity)
    this.transitionInputState({ owner: 'dom', type: 'selection-reconciled' })
    // A drag paints from offsets it worked out for itself and never reaches
    // syncSessionSelectionHighlight, so without this the window would go stale for exactly the
    // selections a reader is most likely to want read back to them.
    this.#refreshHiddenInputContent()
  }

  selectionLeavesEditor(): boolean {
    return !this.isInputFocused() && selectionLeavesElement(this.options.el)
  }

  /**
   * Shift-click with the page's selection anchored outside the editor, say after a click in the
   * heading above it, extends that page selection into the editor, as on any other page. The editor
   * places the new end itself because engines disagree about extending onto its layered rows;
   * selectionchange then paints the editor's part.
   */
  extendsPageSelection(event: MouseEvent): boolean {
    if (!event.shiftKey || event.altKey || event.button !== 0) return false
    if (this.isInputFocused()) return false
    const selection = this.options.el.ownerDocument.getSelection()
    const anchor = selection?.anchorNode
    if (!selection || !anchor || this.options.el.contains(anchor)) return false
    const position = this.options.view.textPositionFromPoint(event.clientX, event.clientY)
    if (!position) return false
    const range = this.options.view.createRange(position.offset, position.offset, {
      scrollIntoView: false,
    })
    if (!range) return false
    event.preventDefault()
    selection.extend(range.startContainer, range.startOffset)
    return true
  }

  /** This editor's text within a page selection; boundaries outside it clamp to its ends. */
  #selectionCopyText(range: Range): string | null {
    const session = this.session
    if (!session) return null
    const snapshot = session.getSnapshot()
    const start = this.#selectionCopyBoundary(range.startContainer, range.startOffset, 0)
    const end = this.#selectionCopyBoundary(range.endContainer, range.endOffset, snapshot.length)
    return readPieceTableTextRange(snapshot, Math.min(start, end), Math.max(start, end))
  }

  #selectionCopyBoundary(node: Node, offset: number, outside: number): number {
    if (!this.options.el.contains(node)) return outside
    return this.#domBoundaryToTextOffset(node, offset) ?? outside
  }

  isInputFocused(): boolean {
    return this.options.el.ownerDocument.activeElement === this.options.view.inputElement
  }

  #domSelectionContext(): { readonly hiddenInputFocused: boolean } {
    return {
      hiddenInputFocused: this.isInputFocused(),
    }
  }

  #hasFocusedExternalElement(): boolean {
    const activeElement = this.options.el.ownerDocument.activeElement
    if (!activeElement) return false
    if (activeElement === this.options.el.ownerDocument.body) return false
    if (activeElement === this.options.el.ownerDocument.documentElement) return false

    return !this.options.el.contains(activeElement)
  }

  #domBoundaryToTextOffset(node: Node, offset: number): number | null {
    const viewOffset = this.options.view.textOffsetFromDomBoundary(node, offset)
    if (viewOffset !== null) return viewOffset

    if (node === this.options.el)
      return elementBoundaryToTextOffset(offset, this.options.getTextSnapshot().length)
    return this.#externalBoundaryToTextOffset(node, offset)
  }

  #externalBoundaryToTextOffset(node: Node, offset: number): number | null {
    if (node.contains(this.options.el)) {
      const child = childContainingNode(node, this.options.el)
      const childIndex = child ? childNodeIndex(node, child) : -1
      if (childIndex === -1) return null
      return elementBoundaryToTextOffset(
        offset <= childIndex ? 0 : 1,
        this.options.getTextSnapshot().length,
      )
    }

    const position = node.compareDocumentPosition(this.options.el)
    if ((position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) return 0
    if ((position & Node.DOCUMENT_POSITION_PRECEDING) !== 0)
      return this.options.getTextSnapshot().length
    return null
  }
}

/**
 * An EditContext host has no value for a screen reader, so the window is written into it as text and
 * the caret into the document selection: the two things a textarea shows a reader on its own.
 * Taking the document selection is only right while the element holds focus.
 */
function writeAccessibleWindow(input: HTMLElement, content: HiddenInputState): void {
  if (input.textContent !== content.value) input.textContent = content.value
  if (input.ownerDocument.activeElement !== input) return

  const selection = input.ownerDocument.getSelection()
  const node = input.firstChild
  if (!selection) return
  if (!node) {
    selection.collapse(input, 0)
    return
  }
  const backward = 'direction' in content && content.direction === 'backward'
  const anchor = backward ? content.selectionEnd : content.selectionStart
  const focus = backward ? content.selectionStart : content.selectionEnd
  selection.setBaseAndExtent(node, anchor, node, focus)
}

function isPlainAsciiCode(code: number): boolean {
  return code >= 0x20 && code <= 0x7e
}

function lazyHiddenInputRangeToDocument(
  snapshot: PieceTableSnapshot,
  lazy: LazyHiddenInputState,
  written: HiddenInputState,
  rawStart: number,
  rawEnd: number,
): { readonly start: number; readonly end: number } {
  const caret = written.selectionStart
  const mapLeft = (offset: number) => clamp(lazy.baseOffset + (offset - caret), 0, snapshot.length)
  const mapRight = (offset: number) =>
    clamp(lazy.expectedOffset + (offset - caret), 0, snapshot.length)
  // A non-empty selection starting at the stale caret boundary and extending right targets text
  // after the lazily inserted characters, so its start belongs on the right side of the insert.
  const start =
    rawStart > caret || (rawStart === caret && rawEnd > caret)
      ? mapRight(rawStart)
      : mapLeft(rawStart)
  const end = rawEnd > caret ? mapRight(rawEnd) : mapLeft(rawEnd)
  return { start, end }
}

/** Text may enter the document when it is writable and every text gate accepts it. */
export function canTypeText(
  options: Pick<InputSelectionControllerOptions, 'canEditDocument' | 'acceptsText'>,
): boolean {
  return options.canEditDocument() && options.acceptsText()
}

export function traceInput<TEvent, TResult>(
  runInOperation: (run: () => TResult) => TResult,
  name: string,
  run: (event: TEvent) => TResult,
): (event: TEvent) => TResult {
  return traceEditorInput(name, (event) => runInOperation(() => run(event)))
}
