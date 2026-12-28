import {
  createEditorBufferSession,
  DocumentSessionChangeKind,
  forEachTextWindow,
  type DocumentSession,
  type DocumentSessionChange,
  type EditorBufferSession,
  type EditorTextBuffer,
  type EditorViewSession,
  type TextSnapshot,
} from '@singapore-editor/core'
import type { Editor } from './Editor'
import { selectionBeforeComposition } from './input/compositionTarget'
import { createEditorOptionTracker, type EditorOptionDescriptor } from './optionDescriptors'
import type {
  EditorDocumentConfiguration,
  EditorOpenDocumentOptions,
  EditorOptions,
  EditorSessionOptions,
} from './types'

type EditorBindingDocumentFields = Omit<EditorSessionOptions, 'documentId'> & {
  readonly documentId?: string
  readonly documentMode?: EditorDocumentConfiguration['documentMode']
}

export type EditorBindingUncontrolledDocument = EditorBindingDocumentFields & {
  readonly defaultText?: string
  readonly text?: never
  readonly buffer?: never
  readonly view?: never
  readonly session?: never
}

export type EditorBindingControlledDocument = EditorBindingDocumentFields & {
  readonly text: string
  readonly defaultText?: never
  readonly buffer?: never
  readonly view?: never
  readonly session?: never
}

export type EditorBindingLiveDocument = EditorBindingDocumentFields & {
  readonly buffer?: EditorTextBuffer | null
  readonly view?: EditorViewSession | null
  readonly session?: DocumentSession | null
  readonly text?: never
  readonly defaultText?: never
}

export type EditorBindingDocument =
  | EditorBindingUncontrolledDocument
  | EditorBindingControlledDocument
  | EditorBindingLiveDocument

type EditorBindingDocumentMetadata = Pick<
  EditorBindingUncontrolledDocument,
  'documentId' | 'documentMode' | 'languageId'
>

/** A live document a component can be handed: a shared session, or a buffer with its view. */
type EditorBindingMountableDocument = EditorBindingLiveDocument &
  (
    | {
        readonly session: NonNullable<EditorBindingLiveDocument['session']>
        readonly buffer?: never
        readonly view?: never
      }
    | {
        readonly session?: never
        readonly buffer: NonNullable<EditorBindingLiveDocument['buffer']>
        readonly view: NonNullable<EditorBindingLiveDocument['view']>
      }
  )

/**
 * The document props of a framework editor component, in the shape its users write them: initial
 * text, controlled text with `onChange`, or a live document. `TextChange` is the binding's own
 * text-change callback.
 */
export type EditorBindingComponentDocumentProps<TextChange> =
  | (EditorBindingDocumentMetadata & {
      /** Initial text, read when the document opens. */
      readonly defaultValue?: string
      readonly value?: never
      readonly onChange?: never
      readonly onTextChange?: TextChange
      readonly document?: never
    })
  | (EditorBindingDocumentMetadata & {
      readonly defaultValue?: never
      readonly value: string
      /** Receives the full proposed text after each edit. */
      readonly onChange: TextChange
      readonly onTextChange?: never
      readonly document?: never
    })
  | {
      readonly defaultValue?: never
      readonly value?: never
      readonly onChange?: never
      readonly onTextChange?: TextChange
      readonly document: EditorBindingMountableDocument
      readonly documentId?: never
      readonly documentMode?: never
      readonly languageId?: never
    }

const NO_DOCUMENT = Symbol('no-document')
type DocumentKey = string | typeof NO_DOCUMENT
type DeferredControls = Map<EditorOptionDescriptor, (editor: Editor) => void>
type DocumentWrite = {
  readonly snapshot?: DocumentSessionChange['snapshot']
  readonly selections?: DocumentSessionChange['selections']
}

type TextProposal = {
  readonly snapshot: TextSnapshot
  readonly peerRevision: number
}

// Older proposals share immutable buffer storage. Compare only same-length
// candidates in bounded windows, without making a second whole string.
function matchesProposal(snapshot: TextSnapshot, text: string): boolean {
  if (snapshot.length !== text.length) return false
  let matches = true
  forEachTextWindow(snapshot, 0, snapshot.length, (part, offset) => {
    matches = text.startsWith(part, offset)
    return matches
  })
  return matches
}

// A pass can include a second edit or an explicit caret move from a transaction
// listener. Only the host's own text edit may leave its pending range intact.
function isHostEdit(write: DocumentWrite, change: DocumentSessionChange): boolean {
  const { transaction } = change
  return (
    change.kind === DocumentSessionChangeKind.edit &&
    transaction !== null &&
    transaction.snapshotBefore === write.snapshot &&
    transaction.selectionBefore === write.selections &&
    transaction.selectionAfter === change.selections
  )
}

export type EditorDocumentOptionSync = ReturnType<typeof createEditorDocumentOptionSync>

/** Shared document reconciliation for framework bindings. */
export function createEditorDocumentOptionSync() {
  const controls = createEditorOptionTracker()
  let deferred: DeferredControls | null = null
  let key: DocumentKey = NO_DOCUMENT
  let pending = false
  let generation = 0
  let knownText: string | null = null
  let knownSource: TextSnapshot | null = null
  let appliedText: string | undefined
  const proposals: TextProposal[] = []
  let pendingAtLastReply = false
  let peerRevision = 0
  let appliedRevision = 0
  let applying: DocumentWrite | null = null
  let caret: { readonly session: number; selections: number } | undefined
  let queuedSnapshot: number | undefined

  function applyDocumentText(run: () => void, session?: EditorBufferSession | null): void {
    const previous = applying
    applying = { snapshot: session?.getSnapshot(), selections: session?.getSelections() }
    try {
      run()
    } finally {
      applying = previous
    }
  }

  function hasKnownSource(editor: Editor): boolean {
    return knownSource === editor.getTextSnapshot()
  }

  function bindTextChanges(
    editor: () => Editor | null,
    read: () => EditorOptions['onTextChange'],
    warnUnheardEdit: () => void,
  ) {
    const receive = (text: string) => {
      const view = editor()
      if (!view || applying) return
      if (appliedText !== undefined && knownSource) {
        // This notification identifies the preceding state change as local.
        if (peerRevision > appliedRevision) peerRevision--
        proposals.push({ snapshot: knownSource, peerRevision })
      }
      knownText = text
      knownSource = view.getTextSnapshot()
      read()?.(text)
    }
    return {
      // A binding with no string listener must not materialize text on each edit.
      get listener() {
        return read() ? receive : undefined
      },
      observeChange(change: DocumentSessionChange | null) {
        if (!change) return
        if (change.kind === DocumentSessionChangeKind.selection) return controls.caretMoved()
        if (change.edits.length) noteEdit(change)
        if (applying) return
        // Every edit reaches the state listener first. Only local edits then
        // reach receive(). A reconciliation can also replace just the snapshot.
        if (appliedText !== undefined) {
          if (change.edits.length && knownSource !== change.textSnapshot) peerRevision++
          knownSource = change.textSnapshot
        }
        if (!change.edits.length || read()) return
        if (appliedText === undefined) {
          knownText = null
          knownSource = null
        }
        warnUnheardEdit()
      },
    }
  }

  function resetProposals() {
    proposals.length = 0
    pendingAtLastReply = false
    peerRevision = 0
    appliedRevision = 0
  }

  function resetControls() {
    appliedText = undefined
    resetProposals()
    deferred = null
    caret = undefined
    queuedSnapshot = undefined
    controls.reset()
  }

  // A synchronous echo can replace the queue before we see a caret move.
  // Compare the actual session and its selections independently of that queue.
  function checkSelection(session: EditorBufferSession | null) {
    if (!caret) return
    const sameSession = session && identity(session) === caret.session
    if (sameSession && identity(session.getSelections()) === caret.selections) return
    caret = undefined
    // A subscription can rebuild the same range after a replacement. Consume
    // the old value before prepare compares it with the incoming selection.
    controls.consumeSelection()
  }

  function rememberSelection(session: EditorBufferSession | null, input: unknown) {
    caret =
      input && session
        ? { session: identity(session), selections: identity(session.getSelections()) }
        : undefined
  }

  function prepareControl(descriptor: EditorOptionDescriptor, input: unknown, queuedFrom?: Editor) {
    if (descriptor.name !== 'selection') return controls.prepare(descriptor, input)
    // An identical prop still describes the original request. A reactive view
    // can ask for a new one as soon as it measures the committed text.
    const apply = controls.prepare(descriptor, input, () => {
      queuedSnapshot = queuedFrom && identity(queuedFrom.getTextSnapshot())
      if (queuedFrom) rememberSelection(queuedFrom.getBufferSession(), input)
    })
    return (editor: Editor) => {
      apply(editor)
      rememberSelection(editor.getBufferSession(), input)
    }
  }

  function noteEdit(change: DocumentSessionChange) {
    // A request based on this snapshot is already newer than the edit, even
    // if the edit notification arrived after a layout or snapshot observer.
    if (deferred && queuedSnapshot === identity(change.textSnapshot)) return
    if (applying && isHostEdit(applying, change)) {
      if (caret) caret.selections = identity(change.selections)
      return
    }
    // Only this composition's own commit can carry a new range across the edit.
    const before = deferred && selectionBeforeComposition(change)
    if (!before || !caret || identity(before) !== caret.selections)
      return controls.consumeSelection()
    caret.selections = identity(change.selections)
    controls.consumeInheritedSelection()
  }

  function echoedProposal(
    editor: Editor,
    text: string | undefined,
  ): TextProposal | 'unchanged' | undefined {
    if (text === undefined || !hasKnownSource(editor)) return
    // A rerender between replies must neither reject a later edit nor consume
    // a second proposal with the same text.
    if (text === appliedText && (pendingAtLastReply || peerRevision !== appliedRevision))
      return 'unchanged'
    // Typing, undo and redo can propose A, B, A. Match the first A before
    // comparing the latest proposal, whose string we already have.
    for (let i = 0; i < proposals.length - 1; i++) {
      const proposal = proposals[i]!
      if (matchesProposal(proposal.snapshot, text)) return proposal
    }
    if (text === knownText) return proposals.at(-1) ?? 'unchanged'
  }

  function acceptProposal(proposal: TextProposal | 'unchanged' | undefined) {
    if (!proposal) return resetProposals()
    if (proposal === 'unchanged') return
    const index = proposals.indexOf(proposal)
    if (index < 0) return
    // A parent echo confirms only this proposal and the ones it superseded.
    // Edits from peers after that point still need protection on rerenders.
    appliedRevision = proposal.peerRevision
    proposals.splice(0, index + 1)
    pendingAtLastReply = proposals.length > 0
  }

  function syncDocumentValue(
    editor: Editor,
    text: string | undefined,
    configuration: EditorDocumentConfiguration,
    current: () => boolean,
  ) {
    if (text === undefined) {
      applyDocumentText(() => editor.configureDocument(configuration))
      return
    }
    const write = () => {
      knownText = text
      const previous = editor.getTextSnapshot()
      editor.syncText(text, configuration)
      if (!current()) return
      knownSource = editor.getTextSnapshot()
      if (previous !== knownSource) controls.invalidateMissingRange(knownSource.length)
    }
    applyDocumentText(write, editor.getBufferSession())
  }

  function replayControls(editor: Editor, queued: DeferredControls, current: () => boolean) {
    for (const [descriptor, apply] of queued) {
      if (!current()) return
      // Sync callbacks can move the session's caret without a view notification.
      if (descriptor.name === 'selection') checkSelection(editor.getBufferSession())
      apply(editor)
    }
  }

  function applySameDocument(editor: Editor, document: EditorBindingDocument): void {
    const { text } = document
    const configuration = documentConfiguration(document)
    const echo = echoedProposal(editor, text)
    const requested = generation
    let settled = false
    const discard = () => {
      settled = true
      deferred = null
    }
    const apply = () => {
      settled = true
      if (requested !== generation) return
      const queued = deferred
      deferred = null
      // A callback can replace the document without changing the binding's key.
      const session = editor.getBufferSession()
      checkSelection(session)
      const current = () => requested === generation && session === editor.getBufferSession()
      // Preserve an earlier echo across composition. A pending write can also
      // become an echo when the IME commits the same text.
      const proposal = echo ?? echoedProposal(editor, text)
      syncDocumentValue(editor, proposal ? undefined : text, configuration, current)
      if (requested !== generation) return
      if (!current()) return controls.consumeSelection()
      acceptProposal(proposal)
      appliedText = text
      if (queued) replayControls(editor, queued, current)
    }
    editor.runWhenCompositionEnds(apply, discard)
    // Composition postpones the text. Coalesce its controls too, in descriptor order.
    if (!settled) deferred ??= new Map()
  }

  return {
    generation: () => generation,
    bindTextChanges,
    applyControl(editor: Editor | null, descriptor: EditorOptionDescriptor, input: unknown) {
      if (!editor) return
      if (deferred) {
        deferred.set(descriptor, prepareControl(descriptor, input, editor))
        return
      }
      // A pending file gets its own controls when it opens. A draft already
      // owns the zero caret and must not replay its range over the first edit.
      if (descriptor.name === 'selection') {
        if (pending) return
        const state = key === NO_DOCUMENT ? editor.getPresentationState() : 'live'
        if (state === 'provisional') return
        if (state === 'empty') return controls.recordDraftSelection(input)
        checkSelection(editor.getBufferSession())
      }
      prepareControl(descriptor, input)(editor)
    },
    knownText: () => knownText,
    hasKnownSource,
    setKnownText: (text: string | null, source: TextSnapshot | null = null) => {
      resetProposals()
      knownText = text
      knownSource = source
    },
    applyingDocumentText: () => applying !== null,
    clear: () => {
      resetControls()
      pending = false
      key = NO_DOCUMENT
      generation += 1
      knownText = null
      knownSource = null
    },
    openImperatively: (document: EditorOpenDocumentOptions) => {
      resetControls()
      pending = false
      key = documentKey(document)
      generation += 1
      knownText = document.text
      knownSource = null
    },
    sync(editor: Editor | null, document: EditorBindingDocument | null | undefined) {
      if (!editor) return

      pending = document === null
      const nextKey = documentKey(document)
      if (nextKey !== key) {
        // An unchanged range or scroll position still belongs to the new document.
        resetControls()
        appliedText = document?.text
        key = nextKey
        generation += 1
        knownText = null
        knownSource = null
        applyDocumentText(() => {
          knownText = openDocument(editor, document)
          knownSource = editor.getTextSnapshot()
        })
        return
      }
      if (document) applySameDocument(editor, document)
    },
  }
}

// Read the fields while the binding tracks its inputs. A live getter can
// change without replacing its object, so retain the values used at paint.
function viewportSource(document: EditorBindingDocument) {
  const source = document.viewportHighlight
  if (source) return { languageId: source.languageId, filename: source.filename }
}

function documentConfiguration(document: EditorBindingDocument): EditorDocumentConfiguration {
  const { documentMode, documentUri, filename, languageId } = document
  const basic = {
    documentMode,
    documentUri,
    filename,
    languageId,
    viewportHighlight: viewportSource(document),
  }
  if (!(document.session || (document.buffer && document.view))) return basic

  return {
    ...basic,
    analysis: document.analysis,
    preparedDocument: document.preparedDocument,
    documentConfigurationTag: document.documentConfigurationTag,
    structuralConfigurationTag: document.structuralConfigurationTag,
    highlighterConfigurationTag: document.highlighterConfigurationTag,
  }
}

function openDocument(
  editor: Editor,
  document: EditorBindingDocument | null | undefined,
): string | null {
  if (!document) {
    editor.clearDocument()
    return null
  }

  const session = documentSession(document)
  const scrollPosition = document.scrollPosition ?? document.view?.getScrollPosition()
  const viewportHighlight = viewportSource(document)
  if (session) {
    editor.attachSession(session, { ...document, scrollPosition, viewportHighlight })
    return null
  }

  const text = document.text ?? document.defaultText ?? ''
  editor.openDocument({ ...document, text, scrollPosition, viewportHighlight })
  return text
}

function documentKey(
  document: EditorBindingDocument | EditorOpenDocumentOptions | null | undefined,
): DocumentKey {
  if (!document) return NO_DOCUMENT
  const documentId = document.documentId ?? ''
  if ('buffer' in document && document.buffer && document.view)
    return JSON.stringify([documentId, identity(document.buffer), identity(document.view)])
  if ('session' in document && document.session)
    return JSON.stringify([documentId, identity(document.session)])
  return JSON.stringify([documentId])
}

const identities = new WeakMap<object, number>()
let nextIdentity = 0

function identity(object: object): number {
  const previous = identities.get(object)
  if (previous !== undefined) return previous
  const id = nextIdentity++
  identities.set(object, id)
  return id
}

const bufferSessions = new WeakMap<
  EditorTextBuffer,
  WeakMap<EditorViewSession, EditorBufferSession>
>()

function documentSession(document: EditorBindingDocument): DocumentSession | null {
  const { buffer, view } = document
  if (!buffer || !view) return document.session ?? null

  let views = bufferSessions.get(buffer)
  if (!views) {
    views = new WeakMap()
    bufferSessions.set(buffer, views)
  }
  const existing = views.get(view)
  if (existing) return existing

  const session = createEditorBufferSession(buffer, view)
  views.set(view, session)
  return session
}
