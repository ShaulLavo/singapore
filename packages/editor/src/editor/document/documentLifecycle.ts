import type { EditorViewportSyntax } from '../language/viewportSyntax'
import type { EditorOperationController } from './operationController'
import type { EditorNavigationHistory } from '../navigationHistory'
import { requireAnalysisBuffer, type EditorDocumentBufferBinding } from './documentBufferBinding'
import type { EditorPresentation } from '../view/presentation'
import type {
  EditorDocumentTransactions,
  ReplacementTransactionBefore,
} from './documentTransactions'
import {
  recordEditorPerformanceDiagnostic,
  EditorTokenStore,
  toEditorTokenStore,
  type DocumentSession,
  type EditorTokenInput,
  type TextSnapshot,
} from '@singapore-editor/core'
import type { EditorSyntaxInstallation } from '../language/syntaxPipeline'
import { DOCUMENT_START_SCROLL_POSITION, preservedScrollPosition } from '../../scroll'
import type { ResetOwnedDocumentOptions } from '../editorDocument'
import {
  editorBufferSession,
  type EditorDocumentController,
  DocumentConfigurationChange,
} from '../documentController'
import type { EditorLifecycleLogger } from '../lifecycleLogger'
import type { EditorFolds } from '../editorFolds'
import type { InputSelectionController } from '../input/inputSelectionController'
import type { EditorPreparedDocumentPayload } from '../preparedDocument'
import type { EditorViewConfiguration } from '../viewConfiguration'
import type { EditorDecorationStore } from '../view/decorationStore'
import type { EditorDisplayProjections } from '../view/displayProjections'
import type { EditorDocumentRenderer } from '../view/documentRenderer'
import type { EditorInlinePresentation } from '../view/inlinePresentation'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import type {
  EditorDocumentConfiguration,
  EditorOpenDocumentOptions,
  EditorScrollPosition,
  EditorSessionOptions,
} from '../types'

export type EditorDocumentLifecycleView = {
  readonly view: VirtualizedTextView
  readonly input: InputSelectionController
  readonly configuration: EditorViewConfiguration
  readonly renderer: EditorDocumentRenderer
  readonly folds: () => EditorFolds | null
  readonly inline: EditorInlinePresentation
  readonly projections: EditorDisplayProjections
  readonly decorations: EditorDecorationStore
  readonly restoreScrollPosition: (position: Required<EditorScrollPosition>) => void
  readonly notify: (kind: 'document' | 'content' | 'clear' | 'layout' | 'tokens') => void
}

function preparedTransferStage(
  transfer: { readonly readyResult: unknown } | null | undefined,
): 'absent' | 'pending' | 'ready' {
  if (!transfer) return 'absent'
  return transfer.readyResult ? 'ready' : 'pending'
}

export class EditorDocumentLifecycle {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly host: EditorDocumentLifecycleView,
    private readonly presentation: EditorPresentation,
    private readonly syntaxInstallation: EditorSyntaxInstallation,
    private readonly bufferBinding: EditorDocumentBufferBinding,
    private readonly transactions: EditorDocumentTransactions,
    private readonly operations: EditorOperationController,
    private readonly refreshSyntax: (documentVersion: number) => void,
    private readonly navigationHistory: EditorNavigationHistory,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly getPrefetchRange: EditorViewportSyntax['visibleSyntaxPrefetchRange'],
    private readonly getScrollPosition: () => Required<EditorScrollPosition>,
    private readonly isDisposed: () => boolean,
  ) {}

  private runDocumentReplacement(run: () => void): void {
    this.transactions.hold(() => {
      if (this.operations.flushing) return this.operations.runInOperation(run)
      run()
    })
  }

  openDocument(document: EditorOpenDocumentOptions): void {
    this.runDocumentReplacement(() => {
      // Content loads can resolve after teardown (e.g. a StrictMode-unmounted
      // editor whose file fetch lands later). Opening then would start a syntax
      // session nothing ever disposes, leaking a parse tree in the worker.
      if (this.isDisposed()) return

      this.bufferBinding.rotateDetachedHistory()
      const documentVersion = this.resetOwnedDocument(document, {
        documentId: document.documentId ?? null,
        persistentIdentity: true,
        scrollPosition: document.scrollPosition,
      })
      this.operations.notifyChange(null)
      this.refreshSyntax(documentVersion)
      this.telemetry.documentEvent('openedCount')
    })
  }

  ensureInputSession(): DocumentSession | null {
    const { inputSession, pristine } = this.document
    if (inputSession || !pristine || this.isDisposed()) return inputSession
    const session = this.document.createInputSession()
    this.bufferBinding.subscribeToBufferSession(session)
    return session
  }

  /** A host-rendered snapshot has no editable buffer behind its displayed text. */
  discardPristineInput(): void {
    if (!this.document.pristine) return
    this.host.input.releaseDocument()
    this.bufferBinding.disposeBufferSubscriptions()
    this.document.detachSession()
    this.host.input.clearSelectionHighlight()
    this.syncViewEditability()
  }

  openInputDocument(): void {
    const session = this.document.commitInputSession()
    const version = this.document.documentVersion
    const current = () =>
      session === this.document.session && version === this.document.documentVersion
    this.startOwnedDocument(session)
    if (!current()) return
    this.host.view.runAtomicRender(() => {
      this.renderOwned(session.getTextSnapshot())
      // An edit author can open an empty draft without an input operation to
      // paint the caret. Keep the native page selection where the user left it.
      if (current()) this.host.input.syncSessionSelectionHighlight()
    })
    if (!current()) return
    this.host.notify('document')
    if (!current()) return
    this.presentation.finishSyntaxUpdate()
    if (current()) this.refreshSyntax(version)
  }

  attachSession(session: DocumentSession, options: EditorSessionOptions = {}): void {
    if (this.isDisposed()) return
    const analysis = options.analysis ?? options.preparedDocument?.analysis
    requireAnalysisBuffer(session, analysis)
    this.runDocumentReplacement(() => {
      this.host.input.releaseDocument()
      const savedScroll = this.presentation.prepareReplacement()
      if (savedScroll)
        options = {
          ...options,
          scrollPosition: preservedScrollPosition(savedScroll, options.scrollPosition),
        }
      const replacingDocument = this.document.session !== null
      this.bufferBinding.disposeBufferSubscriptions()
      const attachment = this.document.attachSession(session, options)
      this.host.configuration.restoreViewWordWrap()
      this.presentation.adoptDocument(attachment.documentVersion)
      this.bufferBinding.attachAnalysis(session, analysis)
      this.bufferBinding.subscribeToBufferSession(session)
      const syntaxDocument = {
        ...this.document.syntaxSource(session),
        analysis: this.bufferBinding.analysis,
      }
      const prepared = this.syntaxInstallation.borrowPreparedDocument(
        syntaxDocument,
        options,
        this.host.configuration.tabSizePolicy,
      )
      recordEditorPerformanceDiagnostic('editor.document.attach', {
        prepared: prepared !== null,
        structural: preparedTransferStage(prepared?.structural),
        highlighter: preparedTransferStage(prepared?.highlighter),
      })
      this.host.inline.invalidateCaptures()
      this.syntaxInstallation.pipeline.startDocument(syntaxDocument, prepared)
      this.telemetry.documentEvent('startedCount')
      this.syncViewEditability()
      this.renderAttached(attachment.textSnapshot, options.scrollPosition, prepared, () => {
        const range = this.getPrefetchRange()
        if (prepared) this.syntaxInstallation.pipeline.adoptPreparedReadyResults(prepared, range)
        else this.syntaxInstallation.pipeline.adoptReadyAnalysis(range)
      })
      this.publishReplacement(
        prepared ? 'prepared' : 'attached',
        replacingDocument,
        options.scrollPosition,
      )
      this.presentation.finishReplacement()
      this.operations.notifyChange(null)
      this.refreshSyntax(attachment.documentVersion)
      this.telemetry.documentEvent('attachedCount')
    })
  }

  configure(configuration: EditorDocumentConfiguration): void {
    const session = this.document.session
    if (this.isDisposed()) return
    if (!session) return this.syncViewEditability()
    this.operations.runInOperation(() => {
      const previous = this.document.analysisOptions
      requireAnalysisBuffer(session, analysisFor({ ...previous, ...configuration }))
      const changed = this.document.configure(configuration)
      if (!changed) return
      if (changed === DocumentConfigurationChange.syntax) this.restartSyntax(session, previous)
      if (
        changed === DocumentConfigurationChange.viewport &&
        this.syntaxInstallation.viewportHighlighter
      )
        this.syntaxInstallation.refreshViewportHighlighter()
      this.syncViewEditability()
      this.host.notify('layout')
      this.operations.notifyChange(null)
    })
  }

  private restartSyntax(session: DocumentSession, previous: EditorDocumentConfiguration): void {
    const options = this.document.analysisOptions
    const analysis = analysisFor(options)
    if (analysis !== analysisFor(previous)) this.bufferBinding.attachAnalysis(session, analysis)

    const source = {
      ...this.document.syntaxSource(session),
      analysis: this.bufferBinding.analysis,
    }
    const prepared =
      options.preparedDocument !== previous.preparedDocument
        ? this.syntaxInstallation.borrowPreparedDocument(
            source,
            options,
            this.host.configuration.tabSizePolicy,
          )
        : null
    const scroll = this.getScrollPosition()
    const syntax = this.syntaxInstallation.pipeline
    this.host.view.runAtomicRender(() => {
      this.host.inline.invalidateCaptures()
      syntax.startDocument(source, prepared)
      // Publish the viewport after startDocument clears the previous
      // language's ownership, even when no text or geometry has changed.
      this.host.renderer.adoptTokens(EditorTokenStore.empty(), false)
      this.host.folds()?.clearSyntaxFolds()
      const range = this.getPrefetchRange()
      if (prepared) syntax.adoptPreparedReadyResults(prepared, range)
      else syntax.adoptReadyAnalysis(range)
    })
    this.host.notify('tokens')
    this.presentation.finishSyntaxUpdate()
    this.refreshSyntax(this.document.documentVersion)
    this.applyDocumentScrollPosition(scroll)
  }

  runWhenCompositionEnds(run: () => void, discard?: () => void): void {
    if (this.isDisposed()) return discard?.()
    // A first IME commit opens the document without changing the session it started in.
    const session = this.ensureInputSession()
    this.host.input.runWhenCompositionEnds(() => {
      if (this.isDisposed() || session !== this.document.inputSession) return discard?.()
      run()
    }, discard)
  }

  detachSession(): void {
    this.transactions.hold(() => {
      this.host.input.releaseDocument()
      this.navigationHistory.clearJumps()
      this.host.folds()?.reset()
      this.bufferBinding.disposeBufferSubscriptions()
      this.syntaxInstallation.pipeline.clearDocument()
      this.bufferBinding.releaseAnalysis()
      this.document.detachSession()
      this.useHostWrap()
      this.host.input.clearSelectionHighlight()
      this.syncViewEditability()
      if (!this.isDisposed()) this.host.notify('clear')
      this.telemetry.documentEvent('detachedCount')
    })
  }

  clear(): void {
    if (this.isDisposed()) return
    this.transactions.hold(() => {
      this.host.input.releaseDocument()
      this.navigationHistory.clearJumps()
      this.presentation.clear()
      this.bufferBinding.rotateDetachedHistory()
      this.bufferBinding.disposeBufferSubscriptions()
      this.document.clear()
      this.useHostWrap()
      this.syntaxInstallation.pipeline.clearDocument()
      this.bufferBinding.releaseAnalysis()
      this.host.input.clearSelectionHighlight()
      this.forgetOutgoingDocumentProjections()
      this.syncViewEditability()
      this.host.renderer.renderContent('')
      this.host.input.syncSessionSelectionHighlight()
      this.applyDocumentScrollPosition()
      this.host.notify('clear')
      this.telemetry.documentEvent('clearedCount')
    })
  }

  resetOwnedDocument(
    document: EditorOpenDocumentOptions,
    options: ResetOwnedDocumentOptions,
    transactionBefore?: ReplacementTransactionBefore,
  ): number {
    if (document.text.length)
      this.syntaxInstallation.prepareLanguage(
        this.document.languageFor(document, document.documentId ?? null),
        document.filename,
      )
    this.host.input.releaseDocument()
    const savedScroll = this.presentation.prepareReplacement()
    if (savedScroll)
      options = {
        ...options,
        scrollPosition: preservedScrollPosition(savedScroll, options.scrollPosition),
      }
    // Asked before the swap, because afterwards there is a document either way. An owner that
    // registered ranges before the editor ever held one meant them for the document it was waiting
    // for, and that document is the one arriving here.
    const replacingDocument = this.document.session !== null
    this.bufferBinding.disposeBufferSubscriptions()
    const attachment = this.document.resetOwnedDocument(document, options)
    const transaction = this.transactions.queueReplacement(
      transactionBefore,
      attachment.session,
      attachment.text,
    )
    this.bufferBinding.subscribeToBufferSession(attachment.session)
    this.startOwnedDocument(attachment.session)
    this.renderOwned(attachment.textSnapshot, options.scrollPosition, document.tokens)
    this.publishReplacement('owned', replacingDocument, options.scrollPosition)
    this.presentation.finishReplacement()
    transaction?.()
    return attachment.documentVersion
  }

  private startOwnedDocument(session: DocumentSession): void {
    this.useHostWrap(session)
    this.bufferBinding.attachAnalysis(session)
    this.presentation.adoptDocument(this.document.documentVersion)
    this.host.inline.invalidateCaptures()
    this.syntaxInstallation.pipeline.startDocument({
      ...this.document.syntaxSource(session),
      analysis: this.bufferBinding.analysis,
    })
    this.telemetry.documentEvent('startedCount')
    this.syncViewEditability()
  }

  initializeDefaultText(text: string | undefined): void {
    if (text === undefined) return this.syncViewEditability()

    const version = this.resetOwnedDocument(
      { text },
      {
        documentId: null,
        persistentIdentity: false,
        scrollPosition: DOCUMENT_START_SCROLL_POSITION,
      },
    )
    this.refreshSyntax(version)
  }

  applyDocumentScrollPosition(scrollPosition?: EditorScrollPosition): void {
    this.host.restoreScrollPosition(
      preservedScrollPosition(DOCUMENT_START_SCROLL_POSITION, scrollPosition),
    )
  }

  canEditDocument(): boolean {
    if (this.host.view.isProvisional) return false
    return this.document.canEditDocument()
  }

  syncViewEditability(): void {
    const editable = this.canEditDocument()
    this.host.view.setEditable(editable)
    this.host.input.syncNativeInputHandlers(editable)
  }

  private useHostWrap(session?: DocumentSession): void {
    this.host.configuration.resetWordWrapOwner()
    if (session)
      editorBufferSession(session)?.view.setWordWrap(this.host.configuration.wordWrapPreference)
  }

  private renderAttached(
    text: TextSnapshot,
    scroll: EditorScrollPosition | undefined,
    prepared: EditorPreparedDocumentPayload | null,
    adoptReadySyntax: () => void,
  ): void {
    if (prepared) this.host.configuration.adoptPreparedDocumentTabSize(prepared.tabSize)
    else this.host.configuration.adoptDocumentTabSize(text)
    this.requestInitialScroll(scroll)
    this.host.view.runAtomicRender(() => {
      if (prepared) this.host.renderer.renderPreparedDocument(text, prepared)
      else this.host.renderer.renderContent(text)
      adoptReadySyntax()
    })
  }

  private renderOwned(
    text: TextSnapshot,
    scroll?: EditorScrollPosition,
    tokens?: EditorTokenInput,
  ): void {
    this.host.configuration.adoptDocumentTabSize(text)
    this.requestInitialScroll(scroll)
    this.host.renderer.renderContent(
      text,
      tokens !== undefined ? toEditorTokenStore(tokens) : undefined,
    )
  }

  private requestInitialScroll(scroll?: EditorScrollPosition): void {
    // Request the restored viewport before the text lands so the outgoing offset is never rendered.
    this.host.view.requestScrollTop(scroll?.top ?? DOCUMENT_START_SCROLL_POSITION.top)
  }

  private publishReplacement(
    source: 'prepared' | 'attached' | 'owned',
    replacingDocument: boolean,
    scroll?: EditorScrollPosition,
  ): void {
    if (replacingDocument) this.forgetOutgoingDocumentProjections()
    if (source === 'owned') this.host.projections.applyRangeDecorations()
    // Settle the horizontal offset and clamp the requested top against the mounted rows.
    this.applyDocumentScrollPosition(scroll)
    this.host.input.syncDomSelection()
    if (source === 'prepared') this.host.notify('content')
    this.host.notify('document')
  }

  private forgetOutgoingDocumentProjections(): void {
    // Document replacement gives these offsets and suggestions a different meaning.
    // Owners can restate what applies when they receive the new document.
    this.host.decorations.clear()
    this.host.inline.setInlineSuggestion(null)
  }
}

function analysisFor(configuration: EditorDocumentConfiguration) {
  return configuration.analysis ?? configuration.preparedDocument?.analysis
}
