import { nowMs, getPieceTreeSnapshot } from '@singapore-editor/core/internals'
import { appendTiming } from '../timing'
import { invalidateRowRectMeasurements } from '../../virtualization/virtualizedTextViewGeometry'
import type { EditorDocumentBufferBinding } from '../document/documentBufferBinding'
import type { EditorDisplayProjections } from './displayProjections'
import type { EditorFolds } from '../editorFolds'
import { projectTokensThroughEdit, projectTokensThroughEdits } from '../../syntax/tokenProjection'
import { createTextEditBatch, type TextEditBatch } from '../../syntax/textEditBatch'
import {
  measureEditorPerformance,
  createError,
  type EditorBufferSession,
  recordEditorPerformanceDiagnostic,
  documentSessionChangeTextSnapshot,
  type DocumentSessionChange,
  EditorTokenStore,
  type TextEdit,
  createStringTextSnapshot,
  type TextSnapshot,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'
import type { EditorSyntaxInstallation } from '../language/syntaxPipeline'
import { type EditorDocumentController, editorBufferSession } from '../documentController'
import type { EditorLifecycleLogger } from '../lifecycleLogger'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import type { EditorPreparedDocumentPayload } from '../preparedDocument'

export class EditorDocumentRenderer {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly bufferBinding: EditorDocumentBufferBinding,
    private readonly getFolds: () => EditorFolds | null,
    private readonly projections: EditorDisplayProjections,
    private readonly syntaxInstallation: EditorSyntaxInstallation,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly contentChanged: () => void,
    private readonly runInOperation: (run: () => void) => void,
  ) {}

  editBufferSession(
    session: EditorBufferSession,
    operation: string,
    edits: readonly TextEdit[],
    tokens: EditorTokenStore | null,
  ): void {
    // The same gate edit() applies, so a read-only or still-provisional view cannot write the buffer.
    if (this.view.isProvisional || !this.document.canEditDocument()) {
      throw createError({
        code: 'EDITOR_NOT_EDITABLE',
        status: 409,
        message: `${operation} cannot edit the buffer through an editor that is not editable`,
        why: 'The editor is read-only, or is still showing saved paint in place of its document.',
        fix: 'Make the editor editable, or wait until it has finished opening the document.',
        internal: {
          operation,
          provisional: this.view.isProvisional,
          editability: this.document.editability,
          documentMode: this.document.documentMode,
        },
      })
    }
    // Tokens are adopted inside the edit's operation: its listeners run when it ends, and one of
    // them may open another document that these tokens do not describe.
    this.runInOperation(() => {
      const change = session.applyEdits(edits)
      if (change.kind !== DocumentSessionChangeKind.none)
        this.bufferBinding.applySessionChange(change, `editor.${operation}`, nowMs())
      if (tokens) this.adoptTokens(tokens)
    })
  }

  renderContent(text: string | TextSnapshot, tokens?: EditorTokenStore): void {
    const folds = this.getFolds()
    const savedFolds = folds
      ? editorBufferSession(this.document.session)?.view.getFoldState()
      : undefined
    folds?.resetFallback()
    const textSnapshot = typeof text === 'string' ? createStringTextSnapshot(text) : text
    this.document.setRenderedTextSnapshot(textSnapshot)
    this.bufferBinding.recordDetachedTextChange(null)
    // One render, or the view paints the new text under the outgoing document's tokens first.
    this.view.runAtomicRender(() => {
      this.view.measureInitialViewport()
      this.view.setText(textSnapshot)
      this.projections.retagDisplayProjectionSources()
      this.projections.syncInjectedTextRows()
      this.adoptTokens(tokens ?? EditorTokenStore.empty(), tokens !== undefined)
    })
    folds?.dropManualFolds()
    folds?.clearSyntaxFolds()
    folds?.restoreViewFolds(savedFolds)
    this.projections.applyRangeDecorations()
    this.contentChanged()
    this.telemetry.contentSet()
  }

  renderEdit(
    edit: TextEdit,
    tokens: EditorTokenStore,
    nextTextSnapshot: TextSnapshot,
    currentTokens = true,
  ): void {
    this.view.runAtomicRender(() => {
      const batch = createTextEditBatch(this.document.textSnapshot, nextTextSnapshot, [edit])
      this.document.setRenderedTextSnapshot(nextTextSnapshot)
      this.bufferBinding.recordDetachedTextChange([edit])
      this.projections.retagDisplayProjectionSources()
      measureEditorPerformance('editor.view.applyEdit', () =>
        this.view.applyEdit(edit, nextTextSnapshot, () => this.getFolds()?.updateFallback(batch)),
      )
      this.projections.syncInjectedTextRows()
      measureEditorPerformance(
        'editor.tokens.adoptProjected',
        () => this.adoptTokens(tokens, currentTokens),
        () => ({
          tokenCount: tokens.length,
        }),
      )
    })
  }

  adoptTokens(tokens: EditorTokenStore, current = true): void {
    this.syntaxInstallation.pipeline.setTokens(tokens, current)
  }

  renderPreparedDocument(
    textSnapshot: TextSnapshot,
    prepared: EditorPreparedDocumentPayload,
  ): void {
    const folds = this.getFolds()
    const savedFolds = folds
      ? editorBufferSession(this.document.session)?.view.getFoldState()
      : undefined
    this.view.measureInitialViewport()
    this.document.setRenderedTextSnapshot(textSnapshot)
    this.bufferBinding.recordDetachedTextChange(null)
    const tokens = this.syntaxInstallation.pipeline.stagePreparedReadyTokens(prepared)
    this.view.setText(textSnapshot, prepared.lineStarts, tokens)
    this.projections.retagDisplayProjectionSources()
    this.projections.syncInjectedTextRows()
    folds?.dropManualFolds()
    folds?.installPreparedFallbackFolds(prepared.fallbackFoldIndex)
    folds?.restoreViewFolds(savedFolds)
    this.projections.applyRangeDecorations()
    this.telemetry.contentSet()
  }

  acceptSessionChange(change: DocumentSessionChange): DocumentSessionChange {
    this.syntaxInstallation.pipeline.acceptChange(change)
    const renderStart = nowMs()
    measureEditorPerformance('editor.renderSessionChange', () => this.renderSessionChange(change))
    invalidateRowRectMeasurements()
    return appendTiming(change, 'editor.render', renderStart)
  }

  private renderSessionChange(change: DocumentSessionChange): void {
    const edit = change.edits[0]
    if (
      change.kind === DocumentSessionChangeKind.selection ||
      change.kind === DocumentSessionChangeKind.synchronize ||
      change.kind === DocumentSessionChangeKind.none
    ) {
      return
    }

    const renderedSnapshot = getPieceTreeSnapshot(this.document.textSnapshot)
    if (renderedSnapshot === change.snapshot) return
    const transaction = change.transaction
    const expectedSnapshot =
      change.kind === DocumentSessionChangeKind.undo
        ? transaction?.snapshotAfter
        : transaction?.snapshotBefore
    if (renderedSnapshot && expectedSnapshot && renderedSnapshot !== expectedSnapshot) {
      recordEditorPerformanceDiagnostic('editor.document.projectionReset', {
        kind: change.kind,
        renderedLength: renderedSnapshot.length,
        expectedLength: expectedSnapshot.length,
        targetLength: change.snapshot.length,
      })
      this.renderContent(change.textSnapshot)
      return
    }

    if (edit && change.edits.length === 1) {
      const previousTextSnapshot = this.document.textSnapshot
      const folds = this.getFolds()
      const foldProjection = folds?.projectSyntaxEdit(edit, previousTextSnapshot) ?? null
      const projectedTokens = measureEditorPerformance(
        'editor.projectTokens',
        () =>
          projectTokensThroughEdit(this.syntaxInstallation.baseTokens, edit, previousTextSnapshot),
        () => ({ tokenCount: this.syntaxInstallation.baseTokens.length }),
      )
      const rowDecorationsProjected = this.projections.rowDecorations.projectLineEdit(
        edit,
        previousTextSnapshot,
        this.view.getLineStartsView(),
      )
      folds?.adoptEditProjection(edit, previousTextSnapshot, foldProjection)
      this.renderEdit(edit, projectedTokens, documentSessionChangeTextSnapshot(change), false)
      folds?.scheduleFallbackFoldProjection()
      if (rowDecorationsProjected)
        this.view.setRowDecorations(this.projections.rowDecorations.compose())
      return
    }

    if (edit) {
      this.renderSessionBatch(
        createTextEditBatch(this.document.textSnapshot, change.textSnapshot, change.edits),
      )
      return
    }

    this.renderContent(change.textSnapshot)
  }

  private renderSessionBatch(batch: TextEditBatch): void {
    const folds = this.getFolds()
    const projectedFolds = folds?.projectBatch(batch)
    const tokens = measureEditorPerformance('editor.projectTokens', () =>
      projectTokensThroughEdits(this.syntaxInstallation.baseTokens, batch),
    )
    this.view.runAtomicRender(() => {
      this.document.setRenderedTextSnapshot(batch.after)
      this.bufferBinding.recordDetachedTextChange(batch.edits)
      this.projections.retagDisplayProjectionSources()
      measureEditorPerformance('editor.view.applyEditBatch', () => this.view.applyEditBatch(batch))
      this.projections.syncInjectedTextRows()
      if (projectedFolds) folds?.adoptBatch(batch, projectedFolds)
      if (this.projections.rowDecorations.projectBatch(batch)) {
        this.view.setRowDecorations(this.projections.rowDecorations.compose())
      }
      this.adoptTokens(tokens, false)
    })
  }
}
