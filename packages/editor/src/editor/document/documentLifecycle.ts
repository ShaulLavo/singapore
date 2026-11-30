import type { EditorViewportSyntax } from '../language/viewportSyntax'
import type { EditorOperationController } from './operationController'
import type { EditorNavigationHistory } from '../navigationHistory'
import { requireAnalysisBuffer, type EditorDocumentBufferBinding } from './documentBufferBinding'
import type { EditorPresentation } from '../view/presentation'
import type {
  EditorDocumentTransactions,
  ReplacementTransactionBefore,
} from './documentTransactions'
import type { EditorDocumentViewBinding } from '../view/documentViewBinding'
import {
  getDocumentMutationLeaseState,
  recordEditorPerformanceDiagnostic,
} from '@singapore-editor/core/internals'
import type { DocumentSession } from '@singapore-editor/core'
import type { EditorSyntaxInstallation } from '../language/syntaxPipeline'
import { DOCUMENT_START_SCROLL_POSITION, preservedScrollPosition } from '../../scroll'
import type { ResetOwnedDocumentOptions } from '../editorDocument'
import { type EditorDocumentController, editorBufferSession } from '../documentController'
import type { EditorLifecycleLogger } from '../lifecycleLogger'
import type {
  EditorDocumentConfiguration,
  EditorOpenDocumentOptions,
  EditorScrollPosition,
  EditorSessionOptions,
} from '../types'

function preparedTransferStage(
  transfer: { readonly readyResult: unknown } | null | undefined,
): 'absent' | 'pending' | 'ready' {
  if (!transfer) return 'absent'
  return transfer.readyResult ? 'ready' : 'pending'
}

export class EditorDocumentLifecycle {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: EditorDocumentViewBinding,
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

  ensureAnonymousSession(): void {
    if (this.document.session) return

    this.resetOwnedDocument(
      { text: '', languageId: null },
      {
        documentId: null,
        persistentIdentity: false,
        scrollPosition: DOCUMENT_START_SCROLL_POSITION,
      },
    )
  }

  attachSession(session: DocumentSession, options: EditorSessionOptions = {}): void {
    if (this.isDisposed()) return
    const analysis = options.analysis ?? options.preparedDocument?.analysis
    requireAnalysisBuffer(session, analysis)
    this.runDocumentReplacement(() => {
      this.view.clearPendingDocumentSync()
      const savedScroll = this.presentation.prepareReplacement()
      if (savedScroll)
        options = {
          ...options,
          scrollPosition: preservedScrollPosition(savedScroll, options.scrollPosition),
        }
      const replacingDocument = this.document.session !== null
      this.bufferBinding.disposeBufferSubscriptions()
      const attachment = this.document.attachSession(session, options)
      this.view.useExternalWrap()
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
        this.view.tabSizePolicy,
      )
      recordEditorPerformanceDiagnostic('editor.document.attach', {
        prepared: prepared !== null,
        structural: preparedTransferStage(prepared?.structural),
        highlighter: preparedTransferStage(prepared?.highlighter),
      })
      this.view.invalidateCaptures()
      this.syntaxInstallation.pipeline.startDocument(syntaxDocument, prepared)
      this.telemetry.documentEvent('startedCount')
      this.syncViewEditability()
      this.view.renderAttached(attachment.textSnapshot, options.scrollPosition, prepared, () => {
        const range = this.getPrefetchRange()
        if (prepared) this.syntaxInstallation.pipeline.adoptPreparedReadyResults(prepared, range)
        else this.syntaxInstallation.pipeline.adoptReadyAnalysis(range)
      })
      this.view.publishReplacement(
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
    if (this.isDisposed() || !session) return
    this.operations.runInOperation(() => {
      const previous = this.document.analysisOptions
      requireAnalysisBuffer(session, analysisFor({ ...previous, ...configuration }))
      const changed = this.document.configure(configuration)
      if (!changed) return
      if (changed === 'syntax') this.restartSyntax(session, previous)
      this.syncViewEditability()
      this.view.notifyConfigurationChanged()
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
        ? this.syntaxInstallation.borrowPreparedDocument(source, options, this.view.tabSizePolicy)
        : null
    const scroll = this.getScrollPosition()
    const syntax = this.syntaxInstallation.pipeline
    this.view.restartSyntax(
      () => syntax.startDocument(source, prepared),
      () => {
        const range = this.getPrefetchRange()
        if (prepared) syntax.adoptPreparedReadyResults(prepared, range)
        else syntax.adoptReadyAnalysis(range)
      },
    )
    this.presentation.finishSyntaxUpdate()
    this.refreshSyntax(this.document.documentVersion)
    this.applyDocumentScrollPosition(scroll)
  }

  runWhenCompositionEnds(run: () => void): void {
    if (this.isDisposed()) return
    const version = this.document.documentVersion
    this.view.runWhenCompositionEnds(() => {
      if (!this.isDisposed() && version === this.document.documentVersion) run()
    })
  }

  detachSession(): void {
    this.transactions.hold(() => {
      this.view.clearPendingDocumentSync()
      this.navigationHistory.clearJumps()
      this.view.resetFolds()
      this.bufferBinding.disposeBufferSubscriptions()
      this.syntaxInstallation.pipeline.clearDocument()
      this.bufferBinding.releaseAnalysis()
      this.document.detachSession()
      this.view.useHostWrap()
      this.view.closeView()
      this.telemetry.documentEvent('detachedCount')
    })
  }

  clear(): void {
    this.transactions.hold(() => {
      this.view.clearPendingDocumentSync()
      this.navigationHistory.clearJumps()
      this.presentation.clear()
      this.bufferBinding.rotateDetachedHistory()
      this.bufferBinding.disposeBufferSubscriptions()
      this.document.clear()
      this.view.useHostWrap()
      this.syntaxInstallation.pipeline.clearDocument()
      this.bufferBinding.releaseAnalysis()
      this.view.clearView()
      this.telemetry.documentEvent('clearedCount')
    })
  }

  resetOwnedDocument(
    document: EditorOpenDocumentOptions,
    options: ResetOwnedDocumentOptions,
    transactionBefore?: ReplacementTransactionBefore,
  ): number {
    this.view.clearPendingDocumentSync()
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
    this.view.useHostWrap(attachment.session)
    this.bufferBinding.attachAnalysis(attachment.session)
    this.bufferBinding.subscribeToBufferSession(attachment.session)
    this.presentation.adoptDocument(attachment.documentVersion)
    this.view.invalidateCaptures()
    this.syntaxInstallation.pipeline.startDocument({
      ...this.document.syntaxSource(attachment.session),
      analysis: this.bufferBinding.analysis,
    })
    this.telemetry.documentEvent('startedCount')
    this.syncViewEditability()
    this.view.renderOwned(attachment.textSnapshot, options.scrollPosition, document.tokens)
    this.view.publishReplacement('owned', replacingDocument, options.scrollPosition)
    this.presentation.finishReplacement()
    transaction?.()
    return attachment.documentVersion
  }

  initializeDefaultText(text: string | undefined): void {
    if (text === undefined) return

    this.resetOwnedDocument(
      { text },
      {
        documentId: null,
        persistentIdentity: false,
        scrollPosition: DOCUMENT_START_SCROLL_POSITION,
      },
    )
  }

  applyDocumentScrollPosition(scrollPosition?: EditorScrollPosition): void {
    this.view.applyDocumentScrollPosition(scrollPosition)
  }

  canEditDocument(): boolean {
    if (this.view.provisional) return false
    if (!this.document.canEditDocument()) return false
    const session = editorBufferSession(this.document.session)
    if (!session) return true
    return !getDocumentMutationLeaseState(session.buffer).isLeased
  }

  syncViewEditability(): void {
    this.view.syncEditability(this.canEditDocument())
  }
}

function analysisFor(configuration: EditorDocumentConfiguration) {
  return configuration.analysis ?? configuration.preparedDocument?.analysis
}
