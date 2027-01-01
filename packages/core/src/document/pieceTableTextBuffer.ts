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
import { resolveIdentitySelections } from './model/authoredHistory'
import {
  applyTextToSelections,
  backspaceSelections,
  deleteSelections,
  forwardDeleteSelections,
  indentSelections,
  outdentSelections,
} from './model/documentSelectionEdits'
import type {
  DocumentEditAuthor,
  DocumentSessionApplyEditsOptions,
  DocumentSessionChange,
  DocumentSessionEditHistoryMode,
  DocumentSessionReconcileOptions,
  DocumentTransaction,
  DocumentTransactionMetadata,
  EditorHistoryGraph,
  EditorSaveCheckpoint,
  EditorTextBuffer,
  EditorTextBufferChange,
  EditorTextBufferChangeListener,
  EditorTextBufferOptions,
  EditorTextOrigin,
  EditorViewSession,
  RotateDocumentSyncSegmentResult,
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
import { EditorBufferChangeQueue, type BufferChangeBatch } from './bufferChangeQueue'
import type { EditorWorkScheduler } from '../runtime/workScheduler'
import {
  checkoutEditorHistory,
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
import { createSelectionIdFactory, type SelectionSet } from '../text/selections'
import {
  TextStorageMaintenance,
  type TextStorageMaintenanceStats,
} from './model/textStorageMaintenance'
import type { TextEdit } from '../tokens'
import {
  createDocumentTransaction,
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
  programmaticEditMetadata,
} from './sessionChange'
import { invertTextEdits, isEffectiveTextEdit, normalizeTextEdits } from './textEdits'
import {
  captureReconciledViewSelections,
  capturePublishedViewSelections,
  createInitialSelectionSet,
  followViewSelections,
  selectionsAfterProgrammaticEdit,
  mapViewSelections,
} from './viewSession'
import { DocumentSessionChangeKind } from './model/documentSessionChangeKind'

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

type BufferTransition = {
  readonly revision?: Omit<DocumentEditChainRecord, 'revisionBefore' | 'revisionAfter'>
  readonly createChange: () => DocumentSessionChange
  readonly sourceView?: EditorViewSession | null
  /** The source view takes the change's selections, and every other view follows its edits. */
  readonly updateSelections?: boolean
  readonly origin?: EditorTextBufferChange['origin']
  readonly author?: unknown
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

// Undo and redo expose the same parent-to-child transaction. A skipped edit
// can replace either snapshot without changing the recorded batch.
function historyTransaction(child: DocumentHistory): DocumentTransaction {
  const parent = child.undo!
  const recorded = parent.transaction
  if (recorded?.snapshotBefore === parent.snapshot && recorded.snapshotAfter === child.current)
    return recorded

  const edit = diffPieceTableSnapshots(parent.snapshot, child.current)
  return createDocumentTransaction(
    parent.snapshot,
    child.current,
    parent.selections,
    child.selections,
    edit ? [edit] : [],
    recorded?.metadata ?? programmaticEditMetadata(),
  )
}

export class PieceTableEditorTextBuffer implements EditorTextBuffer {
  private changeQueue = new EditorBufferChangeQueue<EditorTextBufferChange>(
    (event) => {
      const deletedUnits = event.change.edits.reduce((sum, edit) => sum + edit.to - edit.from, 0)
      this.storageMaintenance.request(deletedUnits)
      transactionSources.get(this)?.fire(event)
    },
    (event) => this.changes.fire(event),
  )
  private readonly changes = new EditorEventSource<EditorTextBufferChange>({
    action: 'editor.buffer.change_listener_failed',
  })
  private readonly editChain = new DocumentEditChain(0, 0)
  private editAuthor: DocumentEditAuthor | undefined
  private history: DocumentHistory
  private readonly saveState: DocumentSaveState
  private revision = 0
  private typingRun: TypingRun | null = null
  private textSnapshot: DocumentTextSnapshot
  private readonly tooLargeForHeapOperation: boolean
  private readonly retainedHistoryStates: number | undefined
  public readonly now: () => number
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
    if (this.editAuthor) throw new TypeError('document already has an edit author')
    // Snapshot history cannot cross into selective history after remote text changes its base.
    this.history = this.createHistory(this.history.current, this.history.selections)
    this.typingRun = null
    this.editAuthor = author
    return {
      dispose: () => {
        if (this.editAuthor !== author) return
        this.editAuthor = undefined
        this.history = this.createHistory(this.history.current, this.history.selections)
        this.typingRun = null
      },
    }
  }

  public applyText(
    selections: SelectionSet<PieceTableAnchor>,
    rawText: string,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    // Pasted text is the common CRLF carrier; flatten before the edits are
    // derived so selections land where the inserted text actually ends.
    const text = normalizeLineEndings(rawText)
    if (text.length === 0) {
      return appendTiming(this.createChange('none', []), 'session.applyText', start)
    }

    const result = applyTextToSelections(this.history.current, selections, text, this.editAuthor)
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
    const result = indentSelections(this.history.current, selections, text, this.editAuthor)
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
    const result = outdentSelections(this.history.current, selections, tabSize, this.editAuthor)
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
    if (
      options.origin &&
      options.origin !== 'local' &&
      options.origin !== 'view' &&
      this.editAuthor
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
    const nextSnapshot = this.editAuthor
      ? this.editAuthor(this.history.current, appliedEdits, options)
      : applyBatchToPieceTable(this.history.current, appliedEdits)
    const effectiveEdits = appliedEdits.filter(isEffectiveTextEdit)
    if (effectiveEdits.length === 0) {
      return appendTiming(this.createChange('none', []), 'session.applyEdits', start)
    }

    const nextSelections = selectionsAfterProgrammaticEdit(
      this.history.current,
      nextSnapshot,
      effectiveEdits,
      selections,
      options,
    )
    return appendTiming(
      this.commitEdit(nextSnapshot, nextSelections, effectiveEdits, {
        history: options.history ?? 'record',
        origin: options.origin,
        author: options.author,
        metadata: programmaticEditMetadata(),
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
    const result = backspaceSelections(this.history.current, selections, tabSize, this.editAuthor)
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
    const result = deleteSelections(this.history.current, selections, this.editAuthor)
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
    const result = forwardDeleteSelections(this.history.current, selections, this.editAuthor)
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
    if (this.editAuthor?.history)
      return this.moveAuthoredHistory(undoEditorHistory(this.history), 'undo', sourceView)
    if (this.editAuthor?.undo) {
      // The document author publishes its history transition through reconciliation.
      this.editAuthor.undo()
      return appendTiming(this.createChange('none', []), 'session.undo', start)
    }
    const next = undoEditorHistory(this.history)
    if (next === this.history) {
      this.typingRun = null
      return appendTiming(this.createChange('none', []), 'session.undo', start)
    }

    const transaction = historyTransaction(this.history)
    const edits = transaction.inverseEdits
    this.typingRun = null
    this.history = next
    const publication = {
      edits,
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
      textChanged: edits.length > 0,
    }

    const change = this.publish({
      revision: publication,
      createChange: () =>
        appendTiming(this.createChange('undo', edits, transaction), 'session.undo', start),
      sourceView,
      origin: 'undo',
      updateSelections: true,
    })
    return change
  }

  public redo(sourceView: EditorViewSession | null = null): DocumentSessionChange {
    const start = nowMs()
    if (this.editAuthor?.history)
      return this.moveAuthoredHistory(redoEditorHistory(this.history), 'redo', sourceView)
    if (this.editAuthor?.redo) {
      // The document author publishes its history transition through reconciliation.
      this.editAuthor.redo()
      return appendTiming(this.createChange('none', []), 'session.redo', start)
    }
    const next = redoEditorHistory(this.history)
    if (next === this.history) {
      this.typingRun = null
      return appendTiming(this.createChange('none', []), 'session.redo', start)
    }

    const transaction = historyTransaction(next)
    const edits = transaction.edits
    this.typingRun = null
    this.history = next
    const publication = {
      edits,
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
      textChanged: edits.length > 0,
    }

    const change = this.publish({
      revision: publication,
      createChange: () =>
        appendTiming(this.createChange('redo', edits, transaction), 'session.redo', start),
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
    return this.editAuthor?.canUndo?.() ?? this.history.undo !== null
  }

  public getHistoryGraph(): EditorHistoryGraph {
    return describeDocumentHistory(this.history)
  }

  public checkoutHistoryState(
    id: HistoryNodeId,
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    const start = nowMs()
    const next = checkoutEditorHistory(this.history, id)
    if (this.editAuthor?.history) return this.moveAuthoredHistory(next, 'checkout', sourceView)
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
    const undone = from.slice(common)
    undone.reverse()
    const changes = undone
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
    const snapshot = this.editAuthor!.history!.apply(changes)
    const selectionEdge =
      kind === DocumentSessionChangeKind.undo
        ? previous.nodes.get(previous.currentId)!.transaction!.authored!
        : next.nodes.get(next.currentId)!.transaction?.authored
    const baselineEdge = previous.nodes.get(from[common]!)?.transaction?.authored
    const identitySelections =
      kind === DocumentSessionChangeKind.undo
        ? selectionEdge?.before
        : (selectionEdge?.after ?? baselineEdge?.before)
    const selections = identitySelections
      ? resolveIdentitySelections(snapshot, identitySelections)
      : reconcileSelections(previous.current, snapshot, next.selections, [])
    const edit = diffPieceTableSnapshots(previous.current, snapshot)
    const edits = edit ? [edit] : []
    this.history = replaceEditorHistoryState(next, snapshot, selections)
    this.settleAuthoredHistory(snapshot)
    this.typingRun = null
    mapViewSelections(this, previous.current, snapshot, edits)
    sourceView?.acceptBufferSelections(this.history.selections)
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
      origin: kind === DocumentSessionChangeKind.checkout ? 'undo' : kind,
    })
  }

  private settleAuthoredHistory(snapshot: PieceTableSnapshot): void {
    const effects = this.editAuthor?.history?.settlement()
    if (effects) this.history = settleAuthoredHistory(this.history, snapshot, effects)
  }

  public clearHistory(sourceView: EditorViewSession | null = null): DocumentSessionChange {
    const start = nowMs()
    if (this.history.nodes.size === 1) {
      return appendTiming(this.createChange('none', []), 'session.clearHistory', start)
    }
    this.editAuthor?.history?.seal()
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
    return serializeDocumentHistory(this.history, this.editAuthor?.history?.identity())
  }

  public restoreHistory(data: SerializedEditorHistory): boolean {
    if (this.history.nodes.size !== 1) return false
    const restored = restoreDocumentHistory(data, this.history.current, {
      retainedStates: this.retainedHistoryStates,
      authored: this.editAuthor?.history,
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
    return this.editAuthor?.canRedo?.() ?? this.history.redo !== null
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
    this.editAuthor?.history?.seal()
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
  }

  public rotateSyncSegment(expectedPoint: DocumentSyncPoint): RotateDocumentSyncSegmentResult {
    if (this.editChain.point !== expectedPoint) return { status: 'stale' }

    this.editChain.rotate()
    return { status: 'rotated', syncPoint: this.editChain.point }
  }

  private commitEdit(
    snapshot: PieceTableSnapshot,
    selections: SelectionSet<PieceTableAnchor>,
    edits: readonly TextEdit[],
    options: CommitEditOptions,
  ): DocumentSessionChange {
    if (edits.length === 0) return this.createChange('none', [])

    const transaction = createDocumentTransaction(
      this.history.current,
      snapshot,
      options.selectionBefore,
      selections,
      edits,
      options.metadata,
      this.editAuthor?.history,
    )
    const committedAt = this.now()
    const previousCommittedAt = this.history.nodes.get(this.history.currentId)?.committedAt
    const idleExpired =
      previousCommittedAt !== undefined && isTypingRunIdleExpired(previousCommittedAt, committedAt)
    if (options.history === 'record' && (!this.editAuthor || this.editAuthor.history)) {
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
    const change = this.recordEdit(transaction, options)
    this.changeQueue.drain()
    return change
  }

  public get groupHistory(): DocumentHistory {
    if (this.editAuthor || this.history.current.charIds)
      throw new TypeError('An authored buffer cannot join an edit group')
    return this.history
  }

  public recordGroupEdit(
    history: DocumentHistory,
    transaction: DocumentTransaction,
    sourceView: EditorViewSession | null,
  ): BufferChangeBatch<EditorTextBufferChange> {
    const batch = this.changeQueue.beginGroup()
    this.changeQueue = batch.current
    this.history = history
    this.typingRun = null
    this.recordEdit(transaction, { sourceView })
    return batch
  }

  private recordEdit(
    transaction: DocumentTransaction,
    options: Pick<CommitEditOptions, 'sourceView' | 'origin' | 'author'>,
  ): DocumentSessionChange {
    const { edits, metadata } = transaction
    const textChanged = edits.length > 0
    const kind = textChanged
      ? DocumentSessionChangeKind.edit
      : DocumentSessionChangeKind.synchronize
    return this.record({
      revision: {
        edits,
        logicalRevisionCount: metadata.logicalRevisionCount,
        logicalRevisionScope: metadata.logicalRevisionScope,
        textChanged,
      },
      createChange: () => this.createChange(kind, edits, transaction),
      sourceView: options.sourceView,
      origin: options.origin,
      author: options.author,
      updateSelections: true,
    })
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
      selections:
        kind === DocumentSessionChangeKind.synchronize && transaction
          ? transaction.selectionAfter
          : this.history.selections,
      textSnapshot: this.textSnapshot,
      timings: [],
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      isDirty: this.isDirty(),
      logicalRevisionCount: logicalRevision.count,
      logicalRevisionScope: logicalRevision.scope,
    })
  }

  private publish(transition: BufferTransition): DocumentSessionChange {
    const change = this.record(transition)
    this.changeQueue.drain()
    return change
  }

  private record(transition: BufferTransition): DocumentSessionChange {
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
    if (transition.updateSelections) {
      transition.sourceView?.acceptBufferSelections(change.selections)
      followViewSelections(this, transition.sourceView, textSnapshotBefore.snapshot, change)
    }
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
    this.changeQueue.record(event)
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
  throw new TypeError('target is not an Editor piece-table buffer')
}
