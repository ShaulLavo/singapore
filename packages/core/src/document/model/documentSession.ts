import {
  createPieceTableSnapshot,
  normalizeDocumentText,
  retainPieceTableSnapshot,
  type PieceTableAnchor,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import type { AuthoredHistoryEdge, DocumentAuthoredHistory } from './authoredHistory'
import {
  PieceTableEditorTextBuffer,
  pieceTableBuffer,
  type InitialBufferSource,
} from '../pieceTableTextBuffer'
import { createDocumentSessionChange } from '../sessionChange'
import { prepareDocumentTransactionForSnapshot } from '../textEdits'
import { refreshReceipt } from '../transactionReceipts'
import {
  createEditorBufferSession,
  createEditorViewSession,
  EditorBufferDocumentSession,
} from '../viewSession'
import type { DocumentTextSnapshot } from './documentTextSnapshot'
import type {
  DocumentChangesSinceSyncPoint,
  DocumentLogicalRevisionScope,
  DocumentSyncPoint,
} from './editChain'
import type { EditorWorkScheduler } from '../../runtime/workScheduler'
import type { HistoryNodeId } from './history'
import type { SerializedEditorHistory } from './historySerialization'
import type { EditorSaveCheckpoint } from './saveCheckpoint'
import type { SelectionAffinity, SelectionGoal, SelectionSet } from '../../text/selections'
import type { TextStorageMaintenanceStats } from './textStorageMaintenance'
import type { TextEdit } from '../../tokens'
import type { EditorViewFoldState } from './viewFolds'

export {
  attachBufferWorkScheduler,
  beginReverseDocumentTransactionSequence,
  commitPreparedDocumentTransaction,
  completeReverseDocumentTransactionSequence,
  releaseDocumentTransactionReceipt,
  reverseDocumentTransaction,
  reverseNextDocumentTransactionSequenceSegment,
  sealDocumentTransactionReceipt,
  exceedsHeapOperationBudget,
  MAX_HEAP_OPERATION_LENGTH,
  subscribeDocumentTransactions,
} from '../pieceTableTextBuffer'
export {
  documentSessionChangeTextSnapshot,
  withDocumentSessionChangeTimings,
} from '../sessionChange'
export { createEditorBufferSession, createEditorViewSession } from '../viewSession'
export type { HistoryNodeId } from './history'
export type { EditorSaveCheckpoint } from './saveCheckpoint'

export type DocumentSessionChangeKind =
  | 'edit'
  | 'selection'
  | 'undo'
  | 'redo'
  | 'checkout'
  | 'synchronize'
  | 'reconcile'
  | 'save-checkpoint'
  | 'none'

export type EditorTimingMeasurement = {
  readonly name: string
  readonly durationMs: number
}

export type DocumentSessionChange = {
  readonly kind: DocumentSessionChangeKind
  readonly edits: readonly TextEdit[]
  readonly transaction: DocumentTransaction | null
  readonly snapshot: PieceTableSnapshot
  readonly selections: SelectionSet<PieceTableAnchor>
  readonly textSnapshot: DocumentTextSnapshot
  readonly timings: readonly EditorTimingMeasurement[]
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly isDirty: boolean
  readonly logicalRevisionCount: number
  readonly logicalRevisionScope: DocumentLogicalRevisionScope | null
}

export type DocumentSession = {
  applyText(text: string): DocumentSessionChange
  indentSelection(text: string): DocumentSessionChange
  outdentSelection(tabSize: number): DocumentSessionChange
  applyEdits(
    edits: readonly TextEdit[],
    options?: DocumentSessionApplyEditsOptions,
  ): DocumentSessionChange
  reconcile(
    base: PieceTableSnapshot,
    batches: readonly (readonly TextEdit[])[],
    options: DocumentSessionReconcileOptions,
  ): DocumentSessionChange
  backspace(tabSize?: number): DocumentSessionChange
  deleteSelection(): DocumentSessionChange
  deleteForward(): DocumentSessionChange
  undo(): DocumentSessionChange
  redo(): DocumentSessionChange
  setSelection(
    anchorOffset: number,
    headOffset?: number,
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange
  setSelections(
    selections: readonly DocumentSessionSelectionRange[],
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange
  addSelection(
    anchorOffset: number,
    headOffset?: number,
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange
  clearSecondarySelections(): DocumentSessionChange
  materializeFullText(): string
  getTextSnapshot(): DocumentTextSnapshot
  getSelections(): SelectionSet<PieceTableAnchor>
  getSnapshot(): PieceTableSnapshot
  canUndo(): boolean
  canRedo(): boolean
  isDirty(): boolean
  /** Capture the text to write before starting an asynchronous save. */
  captureSaveCheckpoint(): EditorSaveCheckpoint
  /** Record the saved checkpoint, or the current text when omitted. Throws for foreign or invalid checkpoints. */
  markClean(checkpoint?: EditorSaveCheckpoint): void
  breakTypingRun(): void
}

export type EditorViewScrollPosition = {
  readonly left?: number
  readonly top?: number
}

export type EditorViewMetadataValue =
  | boolean
  | null
  | number
  | readonly EditorViewMetadataValue[]
  | string
  | { readonly [key: string]: EditorViewMetadataValue }

export type EditorTextBufferChange = {
  readonly change: DocumentSessionChange
  readonly revisionBefore: number
  readonly revisionAfter: number
  readonly textSnapshotBefore: DocumentTextSnapshot
  readonly syncPointAfter: DocumentSyncPoint
  changesSinceDocumentSyncPoint(
    point: DocumentSyncPoint,
    scope: DocumentLogicalRevisionScope | null,
  ): DocumentChangesSinceSyncPoint | null
  readonly origin: EditorTextOrigin
  readonly author?: unknown
  readonly sourceViewId: string | null
}

/** Provenance of an authored edit. The source view identifies its local editing surface. */
export type EditorTextOrigin = 'external' | 'view' | 'local' | 'remote' | 'replay' | 'undo' | 'redo'

/** One logical edit against snapshotBefore, delivered before any view coalescing. */
export type EditorTextTransaction = {
  readonly snapshotBefore: PieceTableSnapshot
  readonly snapshotAfter: PieceTableSnapshot
  readonly textSnapshotBefore: DocumentTextSnapshot
  readonly edits: readonly TextEdit[]
  readonly origin: EditorTextOrigin
  readonly sourceViewId: string | null
  readonly author?: unknown
  readonly revisionBefore: number
  readonly revisionAfter: number
}

export type EditorTextBufferChangeListener = (event: EditorTextBufferChange) => void

export type EditorTextBufferOptions = {
  // Retained history states other than the current one, across the whole graph.
  readonly retainedHistoryStates?: number
  readonly now?: () => number
  readonly workScheduler?: EditorWorkScheduler
}

export type EditorHistoryGraphNode = {
  readonly id: HistoryNodeId
  readonly parentId: HistoryNodeId | null
  readonly childIds: readonly HistoryNodeId[]
  readonly preferredChildId: HistoryNodeId | null
  readonly sequence: number
  readonly revision: number
  readonly committedAt: number
  readonly sealed: boolean
  readonly isCurrent: boolean
  readonly snapshot: PieceTableSnapshot
  readonly transaction: DocumentTransaction | null
}

// The nearest workspace-edit barrier beneath the graph's root. Native checkout stops
// there: the states before it belong to a multi-file group the host owns.
export type EditorHistoryBarrier = {
  readonly groupId: string
  readonly phase: 'provisional' | 'sealed'
  readonly segmentCount: number
}

export type EditorHistoryGraph = {
  readonly revision: number
  readonly rootId: HistoryNodeId
  readonly currentId: HistoryNodeId
  readonly retainedStates: number
  readonly nodes: readonly EditorHistoryGraphNode[]
  readonly barrier: EditorHistoryBarrier | null
}

/** Supplies authored identities before native input mutates an identity-enabled document. */
export type DocumentEditAuthor = {
  (
    before: PieceTableSnapshot,
    edits: readonly TextEdit[],
    options?: Pick<DocumentSessionApplyEditsOptions, 'history'>,
  ): PieceTableSnapshot
  readonly history?: DocumentAuthoredHistory
  readonly canUndo?: () => boolean
  readonly canRedo?: () => boolean
  readonly undo?: () => void
  readonly redo?: () => void
}

export type EditorTextBuffer = {
  setEditAuthor(author: DocumentEditAuthor): { dispose(): void }
  getStorageMaintenanceStats(): Readonly<TextStorageMaintenanceStats>
  applyText(
    selections: SelectionSet<PieceTableAnchor>,
    text: string,
    sourceView?: EditorViewSession | null,
  ): DocumentSessionChange
  indentSelection(
    selections: SelectionSet<PieceTableAnchor>,
    text: string,
    sourceView?: EditorViewSession | null,
  ): DocumentSessionChange
  outdentSelection(
    selections: SelectionSet<PieceTableAnchor>,
    tabSize: number,
    sourceView?: EditorViewSession | null,
  ): DocumentSessionChange
  applyEdits(
    selections: SelectionSet<PieceTableAnchor>,
    edits: readonly TextEdit[],
    options?: DocumentSessionApplyEditsOptions,
    sourceView?: EditorViewSession | null,
  ): DocumentSessionChange
  reconcile(
    base: PieceTableSnapshot,
    batches: readonly (readonly TextEdit[])[],
    options: DocumentSessionReconcileOptions,
    sourceView?: EditorViewSession | null,
  ): DocumentSessionChange
  backspace(
    selections: SelectionSet<PieceTableAnchor>,
    sourceView?: EditorViewSession | null,
    tabSize?: number,
  ): DocumentSessionChange
  deleteSelection(
    selections: SelectionSet<PieceTableAnchor>,
    sourceView?: EditorViewSession | null,
  ): DocumentSessionChange
  deleteForward(
    selections: SelectionSet<PieceTableAnchor>,
    sourceView?: EditorViewSession | null,
  ): DocumentSessionChange
  undo(sourceView?: EditorViewSession | null): DocumentSessionChange
  redo(sourceView?: EditorViewSession | null): DocumentSessionChange
  materializeFullText(): string
  getTextSnapshot(): DocumentTextSnapshot
  getSnapshot(): PieceTableSnapshot
  getRevision(): number
  getDocumentSyncPoint(): DocumentSyncPoint
  changesSinceDocumentSyncPoint(
    point: DocumentSyncPoint,
    scope: DocumentLogicalRevisionScope | null,
  ): DocumentChangesSinceSyncPoint | null
  changesBetweenDocumentSyncPoints(
    base: DocumentSyncPoint,
    target: DocumentSyncPoint,
    scope: DocumentLogicalRevisionScope | null,
  ): DocumentChangesSinceSyncPoint | null
  // Whether materializing the whole document as one string is a heap hazard,
  // the streaming alternative being `getTextSnapshot()`'s `forEachTextChunk`.
  // Decided once when the buffer is constructed and never re-evaluated, so a
  // consumer that branched on it at open cannot have the answer change under it
  // mid-session. Nothing in the repo branches on it yet.
  isTooLargeForHeapOperation(): boolean
  canUndo(): boolean
  canRedo(): boolean
  isDirty(): boolean
  /** Capture the text to write before starting an asynchronous save. */
  captureSaveCheckpoint(): EditorSaveCheckpoint
  /** Record the saved checkpoint, or the current text when omitted. Throws for foreign or invalid checkpoints. */
  markClean(checkpoint?: EditorSaveCheckpoint): void
  breakTypingRun(): void
  subscribe(listener: EditorTextBufferChangeListener): () => void
  getHistoryGraph(): EditorHistoryGraph
  checkoutHistoryState(
    id: HistoryNodeId,
    sourceView?: EditorViewSession | null,
  ): DocumentSessionChange
  preferHistoryBranch(id: HistoryNodeId): boolean
  /** Forgets every state but the current one. The text does not change; only where undo can go. */
  clearHistory(sourceView?: EditorViewSession | null): DocumentSessionChange
  /** The history as plain data, or null when there is nothing but the current state. */
  serializeHistory(): SerializedEditorHistory | null
  /**
   * Adopts a serialized history whose current state is this buffer's text. Only a buffer
   * with no history of its own accepts one; the caller vouches that the text matches.
   */
  restoreHistory(data: SerializedEditorHistory): boolean
}

export type EditorViewSession = {
  readonly viewId: string
  getSelections(): SelectionSet<PieceTableAnchor>
  setSelection(
    anchorOffset: number,
    headOffset?: number,
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange
  setSelections(
    selections: readonly DocumentSessionSelectionRange[],
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange
  addSelection(
    anchorOffset: number,
    headOffset?: number,
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange
  clearSecondarySelections(): DocumentSessionChange
  acceptBufferSelections(selections: SelectionSet<PieceTableAnchor>): void
  getScrollPosition(): EditorViewScrollPosition | undefined
  setScrollPosition(scrollPosition: EditorViewScrollPosition | undefined): void
  getWordWrap(): boolean | undefined
  setWordWrap(enabled: boolean): void
  getFoldState(): EditorViewFoldState
  setFoldState(state: EditorViewFoldState): void
  getMetadata(key: string): EditorViewMetadataValue | undefined
  setMetadata(key: string, value: EditorViewMetadataValue | undefined): void
}

export type EditorBufferSession = DocumentSession & {
  readonly buffer: EditorTextBuffer
  readonly view: EditorViewSession
}

export type DocumentSessionSelectionOptions = {
  readonly goal?: SelectionGoal
  readonly affinity?: SelectionAffinity
}

export type DocumentSessionSelectionRange = {
  readonly anchor: number
  readonly head?: number
  readonly goal?: SelectionGoal
  readonly affinity?: SelectionAffinity
}

export type DocumentSessionEditHistoryMode = 'record' | 'skip'

export type DocumentSessionEditSelection = DocumentSessionSelectionRange

export type DocumentSessionReconcileOptions = {
  readonly origin?: 'remote' | 'replay'
  readonly author?: unknown
  /** Effective edits from the current snapshot to the final snapshot. */
  readonly edits: readonly TextEdit[]
}

export type DocumentSessionApplyEditsOptions = {
  readonly origin?: EditorTextOrigin
  readonly author?: unknown
  readonly history?: DocumentSessionEditHistoryMode
  readonly selection?: DocumentSessionEditSelection
  readonly selections?: readonly DocumentSessionEditSelection[]
}

export type DocumentTransactionMetadata = {
  readonly source: 'keyboard' | 'programmatic' | 'history'
  readonly intent:
    | 'insert-text'
    | 'indent'
    | 'outdent'
    | 'backspace'
    | 'delete'
    | 'programmatic-edit'
    | 'undo'
    | 'redo'
    | 'checkout'
  readonly undoGroup?: string
  readonly logicalRevisionCount: number
  readonly logicalRevisionScope: DocumentLogicalRevisionScope | null
}

export type DocumentTransaction = {
  readonly authored?: AuthoredHistoryEdge
  readonly edits: readonly TextEdit[]
  readonly inverseEdits: readonly TextEdit[]
  readonly snapshotBefore: PieceTableSnapshot
  readonly snapshotAfter: PieceTableSnapshot
  readonly selectionBefore: SelectionSet<PieceTableAnchor>
  readonly selectionAfter: SelectionSet<PieceTableAnchor>
  readonly metadata: DocumentTransactionMetadata
}

export type PreparedDocumentTransaction = {
  readonly hasTextChange: boolean
  readonly logicalRevisionCount: number
  readonly logicalRevisionScope: DocumentLogicalRevisionScope | null
  readonly expectedRevision: number
  readonly snapshotBefore: PieceTableSnapshot
  readonly snapshotAfter: PieceTableSnapshot
  readonly edits: readonly TextEdit[]
  readonly inverseEdits: readonly TextEdit[]
}

declare const preparedDocumentTransactionSequenceBrand: unique symbol
declare const documentTransactionSequenceReverseBrand: unique symbol
declare const documentTransactionReceiptBrand: unique symbol
declare const documentMutationLeaseBrand: unique symbol

export type PreparedDocumentTransactionSequence = {
  readonly [preparedDocumentTransactionSequenceBrand]: true
  readonly expectedRevision: number
  readonly segments: readonly PreparedDocumentTransaction[]
  readonly snapshotAfter: PieceTableSnapshot
  readonly snapshotBefore: PieceTableSnapshot
}

export type DocumentTransactionSequenceSegmentInput = {
  readonly edits: readonly TextEdit[]
  readonly logicalRevisionCount: number
  readonly logicalRevisionScope: DocumentLogicalRevisionScope | null
}

export type DocumentTransactionSequenceReverseCursor = {
  readonly [documentTransactionSequenceReverseBrand]: true
  readonly nextSegmentIndex: number
}

export type DocumentTransactionHistory =
  | { readonly kind: 'record'; readonly undoGroup?: string }
  | { readonly groupId: string; readonly kind: 'external-barrier' }

export type DocumentTransactionCommitTarget = {
  readonly buffer: EditorTextBuffer
  readonly mutationLease?: DocumentMutationLease
  readonly sourceView: EditorViewSession | null
}

export type DocumentTransactionCommitOptions = {
  readonly history: DocumentTransactionHistory
  readonly selection?: DocumentSessionEditSelection
  readonly selections?: readonly DocumentSessionEditSelection[]
}

export type DocumentMutationLease = {
  readonly [documentMutationLeaseBrand]: true
  readonly ownerId: string
}

export type AcquireDocumentMutationLeaseResult =
  | { readonly lease: DocumentMutationLease; readonly status: 'acquired' }
  | { readonly status: 'busy' | 'stale' }

export type DocumentMutationLeaseState = {
  readonly isLeased: boolean
  readonly ownerId: string | null
}

export type DocumentMutationLeaseStateListener = (state: DocumentMutationLeaseState) => void

export type DocumentTransactionReceipt = {
  readonly [documentTransactionReceiptBrand]: true
  readonly edits: readonly TextEdit[]
  readonly history: DocumentTransactionHistory
  readonly inverseEdits: readonly TextEdit[]
  readonly logicalRevisionCount: number
  readonly phase: 'provisional' | 'sealed'
  readonly revisionAfter: number
  readonly revisionBefore: number
  readonly segmentCount: number
  readonly snapshotAfter: PieceTableSnapshot
  readonly snapshotBefore: PieceTableSnapshot
}

export type PreparedDocumentCommitResult =
  | {
      readonly status: 'committed'
      readonly change: DocumentSessionChange
      readonly receipt: DocumentTransactionReceipt
    }
  | { readonly status: 'logical-only'; readonly change: DocumentSessionChange }
  | { readonly status: 'stale' }

export type PreparedDocumentSequenceSegmentCommitResult =
  | {
      readonly change: DocumentSessionChange
      readonly receipt: DocumentTransactionReceipt | null
      readonly status: 'committed' | 'logical-only'
    }
  | { readonly status: 'out-of-order' | 'stale' }

export type CompletePreparedDocumentSequenceResult =
  | { readonly receipt: DocumentTransactionReceipt | null; readonly status: 'completed' }
  | { readonly status: 'incomplete' | 'stale' }

export type BeginReverseDocumentTransactionSequenceResult =
  | {
      readonly cursor: DocumentTransactionSequenceReverseCursor
      readonly status: 'started'
    }
  | { readonly status: 'stale' }

export type ReverseDocumentTransactionSequenceSegmentResult =
  | {
      readonly change: DocumentSessionChange
      readonly cursor: DocumentTransactionSequenceReverseCursor
      readonly status: 'reversed'
    }
  | { readonly status: 'out-of-order' | 'stale' }

export type CompleteReverseDocumentTransactionSequenceResult =
  | { readonly receipt: DocumentTransactionReceipt; readonly status: 'completed' }
  | { readonly status: 'incomplete' | 'stale' }

export type RotateDocumentSyncSegmentResult =
  | { readonly status: 'rotated'; readonly syncPoint: DocumentSyncPoint }
  | { readonly status: 'stale' }

export type ReverseDocumentTransactionResult =
  | {
      readonly status: 'reversed'
      readonly change: DocumentSessionChange
      readonly receipt: DocumentTransactionReceipt
    }
  | { readonly status: 'stale' }

export type SealDocumentTransactionResult = {
  readonly receipt: DocumentTransactionReceipt
  readonly status: 'sealed' | 'already-sealed'
}

export type ReleaseDocumentTransactionResult = {
  readonly status: 'released' | 'already-released'
}

export type ReleaseDocumentMutationLeaseResult = {
  readonly status: 'released' | 'already-released'
}

type PreparedSequenceState = {
  nextSegmentIndex: number
  receipt: DocumentTransactionReceipt | null
}

const sequenceStates = new WeakMap<PreparedDocumentTransactionSequence, PreparedSequenceState>()

type OwnedDocumentMode = 'session' | 'static'

class DocumentModeTextBuffer extends PieceTableEditorTextBuffer {
  public mode: OwnedDocumentMode = 'static'

  public override applyEdits(
    selections: SelectionSet<PieceTableAnchor>,
    edits: readonly TextEdit[],
    options: DocumentSessionApplyEditsOptions = {},
    sourceView: EditorViewSession | null = null,
  ): DocumentSessionChange {
    if (this.mode === 'session') return super.applyEdits(selections, edits, options, sourceView)

    const clean = !super.isDirty()
    const change = super.applyEdits(selections, edits, { ...options, history: 'skip' }, sourceView)
    if (clean) this.setCleanSnapshot(this.getSnapshot())
    return change
  }

  public override canUndo(): boolean {
    return this.mode === 'session' && super.canUndo()
  }

  public override canRedo(): boolean {
    return this.mode === 'session' && super.canRedo()
  }

  public override isDirty(): boolean {
    return this.mode === 'session' && super.isDirty()
  }
}

class OwnedDocumentSession extends EditorBufferDocumentSession {
  private readonly ownedBuffer: DocumentModeTextBuffer

  public constructor(
    initial: InitialBufferSource,
    mode: OwnedDocumentMode,
    options: EditorTextBufferOptions,
  ) {
    const buffer = new DocumentModeTextBuffer(initial, options)
    buffer.mode = mode
    super(buffer, createEditorViewSession(buffer))
    this.ownedBuffer = buffer
  }

  public setMode(mode: OwnedDocumentMode): void {
    this.ownedBuffer.mode = mode
  }

  public override applyText(text: string): DocumentSessionChange {
    return this.isStatic ? this.unchanged() : super.applyText(text)
  }
  public override indentSelection(text: string): DocumentSessionChange {
    return this.isStatic ? this.unchanged() : super.indentSelection(text)
  }
  public override outdentSelection(tabSize: number): DocumentSessionChange {
    return this.isStatic ? this.unchanged() : super.outdentSelection(tabSize)
  }
  public override backspace(tabSize?: number): DocumentSessionChange {
    return this.isStatic ? this.unchanged() : super.backspace(tabSize)
  }
  public override deleteSelection(): DocumentSessionChange {
    return this.isStatic ? this.unchanged() : super.deleteSelection()
  }
  public override deleteForward(): DocumentSessionChange {
    return this.isStatic ? this.unchanged() : super.deleteForward()
  }
  public override undo(): DocumentSessionChange {
    return this.isStatic ? this.unchanged() : super.undo()
  }
  public override redo(): DocumentSessionChange {
    return this.isStatic ? this.unchanged() : super.redo()
  }

  private get isStatic(): boolean {
    return this.ownedBuffer.mode === 'static'
  }

  private unchanged(): DocumentSessionChange {
    return createDocumentSessionChange({
      kind: 'none',
      edits: [],
      transaction: null,
      snapshot: this.getSnapshot(),
      selections: this.getSelections(),
      textSnapshot: this.getTextSnapshot(),
      timings: [],
      canUndo: false,
      canRedo: false,
      isDirty: false,
      logicalRevisionCount: 0,
      logicalRevisionScope: null,
    })
  }
}

function initialBufferSource(source: string | PieceTableSnapshot): InitialBufferSource {
  if (typeof source !== 'string') return { snapshot: retainPieceTableSnapshot(source) }
  return ingestBufferSource(source)
}

function ingestBufferSource(text: string): InitialBufferSource & { readonly text: string } {
  const ingested = normalizeDocumentText(text)
  return {
    text: ingested.text,
    snapshot: createPieceTableSnapshot(ingested.text, {
      normalized: true,
      lineEnding: ingested.lineEnding,
      byteOrderMark: ingested.byteOrderMark,
      containsUnusualLineTerminators: ingested.containsUnusualLineTerminators,
    }),
  }
}

export function createEditorTextBuffer(
  text: string,
  options: EditorTextBufferOptions = {},
): EditorTextBuffer {
  return new PieceTableEditorTextBuffer(initialBufferSource(text), options)
}

export function createEditorSnapshotBuffer(snapshot: PieceTableSnapshot): EditorTextBuffer {
  return new PieceTableEditorTextBuffer(initialBufferSource(snapshot))
}

export function createDocumentSession(text: string): DocumentSession {
  return createEditorBufferSession(createEditorTextBuffer(text))
}

export function createStaticDocumentSession(text: string): DocumentSession {
  return new OwnedDocumentSession(initialBufferSource(text), 'static', { retainedHistoryStates: 0 })
}

export function createEditorDocumentSession(
  text: string,
  documentMode: OwnedDocumentMode,
  options: EditorTextBufferOptions = {},
): {
  readonly session: DocumentSession
  readonly text: string
  setMode(mode: OwnedDocumentMode): void
} {
  const initial = ingestBufferSource(text)
  const session = new OwnedDocumentSession(initial, documentMode, options)
  return {
    session,
    text: initial.text,
    setMode: (mode) => session.setMode(mode),
  }
}

export function prepareDocumentTransaction(
  buffer: EditorTextBuffer,
  edits: readonly TextEdit[],
  logicalRevisionCount: number,
  logicalRevisionScope: DocumentLogicalRevisionScope | null,
): PreparedDocumentTransaction {
  pieceTableBuffer(buffer).assertNativeTransactions()
  assertLogicalRevisionCount(logicalRevisionCount)
  return prepareDocumentTransactionForSnapshot(
    buffer.getRevision(),
    buffer.getSnapshot(),
    edits,
    logicalRevisionCount,
    logicalRevisionScope,
  )
}

export function prepareDocumentTransactionSequence(
  buffer: EditorTextBuffer,
  segments: readonly DocumentTransactionSequenceSegmentInput[],
): PreparedDocumentTransactionSequence {
  pieceTableBuffer(buffer).assertNativeTransactions()
  let snapshot = buffer.getSnapshot()
  const expectedRevision = buffer.getRevision()
  const preparedSegments: PreparedDocumentTransaction[] = []

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!
    assertLogicalRevisionCount(segment.logicalRevisionCount)
    const prepared = prepareDocumentTransactionForSnapshot(
      expectedRevision + index,
      snapshot,
      segment.edits,
      segment.logicalRevisionCount,
      segment.logicalRevisionScope,
    )
    preparedSegments.push(prepared)
    snapshot = prepared.snapshotAfter
  }

  const sequence = Object.freeze({
    expectedRevision,
    segments: Object.freeze(preparedSegments),
    snapshotAfter: snapshot,
    snapshotBefore: buffer.getSnapshot(),
  }) as PreparedDocumentTransactionSequence
  sequenceStates.set(sequence, { nextSegmentIndex: 0, receipt: null })
  return sequence
}

export function acquireDocumentMutationLease(
  buffer: EditorTextBuffer,
  expectedRevision: number,
  expectedSnapshot: PieceTableSnapshot,
  ownerId: string,
): AcquireDocumentMutationLeaseResult {
  return pieceTableBuffer(buffer).acquireMutationLease(expectedRevision, expectedSnapshot, ownerId)
}

export function releaseDocumentMutationLease(
  buffer: EditorTextBuffer,
  lease: DocumentMutationLease,
): ReleaseDocumentMutationLeaseResult {
  return pieceTableBuffer(buffer).releaseMutationLease(lease)
}

export function getDocumentMutationLeaseState(
  buffer: EditorTextBuffer,
): DocumentMutationLeaseState {
  return pieceTableBuffer(buffer).getMutationLeaseState()
}

export function subscribeDocumentMutationLeaseState(
  buffer: EditorTextBuffer,
  listener: DocumentMutationLeaseStateListener,
): () => void {
  return pieceTableBuffer(buffer).subscribeMutationLeaseState(listener)
}

export function commitPreparedDocumentTransactionSequenceSegment(
  target: DocumentTransactionCommitTarget,
  sequence: PreparedDocumentTransactionSequence,
  segmentIndex: number,
  options: DocumentTransactionCommitOptions,
): PreparedDocumentSequenceSegmentCommitResult {
  const state = sequenceStates.get(sequence)
  if (!state || state.nextSegmentIndex !== segmentIndex) return { status: 'out-of-order' }
  if (options.history.kind === 'record' && sequence.segments.length > 1) {
    throw new RangeError('multi-segment native history is not supported')
  }

  const prepared = sequence.segments[segmentIndex]
  if (!prepared) return { status: 'out-of-order' }
  const result = pieceTableBuffer(target.buffer).commitPrepared(
    target,
    prepared,
    options,
    state.receipt,
  )
  if (result.status === 'stale') return result

  state.nextSegmentIndex += 1
  if (result.status === 'committed') state.receipt = result.receipt
  if (result.status === 'logical-only' && state.receipt) {
    state.receipt = refreshReceipt(state.receipt)
  }
  return {
    change: result.change,
    receipt: state.receipt,
    status: result.status,
  }
}

export function completePreparedDocumentTransactionSequence(
  target: DocumentTransactionCommitTarget,
  sequence: PreparedDocumentTransactionSequence,
): CompletePreparedDocumentSequenceResult {
  const state = sequenceStates.get(sequence)
  if (!state || state.nextSegmentIndex !== sequence.segments.length) {
    return { status: 'incomplete' }
  }
  if (target.buffer.getSnapshot() !== sequence.snapshotAfter) return { status: 'stale' }
  if (target.buffer.getRevision() !== sequence.expectedRevision + sequence.segments.length) {
    return { status: 'stale' }
  }
  return { status: 'completed', receipt: state.receipt }
}

export function rotateDocumentSyncSegment(
  buffer: EditorTextBuffer,
  expectedPoint: DocumentSyncPoint,
  mutationLease: DocumentMutationLease,
): RotateDocumentSyncSegmentResult {
  return pieceTableBuffer(buffer).rotateSyncSegment(expectedPoint, mutationLease)
}

function assertLogicalRevisionCount(count: number): void {
  if (Number.isSafeInteger(count) && count > 0) return
  throw new RangeError('logicalRevisionCount must be a positive safe integer')
}
