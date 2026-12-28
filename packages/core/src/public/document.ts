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
  createEditorBufferSession,
  createEditorTextBuffer,
  createEditorViewSession,
  createStaticDocumentSession,
} from '../document/model/documentSession'
export { applyTextBufferEditGroup } from '../document/textBufferEditGroup'
export type { TextBufferEditTarget } from '../document/textBufferEditGroup'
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
export { documentTextRoundTripStatus } from '@singapore-editor/textbuffer/internals'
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
  DocumentSession,
  DocumentSessionApplyEditsOptions,
  DocumentSessionReconcileOptions,
  EditorTextOrigin,
  EditorTextTransaction,
  DocumentSessionChange,
  EditorHistoryGraph,
  EditorHistoryGraphNode,
  EditorSaveCheckpoint,
  EditorTextBufferOptions,
  HistoryNodeId,
  DocumentSessionEditHistoryMode,
  DocumentSessionEditSelection,
  DocumentSessionSelectionOptions,
  DocumentSessionSelectionRange,
  EditorBufferSession,
  EditorTextBuffer,
  EditorTextBufferChange,
  EditorTextBufferChangeListener,
  EditorTimingMeasurement,
  EditorViewMetadataValue,
  EditorViewScrollPosition,
  EditorViewSession,
} from '../document/model/documentSession'
export type { DocumentChangesSinceSyncPoint, DocumentSyncPoint } from '../document/model/editChain'
export type {
  DocumentTextRoundTripIssue,
  DocumentTextRoundTripStatus,
} from '@singapore-editor/textbuffer/internals'
export type {
  DocumentTextSnapshot,
  TextLineRange,
  TextReadSnapshot,
  TextSnapshot,
} from '../document/model/documentTextSnapshot'
export { SelectionAffinity } from '../text/selections'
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
export {
  DocumentSessionChangeKind,
  documentSessionChangeTextSnapshot,
} from '../document/model/documentSession'
