import type { EditorViewportSyntax } from '../language/viewportSyntax'
import type { EditorOperationController } from './operationController'
import type { EditorNavigationHistory } from '../navigationHistory'
import type { EditorDocumentBufferBinding } from './documentBufferBinding'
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
import { DOCUMENT_START_SCROLL_POSITION } from '../view/scroll'
import { normalizeEditorDocumentMode, type ResetOwnedDocumentOptions } from '../editorDocument'
import { type EditorDocumentController, editorBufferSession } from '../documentController'
import type { EditorLifecycleLogger } from '../lifecycleLogger'
import type {
  EditorOptions,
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
    const analysis = options.analysis ?? options.preparedDocument?.analysis
    if (analysis && analysis.buffer !== editorBufferSession(session)?.buffer)
      throw new TypeError('Document analysis must reference the attached buffer')
    this.runDocumentReplacement(() => {
      const savedScroll = this.presentation.prepareReplacement()
      if (!options.scrollPosition && savedScroll)
        options = { ...options, scrollPosition: savedScroll }
      const replacingDocument = this.document.session !== null
      this.bufferBinding.disposeBufferSubscriptions()
      const attachment = this.document.attachSession(session, options)
      this.view.useExternalWrap()
      this.presentation.adoptDocument(attachment.documentVersion)
      this.bufferBinding.attachAnalysis(
        session,
        options.analysis ?? options.preparedDocument?.analysis,
      )
      this.bufferBinding.subscribeToBufferSession(session)
      const syntaxDocument = {
        analysis: this.bufferBinding.analysis,
        structuralConfigurationTag: options.structuralConfigurationTag,
        highlighterConfigurationTag: options.highlighterConfigurationTag,
        documentId: attachment.internalDocumentId,
        languageId: attachment.languageId,
        textSnapshot: attachment.textSnapshot,
        snapshot: attachment.session.getSnapshot(),
      }
      const { preparedDocument } = options
      if (preparedDocument) this.syntaxInstallation.install(preparedDocument.createSyntaxController)
      const prepared =
        preparedDocument?.borrow(
          this.syntaxInstallation.pipeline.preparedDocumentMatch(syntaxDocument, {
            ...this.view.tabSizePolicy,
            documentConfigurationTag: options.documentConfigurationTag ?? [],
            highlighterConfigurationTag: options.highlighterConfigurationTag ?? [],
            structuralConfigurationTag: options.structuralConfigurationTag ?? [],
          }),
        ) ?? null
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

  detachSession(): void {
    this.transactions.hold(() => {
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
    const savedScroll = this.presentation.prepareReplacement()
    if (!options.scrollPosition && savedScroll)
      options = { ...options, scrollPosition: savedScroll }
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
      analysis: this.bufferBinding.analysis,
      documentId: attachment.internalDocumentId,
      languageId: attachment.languageId,
      textSnapshot: attachment.textSnapshot,
      snapshot: attachment.session.getSnapshot(),
    })
    this.telemetry.documentEvent('startedCount')
    this.syncViewEditability()
    this.view.renderOwned(attachment.textSnapshot, options.scrollPosition, document.tokens)
    this.view.publishReplacement('owned', replacingDocument, options.scrollPosition)
    this.presentation.finishReplacement()
    transaction?.()
    return attachment.documentVersion
  }

  initializeDefaultText(options: Pick<EditorOptions, 'defaultText' | 'documentMode'>): void {
    if (options.defaultText === undefined) return

    this.resetOwnedDocument(
      {
        text: options.defaultText,
        documentMode: normalizeEditorDocumentMode(options.documentMode),
        languageId: null,
      },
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
