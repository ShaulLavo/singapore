export {
  Anchor,
  anchorAfter,
  anchorAt,
  anchorBefore,
  applyBatchToPieceTable,
  createPieceTableSnapshot,
  createPieceTableWalker,
  deleteFromPieceTable,
  diffPieceTableSnapshots,
  getPieceTableLength,
  // Ingestion's own rules, for a host that must show text exactly as an opened document holds it.
  hasByteOrderMark,
  insertIntoPieceTable,
  materializePieceTableFullText,
  normalizeLineEndings,
  offsetToPoint,
  // A host that must not silently rewrite a file needs to know the ingestion folded U+2028/U+2029
  // into real line breaks, because the folded text no longer carries the evidence.
  pieceTableContainsUnusualLineTerminators,
  pieceTableDocumentText,
  pieceTableSnapshotsHaveSameText,
  pointToOffset,
  readPieceTableTextRange,
  resolveAnchor,
  streamPieceTablePieces,
  streamPieceTableTextChunks,
} from '@singapore-editor/textbuffer'
export {
  createDocumentSession,
  acquireDocumentMutationLease,
  beginReverseDocumentTransactionSequence,
  commitPreparedDocumentTransaction,
  commitPreparedDocumentTransactionSequenceSegment,
  completePreparedDocumentTransactionSequence,
  completeReverseDocumentTransactionSequence,
  createEditorBufferSession,
  createEditorTextBuffer,
  createEditorViewSession,
  createStaticDocumentSession,
  getDocumentMutationLeaseState,
  prepareDocumentTransaction,
  prepareDocumentTransactionSequence,
  releaseDocumentMutationLease,
  releaseDocumentTransactionReceipt,
  reverseDocumentTransaction,
  reverseNextDocumentTransactionSequenceSegment,
  rotateDocumentSyncSegment,
  sealDocumentTransactionReceipt,
  subscribeDocumentMutationLeaseState,
} from '../document/model/documentSession'
export { createHistoryViewer, layoutHistoryGraph } from '../document/model/historyViewer'
export { SERIALIZED_EDITOR_HISTORY_VERSION } from '../document/model/historySerialization'
export type {
  SerializedEditorHistory,
  SerializedEditorHistoryNode,
  SerializedEditorHistorySelection,
} from '../document/model/historySerialization'
export type {
  EditorCollapsedRegion,
  EditorManualFold,
  EditorViewFoldState,
} from '../document/model/viewFolds'
export type {
  HistoryComparison,
  HistoryComparisonSide,
  HistoryGraphLayout,
  HistoryGraphLayoutEdge,
  HistoryGraphLayoutNode,
  HistoryViewer,
  HistoryViewerOptions,
  HistoryViewerState,
} from '../document/model/historyViewer'
export { createDocumentLogicalRevisionScope } from '../document/model/editChain'
export { documentTextRoundTripStatus } from '@singapore-editor/textbuffer/internal/lineEndings'
export {
  createDocumentTextSnapshot,
  createStringTextSnapshot,
} from '../document/model/documentTextSnapshot'
export { TextBlockReader } from '../text/textWindows'
export {
  characterClassAt,
  clampTextOffset,
  clampTextOffsetRange,
  codePointSizeAt,
  compareTextOffsetRanges,
  isWholeWordRange,
  isWordCodePointAt,
  isWordCodePointBefore,
  lineRangeAtOffset,
  nextCodePointOffset,
  nextWordOffset,
  normalizeTextOffsetRanges,
  previousCodePointOffset,
  previousCodePointStart,
  previousWordOffset,
  wordRangeAtOffset,
} from '../text/textRanges'
export type {
  AnchorBias,
  AnchorLiveness,
  PieceTableAnchor,
  PieceTableEdit,
  PieceTableSnapshot,
  PieceTableDocumentTextOptions,
  PieceTableWalker,
  PieceTableWalkerChunk,
  Point,
  ResolvedAnchor,
} from '@singapore-editor/textbuffer'
export type {
  AcquireDocumentMutationLeaseResult,
  BeginReverseDocumentTransactionSequenceResult,
  CompletePreparedDocumentSequenceResult,
  CompleteReverseDocumentTransactionSequenceResult,
  DocumentSession,
  DocumentSessionApplyEditsOptions,
  DocumentSessionReconcileOptions,
  EditorTextOrigin,
  EditorTextTransaction,
  DocumentSessionChange,
  DocumentSessionChangeKind,
  EditorHistoryBarrier,
  EditorHistoryGraph,
  EditorHistoryGraphNode,
  EditorSaveCheckpoint,
  EditorTextBufferOptions,
  HistoryNodeId,
  DocumentSessionEditHistoryMode,
  DocumentSessionEditSelection,
  DocumentSessionSelectionOptions,
  DocumentSessionSelectionRange,
  DocumentMutationLease,
  DocumentMutationLeaseState,
  DocumentMutationLeaseStateListener,
  DocumentTransactionCommitOptions,
  DocumentTransactionCommitTarget,
  DocumentTransactionHistory,
  DocumentTransactionReceipt,
  DocumentTransactionSequenceReverseCursor,
  DocumentTransactionSequenceSegmentInput,
  DocumentTransaction,
  DocumentTransactionMetadata,
  EditorBufferSession,
  EditorTextBuffer,
  EditorTextBufferChange,
  EditorTextBufferChangeListener,
  EditorTimingMeasurement,
  EditorViewMetadataValue,
  EditorViewScrollPosition,
  EditorViewSession,
  PreparedDocumentCommitResult,
  PreparedDocumentSequenceSegmentCommitResult,
  PreparedDocumentTransaction,
  PreparedDocumentTransactionSequence,
  ReleaseDocumentMutationLeaseResult,
  ReleaseDocumentTransactionResult,
  ReverseDocumentTransactionResult,
  ReverseDocumentTransactionSequenceSegmentResult,
  RotateDocumentSyncSegmentResult,
  SealDocumentTransactionResult,
} from '../document/model/documentSession'
export type {
  DocumentChangesSinceSyncPoint,
  DocumentLogicalRevisionScope,
  DocumentSyncPoint,
  DocumentSyncSegment,
} from '../document/model/editChain'
export type {
  DocumentTextRoundTripIssue,
  DocumentTextRoundTripStatus,
} from '@singapore-editor/textbuffer/internal/lineEndings'
export type {
  DocumentTextSnapshot,
  TextLineRange,
  TextReadSnapshot,
  TextSnapshot,
} from '../document/model/documentTextSnapshot'
export type { SelectionAffinity } from '../text/selections'
export type { EditorDocument, TextEdit } from '../tokens'
export type { TextCharacterClass, TextOffsetRange } from '../text/textRanges'

export type { TextStorageMaintenanceStats } from '../document/model/textStorageMaintenance'
export {
  createAnchorSelection,
  createSelectionSet,
  normalizeSelectionSet,
  resolveSelection,
} from '../text/selections'
export type { AnchorSelection, SelectionSet } from '../text/selections'
export { documentSessionChangeTextSnapshot } from '../document/model/documentSession'
