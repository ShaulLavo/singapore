import { nowMs } from '../runtime/clock'
import {
  applyBatchToPieceTable,
  diffPieceTableSnapshots,
  normalizeLineEndings,
  retainPieceTableSnapshot,
  snapBatchEditRanges,
  type PieceTableAnchor,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import { bufferStorageIdentity } from '@singapore-editor/textbuffer/internal/buffers'
import { captureIdentitySelections, resolveIdentitySelections } from './model/authoredHistory'
import {
  applyTextToSelections,
  backspaceSelections,
  deleteSelections,
  forwardDeleteSelections,
  indentSelections,
  outdentSelections,
} from './model/documentSelectionEdits'
import type {
  AcquireDocumentMutationLeaseResult,
  BeginReverseDocumentTransactionSequenceResult,
  CompleteReverseDocumentTransactionSequenceResult,
  DocumentEditAuthor,
  DocumentMutationLease,
  DocumentMutationLeaseState,
  DocumentMutationLeaseStateListener,
  DocumentSessionApplyEditsOptions,
  DocumentSessionChange,
  DocumentSessionChangeKind,
  DocumentSessionEditHistoryMode,
  DocumentSessionEditSelection,
  DocumentSessionReconcileOptions,
  DocumentTransaction,
  DocumentTransactionCommitOptions,
  DocumentTransactionCommitTarget,
  DocumentTransactionHistory,
  DocumentTransactionMetadata,
  DocumentTransactionReceipt,
  DocumentTransactionSequenceReverseCursor,
  EditorHistoryGraph,
  EditorSaveCheckpoint,
  EditorTextBuffer,
  EditorTextBufferChange,
  EditorTextBufferChangeListener,
  EditorTextBufferOptions,
  EditorTextOrigin,
  EditorViewSession,
  PreparedDocumentCommitResult,
  PreparedDocumentTransaction,
  ReleaseDocumentMutationLeaseResult,
  ReleaseDocumentTransactionResult,
  ReverseDocumentTransactionResult,
  ReverseDocumentTransactionSequenceSegmentResult,
  RotateDocumentSyncSegmentResult,
  SealDocumentTransactionResult,
} from './model/documentSession'
import { createDocumentTextSnapshot, type DocumentTextSnapshot } from './model/documentTextSnapshot'
import {
  DocumentEditChain,
  type DocumentChangesSinceSyncPoint,
  type DocumentEditChainRecord,
  type DocumentLogicalRevisionScope,
  type DocumentSyncPoint,
} from './model/editChain'
import { EditorEventSource } from '../runtime/emitter'
import { EditorBufferChangeQueue } from './bufferChangeQueue'
import type { EditorWorkScheduler } from '../runtime/workScheduler'
import {
  checkoutEditorHistory,
  clearEditorHistoryRedo,
  commitEditorHistory,
  createEditorHistory,
  editorHistoryPath,
  preferEditorHistoryBranch,
  redoEditorHistory,
  replaceEditorHistoryState,
  undoEditorHistory,
  type HistoryNodeId,
} from './model/history'
import {
  restoreDocumentHistory,
  serializeDocumentHistory,
  type SerializedEditorHistory,
} from './model/historySerialization'
import { reconciledEdits, reconcileSelections } from './model/reconciliation'
import { DocumentSaveState } from './model/saveCheckpoint'
import {
  createSelectionIdFactory,
  markSelectionSetDirty,
  type SelectionSet,
} from '../text/selections'
import {
  TextStorageMaintenance,
  type TextStorageMaintenanceStats,
} from './model/textStorageMaintenance'
import type { TextEdit } from '../tokens'
import {
  createTypingRun,
  describeDocumentHistory,
  historyStorageSnapshots,
  isTypingRunIdleExpired,
  recordDocumentEdit,
  settleAuthoredHistory,
  type DocumentHistory,
  type TypingRun,
} from './historyEdits'
import {
  appendTiming,
  createDocumentSessionChange,
  documentChangeLogicalRevision,
  ordinaryTransactionMetadata,
} from './sessionChange'
import { invertTextEdits, isEffectiveTextEdit, normalizeTextEdits } from './textEdits'
import {
  createDetachedBarrier,
  createReceipt,
  createReverseCursor,
  describeDocumentBarrier,
  preparedTransactionRecord,
  receiptStates,
  reciprocalTransaction,
  reverseCursorStates,
  type DocumentBarrierState,
  type ReverseSequenceState,
} from './transactionReceipts'
import {
  captureReconciledViewSelections,
  capturePublishedViewSelections,
  createInitialSelectionSet,
  createNormalizedSelectionSetForSnapshot,
  mapViewSelections,
} from './viewSession'

export type InitialBufferSource = {
  readonly snapshot: PieceTableSnapshot
  readonly text?: string
}

type CommitEditOptions = {
  readonly origin?: EditorTextOrigin
  readonly author?: unknown
  readonly history: DocumentSessionEditHistoryMode
  readonly metadata: DocumentTransactionMetadata
  readonly selectionBefore: SelectionSet<PieceTableAnchor>
  readonly sourceView: EditorViewSession | null
}

// Roughly 512MB of UTF-16 for one string, so past this point materializing the
// whole document is a bug rather than a slow path.
export const MAX_HEAP_OPERATION_LENGTH = 256 * 1024 * 1024

export const exceedsHeapOperationBudget = (length: number): boolean =>
  length > MAX_HEAP_OPERATION_LENGTH

const transactionSources = new WeakMap<
  EditorTextBuffer,
  EditorEventSource<EditorTextBufferChange>
>()

const bufferWorkSchedulerAttachers = new WeakMap<
  EditorTextBuffer,
  (scheduler: EditorWorkScheduler) => () => void
>()

/** Temporarily lends an attached editor's scheduler to this buffer's storage maintenance. */
export function attachBufferWorkScheduler(
  buffer: EditorTextBuffer,
  scheduler: EditorWorkScheduler,
): () => void {
  return bufferWorkSchedulerAttachers.get(buffer)?.(scheduler) ?? (() => undefined)
}

/** Capture commits before change callbacks can author another transition. */
export function subscribeDocumentTransactions(
  buffer: EditorTextBuffer,
  listener: (event: EditorTextBufferChange) => void,
): () => void {
  let source = transactionSources.get(buffer)
  if (!source) {
    source = new EditorEventSource({ action: 'editor.buffer.transaction_listener_failed' })
    transactionSources.set(buffer, source)
  }
  const subscription = source.subscribe(listener)
  return () => {
    subscription.dispose()
    if (source.size === 0 && transactionSources.get(buffer) === source)
      transactionSources.delete(buffer)
  }
}

export class PieceTableEditorTextBuffer implements EditorTextBuffer {
  private readonly changeQueue = new EditorBufferChangeQueue<EditorTextBufferChange>((event) =>
    this.changes.fire(event),
  )
  private readonly changes = new EditorEventSource<EditorTextBufferChange>({
    action: 'editor.buffer.change_listener_failed',
  })
  private readonly leaseChanges = new EditorEventSource<DocumentMutationLeaseState>({
    action: 'editor.buffer.lease_listener_failed',
  })
  private readonly editChain = new DocumentEditChain(0, 0)
  private applyLocalEdits: DocumentEditAuthor = applyBatchToPieceTable
  private history: DocumentHistory
  private readonly saveState: DocumentSaveState
  private revision = 0
  private mutationLease: DocumentMutationLease | null = null
  private deferredReconcile: {
    readonly snapshot: PieceTableSnapshot
    readonly options: DocumentSessionReconcileOptions
    readonly sourceView: EditorViewSession | null
  } | null = null
  private currentBarrier: DocumentBarrierState | null = null
  private typingRun: TypingRun | null = null
  private textSnapshot: DocumentTextSnapshot
  private readonly tooLargeForHeapOperation: boolean
  private readonly retainedHistoryStates: number | undefined
  private readonly now: () => number
  private subscribers = 0
  private readonly storageMaintenance: TextStorageMaintenance

  public constructor(initial: InitialBufferSource, options: EditorTextBufferOptions = {}) {
    this.retainedHistoryStates = options.retainedHistoryStates
    this.now = options.now ?? Date.now
    this.storageMaintenance = new TextStorageMaintenance(
      () => this.storageSnapshots(),
      () => this.history.current,
      options.workScheduler,
    )
    bufferWorkSchedulerAttachers.set(this, (scheduler) =>
      this.storageMaintenance.attachScheduler(scheduler),
    )
    const snapshot = initial.snapshot
    const selections = createInitialSelectionSet(snapshot, createSelectionIdFactory())
    this.history = this.createHistory(snapshot, selections)
    this.saveState = new DocumentSaveState(snapshot)
    this.textSnapshot = createDocumentTextSnapshot(snapshot, initial.text)
    this.tooLargeForHeapOperation = exceedsHeapOperationBudget(snapshot.length)
  }

  public setEditAuthor(author: DocumentEditAuthor): { dispose(): void } {
    if (this.applyLocalEdits !== applyBatchToPieceTable)
      throw new TypeError('document already has an edit author')
    // Snapshot history cannot cross into selective history after remote text changes its base.
    this.history = this.createHistory(this.history.current, this.history.selections)
    this.typingRun = null
    this.applyLocalEdits = author
    return {
      dispose: () => {
        if (this.applyLocalEdits !== author) return
        this.applyLocalEdits = applyBatchToPieceTable
        this.history = this.createHistory(this.history.current, this.history.selections)
        this.typingRun = null
      },
    }
  }

  public assertNativeTransactions(): void {
    if (this.applyLocalEdits !== applyBatchToPieceTable)
      throw new TypeError('authored documents require local edits or reconcile')
  }

  public applyText(
    selections: SelectionSet<PieceTableAnchor>,
    rawText: string,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease)
      return appendTiming(this.createChange('none', []), 'session.applyText', start)
    // Pasted text is the common CRLF carrier; flatten before the edits are
    // derived so selections land where the inserted text actually ends.
    const text = normalizeLineEndings(rawText)
    if (text.length === 0) {
      return appendTiming(this.createChange('none', []), 'session.applyText', start)
    }

    const result = applyTextToSelections(
      this.history.current,
      selections,
      text,
      this.applyLocalEdits,
    )
    return appendTiming(
      this.commitEdit(result.snapshot, result.selections, result.edits, {
        history: 'record',
        metadata: ordinaryTransactionMetadata('keyboard', 'insert-text'),
        selectionBefore: selections,
        sourceView,
      }),
      'session.applyText',
      start,
    )
  }

  public indentSelection(
    selections: SelectionSet<PieceTableAnchor>,
    text: string,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease) {
      return appendTiming(this.createChange('none', []), 'session.indentSelection', start)
    }
    const result = indentSelections(this.history.current, selections, text, this.applyLocalEdits)
    return appendTiming(
      this.commitEdit(result.snapshot, result.selections, result.edits, {
        history: 'record',
        metadata: ordinaryTransactionMetadata('keyboard', 'indent'),
        selectionBefore: selections,
        sourceView,
      }),
      'session.indentSelection',
      start,
    )
  }

  public outdentSelection(
    selections: SelectionSet<PieceTableAnchor>,
    tabSize: number,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease) {
      return appendTiming(this.createChange('none', []), 'session.outdentSelection', start)
    }
    const result = outdentSelections(
      this.history.current,
      selections,
      tabSize,
      this.applyLocalEdits,
    )
    return appendTiming(
      this.commitEdit(result.snapshot, result.selections, result.edits, {
        history: 'record',
        metadata: ordinaryTransactionMetadata('keyboard', 'outdent'),
        selectionBefore: selections,
        sourceView,
      }),
      'session.outdentSelection',
      start,
    )
  }

  public applyEdits(
    selections: SelectionSet<PieceTableAnchor>,
    edits: readonly TextEdit[],
    options: DocumentSessionApplyEditsOptions = {},
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease) {
      return appendTiming(this.createChange('none', []), 'session.applyEdits', start)
    }
    if (
      options.origin &&
      options.origin !== 'local' &&
      options.origin !== 'view' &&
      this.applyLocalEdits !== applyBatchToPieceTable
    )
      throw new TypeError('authored documents require reconcile for non-local updates')
    const normalizedEdits = normalizeTextEdits(edits)
    if (normalizedEdits.length === 0) {
      return appendTiming(this.createChange('none', []), 'session.applyEdits', start)
    }

    // Snapping can widen an edit off a surrogate pair, so the applied ranges are
    // not always the ones we were handed. Everything downstream of this change —
    // undo inversion, incremental re-render, decoration remapping, the LSP's
    // copy of the document — has to be told what actually happened.
    const appliedEdits = snapBatchEditRanges(this.history.current, normalizedEdits)
    const nextSnapshot = this.applyLocalEdits(this.history.current, appliedEdits, options)
    const effectiveEdits = appliedEdits.filter(isEffectiveTextEdit)
    if (effectiveEdits.length === 0) {
      return appendTiming(this.createChange('none', []), 'session.applyEdits', start)
    }

    const nextSelections = this.selectionsAfterProgrammaticEdit(
      nextSnapshot,
      selections,
      options.selection,
      options.selections,
    )
    return appendTiming(
      this.commitEdit(nextSnapshot, nextSelections, effectiveEdits, {
        history: options.history ?? 'record',
        origin: options.origin,
        author: options.author,
        metadata: ordinaryTransactionMetadata('programmatic', 'programmatic-edit'),
        selectionBefore: selections,
        sourceView,
      }),
      'session.applyEdits',
      start,
    )
  }

  public reconcile(
    base: PieceTableSnapshot,
    batches: readonly (readonly TextEdit[])[],
    options: DocumentSessionReconcileOptions,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const before = this.history.current
    let snapshot = retainPieceTableSnapshot(base)
    for (const batch of batches) {
      const edits = snapBatchEditRanges(snapshot, normalizeTextEdits(batch))
      snapshot = applyBatchToPieceTable(snapshot, edits)
    }
    if (this.mutationLease) {
      this.deferredReconcile = { snapshot, options, sourceView }
      return this.createChange('none', [])
    }
    const supplied =
      options?.edits && snapBatchEditRanges(before, normalizeTextEdits(options.edits))
    const edits = reconciledEdits(before, snapshot, supplied)
    const selections = reconcileSelections(before, snapshot, this.history.selections, edits)
    const mappedViews = captureReconciledViewSelections(this, before, snapshot, edits)
    this.settleAuthoredHistory(snapshot)
    this.history = replaceEditorHistoryState(this.history, snapshot, selections)
    this.typingRun = null
    for (const mapped of mappedViews) mapped.view.acceptBufferSelections(mapped.selections)
    if (sourceView && !mappedViews.some((mapped) => mapped.view === sourceView)) {
      sourceView.acceptBufferSelections(
        reconcileSelections(before, snapshot, sourceView.getSelections(), edits),
      )
    }
    return this.publish({
      revision: {
        edits,
        logicalRevisionCount: 1,
        logicalRevisionScope: null,
        textChanged: edits.length > 0,
      },
      createChange: () => this.createChange('reconcile', edits),
      origin: options.origin ?? 'remote',
      author: options.author,
    })
  }

  public backspace(
    selections: SelectionSet<PieceTableAnchor>,
    sourceView: EditorViewSession | null = null,
    tabSize?: number,
  ): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease) {
      return appendTiming(this.createChange('none', []), 'session.backspace', start)
    }
    const result = backspaceSelections(
      this.history.current,
      selections,
      tabSize,
      this.applyLocalEdits,
    )
    return appendTiming(
      this.commitEdit(result.snapshot, result.selections, result.edits, {
        history: 'record',
        metadata: ordinaryTransactionMetadata('keyboard', 'backspace'),
        selectionBefore: selections,
        sourceView,
      }),
      'session.backspace',
      start,
    )
  }

  public deleteSelection(
    selections: SelectionSet<PieceTableAnchor>,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease) {
      return appendTiming(this.createChange('none', []), 'session.delete', start)
    }
    const result = deleteSelections(this.history.current, selections, this.applyLocalEdits)
    return appendTiming(
      this.commitEdit(result.snapshot, result.selections, result.edits, {
        history: 'record',
        metadata: ordinaryTransactionMetadata('keyboard', 'delete'),
        selectionBefore: selections,
        sourceView,
      }),
      'session.delete',
      start,
    )
  }

  public deleteForward(
    selections: SelectionSet<PieceTableAnchor>,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease) {
      return appendTiming(this.createChange('none', []), 'session.delete', start)
    }
    const result = forwardDeleteSelections(this.history.current, selections, this.applyLocalEdits)
    return appendTiming(
      this.commitEdit(result.snapshot, result.selections, result.edits, {
        history: 'record',
        metadata: ordinaryTransactionMetadata('keyboard', 'delete'),
        selectionBefore: selections,
        sourceView,
      }),
      'session.delete',
      start,
    )
  }

  public undo(sourceView: EditorViewSession | null = null): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease)
      return appendTiming(this.createChange('none', []), 'session.undo', start)
    if (this.applyLocalEdits.history)
      return this.moveAuthoredHistory(undoEditorHistory(this.history), 'undo', sourceView)
    if (this.applyLocalEdits.undo) {
      // The document author publishes its history transition through reconciliation.
      this.applyLocalEdits.undo()
      return appendTiming(this.createChange('none', []), 'session.undo', start)
    }
    const transaction = this.history.undo?.transaction ?? null
    const next = undoEditorHistory(this.history)
    if (next === this.history) {
      this.typingRun = null
      return appendTiming(this.createChange('none', []), 'session.undo', start)
    }

    this.typingRun = null
    this.history = next
    const publication = {
      edits: transaction?.inverseEdits ?? null,
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
      textChanged: true,
    }

    const change = this.publish({
      revision: publication,
      createChange: () =>
        appendTiming(
          this.createChange('undo', transaction?.inverseEdits ?? [], transaction),
          'session.undo',
          start,
        ),
      sourceView,
      origin: 'undo',
      updateSelections: true,
    })
    return change
  }

  public redo(sourceView: EditorViewSession | null = null): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease)
      return appendTiming(this.createChange('none', []), 'session.redo', start)
    if (this.applyLocalEdits.history)
      return this.moveAuthoredHistory(redoEditorHistory(this.history), 'redo', sourceView)
    if (this.applyLocalEdits.redo) {
      // The document author publishes its history transition through reconciliation.
      this.applyLocalEdits.redo()
      return appendTiming(this.createChange('none', []), 'session.redo', start)
    }
    const transaction = this.history.redo?.transaction ?? null
    const next = redoEditorHistory(this.history)
    if (next === this.history) {
      this.typingRun = null
      return appendTiming(this.createChange('none', []), 'session.redo', start)
    }

    this.typingRun = null
    this.history = next
    const publication = {
      edits: transaction?.edits ?? null,
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
      textChanged: true,
    }

    const change = this.publish({
      revision: publication,
      createChange: () =>
        appendTiming(
          this.createChange('redo', transaction?.edits ?? [], transaction),
          'session.redo',
          start,
        ),
      sourceView,
      origin: 'redo',
      updateSelections: true,
    })
    return change
  }

  public materializeFullText(): string {
    return this.textSnapshot.materializeFullText()
  }

  public getTextSnapshot(): DocumentTextSnapshot {
    return this.textSnapshot
  }

  public getSnapshot(): PieceTableSnapshot {
    return this.history.current
  }

  public getRevision(): number {
    return this.revision
  }

  public getDocumentSyncPoint(): DocumentSyncPoint {
    return this.editChain.point
  }

  public changesSinceDocumentSyncPoint(
    point: DocumentSyncPoint,
    scope: DocumentLogicalRevisionScope | null,
  ): DocumentChangesSinceSyncPoint | null {
    return this.editChain.changesSince(point, scope)
  }

  public changesBetweenDocumentSyncPoints(
    base: DocumentSyncPoint,
    target: DocumentSyncPoint,
    scope: DocumentLogicalRevisionScope | null,
  ): DocumentChangesSinceSyncPoint | null {
    return this.editChain.changesSince(base, scope, target)
  }

  public isTooLargeForHeapOperation(): boolean {
    return this.tooLargeForHeapOperation
  }

  public canUndo(): boolean {
    return this.applyLocalEdits.canUndo?.() ?? this.history.undo !== null
  }

  public getHistoryGraph(): EditorHistoryGraph {
    return describeDocumentHistory(this.history, describeDocumentBarrier(this.currentBarrier))
  }

  public checkoutHistoryState(
    id: HistoryNodeId,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease) {
      return appendTiming(this.createChange('none', []), 'session.checkout', start)
    }
    const next = checkoutEditorHistory(this.history, id)
    if (this.applyLocalEdits.history) return this.moveAuthoredHistory(next, 'checkout', sourceView)
    if (next === this.history) {
      this.typingRun = null
      return appendTiming(this.createChange('none', []), 'session.checkout', start)
    }

    this.typingRun = null
    const from = this.history.current
    const selectionBefore = this.history.selections
    this.history = next
    // One replacement spanning the changed region, so every attached view and the
    // language client receive a single consistent edit whatever the path was.
    const edit = diffPieceTableSnapshots(from, next.current)
    const edits: readonly TextEdit[] = edit ? [edit] : []
    const transaction: DocumentTransaction = {
      edits,
      inverseEdits: invertTextEdits(from, edits),
      snapshotBefore: from,
      snapshotAfter: next.current,
      selectionBefore,
      selectionAfter: next.selections,
      metadata: ordinaryTransactionMetadata('history', 'checkout'),
    }
    const publication = {
      edits,
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
      textChanged: edits.length > 0,
    }

    const change = this.publish({
      revision: publication,
      createChange: () =>
        appendTiming(this.createChange('checkout', edits, transaction), 'session.checkout', start),
      sourceView,
      updateSelections: true,
    })
    return change
  }

  private moveAuthoredHistory(
    next: DocumentHistory,
    kind: 'undo' | 'redo' | 'checkout',
    sourceView: EditorViewSession | null,
  ): DocumentSessionChange {
    if (next === this.history) return this.createChange('none', [])
    const previous = this.history
    const from = editorHistoryPath(previous, previous.currentId)
    const to = editorHistoryPath(previous, next.currentId)
    let common = 0
    while (common < from.length && from[common] === to[common]) common++
    const changes = from
      .slice(common)
      .reverse()
      .map((id) => ({
        transaction: previous.nodes.get(id)!.transaction!.authored!,
        active: false,
      }))
      .concat(
        to.slice(common).map((id) => ({
          transaction: previous.nodes.get(id)!.transaction!.authored!,
          active: true,
        })),
      )
    const snapshot = this.applyLocalEdits.history!.apply(changes)
    const selectionEdge =
      kind === 'undo'
        ? previous.nodes.get(previous.currentId)!.transaction!.authored!
        : next.nodes.get(next.currentId)!.transaction?.authored
    const baselineEdge = previous.nodes.get(from[common]!)?.transaction?.authored
    const identitySelections =
      kind === 'undo' ? selectionEdge?.before : (selectionEdge?.after ?? baselineEdge?.before)
    const selections = identitySelections
      ? resolveIdentitySelections(snapshot, identitySelections)
      : reconcileSelections(previous.current, snapshot, next.selections, [])
    const edit = diffPieceTableSnapshots(previous.current, snapshot)
    const edits = edit ? [edit] : []
    this.history = replaceEditorHistoryState(next, snapshot, selections)
    this.settleAuthoredHistory(snapshot)
    this.typingRun = null
    mapViewSelections(this, previous.current, snapshot, edits)
    const transaction: DocumentTransaction = {
      edits,
      inverseEdits: invertTextEdits(previous.current, edits),
      snapshotBefore: previous.current,
      snapshotAfter: snapshot,
      selectionBefore: previous.selections,
      selectionAfter: selections,
      metadata: ordinaryTransactionMetadata('history', kind),
    }
    return this.publish({
      revision: {
        edits,
        logicalRevisionCount: 1,
        logicalRevisionScope: null,
        textChanged: edits.length > 0,
      },
      createChange: () => this.createChange(kind, edits, transaction),
      sourceView,
      updateSelections: true,
      origin: kind === 'checkout' ? 'undo' : kind,
    })
  }

  private settleAuthoredHistory(snapshot: PieceTableSnapshot): void {
    const effects = this.applyLocalEdits.history?.settlement()
    if (effects) this.history = settleAuthoredHistory(this.history, snapshot, effects)
  }

  public clearHistory(sourceView: EditorViewSession | null = null): DocumentSessionChange {
    const start = nowMs()
    if (this.mutationLease || this.history.nodes.size === 1) {
      return appendTiming(this.createChange('none', []), 'session.clearHistory', start)
    }
    this.applyLocalEdits.history?.seal()
    this.history = {
      ...this.createHistory(this.history.current, this.history.selections),
      graphRevision: this.history.graphRevision + 1,
    }
    this.typingRun = null
    this.storageMaintenance.request(0, true)
    const change = this.publish({
      createChange: () =>
        appendTiming(this.createChange('checkout', []), 'session.clearHistory', start),
      sourceView,
    })
    return change
  }

  public serializeHistory(): SerializedEditorHistory | null {
    if (this.history.nodes.size === 1) return null
    return serializeDocumentHistory(this.history, this.applyLocalEdits.history?.identity())
  }

  public restoreHistory(data: SerializedEditorHistory): boolean {
    if (this.mutationLease || this.currentBarrier || this.history.nodes.size !== 1) return false
    const restored = restoreDocumentHistory(data, this.history.current, {
      retainedStates: this.retainedHistoryStates,
      authored: this.applyLocalEdits.history,
    })
    if (!restored) return false

    this.history = { ...restored, graphRevision: this.history.graphRevision + 1 }
    this.typingRun = null
    this.publish({ createChange: () => this.createChange('checkout', []), origin: 'external' })
    return true
  }

  public preferHistoryBranch(id: HistoryNodeId): boolean {
    const next = preferEditorHistoryBranch(this.history, id)
    if (next === this.history) return false
    this.history = next
    return true
  }

  private createHistory(
    snapshot: PieceTableSnapshot,
    selections: SelectionSet<PieceTableAnchor>,
  ): DocumentHistory {
    return createEditorHistory<
      PieceTableSnapshot,
      SelectionSet<PieceTableAnchor>,
      DocumentTransaction
    >(snapshot, selections, { committedAt: this.now(), retainedStates: this.retainedHistoryStates })
  }

  public canRedo(): boolean {
    return this.applyLocalEdits.canRedo?.() ?? this.history.redo !== null
  }

  public isDirty(): boolean {
    return this.saveState.isDirty(this.history.current)
  }

  public captureSaveCheckpoint(): EditorSaveCheckpoint {
    return this.saveState.capture(this.textSnapshot)
  }

  public markClean(checkpoint?: EditorSaveCheckpoint): void {
    const snapshot =
      checkpoint === undefined ? this.history.current : this.saveState.resolve(checkpoint)
    if (!this.setCleanSnapshot(snapshot)) return
    this.publish({ createChange: () => this.createChange('save-checkpoint', []) })
  }

  protected setCleanSnapshot(snapshot: PieceTableSnapshot): boolean {
    const changed = this.saveState.markClean(snapshot)
    this.storageMaintenance.request(0, true)
    return changed
  }

  public breakTypingRun(): void {
    this.typingRun = null
    this.applyLocalEdits.history?.seal()
  }

  public subscribe(listener: EditorTextBufferChangeListener): () => void {
    const subscription = this.changes.subscribe(listener)
    this.subscribers++
    this.storageMaintenance.resume()
    let active = true
    return () => {
      if (!active) return
      active = false
      subscription.dispose()
      if (--this.subscribers === 0) this.storageMaintenance.suspend()
    }
  }

  public getStorageMaintenanceStats(): Readonly<TextStorageMaintenanceStats> {
    return this.storageMaintenance.getStats()
  }

  private *storageSnapshots(): Generator<PieceTableSnapshot> {
    yield* this.saveState.storageSnapshots()
    yield this.textSnapshot.snapshot
    yield* historyStorageSnapshots(this.history)
    for (let barrier = this.currentBarrier; barrier; barrier = barrier.older) {
      yield* historyStorageSnapshots(barrier.historyBefore)
      for (const segment of barrier.segments) {
        yield segment.snapshotBefore
        yield segment.snapshotAfter
      }
    }
  }

  public acquireMutationLease(
    expectedRevision: number,
    expectedSnapshot: PieceTableSnapshot,
    ownerId: string,
  ): AcquireDocumentMutationLeaseResult {
    if (this.revision !== expectedRevision || this.getSnapshot() !== expectedSnapshot) {
      return { status: 'stale' }
    }
    if (this.mutationLease) {
      if (this.mutationLease.ownerId === ownerId) {
        return { status: 'acquired', lease: this.mutationLease }
      }
      return { status: 'busy' }
    }

    const lease = Object.freeze({ ownerId }) as DocumentMutationLease
    this.mutationLease = lease
    this.leaseChanges.fire(this.getMutationLeaseState())
    return { status: 'acquired', lease }
  }

  public releaseMutationLease(lease: DocumentMutationLease): ReleaseDocumentMutationLeaseResult {
    if (this.mutationLease !== lease) return { status: 'already-released' }

    this.mutationLease = null
    const deferred = this.deferredReconcile
    this.deferredReconcile = null
    if (deferred) {
      // A lease may have committed another edit; derive the transition from the actual buffer.
      const edit = diffPieceTableSnapshots(this.history.current, deferred.snapshot)
      this.reconcile(
        deferred.snapshot,
        [],
        { ...deferred.options, edits: edit ? [edit] : [] },
        deferred.sourceView,
      )
    }
    this.leaseChanges.fire(this.getMutationLeaseState())
    return { status: 'released' }
  }

  public getMutationLeaseState(): DocumentMutationLeaseState {
    return {
      isLeased: this.mutationLease !== null,
      ownerId: this.mutationLease?.ownerId ?? null,
    }
  }

  public subscribeMutationLeaseState(listener: DocumentMutationLeaseStateListener): () => void {
    const subscription = this.leaseChanges.subscribe(listener)
    return () => subscription.dispose()
  }

  public commitPrepared(
    target: DocumentTransactionCommitTarget,
    prepared: PreparedDocumentTransaction,
    options: DocumentTransactionCommitOptions,
    existingReceipt: DocumentTransactionReceipt | null = null,
  ): PreparedDocumentCommitResult {
    if (this.applyLocalEdits !== applyBatchToPieceTable || !this.canUsePrepared(target, prepared))
      return { status: 'stale' }
    if (!prepared.hasTextChange) {
      const cumulativeBarrier = this.cumulativeBarrier(existingReceipt)
      if (existingReceipt && !cumulativeBarrier) return { status: 'stale' }
      return this.commitLogicalOnly(target, prepared, cumulativeBarrier)
    }

    const selectionBefore = target.sourceView?.getSelections() ?? this.history.selections
    const selectionAfter = this.selectionsAfterProgrammaticEdit(
      prepared.snapshotAfter,
      selectionBefore,
      options.selection,
      options.selections,
    )
    const transaction = preparedTransactionRecord(
      prepared,
      selectionBefore,
      selectionAfter,
      options,
    )
    const revisionBefore = this.revision
    const historyBefore = this.history
    // Maintenance may have moved history to a reclaimed log while this was prepared on the old one.
    const storageBefore = bufferStorageIdentity(prepared.snapshotBefore.buffers)
    if (bufferStorageIdentity(prepared.snapshotAfter.buffers) !== storageBefore) {
      this.storageMaintenance.request(0, true)
    }
    const barrier = this.commitPreparedHistory(
      transaction,
      options.history,
      existingReceipt,
      historyBefore,
      revisionBefore,
    )

    target.sourceView?.acceptBufferSelections(selectionAfter)
    this.typingRun = null
    barrier.revisionAfter = revisionBefore + 1
    const change = this.publish({
      revision: {
        edits: prepared.edits,
        logicalRevisionCount: prepared.logicalRevisionCount,
        logicalRevisionScope: prepared.logicalRevisionScope,
        textChanged: true,
      },
      createChange: () => this.createChange('edit', prepared.edits, transaction),
      sourceView: target.sourceView,
      origin: 'external',
    })
    const receipt = createReceipt(barrier)
    return { status: 'committed', change, receipt }
  }

  public reverseReceipt(
    target: DocumentTransactionCommitTarget,
    receipt: DocumentTransactionReceipt,
  ): ReverseDocumentTransactionResult {
    const barrier = receiptStates.get(receipt)
    if (!barrier || barrier.buffer !== this || receipt.segmentCount !== 1) {
      return { status: 'stale' }
    }
    if (!this.canReverse(target, receipt, barrier)) return { status: 'stale' }

    const transaction = barrier.segments[0]!
    const historyAtAfter = this.history
    const wasInstalled = barrier.installed
    this.restoreHistoryForReverse(barrier, transaction)
    target.sourceView?.acceptBufferSelections(transaction.selectionBefore)
    const revisionBefore = this.revision
    const publication = {
      edits: receipt.inverseEdits,
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
      textChanged: true,
    }

    const reverseTransaction = reciprocalTransaction(transaction)
    const change = this.publish({
      revision: publication,
      createChange: () => this.createChange('edit', receipt.inverseEdits, reverseTransaction),
      sourceView: target.sourceView,
      origin: 'external',
    })
    const reciprocalBarrier = this.createReciprocalBarrier(
      barrier,
      reverseTransaction,
      historyAtAfter,
      wasInstalled,
      revisionBefore,
    )
    reciprocalBarrier.revisionAfter = this.revision
    const reciprocal = createReceipt(reciprocalBarrier)
    return { status: 'reversed', change, receipt: reciprocal }
  }

  public beginReverseSequence(
    target: DocumentTransactionCommitTarget,
    receipt: DocumentTransactionReceipt,
  ): BeginReverseDocumentTransactionSequenceResult {
    const barrier = receiptStates.get(receipt)
    if (!barrier || barrier.buffer !== this || receipt.segmentCount <= 1) {
      return { status: 'stale' }
    }
    if (!this.canReverse(target, receipt, barrier)) return { status: 'stale' }

    const nextSegmentIndex = receipt.segmentCount - 1
    const cursor = createReverseCursor(nextSegmentIndex)
    reverseCursorStates.set(cursor, {
      barrier,
      expectedCurrentBarrier: this.currentBarrier,
      expectedRevision: this.revision,
      historyBeforeReverse: this.history,
      receipt,
      revisionBefore: this.revision,
      wasInstalled: barrier.installed,
      completed: false,
      nextSegmentIndex,
      reversedTransactions: [],
    })
    return { status: 'started', cursor }
  }

  public reverseSequenceSegment(
    target: DocumentTransactionCommitTarget,
    cursor: DocumentTransactionSequenceReverseCursor,
    segmentIndex: number,
  ): ReverseDocumentTransactionSequenceSegmentResult {
    const state = reverseCursorStates.get(cursor)
    if (!state || state.nextSegmentIndex !== segmentIndex) return { status: 'out-of-order' }
    if (cursor.nextSegmentIndex !== segmentIndex) return { status: 'out-of-order' }
    if (!this.canContinueReverseSequence(target, state)) return { status: 'stale' }

    const transaction = state.barrier.segments[segmentIndex]
    if (!transaction || this.getSnapshot() !== transaction.snapshotAfter) {
      return { status: 'stale' }
    }

    if (segmentIndex === state.receipt.segmentCount - 1 && state.wasInstalled) {
      this.currentBarrier = state.barrier.older
      state.barrier.installed = false
      state.expectedCurrentBarrier = this.currentBarrier
    }
    this.setHistoryForSequenceReverse(state, transaction, segmentIndex)
    target.sourceView?.acceptBufferSelections(transaction.selectionBefore)
    const revisionBefore = this.revision
    const publication = {
      edits: transaction.inverseEdits,
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
      textChanged: true,
    }

    state.expectedRevision = revisionBefore + 1
    const reciprocal = reciprocalTransaction(transaction)
    state.reversedTransactions.push(reciprocal)
    state.nextSegmentIndex -= 1
    const change = this.publish({
      revision: publication,
      createChange: () => this.createChange('edit', transaction.inverseEdits, reciprocal),
      sourceView: target.sourceView,
      origin: 'external',
    })
    const nextCursor = createReverseCursor(state.nextSegmentIndex)
    reverseCursorStates.set(nextCursor, state)
    return { status: 'reversed', change, cursor: nextCursor }
  }

  public completeReverseSequence(
    target: DocumentTransactionCommitTarget,
    cursor: DocumentTransactionSequenceReverseCursor,
  ): CompleteReverseDocumentTransactionSequenceResult {
    const state = reverseCursorStates.get(cursor)
    if (!state || state.completed) return { status: 'incomplete' }
    if (cursor.nextSegmentIndex !== state.nextSegmentIndex) return { status: 'incomplete' }
    if (state.nextSegmentIndex >= 0) return { status: 'incomplete' }
    if (!this.canContinueReverseSequence(target, state)) return { status: 'stale' }
    if (this.getSnapshot() !== state.receipt.snapshotBefore) return { status: 'stale' }

    const transactions = state.reversedTransactions
    const first = transactions[0]
    const last = transactions.at(-1)
    if (!first || !last) return { status: 'incomplete' }

    const barrier: DocumentBarrierState = {
      buffer: this,
      historyBefore: this.history,
      older: this.currentBarrier,
      phase: state.barrier.phase,
      released: false,
      installed: !state.wasInstalled,
      revisionBefore: state.revisionBefore,
      revisionAfter: this.revision,
      history: state.barrier.history,
      segments: transactions,
    }
    if (barrier.installed) {
      barrier.historyBefore = state.historyBeforeReverse
      this.currentBarrier = barrier
      this.history = this.createHistory(last.snapshotAfter, last.selectionAfter)
    }
    state.completed = true
    this.storageMaintenance.request(0, true)
    const receipt = createReceipt(barrier)
    return { status: 'completed', receipt }
  }

  public sealReceipt(receipt: DocumentTransactionReceipt): SealDocumentTransactionResult | null {
    const barrier = receiptStates.get(receipt)
    if (!barrier || barrier.buffer !== this || barrier.released) return null
    const alreadySealed = barrier.phase === 'sealed'
    barrier.phase = 'sealed'
    barrier.historyBefore = clearEditorHistoryRedo(barrier.historyBefore)
    this.storageMaintenance.request(0, true)
    const sealedReceipt = createReceipt(barrier)
    return {
      receipt: sealedReceipt,
      status: alreadySealed ? 'already-sealed' : 'sealed',
    }
  }

  public releaseReceipt(receipt: DocumentTransactionReceipt): ReleaseDocumentTransactionResult {
    const barrier = receiptStates.get(receipt)
    if (!barrier || barrier.buffer !== this || barrier.released) {
      return { status: 'already-released' }
    }

    barrier.released = true
    barrier.installed = false
    this.unlinkBarrier(barrier)
    this.storageMaintenance.request(0, true)
    return { status: 'released' }
  }

  public rotateSyncSegment(
    expectedPoint: DocumentSyncPoint,
    lease: DocumentMutationLease,
  ): RotateDocumentSyncSegmentResult {
    if (this.mutationLease !== lease) return { status: 'stale' }
    if (this.editChain.point !== expectedPoint) return { status: 'stale' }

    this.editChain.rotate()
    return { status: 'rotated', syncPoint: this.editChain.point }
  }

  private canUsePrepared(
    target: DocumentTransactionCommitTarget,
    prepared: PreparedDocumentTransaction,
  ): boolean {
    if (this.revision !== prepared.expectedRevision) return false
    if (this.getSnapshot() !== prepared.snapshotBefore) return false
    if (this.mutationLease && target.mutationLease !== this.mutationLease) return false
    if (target.mutationLease && target.mutationLease !== this.mutationLease) return false
    return true
  }

  private commitLogicalOnly(
    target: DocumentTransactionCommitTarget,
    prepared: PreparedDocumentTransaction,
    cumulativeBarrier: DocumentBarrierState | null,
  ): PreparedDocumentCommitResult {
    const revisionBefore = this.revision
    const publication = {
      edits: [],
      logicalRevisionCount: prepared.logicalRevisionCount,
      logicalRevisionScope: prepared.logicalRevisionScope,
      textChanged: false,
    }

    if (cumulativeBarrier) cumulativeBarrier.revisionAfter = revisionBefore + 1
    const change = this.publish({
      revision: publication,
      createChange: () => this.createSynchronizeChange(prepared, target.sourceView),
      sourceView: target.sourceView,
      origin: 'external',
    })
    return { status: 'logical-only', change }
  }

  private cumulativeBarrier(
    receipt: DocumentTransactionReceipt | null,
  ): DocumentBarrierState | null {
    if (!receipt) return null
    const barrier = receiptStates.get(receipt)
    if (!barrier || barrier.buffer !== this) return null
    if (barrier.released || !barrier.installed) return null
    if (this.currentBarrier !== barrier) return null
    if (receipt.revisionAfter !== this.revision) return null
    if (receipt.snapshotAfter !== this.getSnapshot()) return null
    return barrier
  }

  private createSynchronizeChange(
    prepared: PreparedDocumentTransaction,
    sourceView: EditorViewSession | null,
  ): DocumentSessionChange {
    return createDocumentSessionChange({
      kind: 'synchronize',
      edits: [],
      transaction: null,
      snapshot: this.history.current,
      selections: sourceView?.getSelections() ?? this.history.selections,
      textSnapshot: this.textSnapshot,
      timings: [],
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      isDirty: this.isDirty(),
      logicalRevisionCount: prepared.logicalRevisionCount,
      logicalRevisionScope: prepared.logicalRevisionScope,
    })
  }

  private commitPreparedHistory(
    transaction: DocumentTransaction,
    history: DocumentTransactionHistory,
    existingReceipt: DocumentTransactionReceipt | null,
    historyBefore: DocumentHistory,
    revisionBefore: number,
  ): DocumentBarrierState {
    if (history.kind === 'record') {
      this.history = commitEditorHistory(
        historyBefore,
        transaction.snapshotAfter,
        transaction.selectionAfter,
        transaction,
        { committedAt: this.now(), selectionsBefore: transaction.selectionBefore },
      )
      return createDetachedBarrier(
        this,
        historyBefore,
        this.currentBarrier,
        history,
        transaction,
        revisionBefore,
      )
    }

    const existing = existingReceipt ? receiptStates.get(existingReceipt) : null
    if (existing && !existing.released && existing.installed) {
      existing.segments.push(transaction)
      this.history = replaceEditorHistoryState(
        this.history,
        transaction.snapshotAfter,
        transaction.selectionAfter,
        { clearRedo: true },
      )
      return existing
    }

    const barrier: DocumentBarrierState = {
      buffer: this,
      historyBefore,
      older: this.currentBarrier,
      phase: 'provisional',
      released: false,
      installed: true,
      revisionBefore,
      revisionAfter: revisionBefore,
      history,
      segments: [transaction],
    }
    this.currentBarrier = barrier
    this.history = this.createHistory(transaction.snapshotAfter, transaction.selectionAfter)
    return barrier
  }

  private canReverse(
    target: DocumentTransactionCommitTarget,
    receipt: DocumentTransactionReceipt,
    barrier: DocumentBarrierState,
  ): boolean {
    if (barrier.released) return false
    if (this.revision !== receipt.revisionAfter) return false
    if (this.getSnapshot() !== receipt.snapshotAfter) return false
    if (this.mutationLease && target.mutationLease !== this.mutationLease) return false
    if (target.mutationLease && target.mutationLease !== this.mutationLease) return false
    if (barrier.installed && this.currentBarrier !== barrier) return false
    return true
  }

  private canUseLease(lease: DocumentMutationLease | undefined): boolean {
    if (this.mutationLease) return lease === this.mutationLease
    return lease === undefined
  }

  private canContinueReverseSequence(
    target: DocumentTransactionCommitTarget,
    state: ReverseSequenceState,
  ): boolean {
    if (!this.canUseLease(target.mutationLease)) return false
    if (state.barrier.released) return false
    if (this.revision !== state.expectedRevision) return false
    return this.currentBarrier === state.expectedCurrentBarrier
  }

  private setHistoryForSequenceReverse(
    state: ReverseSequenceState,
    transaction: DocumentTransaction,
    segmentIndex: number,
  ): void {
    if (segmentIndex === 0 && state.wasInstalled) {
      this.history = state.barrier.historyBefore
      return
    }
    this.history = this.createHistory(transaction.snapshotBefore, transaction.selectionBefore)
  }

  private restoreHistoryForReverse(
    barrier: DocumentBarrierState,
    transaction: DocumentTransaction,
  ): void {
    if (barrier.installed) {
      this.currentBarrier = barrier.older
      barrier.installed = false
      this.history = barrier.historyBefore
      return
    }

    this.history = replaceEditorHistoryState(
      this.history,
      transaction.snapshotBefore,
      transaction.selectionBefore,
      { clearRedo: true },
    )
  }

  private createReciprocalBarrier(
    previous: DocumentBarrierState,
    transaction: DocumentTransaction,
    historyAtAfter: DocumentHistory,
    previousWasInstalled: boolean,
    revisionBefore: number,
  ): DocumentBarrierState {
    const reciprocal = createDetachedBarrier(
      this,
      this.history,
      this.currentBarrier,
      previous.history,
      transaction,
      revisionBefore,
      previous.phase,
    )
    if (previousWasInstalled) return reciprocal

    reciprocal.installed = true
    reciprocal.historyBefore = historyAtAfter
    reciprocal.older = this.currentBarrier
    this.currentBarrier = reciprocal
    this.history = this.createHistory(transaction.snapshotAfter, transaction.selectionAfter)
    return reciprocal
  }

  private unlinkBarrier(target: DocumentBarrierState): void {
    if (this.currentBarrier === target) {
      this.currentBarrier = target.older
      return
    }

    for (let barrier = this.currentBarrier; barrier; barrier = barrier.older) {
      if (barrier.older !== target) continue
      barrier.older = target.older
      return
    }
  }

  private commitEdit(
    snapshot: PieceTableSnapshot,
    selections: SelectionSet<PieceTableAnchor>,
    edits: readonly TextEdit[],
    options: CommitEditOptions,
  ): DocumentSessionChange {
    if (edits.length === 0) return this.createChange('none', [])

    const transaction = this.createTransaction(
      snapshot,
      options.selectionBefore,
      selections,
      edits,
      options.metadata,
    )
    const committedAt = this.now()
    const previousCommittedAt = this.history.nodes.get(this.history.currentId)?.committedAt
    const idleExpired =
      previousCommittedAt !== undefined && isTypingRunIdleExpired(previousCommittedAt, committedAt)
    if (
      options.history === 'record' &&
      (this.applyLocalEdits === applyBatchToPieceTable || this.applyLocalEdits.history)
    ) {
      this.history = recordDocumentEdit(
        this.history,
        transaction,
        this.typingRun,
        committedAt,
        idleExpired,
      )
    } else {
      this.history = replaceEditorHistoryState(this.history, snapshot, selections)
    }

    this.typingRun = createTypingRun(
      idleExpired ? null : this.typingRun,
      edits,
      options.metadata.intent,
      transaction,
    )
    const publication = {
      edits,
      logicalRevisionCount: options.metadata.logicalRevisionCount,
      logicalRevisionScope: options.metadata.logicalRevisionScope,
      textChanged: true,
    }

    const change = this.publish({
      revision: publication,
      createChange: () => this.createChange('edit', edits, transaction),
      sourceView: options.sourceView,
      origin: options.origin,
      author: options.author,
      updateSelections: true,
    })
    return change
  }

  private selectionsAfterProgrammaticEdit(
    snapshot: PieceTableSnapshot,
    currentSelections: SelectionSet<PieceTableAnchor>,
    selection: DocumentSessionEditSelection | undefined,
    selections: readonly DocumentSessionEditSelection[] | undefined,
  ): SelectionSet<PieceTableAnchor> {
    if (selections) return createNormalizedSelectionSetForSnapshot(snapshot, selections, {})

    if (selection) {
      return createNormalizedSelectionSetForSnapshot(snapshot, [selection], {})
    }

    return markSelectionSetDirty(currentSelections)
  }

  private createTransaction(
    snapshot: PieceTableSnapshot,
    selectionBefore: SelectionSet<PieceTableAnchor>,
    selections: SelectionSet<PieceTableAnchor>,
    edits: readonly TextEdit[],
    metadata: DocumentTransactionMetadata,
  ): DocumentTransaction {
    const captured = this.applyLocalEdits.history?.capture()
    return {
      ...(captured
        ? {
            authored: {
              ...captured,
              before: captureIdentitySelections(this.history.current, selectionBefore),
              after: captureIdentitySelections(snapshot, selections),
            },
          }
        : {}),
      edits,
      inverseEdits: invertTextEdits(this.history.current, edits),
      snapshotBefore: this.history.current,
      snapshotAfter: snapshot,
      selectionBefore,
      selectionAfter: selections,
      metadata,
    }
  }

  private createChange(
    kind: DocumentSessionChangeKind,
    edits: readonly TextEdit[],
    transaction: DocumentTransaction | null = null,
  ): DocumentSessionChange {
    const logicalRevision = documentChangeLogicalRevision(kind, transaction)
    return createDocumentSessionChange({
      kind,
      edits,
      transaction,
      snapshot: this.history.current,
      selections: this.history.selections,
      textSnapshot: this.textSnapshot,
      timings: [],
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      isDirty: this.isDirty(),
      logicalRevisionCount: logicalRevision.count,
      logicalRevisionScope: logicalRevision.scope,
    })
  }

  private publish(transition: {
    readonly revision?: Omit<DocumentEditChainRecord, 'revisionBefore' | 'revisionAfter'>
    readonly createChange: () => DocumentSessionChange
    readonly sourceView?: EditorViewSession | null
    readonly updateSelections?: boolean
    readonly origin?: EditorTextBufferChange['origin']
    readonly author?: unknown
  }): DocumentSessionChange {
    const revisionBefore = this.revision
    const textSnapshotBefore = this.textSnapshot
    if (transition.revision) {
      if (this.textSnapshot.snapshot !== this.history.current) {
        this.textSnapshot = createDocumentTextSnapshot(this.history.current)
      }
      this.revision += 1
      this.editChain.record({
        ...transition.revision,
        revisionBefore,
        revisionAfter: this.revision,
      })
    }
    const change = transition.createChange()
    if (transition.updateSelections)
      transition.sourceView?.acceptBufferSelections(change.selections)
    if (this.subscribers > 0) capturePublishedViewSelections(this, change)
    const syncPointAfter = this.editChain.point
    const event: EditorTextBufferChange = {
      change,
      revisionBefore,
      revisionAfter: this.revision,
      textSnapshotBefore,
      syncPointAfter,
      changesSinceDocumentSyncPoint: (point, scope) =>
        this.editChain.changesSince(point, scope, syncPointAfter),
      origin: transition.origin ?? 'local',
      author: transition.author,
      sourceViewId: transition.sourceView?.viewId ?? null,
    }
    const deletedUnits = change.edits.reduce((sum, edit) => sum + edit.to - edit.from, 0)
    this.storageMaintenance.request(deletedUnits)
    this.changeQueue.record(event)
    transactionSources.get(this)?.fire(event)
    this.changeQueue.drain()
    return change
  }

  public afterPendingChanges(notify: () => void): boolean {
    return this.changeQueue.afterPending(notify)
  }
}

export function afterPendingBufferChanges(buffer: EditorTextBuffer, notify: () => void): boolean {
  return buffer instanceof PieceTableEditorTextBuffer && buffer.afterPendingChanges(notify)
}

export function pieceTableBuffer(buffer: EditorTextBuffer): PieceTableEditorTextBuffer {
  if (buffer instanceof PieceTableEditorTextBuffer) return buffer
  throw new TypeError('transaction target is not an Editor piece-table buffer')
}

export function commitPreparedDocumentTransaction(
  target: DocumentTransactionCommitTarget,
  prepared: PreparedDocumentTransaction,
  options: DocumentTransactionCommitOptions,
): PreparedDocumentCommitResult {
  return pieceTableBuffer(target.buffer).commitPrepared(target, prepared, options)
}

export function reverseDocumentTransaction(
  target: DocumentTransactionCommitTarget,
  receipt: DocumentTransactionReceipt,
): ReverseDocumentTransactionResult {
  if (receipt.segmentCount > 1) {
    throw new RangeError('sequence receipts must be reversed segment by segment')
  }
  return pieceTableBuffer(target.buffer).reverseReceipt(target, receipt)
}

export function beginReverseDocumentTransactionSequence(
  target: DocumentTransactionCommitTarget,
  receipt: DocumentTransactionReceipt,
): BeginReverseDocumentTransactionSequenceResult {
  return pieceTableBuffer(target.buffer).beginReverseSequence(target, receipt)
}

export function reverseNextDocumentTransactionSequenceSegment(
  target: DocumentTransactionCommitTarget,
  cursor: DocumentTransactionSequenceReverseCursor,
  segmentIndex: number,
): ReverseDocumentTransactionSequenceSegmentResult {
  return pieceTableBuffer(target.buffer).reverseSequenceSegment(target, cursor, segmentIndex)
}

export function completeReverseDocumentTransactionSequence(
  target: DocumentTransactionCommitTarget,
  cursor: DocumentTransactionSequenceReverseCursor,
): CompleteReverseDocumentTransactionSequenceResult {
  return pieceTableBuffer(target.buffer).completeReverseSequence(target, cursor)
}

export function sealDocumentTransactionReceipt(
  target: DocumentTransactionCommitTarget,
  receipt: DocumentTransactionReceipt,
): SealDocumentTransactionResult {
  const result = pieceTableBuffer(target.buffer).sealReceipt(receipt)
  if (result) return result
  return { status: 'already-sealed', receipt }
}

export function releaseDocumentTransactionReceipt(
  target: DocumentTransactionCommitTarget,
  receipt: DocumentTransactionReceipt,
): ReleaseDocumentTransactionResult {
  return pieceTableBuffer(target.buffer).releaseReceipt(receipt)
}
