import type {
  PortableAbortSignal,
  EditorWorkScheduler,
  TextContent,
  DocumentSessionApplyEditsOptions,
  DocumentSessionChange,
  DocumentSessionReconcileOptions,
  DocumentEditAuthor,
  EditorTextTransaction,
  TextReadSnapshot,
  EditorAnyCommandId,
  EditorContributedCommandDeclaration,
  EditorDisposable,
  EditorTheme,
  TextEdit,
  EditorHighlighterProvider,
  EditorSyntaxCapture,
  EditorSyntaxLanguageId,
  EditorSyntaxProvider,
  FoldRange,
  TextOffsetRange,
  SelectionAffinity,
  DocumentChangesSinceSyncPoint,
  DocumentSyncPoint,
} from '@singapore-editor/core'
import {
  completeDocumentCleanup,
  nowMs,
  type EditorDocumentContributions,
  EditorDisposableStore,
  MutableEditorDisposable,
  captureThemeCohort,
  loadOrderedHighlighterTheme,
  type EditorSyntaxRecords,
  type DocumentLogicalRevisionScope,
} from '@singapore-editor/core/internals'
import type { EditorKeymapNodeOptions } from './editor/hotkeys'

import type { EditorRowPresentation } from './rowPresentation'
import type { EditorPointHit, EditorMarkerHit } from './pointQueries'

import type { EditorDecorationRange, EditorDecorationStore } from './editor/view/decorationStore'

import type { PieceTableSnapshot } from '@singapore-editor/textbuffer'

import type { DocumentPaintRow } from './paint/documentPaint'
import type { EditorCommandContext } from './editor/commands'

import type { SnippetMirrorRange, SnippetSessionStop } from './editor/editing/snippetSession'

import type { DisplayTextRowSource, InjectedTextRow } from './text/displayTransforms'

import type { InlineReplacementSpec } from './text/inlineMap'

import type { EditorSetSelectionOptions } from './editor/view/selectionReveal'
import type { EditorScrollPosition } from './editor/types'

import type {
  EditorSyntaxControllerFactory,
  SyntaxControllerInstaller,
} from './editor/language/syntaxController'
import { checkSyntaxControllerBinding } from './editor/language/syntaxControllerBinding'
import { EditorViewResources, type EditorViewResourceLease } from './viewResources'
import {
  disposableOnce,
  lifecycleDisposableFromResult,
  notifyRegistrationAdded,
  rollbackRegistrations,
} from './runtime/disposables'
import type { BrowserTextMetrics } from './virtualization/browserMetrics'
import type {
  EditorCursorLineHighlightOptions,
  VirtualizedFoldMarker,
  VirtualizedTextHighlightStyle,
  VirtualizedTextRowDecoration,
} from './virtualization/virtualizedTextViewTypes'

import type {
  EditorResolvedSelection,
  EditorViewSnapshot,
  EditorViewportSnapshot,
  EditorVisiblePaintCapture,
} from './editor/view/viewSnapshotTypes'

export type {
  EditorResolvedSelection,
  EditorInitialHighlightStatus,
  EditorInitialPaintEvent,
  EditorTokenStyleJSON,
  EditorThemeJSON,
  EditorMountedChunkPaintPartJSON,
  EditorMountedChunkPaintJSON,
  EditorVisibleChunkSnapshot,
  EditorVisibleChunkSnapshotJSON,
  EditorVisibleGutterLayoutJSON,
  EditorViewportSnapshot,
  EditorViewportSnapshotJSON,
  EditorVisibleRowSnapshot,
  EditorVisibleRowSnapshotJSON,
  EditorVisiblePaintRunJSON,
  EditorVisiblePaintChunkJSON,
  EditorVisiblePaintRowJSON,
  EditorVisiblePaintRectangle,
  EditorVisiblePaintLayer,
  EditorVisiblePaintCapture,
  EditorVisibleSnapshotJSON,
  EditorVisibleSnapshot,
  EditorViewSnapshotJSON,
  EditorLineStartsView,
  EditorViewSnapshot,
} from './editor/view/viewSnapshotTypes'

export type EditorCapabilityToken<T> = {
  readonly id: string
  readonly __capability?: T
}

export function createEditorCapabilityToken<T>(id: string): EditorCapabilityToken<T> {
  const normalized = id.trim()
  if (!normalized) throw new Error('Editor capability token id cannot be empty')

  return Object.freeze({ id: normalized }) as EditorCapabilityToken<T>
}

/**
 * Names a language feature — completion, hover, definition — that as many sources may answer as a
 * document has for it: a language server, a grammar-backed word source and a snippet set all offer
 * completions at once. A capability is the opposite case, one owner for the whole editor, which is
 * why the two are separate token kinds rather than one channel that sometimes allows a second
 * registration.
 *
 * The id is the identity: two packages that cannot import each other's token still answer the same
 * feature by naming it the same.
 */
export type EditorLanguageFeatureToken<T> = {
  readonly id: string
  readonly __languageFeature?: T
  readonly loadPlugin?: EditorDemandPluginLoader
}

type EditorPluginFactory = () => EditorPlugin
export type EditorDemandPluginLoader = () => EditorPluginFactory | Promise<EditorPluginFactory>

/** The optional loader supplies a new plugin per editor when the first provider registers. */
export function createEditorLanguageFeatureToken<T>(
  id: string,
  loadPlugin?: EditorDemandPluginLoader,
): EditorLanguageFeatureToken<T> {
  const normalized = id.trim()
  if (!normalized) throw new Error('Editor language feature token id cannot be empty')

  if (!loadPlugin) return Object.freeze({ id: normalized })
  return Object.freeze({ id: normalized, loadPlugin: cacheDemandPluginFactory(loadPlugin) })
}

function cacheDemandPluginFactory(load: EditorDemandPluginLoader): EditorDemandPluginLoader {
  let cached: ReturnType<EditorDemandPluginLoader> | undefined
  return () => {
    if (cached) return cached
    const result = load()
    if (typeof result === 'function') return (cached = result)
    cached = result.then(
      (factory) => (cached = factory),
      (error: unknown) => {
        cached = undefined
        throw error
      },
    )
    return cached
  }
}

/** Which documents a provider answers for. */
export type EditorLanguageFeatureSelector = {
  /** `'*'` answers for every document, including one whose language is unknown. */
  readonly language: EditorSyntaxLanguageId | '*'
  /** Separates providers that fit the document equally well; higher is asked first, default 0. */
  readonly priority?: number
}

export type EditorLogLevel = 'debug' | 'info' | 'warn' | 'error'

export type EditorLogError = {
  readonly message: string
  readonly name?: string
  readonly stack?: string
}

export type EditorLogEditorContext = {
  readonly documentId: string | null
  readonly documentMode?: string
  readonly documentVersion?: number
  readonly editability?: string
  readonly instanceId: string
  readonly languageId: EditorSyntaxLanguageId | null
  readonly textVersion?: number
}

export type EditorLogEvent = {
  readonly action: string
  readonly editor?: Partial<EditorLogEditorContext>
  readonly error?: EditorLogError
  readonly level: EditorLogLevel
  readonly message?: string
  readonly source: 'editor'
  readonly timestamp: string
  readonly [key: string]: unknown
}

export type EditorLogInput = {
  readonly action: string
  readonly editor?: Partial<EditorLogEditorContext>
  readonly error?: EditorLogError
  readonly level: EditorLogLevel
  readonly message?: string
  readonly source?: 'editor'
  readonly timestamp?: string
  readonly [key: string]: unknown
}

export type EditorLogger = (event: EditorLogEvent) => void

export const EDITOR_MINIMAP_FEATURE_ID = 'editor.minimap'

export type EditorMinimapDecorationPosition = 'inline' | 'gutter'
export type EditorMinimapSectionHeaderStyle = 'normal' | 'underlined'

export type EditorMinimapDecoration = {
  readonly startLineNumber: number
  readonly startColumn: number
  readonly endLineNumber: number
  readonly endColumn: number
  readonly color?: string
  readonly position: EditorMinimapDecorationPosition
  readonly sectionHeaderStyle?: EditorMinimapSectionHeaderStyle | null
  readonly sectionHeaderText?: string | null
  readonly zIndex?: number
}

export type EditorMinimapFeature = {
  setDecorations(sourceId: string, decorations: readonly EditorMinimapDecoration[]): void
  clearDecorations(sourceId: string): void
  getDecorations(): readonly EditorMinimapDecoration[]
  subscribe(listener: () => void): EditorDisposable
}

export const EDITOR_MINIMAP_FEATURE =
  createEditorCapabilityToken<EditorMinimapFeature>(EDITOR_MINIMAP_FEATURE_ID)

/**
 * A change as a contribution receives it: the same object the document produced, typed so that its
 * text is a read source and the piece table and transaction behind it stay with the owners.
 */
export type EditorContributionChange = Omit<
  DocumentSessionChange,
  'snapshot' | 'textSnapshot' | 'transaction'
> & {
  readonly textSnapshot: TextReadSnapshot
  /**
   * True when every edit in the change is keyboard text input: typed text, Enter, Backspace or
   * Delete at a caret, or IME composition.
   */
  readonly typing?: boolean
}

export type EditorOverlaySide = 'left' | 'right'

/**
 * Ranges the document keeps in step with its own text.
 *
 * A contribution that holds a span across edits it does not control — the region a find is scoped
 * to, matches painted while a re-search is still outstanding — would otherwise be reading offsets
 * the text has already moved out from under.
 */
export type EditorTrackedRanges = {
  /** Where the tracked ranges now sit, without any whose text is gone. */
  resolve(): readonly TextOffsetRange[]
}

export type EditorTextAnchor =
  | { readonly kind: 'point'; readonly offset: number; readonly bias: 'left' | 'right' }
  | {
      readonly kind: 'range'
      readonly start: number
      readonly end: number
      readonly startBias: 'left' | 'right'
      readonly endBias: 'left' | 'right'
    }

export type EditorTrackedPoint = {
  resolve():
    | { readonly kind: 'live'; readonly offset: number }
    | { readonly kind: 'deleted' }
    | null
}

/**
 * Asked about a mouse press or touch start before the editor turns it into a caret or a selection. Returning true
 * claims caret and selection handling and ends participant dispatch. Mouse defaults are prevented;
 * touch starts preserve native scrolling. A participant can prevent the touch default itself.
 */
export type EditorPressParticipant = (event: MouseEvent | TouchEvent) => boolean

export type EditorViewContributionContext = {
  readonly container: HTMLElement
  /** Browser scroll element with native offsets and dimensions. */
  readonly scrollElement: HTMLDivElement
  /** Document paint parent inside the code viewport, separate from native scrollbars. */
  readonly contentElement: HTMLDivElement
  /** Paint parent anchored to the visible viewport, outside the translated document rows. */
  readonly viewportOverlayElement: HTMLDivElement
  /** Unique per editor, so two editors' CSS highlights never share a registry name. */
  readonly highlightPrefix: string
  /** Shared scheduler for this editor's deferred and background work. */
  readonly workScheduler?: EditorWorkScheduler
  hasDocument(): boolean
  getSnapshot(): EditorViewSnapshot
  getBaseInlineRowText(bufferRow: number): string | null
  getDocumentContributions(): EditorDocumentContributions | null
  requestViewUpdate(): void
  /** Each authored text transaction, with its exact pre-edit snapshot and batch. */
  /** Owns local snapshot authoring for this document; confirmations use reconcile. */
  authorEdits(author: DocumentEditAuthor): EditorDisposable
  onDidTransaction(listener: (event: EditorTextTransaction) => void): EditorDisposable
  reconcile(
    base: PieceTableSnapshot,
    batches: readonly (readonly TextEdit[])[],
    options: DocumentSessionReconcileOptions,
  ): void
  /**
   * The character the user typed, after its edit has landed. A contribution that acts on a
   * keystroke reads it here rather than deducing it from the change: auto-closing turns a typed
   * `(` into a two-character `()`, and typing over the closer it inserted changes no text at all.
   */
  onDidType(listener: (text: string) => void): EditorDisposable
  /** Participants are asked in the order they registered. */
  registerPressParticipant(participant: EditorPressParticipant): EditorDisposable
  /**
   * Keeps the caret off buffer rows the contribution draws as chrome, such as a diff separator whose
   * label is buffer text: a caret move that would land on one steps past it in the same direction.
   */
  registerNonCaretRows(isNonCaret: (bufferRow: number) => boolean): EditorDisposable
  /**
   * Names state this contribution owns for key bindings' `when` conditions, such as a widget being
   * open. Read at the moment a key is matched, so it is never stale; unregistered, it reads false.
   */
  registerKeymapNode(options: EditorKeymapNodeOptions): EditorDisposable
  registerKeymapContextKey(key: string, read: () => boolean): EditorDisposable
  getFeature<T>(token: EditorCapabilityToken<T>): T | null
  /**
   * The sources registered for a language feature, best first. The language is the caller's to name
   * because the region being answered for is not always the whole document's — an embedded fence
   * asks on behalf of the language inside it.
   */
  getProviders<T>(
    token: EditorLanguageFeatureToken<T>,
    languageId: EditorSyntaxLanguageId | null,
  ): readonly T[]
  /**
   * Registers a source from the contribution that owns whatever answers for it — a connection, a
   * worker, an index built from the view. Such a source has to stop being asked the moment that
   * thing goes away, and the contribution's own disposal is what knows when; a source that owns
   * nothing view-scoped registers from a capability contribution instead.
   */
  registerProvider<T>(
    token: EditorLanguageFeatureToken<T>,
    selector: EditorLanguageFeatureSelector,
    provider: T,
  ): EditorDisposable
  log(event: EditorLogInput): void
  revealLine(row: number): void
  focusEditor(): void
  /** Says something out loud to a screen reader. */
  announce(message: string): void
  setSelection(
    anchor: number,
    head: number,
    timingName: string,
    options?: EditorSetSelectionOptions,
  ): void
  setSelections(
    selections: readonly EditorSelectionRange[],
    timingName: string,
    revealOffset?: number,
  ): void
  /** Scroll in logical editor pixels. An axis left out keeps its current offset. */
  setScrollPosition(position: EditorScrollPosition): void
  reserveOverlayWidth(side: EditorOverlaySide, width: number): void
  // Width already claimed on that edge by other contributions, so an overlay
  // that anchors itself to the edge can step clear of them instead of covering
  // them.
  getReservedOverlayWidth(side: EditorOverlaySide): number
  /**
   * Called after the width reserved on a side changes, from any cause: a contribution's claim made
   * during layout, or a restored or committed provisional paint. Never dropped or coalesced away.
   */
  onDidChangeReservedOverlayWidth(listener: (side: EditorOverlaySide) => void): EditorDisposable
  /**
   * Aborts before logical row text replacement, recycling, provisional paint, or view disposal.
   * Decoration, position, and horizontal chunk-window updates keep the handle valid.
   * Returns null for unmounted rows and during invalidation. dispose() only releases the handle.
   */
  getRowPresentation(displayRow: number): EditorRowPresentation | null
  rowAtPoint(clientX: number, clientY: number): EditorPointHit | null
  markerAtPoint(clientX: number, clientY: number): EditorMarkerHit | null
  textOffsetFromPoint(clientX: number, clientY: number): number | null
  getRangeClientRect(start: number, end: number): DOMRect | null
  // Spans the document follows on the contribution's behalf; see EditorTrackedRanges. Whether an
  // edge absorbs text arriving against it is the contribution's call, in the bias terms
  // EditorDecorationRange states it in: a region selected to work within absorbs it, something
  // found in the text does not.
  trackRanges(
    ranges: readonly TextOffsetRange[],
    bias?: Pick<EditorDecorationRange, 'startBias' | 'endBias'>,
  ): EditorTrackedRanges
  trackPoint(anchor: Extract<EditorTextAnchor, { readonly kind: 'point' }>): EditorTrackedPoint
  setRangeHighlight(
    name: string,
    ranges: readonly { readonly start: number; readonly end: number }[],
    style: VirtualizedTextHighlightStyle,
  ): void
  clearRangeHighlight(name: string): void
  /**
   * Asks for raw syntax captures until disposed. They cost payload on every parse, so nothing gets
   * them unasked; a `tokens` update follows each set that lands.
   */
  requestSyntaxCaptures(): EditorDisposable
  /** The current text's captures; null until a requested parse of this text version has landed. */
  getSyntaxCaptures(): readonly EditorSyntaxCapture[] | null
  /** Source spans painted as something else: hidden markup, chips, phantom text excluded. */
  getInlineReplacementRanges(): readonly TextOffsetRange[]
}

export type EditorViewContributionUpdateKind =
  | 'document'
  | 'content'
  | 'tokens'
  | 'selection'
  | 'viewport'
  | 'layout'
  | 'clear'

/**
 * Contributions update from one snapshot inside a single render pass, so their reads and writes
 * interleave with each other's. A measurement taken after anything in the pass has written to the
 * DOM forces the browser to settle the layout that write dirtied, and the bill lands on whoever
 * happens to measure next rather than on whoever wrote — so an update takes every measurement it
 * needs first, into plain data, and writes only once the last of them is in hand.
 */
/** What a view contribution can say it acts on; `document` and `clear` reach every contribution. */
export type EditorViewContributionInput = Exclude<
  EditorViewContributionUpdateKind,
  'document' | 'clear'
>

export type EditorViewContribution = EditorDisposable & {
  /**
   * The update kinds this contribution acts on. Its `update` is called only for those, plus
   * `document` and `clear`, and a pass whose kinds no contribution asked for builds no snapshot.
   * Left out, every kind reaches it.
   */
  readonly inputs?: readonly EditorViewContributionInput[]
  /** Capture contributors opt into synchronous restoration with a configuration-specific key. */
  readonly snapshotKey?: string
  captureVisiblePaint?(snapshot: EditorViewSnapshot): EditorVisiblePaintCapture
  /** Supplies headings for document rows outside the mounted window during document capture. */
  captureDocumentHeadings?(
    source: TextReadSnapshot,
  ): ReadonlyMap<number, NonNullable<DocumentPaintRow['heading']>> | null
  /** Scroll feedback at display rate, without rebuilding the document or mounted-row snapshot. */
  updateViewport?(viewport: EditorViewportSnapshot): void
  update(
    snapshot: EditorViewSnapshot,
    kind: EditorViewContributionUpdateKind,
    change?: EditorContributionChange | null,
  ): void
}

export type EditorViewContributionProvider = {
  createContribution(context: EditorViewContributionContext): EditorViewContribution | null
}

export type EditorCommandHandler = (context: EditorCommandContext) => boolean

export type EditorSelectionRange = {
  readonly anchor: number
  readonly head: number
  readonly affinity?: SelectionAffinity
}

/** Source reads and synchronization cursors identify the delivered publication during its callbacks. */
type EditorDocumentContributionContext = {
  hasDocument(): boolean
  log(event: EditorLogInput): void
  /** O(document length); for whole-document work such as a live diff, never per-row reads. */
  materializeFullText(): string
  getTextSnapshot(): TextReadSnapshot | null
  /** Changes reach a contribution coalesced; a point taken here recovers every edit since it. */
  getDocumentSyncPoint(): DocumentSyncPoint
  changesSinceDocumentSyncPoint(
    point: DocumentSyncPoint,
    scope: DocumentLogicalRevisionScope | null,
  ): DocumentChangesSinceSyncPoint | null
}

type EditorRangeHighlightContributionContext = {
  setRangeHighlight(
    name: string,
    ranges: readonly { readonly start: number; readonly end: number }[],
    style: VirtualizedTextHighlightStyle,
  ): void
  clearRangeHighlight(name: string): void
}

type EditorRowDecorationContributionContext = {
  setRowDecorations(
    sourceId: string,
    decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>,
  ): void
  clearRowDecorations(sourceId: string): void
}

export type EditorCommandContributionContext = {
  registerCommand(command: EditorAnyCommandId, handler: EditorCommandHandler): EditorDisposable
}

export type EditorCapabilityContributionContext = {
  registerFeature<T>(token: EditorCapabilityToken<T>, feature: T): EditorDisposable
  /**
   * Adds one more source for a language feature, next to whichever others already answer it. The
   * selector decides which documents it is asked about and where in the order it sits; see
   * EditorLanguageFeatureSelector.
   */
  registerProvider<T>(
    token: EditorLanguageFeatureToken<T>,
    selector: EditorLanguageFeatureSelector,
    provider: T,
  ): EditorDisposable
}

export type EditorEditContributionContext = EditorDocumentContributionContext &
  EditorCapabilityContributionContext & {
    /** Commands acquire the current head; publication readers keep the delivered source and cursor. */
    getCurrentDocumentSnapshot(): Pick<
      EditorViewSnapshot,
      'textSnapshot' | 'documentSyncPoint'
    > | null
    getSelections(): readonly EditorResolvedSelection[]
    focusEditor(): void
    /** False when the editor refused the edits: read-only, provisional, or no document. */
    applyEdits(
      edits: readonly TextEdit[],
      timingName: string,
      selection?: EditorSelectionRange,
      options?: DocumentSessionApplyEditsOptions,
    ): boolean
    /**
     * Starts tab-stop navigation over the text just inserted: one entry per stop, carrying the
     * range the caret visits and, where the snippet writes that stop more than once, the copies
     * that have to go on reading the same as it while it is being typed into. A copy with a
     * `transform` is rendered from the stop's text rather than holding it verbatim.
     */
    startSnippetSession(stops: readonly EditorSnippetStop[]): void
  }

/** A second place a snippet writes a stop, kept reading the same as the stop while it is typed. */
export type EditorSnippetMirror = SnippetMirrorRange

/** One tab stop as a snippet source hands it over: where the caret visits, and its copies. */
export type EditorSnippetStop = SnippetSessionStop

export type EditorCommandContribution = EditorDisposable

export type EditorCommandContributionProvider = {
  createContribution(context: EditorCommandContributionContext): EditorCommandContribution | null
}

export type EditorCapabilityContribution = EditorDisposable

export type EditorCapabilityContributionProvider = {
  createContribution(
    context: EditorCapabilityContributionContext,
  ): EditorCapabilityContribution | null
}

export type EditorEditContribution = EditorDisposable

export type EditorEditContributionProvider = {
  createContribution(context: EditorEditContributionContext): EditorEditContribution | null
}

/** One place a paste is about to land, with the text it would replace. */
export type EditorPasteTarget = {
  readonly start: number
  readonly end: number
  /** What the paste displaces, empty at a caret. A handler that rewrites around it reads it here. */
  readonly text: string
}

/**
 * A paste, as the transfer describes it rather than as the text it flattens to.
 *
 * The flattening is the whole problem: an image, a URL landing on a word, a symbol whose import has
 * to travel with it are each a different payload, and every one of them reaches `text/plain` as
 * either nothing at all or as something that reads wrong where it lands.
 */
export type EditorPasteContext = {
  /** Read a MIME representation from a clipboard event or an asynchronous clipboard read. */
  readonly dataTransfer: Pick<DataTransfer, 'getData' | 'types'> & {
    readonly files: ArrayLike<File>
  }
  /** Types the transfer reports; `'Files'` is the one a browser uses for the files below. */
  readonly types: readonly string[]
  readonly files: readonly File[]
  /** `text/plain` with its line endings already flattened — what the default path would insert. */
  readonly text: string
  readonly languageId: EditorSyntaxLanguageId | null
  /** The payload carries valid metadata for an editor copy. */
  readonly internal: boolean
  /** A drop lands at the pointer: its one target is the caret the drop placed there. */
  readonly source: 'paste' | 'drop'
  /** Where it lands, in document order. */
  readonly targets: readonly EditorPasteTarget[]
}

/**
 * A reading of a paste other than its plain text.
 *
 * Registered against `EDITOR_PASTE_HANDLER`, so which documents a handler is asked about and where
 * in the order it sits are the selector's to say. The first handler to answer takes the paste;
 * declining costs it nothing, and the plain-text path is what remains when every one of them does.
 */
export type EditorPasteHandler = {
  /** Types this handler answers for. A transfer carrying none of them never reaches it. */
  readonly mimeTypes: readonly string[]
  /**
   * The text each target takes, one entry per entry of `context.targets`, or null to pass. A list
   * of any other length does not describe these targets and is declined on the handler's behalf.
   */
  handlePaste(context: EditorPasteContext): readonly string[] | null
}

export const EDITOR_PASTE_HANDLER_ID = 'editor.pasteHandler'

export const EDITOR_PASTE_HANDLER =
  createEditorLanguageFeatureToken<EditorPasteHandler>(EDITOR_PASTE_HANDLER_ID)

export type EditorDecorationContributionContext = EditorDocumentContributionContext &
  EditorRangeHighlightContributionContext &
  EditorRowDecorationContributionContext & {
    /**
     * Decorations registered here follow the text through edits, so a
     * contribution states where a decoration is once instead of recomputing its
     * offsets after every keystroke. Shared with every other contribution, which
     * is why each one owns its entries.
     */
    readonly decorations: Pick<EditorDecorationStore, keyof EditorDecorationStore>
  }

export type EditorDecorationContribution = EditorDisposable & {
  handleEditorChange?(change: EditorContributionChange | null): void
}

export type EditorDecorationContributionProvider = {
  createContribution(
    context: EditorDecorationContributionContext,
  ): EditorDecorationContribution | null
}

export type EditorGutterWidthContext = {
  readonly lineCount: number
  readonly metrics: BrowserTextMetrics
}

export type EditorGutterRowContext = {
  readonly index: number
  readonly bufferRow: number
  readonly source: DisplayTextRowSource
  readonly startOffset: number
  readonly endOffset: number
  readonly text: TextContent
  readonly kind: 'text'
  readonly injectedTextRowId?: string
  readonly metadata?: unknown
  readonly primaryText: boolean
  readonly cursorLine: boolean
  readonly cursorLineHighlight: Required<EditorCursorLineHighlightOptions>
  readonly foldMarker: VirtualizedFoldMarker | null
  readonly lineCount: number
  toggleFold(marker: VirtualizedFoldMarker): void
}

export type EditorInjectedTextRow = InjectedTextRow

export type EditorInjectedTextRowProviderContext = {
  readonly documentId: string | null
  readonly textSnapshot: TextReadSnapshot
  readonly lineCount: number
}

export type EditorInjectedTextRowProvider = {
  getInjectedTextRows(
    context: EditorInjectedTextRowProviderContext,
  ): readonly EditorInjectedTextRow[]
  onDidChangeInjectedTextRows?(listener: () => void): EditorDisposable
}

export type EditorGutterContribution = {
  readonly snapshotRenderer?: {
    readonly key: string
    capture(cell: HTMLElement): string | null
    restore(cell: HTMLElement, paint: string): boolean
  }
  readonly id: string
  readonly className?: string
  /** The cell takes pointer events; the rest of the gutter passes them to the text beneath. */
  readonly interactive?: boolean
  createCell(document: Document): HTMLElement
  width(context: EditorGutterWidthContext): number
  updateCell(element: HTMLElement, row: EditorGutterRowContext): void
  disposeCell?(element: HTMLElement): void
}

export type EditorInlineReplacementContext = {
  readonly registerKeymapNode?: EditorViewContributionContext['registerKeymapNode']
  readonly records?: EditorSyntaxRecords
  readonly textSnapshot: TextReadSnapshot
  readonly languageId: EditorSyntaxLanguageId | null
  readonly captures: readonly EditorSyntaxCapture[]
  /** Where the carets are, so a provider can leave the token being typed as text. */
  readonly selections: readonly EditorResolvedSelection[]
}

/**
 * Derives the spans a document renders something else in place of — hidden markdown fences, a bullet
 * standing in for `-`, and so on. Called with fresh syntax captures whenever the parse settles.
 * Providers compose: every registered provider contributes, and overlapping spans are resolved by
 * the inline map, outermost first.
 */
export type EditorInlineReplacementProvider = (
  context: EditorInlineReplacementContext,
) => readonly InlineReplacementSpec[]

/**
 * `'syntax'` (the default) reruns a provider when captures land and turns captures on while it is
 * registered. `'edit'` reruns it inside every operation that edits or moves a selection, so a span
 * it derives from the text itself is in the map that operation paints; it asks for no captures.
 */
export type EditorInlineReplacementTrigger = 'syntax' | 'edit'

export type EditorInlineReplacementProviderOptions = {
  /** Request current syntax when an edit-triggered provider consumes parsed records. */
  readonly requiresSyntax?: boolean
  readonly trigger?: EditorInlineReplacementTrigger
  readonly priority?: number
}

export type EditorInlineReplacementRegistration = EditorDisposable & { invalidate(): void }

export type EditorInlineReplacementSource = {
  readonly order: number
  readonly priority: number
  readonly requiresSyntax?: boolean
  readonly provide: EditorInlineReplacementProvider
  readonly trigger: EditorInlineReplacementTrigger
}

export type EditorSelectionRangeContext = {
  readonly textSnapshot: TextReadSnapshot
  readonly languageId: EditorSyntaxLanguageId | null
  /** The caret the ladder is being built around; a provider that knows only a point uses this. */
  readonly offset: number
  readonly selection: TextOffsetRange
  /**
   * Enclosing constructs the last structural parse reported, so a grammar-backed provider answers
   * from the parse the document already paid for instead of asking for one of its own.
   */
  readonly folds: readonly FoldRange[]
}

/**
 * One source of candidate ranges around a caret, in no particular order.
 *
 * Ranking is deliberately not a provider's job: a source that knows about brackets cannot compare
 * its ranges against one that knows about words, so each hands back a bucket and the expand/shrink
 * ladder is the single place that turns the union into the sequence a reader walks up.
 */
export type EditorSelectionRangeProvider = (
  context: EditorSelectionRangeContext,
) => readonly TextOffsetRange[]

type EditorSyntaxControllerLoader = {
  /** Loads the controller when this provider is registered with an editor that needs one. */
  load(): Promise<EditorSyntaxControllerFactory>
}
type EditorSyntaxControllerBinding = EditorSyntaxControllerFactory | EditorSyntaxControllerLoader

export type EditorSyntaxProviderRole = 'primary' | 'fallback'

export type EditorSyntaxRegistration = {
  readonly registrationId: symbol
  readonly role: EditorSyntaxProviderRole
  readonly provider: EditorSyntaxProvider
}

export type EditorSyntaxProviderRegistration = EditorDisposable &
  Pick<EditorSyntaxRegistration, 'registrationId'>

export type EditorPluginContext = {
  /** One resource per view and factory. Its registrations last until the final lease is released. */
  acquireViewResource<T extends EditorDisposable>(
    create: (context: EditorPluginContext) => T,
  ): EditorViewResourceLease<T>
  log(event: EditorLogInput): void
  registerLogger(logger: EditorLogger): EditorDisposable
  registerHighlighter(
    provider: EditorHighlighterProvider,
    binding: EditorSyntaxControllerBinding,
  ): EditorDisposable
  registerSyntaxProvider(
    provider: EditorSyntaxProvider,
    binding: EditorSyntaxControllerBinding,
    options?: { readonly role?: EditorSyntaxProviderRole },
  ): EditorSyntaxProviderRegistration
  getEffectiveSyntaxRegistration(): EditorSyntaxRegistration | null
  onDidChangeSyntaxProviders(listener: () => void): EditorDisposable
  registerViewContribution(provider: EditorViewContributionProvider): EditorDisposable
  registerCommandContribution(provider: EditorCommandContributionProvider): EditorDisposable
  registerCapabilityContribution(provider: EditorCapabilityContributionProvider): EditorDisposable
  registerEditContribution(provider: EditorEditContributionProvider): EditorDisposable
  registerDecorationContribution(provider: EditorDecorationContributionProvider): EditorDisposable
  registerGutterContribution(contribution: EditorGutterContribution): EditorDisposable
  registerInjectedTextRowProvider(provider: EditorInjectedTextRowProvider): EditorDisposable
  registerInlineReplacementProvider(
    provider: EditorInlineReplacementProvider,
    options?: EditorInlineReplacementProviderOptions,
  ): EditorInlineReplacementRegistration
  registerSelectionRangeProvider(provider: EditorSelectionRangeProvider): EditorDisposable
}

/** How the caret is drawn in one view. */
export type EditorCursorStyle = 'line' | 'block' | 'underline'

/** The view context `createPlugin`'s scope is built on: the combined per-view context. */
export type EditorInternalViewContributionContext = EditorViewContributionContext & {
  /** The owning editor, typed where it is used; unstable. */
  readonly unstableEditor: unknown
  requireReadOnly(): EditorDisposable
  suspendWordWrap(): EditorDisposable
  getSelections(): readonly EditorResolvedSelection[]
  /** False when the editor refused the edits: read-only, provisional, or no document. */
  applyEdits(
    edits: readonly TextEdit[],
    timingName: string,
    selection?: EditorSelectionRange | readonly EditorSelectionRange[],
    options?: DocumentSessionApplyEditsOptions,
  ): boolean
  /** While `accepts` answers false, typed, composed, pasted and dropped text is refused. */
  registerTextGate(accepts: () => boolean): EditorDisposable
  setCursorStyle(style: EditorCursorStyle): void
  registerCommand(command: EditorAnyCommandId, handler: EditorCommandHandler): EditorDisposable
  /** A contribution whose `inputs` changed after it was created asks for its routing to be rebuilt. */
  refreshInputs(): void
}

export type EditorInternalPluginContext = EditorPluginContext & {
  /** Installs a plugin this one uses, once per editor however many use it, until the last lets go. */
  usePlugin(plugin: EditorPlugin): EditorDisposable
}

export type EditorPlugin = {
  readonly name?: string
  /** Commands the plugin contributes, as data: listed by hosts, removed with the plugin. */
  readonly commands?: readonly EditorContributedCommandDeclaration[]
  install?(context: EditorPluginContext): void | EditorDisposable | readonly EditorDisposable[]
  activate(context: EditorPluginContext): void | EditorDisposable | readonly EditorDisposable[]
  update?(context: EditorPluginContext, state: EditorPluginLifecycleState): void
  deactivate?(context: EditorPluginContext): void
  dispose?(context: EditorPluginContext): void
}

export type EditorPluginLifecycleState = {
  readonly active: boolean
  readonly managed: boolean
  readonly manual: boolean
  /** Another plugin in this editor uses it. */
  readonly used: boolean
}

export type EditorPluginHostEvents = {
  onPluginInstalled?(name: string, durationMs: number): void
  onPluginInstallFailed?(name: string, error: unknown, durationMs: number): void
  onHighlighterProvidersChanged?(): void
  onSyntaxProvidersChanged?(): void
  onInlineReplacementProvidersChanged?(source?: EditorInlineReplacementSource): void
  onPluginActivated?(name: string, durationMs: number): void
  onPluginActivationFailed?(name: string, error: unknown, durationMs: number): void
  onPluginUpdated?(name: string, durationMs: number): void
  onPluginUpdateFailed?(name: string, error: unknown, durationMs: number): void
  onPluginDeactivated?(name: string, durationMs: number): void
  onPluginDeactivateFailed?(name: string, error: unknown, durationMs: number): void
  onPluginDisposed?(name: string): void
  onPluginDisposeFailed?(name: string, error: unknown, durationMs: number): void
  onViewContributionProviderAdded?(provider: EditorViewContributionProvider): void
  onViewContributionProviderRemoved?(provider: EditorViewContributionProvider): void
  onDecorationContributionProviderAdded?(provider: EditorDecorationContributionProvider): void
  onDecorationContributionProviderRemoved?(provider: EditorDecorationContributionProvider): void
  onCommandContributionProviderAdded?(provider: EditorCommandContributionProvider): void
  onCommandContributionProviderRemoved?(provider: EditorCommandContributionProvider): void
  onContributedCommandsChanged?(): void
  onCapabilityContributionProviderAdded?(provider: EditorCapabilityContributionProvider): void
  onCapabilityContributionProviderRemoved?(provider: EditorCapabilityContributionProvider): void
  onEditContributionProviderAdded?(provider: EditorEditContributionProvider): void
  onEditContributionProviderRemoved?(provider: EditorEditContributionProvider): void
  onGutterContributionsChanged?(): void
  onInjectedTextRowProvidersChanged?(): void
}

const LANGUAGE_SELECTOR_SCORE = 10
const WILDCARD_SELECTOR_SCORE = 5

type LanguageFeatureEntry = {
  readonly provider: unknown
  readonly selector: EditorLanguageFeatureSelector
  readonly sequence: number
}

type LanguageFeatureChannel = {
  readonly entries: LanguageFeatureEntry[]
  readonly ordered: Map<EditorSyntaxLanguageId | null, readonly unknown[]>
  loadPlugin?: EditorDemandPluginLoader
}

/**
 * The sources answering each language feature, and the order a consumer asks them in.
 *
 * How closely a provider's selector fits the document decides the order before anything the
 * provider asked for itself does: one that named this language outranks one that took every
 * document, so a general source cannot push a language's own source aside by claiming a priority.
 * Priority separates only providers that fit equally well, and registration order separates the
 * rest — leaving the sequence a consumer walks the same on every query.
 */
export class EditorLanguageFeatureRegistry {
  readonly #channels = new Map<string, LanguageFeatureChannel>()
  private readonly demandListeners = new Set<(id: string) => void>()
  private sequence = 0

  public demandFor(id: string): EditorDemandPluginLoader | undefined {
    return this.#channels.get(id)?.loadPlugin
  }

  public subscribeToDemand(listener: (id: string) => void): EditorDisposable {
    this.demandListeners.add(listener)
    for (const [id, channel] of this.#channels) {
      if (channel.loadPlugin) listener(id)
    }
    return disposableOnce(() => this.demandListeners.delete(listener))
  }

  public register<T>(
    token: EditorLanguageFeatureToken<T>,
    selector: EditorLanguageFeatureSelector,
    provider: T,
  ): EditorDisposable {
    const channel = this.#channelFor(token.id)
    channel.loadPlugin ??= token.loadPlugin
    const entry: LanguageFeatureEntry = { provider, selector, sequence: this.sequence++ }
    channel.entries.push(entry)
    channel.ordered.clear()
    if (channel.loadPlugin) this.notifyDemand(token.id)

    return disposableOnce(() => this.unregister(token.id, entry))
  }

  public ordered<T>(
    token: EditorLanguageFeatureToken<T>,
    languageId: EditorSyntaxLanguageId | null,
  ): readonly T[] {
    const channel = this.#channels.get(token.id)
    if (!channel) return []

    // Language features are queried per keystroke, so the answer for a language is held until a
    // registration moves and consumers can skip work on the array they already have.
    const cached = channel.ordered.get(languageId)
    if (cached) return cached as readonly T[]

    const providers = orderedLanguageFeatureProviders(channel.entries, languageId)
    channel.ordered.set(languageId, providers)

    return providers as readonly T[]
  }

  #channelFor(id: string): LanguageFeatureChannel {
    const existing = this.#channels.get(id)
    if (existing) return existing

    const channel: LanguageFeatureChannel = { entries: [], ordered: new Map() }
    this.#channels.set(id, channel)

    return channel
  }

  private unregister(id: string, entry: LanguageFeatureEntry): void {
    const channel = this.#channels.get(id)
    if (!channel) return

    const index = channel.entries.indexOf(entry)
    if (index === -1) return

    channel.entries.splice(index, 1)
    channel.ordered.clear()
    if (channel.entries.length === 0) this.#channels.delete(id)
    if (channel.loadPlugin) this.notifyDemand(id)
  }

  private notifyDemand(id: string): void {
    for (const listener of this.demandListeners) listener(id)
  }
}

function orderedLanguageFeatureProviders(
  entries: readonly LanguageFeatureEntry[],
  languageId: EditorSyntaxLanguageId | null,
): readonly unknown[] {
  const matched: { readonly entry: LanguageFeatureEntry; readonly score: number }[] = []
  for (const entry of entries) {
    const score = languageFeatureSelectorScore(entry.selector, languageId)
    if (score > 0) matched.push({ entry, score })
  }

  matched.sort(
    (a, b) =>
      b.score - a.score ||
      (b.entry.selector.priority ?? 0) - (a.entry.selector.priority ?? 0) ||
      a.entry.sequence - b.entry.sequence,
  )

  return matched.map((match) => match.entry.provider)
}

function languageFeatureSelectorScore(
  selector: EditorLanguageFeatureSelector,
  languageId: EditorSyntaxLanguageId | null,
): number {
  if (selector.language === '*') return WILDCARD_SELECTOR_SCORE

  return selector.language === languageId ? LANGUAGE_SELECTOR_SCORE : 0
}

type InstalledEditorPlugin = {
  activationDisposable: EditorDisposable | null
  active: boolean
  installationDisposable: EditorDisposable | null
  readonly context: EditorInternalPluginContext
  readonly registrations: PluginRegistrations
}

/** Who owns a registration a plugin makes through its context, by when it makes it. */
type PluginRegistrations = {
  /** The running `install` or `activate` call's own store. */
  scope: EditorDisposableStore | null
  /** Later, while active: released when the plugin deactivates. */
  active: EditorDisposableStore | null
  /** Later, while installed but inactive: released when the plugin is removed. */
  readonly installed: EditorDisposableStore
}

type EditorPluginActivation = {
  readonly activated: boolean
  readonly disposable: EditorDisposable | null
}

type EditorPluginInstallation = {
  readonly installed: boolean
  readonly disposable: EditorDisposable | null
}

export class EditorPluginHost implements EditorDisposable {
  private readonly loggers: EditorLogger[] = []
  private readonly highlighters: EditorHighlighterProvider[] = []
  private readonly syntaxProviders: EditorSyntaxRegistration[] = []
  private readonly syntaxProvidersListeners = new Set<() => void>()
  private syntaxObserversDepth = 0
  private lastDeliveredSyntax: {
    readonly provider: EditorSyntaxProvider
    readonly operation: EditorSyntaxProvider['operation']
  } | null = null
  private readonly highlightProviderListeners = new Set<() => void>()
  private readonly viewContributions: EditorViewContributionProvider[] = []
  private readonly commandContributions: EditorCommandContributionProvider[] = []
  private readonly capabilityContributions: EditorCapabilityContributionProvider[] = []
  private readonly editContributions: EditorEditContributionProvider[] = []
  private readonly decorationContributions: EditorDecorationContributionProvider[] = []
  private readonly gutterContributions: EditorGutterContribution[] = []
  private readonly injectedTextRowProviders: EditorInjectedTextRowProvider[] = []
  private readonly inlineReplacementProviders: EditorInlineReplacementSource[] = []
  private nextInlineReplacementOrder = 1
  private readonly selectionRangeProviders: EditorSelectionRangeProvider[] = []
  private readonly injectedTextRowProviderInvalidationDisposables = new Map<
    EditorInjectedTextRowProvider,
    MutableEditorDisposable
  >()
  private readonly installedPlugins = new Map<EditorPlugin, InstalledEditorPlugin>()
  private readonly managedPlugins = new Set<EditorPlugin>()
  private readonly manualPlugins = new Set<EditorPlugin>()
  private readonly usedPlugins = new Map<EditorPlugin, number>()
  private viewResources?: EditorViewResources<EditorPluginContext>
  private events: EditorPluginHostEvents
  private disposed = false

  public constructor(
    plugins: readonly EditorPlugin[] = [],
    events: EditorPluginHostEvents = {},
    private readonly syntaxController?: SyntaxControllerInstaller,
  ) {
    this.events = events
    this.setPlugins(plugins)
  }

  public setEvents(events: EditorPluginHostEvents): void {
    this.events = events
  }

  public addPlugin(plugin: EditorPlugin): EditorDisposable {
    if (this.manualPlugins.has(plugin)) return disposableOnce(() => undefined)
    if (!this.ensurePluginActive(plugin)) return disposableOnce(() => undefined)

    this.manualPlugins.add(plugin)
    this.updatePlugin(plugin)

    return disposableOnce(() => this.removeManualPlugin(plugin))
  }

  public removePlugin(plugin: EditorPlugin): boolean {
    const removedManaged = this.removeManagedPlugin(plugin)
    const removedManual = this.removeManualPlugin(plugin)
    return removedManaged || removedManual
  }

  public setPlugins(plugins: readonly EditorPlugin[]): void {
    const nextPlugins = new Set(plugins)

    for (const plugin of this.managedPlugins) {
      if (nextPlugins.has(plugin)) continue

      this.managedPlugins.delete(plugin)
      this.updatePlugin(plugin)
      this.disposePluginIfUnowned(plugin)
    }

    for (const plugin of nextPlugins) {
      if (this.managedPlugins.has(plugin)) continue

      if (!this.ensurePluginActive(plugin)) continue

      this.managedPlugins.add(plugin)
      this.updatePlugin(plugin)
    }
  }

  public hasHighlighterProviders(): boolean {
    return this.highlighters.length > 0
  }

  public getHighlighterProviders(): readonly EditorHighlighterProvider[] {
    return this.highlighters
  }

  public onDidChangeHighlightProviders(listener: () => void): EditorDisposable {
    this.highlightProviderListeners.add(listener)
    return disposableOnce(() => this.highlightProviderListeners.delete(listener))
  }

  public getHighlighterProvider(): {
    readonly provider: EditorHighlighterProvider
    readonly themeProviders: readonly EditorHighlighterProvider[]
  } | null {
    const provider = this.highlighters[0]
    return provider ? { provider, themeProviders: this.highlighters.slice() } : null
  }

  public loadHighlighterTheme(
    signal?: PortableAbortSignal,
  ): Promise<EditorTheme | null | undefined> {
    return loadOrderedHighlighterTheme(captureThemeCohort(this.highlighters), signal)
  }

  public hasSyntaxProviders(): boolean {
    return this.syntaxProviders.length > 0
  }

  public getSyntaxProviders(): readonly EditorSyntaxProvider[] {
    return this.syntaxProviders
      .filter((entry) => entry.role === 'primary')
      .concat(this.syntaxProviders.filter((entry) => entry.role === 'fallback'))
      .map((entry) => entry.provider)
  }

  public getSyntaxProvider(): EditorSyntaxProvider | null {
    return this.getEffectiveSyntaxRegistration()?.provider ?? null
  }

  public getEffectiveSyntaxRegistration(): EditorSyntaxRegistration | null {
    return (
      this.syntaxProviders.find((entry) => entry.role === 'primary') ??
      this.syntaxProviders[0] ??
      null
    )
  }

  public createViewContributions(context: EditorViewContributionContext): EditorViewContribution[] {
    const contributions: EditorViewContribution[] = []
    for (const provider of this.viewContributions) {
      const contribution = provider.createContribution(context)
      if (contribution) contributions.push(contribution)
    }

    return contributions
  }

  public createCommandContributions(
    context: EditorCommandContributionContext,
  ): EditorCommandContribution[] {
    const contributions: EditorCommandContribution[] = []
    for (const provider of this.commandContributions) {
      const contribution = provider.createContribution(context)
      if (contribution) contributions.push(contribution)
    }

    return contributions
  }

  public createCapabilityContributions(
    context: EditorCapabilityContributionContext,
  ): EditorCapabilityContribution[] {
    const contributions: EditorCapabilityContribution[] = []
    for (const provider of this.capabilityContributions) {
      const contribution = provider.createContribution(context)
      if (contribution) contributions.push(contribution)
    }

    return contributions
  }

  public createEditContributions(context: EditorEditContributionContext): EditorEditContribution[] {
    const contributions: EditorEditContribution[] = []
    for (const provider of this.editContributions) {
      const contribution = provider.createContribution(context)
      if (contribution) contributions.push(contribution)
    }

    return contributions
  }

  public createDecorationContributions(
    context: EditorDecorationContributionContext,
  ): EditorDecorationContribution[] {
    const contributions: EditorDecorationContribution[] = []
    for (const provider of this.decorationContributions) {
      const contribution = provider.createContribution(context)
      if (contribution) contributions.push(contribution)
    }

    return contributions
  }

  public getGutterContributions(): readonly EditorGutterContribution[] {
    return [...this.gutterContributions]
  }

  public getInlineReplacementProviders(): readonly EditorInlineReplacementSource[] {
    return this.inlineReplacementProviders
  }

  public getSelectionRangeProviders(): readonly EditorSelectionRangeProvider[] {
    return this.selectionRangeProviders
  }

  public getInjectedTextRowProviders(): readonly EditorInjectedTextRowProvider[] {
    return this.injectedTextRowProviders
  }

  public getViewContributionProviders(): readonly EditorViewContributionProvider[] {
    return this.viewContributions
  }

  /** The commands the active plugins contribute, in plugin order. */
  public getContributedCommands(): readonly EditorContributedCommandDeclaration[] {
    const commands: EditorContributedCommandDeclaration[] = []
    for (const [plugin, installed] of this.installedPlugins) {
      if (installed.active) commands.push(...(plugin.commands ?? []))
    }
    return commands
  }

  public getCommandContributionProviders(): readonly EditorCommandContributionProvider[] {
    return this.commandContributions
  }

  public getCapabilityContributionProviders(): readonly EditorCapabilityContributionProvider[] {
    return this.capabilityContributions
  }

  public getEditContributionProviders(): readonly EditorEditContributionProvider[] {
    return this.editContributions
  }

  public getDecorationContributionProviders(): readonly EditorDecorationContributionProvider[] {
    return this.decorationContributions
  }

  public getActivePluginNames(): readonly string[] {
    const names: string[] = []
    for (const [plugin, state] of this.installedPlugins) {
      if (state.active) names.push(pluginName(plugin))
    }

    return names
  }

  public hasLoggers(): boolean {
    return this.loggers.length > 0
  }

  public log(event: EditorLogEvent): void {
    if (this.loggers.length === 0) return

    for (const logger of this.loggers) callEditorLogger(logger, event)
  }

  public dispose(): void {
    if (this.disposed) return

    this.disposed = true
    while (this.installedPlugins.size > 0) {
      const plugin = this.installedPlugins.keys().next().value
      if (!plugin) break

      this.disposeInstalledPlugin(plugin)
    }
    this.managedPlugins.clear()
    this.manualPlugins.clear()
    this.usedPlugins.clear()
    this.loggers.length = 0
    this.highlighters.length = 0
    this.syntaxProviders.length = 0
    this.syntaxProvidersListeners.clear()
    this.lastDeliveredSyntax = null
    this.highlightProviderListeners.clear()
    this.viewContributions.length = 0
    this.commandContributions.length = 0
    this.capabilityContributions.length = 0
    this.editContributions.length = 0
    this.decorationContributions.length = 0
    this.gutterContributions.length = 0
    for (const disposable of this.injectedTextRowProviderInvalidationDisposables.values()) {
      disposable.dispose()
    }
    this.injectedTextRowProviderInvalidationDisposables.clear()
    this.injectedTextRowProviders.length = 0
    this.inlineReplacementProviders.length = 0
    this.selectionRangeProviders.length = 0
  }

  private ensurePluginActive(plugin: EditorPlugin): boolean {
    const installedPlugin = this.ensurePluginInstalled(plugin)
    if (!installedPlugin) return false
    if (installedPlugin.active) return true

    const activation = this.activatePlugin(plugin, installedPlugin)
    if (!activation.activated) {
      this.disposeInstalledPlugin(plugin)
      return false
    }

    installedPlugin.active = true
    installedPlugin.activationDisposable = activation.disposable
    if (this.installedPlugins.get(plugin) !== installedPlugin) {
      this.deactivatePlugin(plugin, installedPlugin)
      return false
    }
    if (plugin.commands?.length) this.events.onContributedCommandsChanged?.()
    return true
  }

  private ensurePluginInstalled(plugin: EditorPlugin): InstalledEditorPlugin | null {
    if (this.disposed) return null
    const installedPlugin = this.installedPlugins.get(plugin)
    if (installedPlugin) return installedPlugin

    const nextInstalledPlugin = this.createInstalledPlugin()
    const installation = this.installPlugin(plugin, nextInstalledPlugin)
    if (!installation.installed) {
      nextInstalledPlugin.registrations.installed.dispose()
      return null
    }

    nextInstalledPlugin.installationDisposable = installation.disposable
    this.installedPlugins.set(plugin, nextInstalledPlugin)
    if (!this.disposed) return nextInstalledPlugin
    this.disposeInstalledPlugin(plugin)
    return null
  }

  // Each plugin gets its own context, so a registration it makes from a timer or a promise is its
  // own and goes when it does, and one plugin object in two editors keeps two separate owners.
  private createInstalledPlugin(): InstalledEditorPlugin {
    const registrations: PluginRegistrations = {
      scope: null,
      active: null,
      installed: new EditorDisposableStore(),
    }
    return {
      active: false,
      activationDisposable: null,
      installationDisposable: null,
      context: this.createContext(registrations),
      registrations,
    }
  }

  private disposePluginIfUnowned(plugin: EditorPlugin): void {
    if (this.managedPlugins.has(plugin)) return
    if (this.manualPlugins.has(plugin)) return
    if (this.usedPlugins.has(plugin)) return

    this.deactivatePlugin(plugin)
    this.disposeInstalledPlugin(plugin)
  }

  private installPlugin(
    plugin: EditorPlugin,
    installed: InstalledEditorPlugin,
  ): EditorPluginInstallation {
    if (!plugin.install) return { installed: true, disposable: null }

    const start = nowMs()
    const registrations = new EditorDisposableStore()
    installed.registrations.scope = registrations

    try {
      const disposable = lifecycleDisposableFromResult(
        plugin.install(installed.context),
        registrations,
      )
      this.events.onPluginInstalled?.(pluginName(plugin), nowMs() - start)
      return { installed: true, disposable }
    } catch (error) {
      rollbackRegistrations(registrations)
      this.events.onPluginInstallFailed?.(pluginName(plugin), error, nowMs() - start)
      return { installed: false, disposable: null }
    } finally {
      installed.registrations.scope = null
    }
  }

  private activatePlugin(
    plugin: EditorPlugin,
    installed: InstalledEditorPlugin,
  ): EditorPluginActivation {
    const start = nowMs()
    const registrations = new EditorDisposableStore()
    installed.registrations.scope = registrations
    installed.registrations.active = new EditorDisposableStore()

    try {
      const disposable = lifecycleDisposableFromResult(
        plugin.activate(installed.context),
        registrations,
      )
      this.events.onPluginActivated?.(pluginName(plugin), nowMs() - start)
      return { activated: true, disposable }
    } catch (error) {
      rollbackRegistrations(registrations)
      this.events.onPluginActivationFailed?.(pluginName(plugin), error, nowMs() - start)
      return { activated: false, disposable: null }
    } finally {
      installed.registrations.scope = null
    }
  }

  private updatePlugin(plugin: EditorPlugin): void {
    const installedPlugin = this.installedPlugins.get(plugin)
    if (!installedPlugin?.active) return
    if (!plugin.update) return

    const start = nowMs()
    try {
      plugin.update(installedPlugin.context, this.lifecycleStateFor(plugin, installedPlugin))
      this.events.onPluginUpdated?.(pluginName(plugin), nowMs() - start)
    } catch (error) {
      this.events.onPluginUpdateFailed?.(pluginName(plugin), error, nowMs() - start)
    }
  }

  private deactivatePlugin(
    plugin: EditorPlugin,
    installedPlugin = this.installedPlugins.get(plugin),
  ): void {
    if (!installedPlugin?.active) return

    const start = nowMs()
    const activationDisposable = installedPlugin.activationDisposable
    const activeRegistrations = installedPlugin.registrations.active
    installedPlugin.active = false
    installedPlugin.activationDisposable = null

    try {
      completeDocumentCleanup([
        () => {
          plugin.deactivate?.(installedPlugin.context)
          this.events.onPluginDeactivated?.(pluginName(plugin), nowMs() - start)
        },
        () => activationDisposable?.dispose(),
        () => activeRegistrations?.dispose(),
      ])
    } catch (error) {
      this.events.onPluginDeactivateFailed?.(pluginName(plugin), error, nowMs() - start)
    }

    installedPlugin.registrations.active = null
    if (plugin.commands?.length) this.events.onContributedCommandsChanged?.()
    this.events.onPluginDisposed?.(pluginName(plugin))
  }

  private disposeInstalledPlugin(plugin: EditorPlugin): void {
    const installedPlugin = this.installedPlugins.get(plugin)
    if (!installedPlugin) return

    this.deactivatePlugin(plugin)
    if (!this.installedPlugins.delete(plugin)) return

    const start = nowMs()
    try {
      completeDocumentCleanup([
        () => plugin.dispose?.(installedPlugin.context),
        () => installedPlugin.installationDisposable?.dispose(),
        () => installedPlugin.registrations.installed.dispose(),
      ])
    } catch (error) {
      this.events.onPluginDisposeFailed?.(pluginName(plugin), error, nowMs() - start)
    }
  }

  private lifecycleStateFor(
    plugin: EditorPlugin,
    installedPlugin: InstalledEditorPlugin,
  ): EditorPluginLifecycleState {
    return {
      active: installedPlugin.active,
      managed: this.managedPlugins.has(plugin),
      manual: this.manualPlugins.has(plugin),
      used: this.usedPlugins.has(plugin),
    }
  }

  private removeManagedPlugin(plugin: EditorPlugin): boolean {
    if (!this.managedPlugins.delete(plugin)) return false

    this.updatePlugin(plugin)
    this.disposePluginIfUnowned(plugin)
    return true
  }

  private usePlugin(plugin: EditorPlugin): EditorDisposable {
    const count = this.usedPlugins.get(plugin) ?? 0
    if (count === 0 && !this.ensurePluginActive(plugin)) return disposableOnce(() => undefined)

    this.usedPlugins.set(plugin, count + 1)
    if (count === 0) this.updatePlugin(plugin)
    return disposableOnce(() => this.releaseUsedPlugin(plugin))
  }

  private releaseUsedPlugin(plugin: EditorPlugin): void {
    const count = this.usedPlugins.get(plugin) ?? 0
    if (count > 1) {
      this.usedPlugins.set(plugin, count - 1)
      return
    }
    this.usedPlugins.delete(plugin)
    this.updatePlugin(plugin)
    this.disposePluginIfUnowned(plugin)
  }

  private removeManualPlugin(plugin: EditorPlugin): boolean {
    if (!this.manualPlugins.delete(plugin)) return false

    this.updatePlugin(plugin)
    this.disposePluginIfUnowned(plugin)
    return true
  }

  private createContext(owner: PluginRegistrations): EditorInternalPluginContext {
    return {
      acquireViewResource: (create) => {
        if (this.disposed) throw new Error('Editor plugin host is disposed')
        this.viewResources ??= new EditorViewResources<EditorPluginContext>((installed) =>
          this.createContext({ scope: null, active: null, installed }),
        )
        const lease = this.viewResources.acquire(create)
        const owned = this.ownRegistration(owner, () => lease)
        if (this.disposed) lease.dispose()
        return { value: lease.value, dispose: owned.dispose }
      },
      log: (event) => this.logInput(event),
      registerLogger: (logger) => this.ownRegistration(owner, () => this.registerLogger(logger)),
      registerHighlighter: (provider, create) =>
        this.ownRegistration(owner, () => this.registerHighlighter(provider, create)),
      registerSyntaxProvider: (provider, binding, options) => {
        const registrationId = Symbol('editor syntax provider')
        const registration = { registrationId, provider, role: options?.role ?? 'primary' } as const
        const owned = this.ownRegistration(owner, () =>
          this.registerSyntaxProvider(registration, binding),
        )
        return { registrationId, dispose: owned.dispose }
      },
      getEffectiveSyntaxRegistration: () => this.getEffectiveSyntaxRegistration(),
      onDidChangeSyntaxProviders: (listener) =>
        this.ownRegistration(owner, () => {
          this.syntaxProvidersListeners.add(listener)
          return disposableOnce(() => this.syntaxProvidersListeners.delete(listener))
        }),
      registerViewContribution: (provider) =>
        this.ownRegistration(owner, () => this.registerViewContribution(provider)),
      registerCommandContribution: (provider) =>
        this.ownRegistration(owner, () => this.registerCommandContribution(provider)),
      registerCapabilityContribution: (provider) =>
        this.ownRegistration(owner, () => this.registerCapabilityContribution(provider)),
      registerEditContribution: (provider) =>
        this.ownRegistration(owner, () => this.registerEditContribution(provider)),
      registerDecorationContribution: (provider) =>
        this.ownRegistration(owner, () => this.registerDecorationContribution(provider)),
      registerGutterContribution: (contribution) =>
        this.ownRegistration(owner, () => this.registerGutterContribution(contribution)),
      registerInjectedTextRowProvider: (provider) =>
        this.ownRegistration(owner, () => this.registerInjectedTextRowProvider(provider)),
      registerInlineReplacementProvider: (provide, options) => {
        const source: EditorInlineReplacementSource = {
          provide,
          order: this.nextInlineReplacementOrder++,
          priority: options?.priority ?? 0,
          trigger: options?.trigger ?? 'syntax',
          requiresSyntax: options?.requiresSyntax,
        }
        const registration = this.ownRegistration(owner, () =>
          this.registerInlineReplacementProvider(source),
        )
        return {
          dispose: registration.dispose,
          invalidate: () => {
            if (this.disposed || !this.inlineReplacementProviders.includes(source)) return
            this.events.onInlineReplacementProvidersChanged?.(source)
          },
        }
      },
      registerSelectionRangeProvider: (provider) =>
        this.ownRegistration(owner, () => this.registerSelectionRangeProvider(provider)),
      usePlugin: (plugin) => this.ownRegistration(owner, () => this.usePlugin(plugin)),
    }
  }

  private logInput(event: EditorLogInput): void {
    this.log(normalizeEditorLogInput(event))
  }

  private registerLogger(logger: EditorLogger): EditorDisposable {
    this.loggers.push(logger)

    return disposableOnce(() => this.unregisterLogger(logger))
  }

  private unregisterLogger(logger: EditorLogger): void {
    const index = this.loggers.indexOf(logger)
    if (index === -1) return

    this.loggers.splice(index, 1)
  }

  private registerHighlighter(
    provider: EditorHighlighterProvider,
    binding: EditorSyntaxControllerBinding,
  ): EditorDisposable {
    return this.registerAnalysisProvider(this.highlighters, provider, binding, () =>
      this.notifyHighlightProvidersChanged('highlighter'),
    )
  }

  private registerSyntaxProvider(
    registration: EditorSyntaxRegistration,
    binding: EditorSyntaxControllerBinding,
  ): EditorDisposable {
    const { provider } = registration
    return this.registerAnalysisProvider(
      this.syntaxProviders,
      registration,
      binding,
      (installed) => this.notifySyntaxProvidersChanged(installed),
      () =>
        provider.onDidChangeOperation?.(() => {
          if (this.getSyntaxProvider() === provider) this.deliverSyntaxProviderChange()
        }),
    )
  }

  private notifySyntaxProvidersChanged(installed = false): void {
    if (this.disposed) return
    this.syntaxObserversDepth += 1
    try {
      for (const listener of this.syntaxProvidersListeners) listener()
    } finally {
      this.syntaxObserversDepth -= 1
      this.deliverSyntaxProviderChange(installed)
    }
  }

  private deliverSyntaxProviderChange(installed = false): void {
    if (this.disposed || this.syntaxObserversDepth > 0) return
    const provider = this.getSyntaxProvider()
    const operation = provider?.operation
    if (
      this.lastDeliveredSyntax?.provider === (provider ?? undefined) &&
      this.lastDeliveredSyntax?.operation === operation
    )
      return
    this.lastDeliveredSyntax = provider && operation ? { provider, operation } : null
    this.notifyHighlightProvidersChanged(this.syntaxReloadKind('syntax', installed))
  }

  private registerAnalysisProvider<Provider>(
    providers: Provider[],
    provider: Provider,
    binding: EditorSyntaxControllerBinding,
    changed: (installed?: boolean) => void,
    subscribe?: () => EditorDisposable | undefined,
  ): EditorDisposable {
    checkSyntaxControllerBinding(binding)
    providers.push(provider)
    let active = true
    const isActive = () => active && !this.disposed
    const disposable = new EditorDisposableStore()
    disposable.add(
      disposableOnce(() => {
        active = false
        const index = providers.indexOf(provider)
        if (index === -1) return
        providers.splice(index, 1)
        changed()
      }),
    )
    if (subscribe) {
      notifyRegistrationAdded(disposable, () => {
        const changes = subscribe()
        if (changes) disposable.add(changes)
      })
    }

    if (typeof binding === 'function') {
      notifyRegistrationAdded(disposable, () => {
        const installed = this.syntaxController?.install(binding, isActive) ?? false
        if (isActive()) changed(installed)
      })
      return disposable
    }

    notifyRegistrationAdded(disposable, changed)
    void this.loadSyntaxController(binding, isActive, disposable).catch((error) =>
      this.logInput({
        action: 'editor.syntax.controller_load_failed',
        level: 'error',
        error: { message: error instanceof Error ? error.message : String(error) },
      }),
    )
    return disposable
  }

  private async loadSyntaxController(
    binding: EditorSyntaxControllerLoader,
    isActive: () => boolean,
    registration: EditorDisposable,
  ): Promise<void> {
    await Promise.resolve()
    const installer = this.syntaxController
    if (!installer || !isActive() || installer.isInstalled()) return

    let create: EditorSyntaxControllerFactory
    try {
      create = await binding.load()
      if (typeof create !== 'function') throw new TypeError('Invalid syntax controller factory')
    } catch (error) {
      if (!isActive() || installer.isInstalled()) return
      registration.dispose()
      throw error
    }

    if (!isActive() || installer.isInstalled()) return
    notifyRegistrationAdded(registration, () => {
      if (installer.install(create, isActive)) {
        this.notifySyntaxReload(this.syntaxReloadKind('syntax', true))
      }
    })
  }

  private syntaxReloadKind(kind: 'highlighter' | 'syntax', installed: boolean) {
    return installed && this.hasHighlighterProviders() ? 'highlighter' : kind
  }

  private notifySyntaxReload(kind: 'highlighter' | 'syntax'): void {
    if (kind === 'highlighter') this.events.onHighlighterProvidersChanged?.()
    if (kind === 'syntax') this.events.onSyntaxProvidersChanged?.()
  }

  private notifyHighlightProvidersChanged(kind: 'highlighter' | 'syntax'): void {
    if (this.disposed) return
    this.notifySyntaxReload(kind)
    for (const listener of this.highlightProviderListeners) listener()
  }

  private registerViewContribution(provider: EditorViewContributionProvider): EditorDisposable {
    this.viewContributions.push(provider)
    const disposable = disposableOnce(() => this.unregisterViewContribution(provider))

    try {
      this.events.onViewContributionProviderAdded?.(provider)
    } catch (error) {
      disposable.dispose()
      throw error
    }

    return disposable
  }

  private unregisterViewContribution(provider: EditorViewContributionProvider): void {
    const index = this.viewContributions.indexOf(provider)
    if (index === -1) return

    this.viewContributions.splice(index, 1)
    this.events.onViewContributionProviderRemoved?.(provider)
  }

  private registerCommandContribution(
    provider: EditorCommandContributionProvider,
  ): EditorDisposable {
    this.commandContributions.push(provider)
    const disposable = disposableOnce(() => this.unregisterCommandContribution(provider))

    try {
      this.events.onCommandContributionProviderAdded?.(provider)
    } catch (error) {
      disposable.dispose()
      throw error
    }

    return disposable
  }

  private unregisterCommandContribution(provider: EditorCommandContributionProvider): void {
    const index = this.commandContributions.indexOf(provider)
    if (index === -1) return

    this.commandContributions.splice(index, 1)
    this.events.onCommandContributionProviderRemoved?.(provider)
  }

  private registerCapabilityContribution(
    provider: EditorCapabilityContributionProvider,
  ): EditorDisposable {
    this.capabilityContributions.push(provider)
    const disposable = disposableOnce(() => this.unregisterCapabilityContribution(provider))

    try {
      this.events.onCapabilityContributionProviderAdded?.(provider)
    } catch (error) {
      disposable.dispose()
      throw error
    }

    return disposable
  }

  private unregisterCapabilityContribution(provider: EditorCapabilityContributionProvider): void {
    const index = this.capabilityContributions.indexOf(provider)
    if (index === -1) return

    this.capabilityContributions.splice(index, 1)
    this.events.onCapabilityContributionProviderRemoved?.(provider)
  }

  private registerEditContribution(provider: EditorEditContributionProvider): EditorDisposable {
    this.editContributions.push(provider)
    const disposable = disposableOnce(() => this.unregisterEditContribution(provider))

    try {
      this.events.onEditContributionProviderAdded?.(provider)
    } catch (error) {
      disposable.dispose()
      throw error
    }

    return disposable
  }

  private unregisterEditContribution(provider: EditorEditContributionProvider): void {
    const index = this.editContributions.indexOf(provider)
    if (index === -1) return

    this.editContributions.splice(index, 1)
    this.events.onEditContributionProviderRemoved?.(provider)
  }

  private registerDecorationContribution(
    provider: EditorDecorationContributionProvider,
  ): EditorDisposable {
    this.decorationContributions.push(provider)
    const disposable = disposableOnce(() => this.unregisterDecorationContribution(provider))

    try {
      this.events.onDecorationContributionProviderAdded?.(provider)
    } catch (error) {
      disposable.dispose()
      throw error
    }

    return disposable
  }

  private unregisterDecorationContribution(provider: EditorDecorationContributionProvider): void {
    const index = this.decorationContributions.indexOf(provider)
    if (index === -1) return

    this.decorationContributions.splice(index, 1)
    this.events.onDecorationContributionProviderRemoved?.(provider)
  }

  private registerGutterContribution(contribution: EditorGutterContribution): EditorDisposable {
    if (this.gutterContributions.some((registered) => registered.id === contribution.id)) {
      throw new Error(`Editor gutter contribution already registered: ${contribution.id}`)
    }

    this.gutterContributions.push(contribution)
    const disposable = disposableOnce(() => this.unregisterGutterContribution(contribution))
    notifyRegistrationAdded(disposable, () => this.events.onGutterContributionsChanged?.())

    return disposable
  }

  private unregisterGutterContribution(contribution: EditorGutterContribution): void {
    const index = this.gutterContributions.indexOf(contribution)
    if (index === -1) return

    this.gutterContributions.splice(index, 1)
    this.events.onGutterContributionsChanged?.()
  }

  private registerInlineReplacementProvider(
    source: EditorInlineReplacementSource,
  ): EditorDisposable {
    this.inlineReplacementProviders.push(source)
    const disposable = disposableOnce(() => this.unregisterInlineReplacementProvider(source))
    notifyRegistrationAdded(disposable, () =>
      this.events.onInlineReplacementProvidersChanged?.(source),
    )

    return disposable
  }

  private unregisterInlineReplacementProvider(source: EditorInlineReplacementSource): void {
    const index = this.inlineReplacementProviders.indexOf(source)
    if (index === -1) return

    this.inlineReplacementProviders.splice(index, 1)
    if (!this.disposed) this.events.onInlineReplacementProvidersChanged?.(source)
  }

  // Read fresh on every expand, so a registration needs no invalidation event to take effect.
  private registerSelectionRangeProvider(provider: EditorSelectionRangeProvider): EditorDisposable {
    this.selectionRangeProviders.push(provider)

    return disposableOnce(() => this.unregisterSelectionRangeProvider(provider))
  }

  private unregisterSelectionRangeProvider(provider: EditorSelectionRangeProvider): void {
    const index = this.selectionRangeProviders.indexOf(provider)
    if (index === -1) return

    this.selectionRangeProviders.splice(index, 1)
  }

  private registerInjectedTextRowProvider(
    provider: EditorInjectedTextRowProvider,
  ): EditorDisposable {
    this.injectedTextRowProviders.push(provider)
    const invalidation =
      this.injectedTextRowProviderInvalidationDisposables.get(provider) ??
      new MutableEditorDisposable()
    this.injectedTextRowProviderInvalidationDisposables.set(provider, invalidation)
    invalidation.value =
      provider.onDidChangeInjectedTextRows?.(() => {
        this.events.onInjectedTextRowProvidersChanged?.()
      }) ?? null
    const disposable = disposableOnce(() => this.unregisterInjectedTextRowProvider(provider))
    notifyRegistrationAdded(disposable, () => this.events.onInjectedTextRowProvidersChanged?.())

    return disposable
  }

  private unregisterInjectedTextRowProvider(provider: EditorInjectedTextRowProvider): void {
    const index = this.injectedTextRowProviders.indexOf(provider)
    if (index === -1) return

    this.injectedTextRowProviders.splice(index, 1)
    // Every lease on the same provider shares one invalidation subscription, so only the last one
    // out may close it — releasing it earlier would leave the surviving registrations deaf to the
    // provider's own change events.
    let invalidation: MutableEditorDisposable | undefined
    if (!this.injectedTextRowProviders.includes(provider)) {
      invalidation = this.injectedTextRowProviderInvalidationDisposables.get(provider)
      this.injectedTextRowProviderInvalidationDisposables.delete(provider)
    }
    try {
      invalidation?.dispose()
    } finally {
      this.events.onInjectedTextRowProvidersChanged?.()
    }
  }

  /**
   * Registrations reach the host only through a plugin's own context, so this is the one place that
   * names their owner: the install or activate call that is running, else the plugin's current
   * lifetime. A registration after the plugin is gone is undone at once.
   */
  private ownRegistration(
    registrations: PluginRegistrations,
    register: () => EditorDisposable,
  ): EditorDisposable {
    if (this.disposed) return disposableOnce(() => undefined)

    const owner = registrations.scope ?? registrations.active ?? registrations.installed
    const registration = register()
    const owned: EditorDisposable = disposableOnce(() => {
      owner.delete(owned)
      registration.dispose()
    })

    return owner.add(owned)
  }
}

function normalizeEditorLogInput(event: EditorLogInput): EditorLogEvent {
  return {
    ...event,
    source: 'editor',
    timestamp: event.timestamp ?? new Date().toISOString(),
  }
}

function callEditorLogger(logger: EditorLogger, event: EditorLogEvent): void {
  try {
    logger(event)
  } catch {
    // Logging must never affect editor behavior.
  }
}

function pluginName(plugin: EditorPlugin): string {
  return plugin.name ?? 'anonymous'
}
