export {
  acquireDocumentMutationLease,
  beginReverseDocumentTransactionSequence,
  commitPreparedDocumentTransaction,
  commitPreparedDocumentTransactionSequenceSegment,
  completePreparedDocumentTransactionSequence,
  completeReverseDocumentTransactionSequence,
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
} from './document/model/documentSession'
export type {
  AcquireDocumentMutationLeaseResult,
  BeginReverseDocumentTransactionSequenceResult,
  CompletePreparedDocumentSequenceResult,
  CompleteReverseDocumentTransactionSequenceResult,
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
  PreparedDocumentCommitResult,
  PreparedDocumentSequenceSegmentCommitResult,
  PreparedDocumentTransaction,
  PreparedDocumentTransactionSequence,
  ReleaseDocumentMutationLeaseResult,
  ReverseDocumentTransactionResult,
  ReverseDocumentTransactionSequenceSegmentResult,
  RotateDocumentSyncSegmentResult,
} from './document/model/documentSession'
export type { DocumentLogicalRevisionScope, DocumentSyncSegment } from './document/model/editChain'
export { createDocumentLogicalRevisionScope } from './document/model/editChain'
export * from './document/analysis/workerReader'
export { createEditorSnapshotBuffer } from './document/model/documentSession'
export {
  DocumentDelivery,
  type DocumentContributionSource,
  type DocumentRead,
  type DocumentRevision,
  type DocumentSourceConnection,
  type DocumentSourceEndpoint,
  type PreparedDocumentWorkerRead,
  type DocumentProjectionEndpoint,
  type DocumentProjectionConnection,
  type DocumentProjectionUpdate,
  type DocumentProjectionReceipt,
} from './document/analysis/documentDelivery'
export {
  defineDocumentOperation,
  defineHighlighterOperation,
  defineStructuralOperation,
  type StructuralOperationContext,
  type HighlighterOperationContext,
  type DocumentOperationContext,
  type DocumentOperationRuntime,
} from './document/analysis/operationDefinitions'
export { acquireEditorDocumentAnalysis } from './document/analysis/documentAnalysis'
export { waitForDocumentWork } from './document/analysis/documentWork'
export type { EditorHighlighterRuntime } from './syntax/highlighter'
export {
  createEditorHighlighterOperation,
  createEditorStructuralOperation,
} from './document/analysis/operationDefinitions'
export type {
  EditorHighlighterOperation,
  EditorStructuralOperation,
  EditorHighlighterOperationContext,
  EditorStructuralOperationContext,
} from './document/analysis/operations'
export type {
  DocumentOperation,
  DocumentOperationOptions,
  DocumentContributionLease,
} from './document/analysis/contributionOperation'
export type {
  DocumentContributionAudience,
  DocumentContributionOwner,
  DocumentContributionDemand,
  DocumentContributionTask,
  DocumentContributionOutcome,
} from './document/analysis/contributionDemand'
export {
  createEditorDocumentAnalysis,
  type EditorDocumentAnalysis,
  type EditorDocumentContributions,
  type EditorStructuralContributionRequest,
  type EditorHighlighterContributionRequest,
  type EditorAnalysisRead,
  type EditorAnalysisStructuralRequest,
  type EditorAnalysisHighlighterRequest,
  type EditorRetainedSyntaxSession,
  type EditorRetainedHighlighterSession,
  type EditorAnalysisDisplayDemand,
  type EditorAnalysisRangeInterest,
} from './document/analysis/documentAnalysis'
export {
  createAbortError,
  isAbortError,
  withAbortSignals,
  createPortableAbortController,
  type PortableAbortController,
} from './runtime/cancellation'
export { getPieceTreeSnapshot } from './document/model/documentTextSnapshot'
export { type EditorToken, type EditorTokenStyle } from './tokens'
export { DocumentEditChain } from './document/model/editChain'
export {
  createTextEditBatch,
  firstBatchChangeEndingAtOrAfter,
  mapTextEditBatchOffset,
  type TextEditBatch,
} from './document/model/textEditBatch'
export {
  beginEditorPerformanceBatch,
  beginEditorPerformanceCommand,
  beginEditorPerformancePass,
  beginEditorPerformanceView,
  editorPerformanceDiagnosticsEnabled,
  endEditorPerformanceInput,
  endEditorPerformancePass,
  endEditorPerformanceScope,
  markEditorPerformanceFlush,
  measureEditorPerformance,
  recordEditorPerformanceDiagnostic,
  traceEditorInput,
  traceEditorPerformanceTask,
  type EditorPerformanceDiagnostic,
} from './runtime/performanceDiagnostics'
export {
  projectTokensThroughEdit,
  projectTokensThroughEdits,
  tokenProjectionLiveRangeStatus,
} from './syntax/tokenProjection'
export { EditorDisposableStore, MutableEditorDisposable } from './runtime/disposables'
export { createError } from './logging/errors'
export { projectReconciliationEdits } from './document/model/reconciliation'
export {
  MAX_HEAP_OPERATION_LENGTH,
  attachBufferWorkScheduler,
  createEditorDocumentSession,
  exceedsHeapOperationBudget,
  subscribeDocumentTransactions,
  withDocumentSessionChangeTimings,
} from './document/model/documentSession'
export { anchorManualFolds, resolveManualFolds } from './document/model/viewFolds'
export { publishedSelectionForView } from './document/viewSession'
export {
  injectedLanguageIdsAtOffset,
  syntaxResultCoversRange,
  type EditorSyntaxRecords,
} from './syntax/session'
export { EditorEventSource, type EditorEventSubscription } from './runtime/emitter'
export {
  SelectionGoal,
  lastAddedSelectionIndex,
  markSelectionSetDirty,
  selectionOffsetsWithAffinity,
  selectionRangeWithAffinity,
  type ResolvedSelection,
  type SelectionOffsetsWithAffinity,
} from './text/selections'
export {
  loadSuspiciousCharacterData,
  normalizeSuspiciousCharactersOptions,
  sameSuspiciousCharactersOptions,
  scanSuspiciousCharacters,
  suspiciousCharacterDataLoaded,
  suspiciousCharactersEnabled,
  type EditorSuspiciousCharactersOptions,
  type ResolvedSuspiciousCharactersOptions,
  type SuspiciousCharacterKind,
  type SuspiciousCharacterRange,
} from './text/unicodeHighlight'
export {
  DEFAULT_AUTO_CLOSING_PAIRS,
  EditorRegionMarkerClassifier,
  indentationFoldingRules,
  matches,
  onEnterAction,
  type EditorRegionMarker,
} from './editor/languageConfiguration'
export {
  nextWordPartOffset,
  nextWordStartOffset,
  previousWordEndOffset,
  previousWordPartOffset,
  wordSeparatorsForLanguage,
} from './text/textRanges'
export {
  MAX_BOUNDARY_WINDOW,
  codePointLength,
  isCombiningMark,
  isSoloBefore,
  isVariationSelector,
  nextGraphemeBoundary,
  previousGraphemeBoundary,
  previousGraphemeStepper,
  segmentGraphemes,
  type TextSegment,
} from './text/graphemes'
export {
  measureTextSnapshotRange,
  textSnapshotRangeContent,
} from './document/model/documentTextSnapshot'
export {
  forEachTextWindow,
  forEachTextWindowBackward,
  readLeadingWhitespace,
} from './text/textWindows'
export { foldRangeKey } from './syntax/foldRangeKey'
export {
  nextWorkSchedulerScopeId,
  type EditorScheduleWorkOptions,
  type EditorScheduledWorkHandle,
  type EditorWorkContext,
  type EditorWorkEvent,
  type EditorWorkEventType,
  type EditorWorkPriority,
  type EditorWorkTags,
  type EditorWorkTaskClass,
} from './runtime/workScheduler'
export {
  applyTextToSelections,
  backspaceSelections,
  characterDeleteStart,
  deleteSelections,
  forwardDeleteRange,
} from './document/model/documentSelectionEdits'
export {
  captureCharacterGap,
  resolveCharacterGap,
  type CharacterGap,
} from './document/model/authoredHistory'
export {
  readRetainedHighlighterResult,
  retainedSyntaxCanWarm,
  setRetainedSyntaxDisplayDemand,
} from './document/analysis/documentAnalysis'
export {
  appendCachedSyntaxRange,
  compactSyntaxRangeTokens,
  compareFoldRanges,
  firstUncoveredSyntaxRange,
  foldIntersectsSyntaxRange,
  intersectSyntaxRanges,
  mergeSyntaxRanges,
  mergeTokensOnStrips,
  offsetInSyntaxRanges,
  projectRangesThroughEdits,
  projectResultThroughSteps,
  sameSyntaxRange,
  sameSyntaxRanges,
  subtractSyntaxRange,
  subtractSyntaxRanges,
  syntaxRangeCoverage,
  syntaxRangeListsIntersect,
  syntaxRangesIntersect,
  type IncrementalInvalidationStep,
} from './editor/language/syntaxRangeProjection'
export { afterPendingBufferChanges } from './document/pieceTableTextBuffer'
export {
  captureThemeCohort,
  loadOrderedHighlighterTheme,
  sameThemeCohort,
} from './syntax/providerTheme'
export { carryMergeConflicts } from './mergeConflicts'
export { completeDocumentCleanup } from './document/analysis/documentCleanup'
export {
  INDEXED_TEXT_MIN_LENGTH,
  TextMeasurements,
  TextSourceIndex,
  measureString,
  type ColumnMode,
  type MeasuredText,
  type MeasuredTextRange,
} from './text/textMeasurements'
export { appendDocumentTextMeasurements } from './document/model/documentTextSourceCache'
export {
  BIDI_CONTROL_CODE_POINTS,
  containsRTL,
  controlCharacterInfo,
  estimatedCodePointWidth,
  isSimpleRowText,
  oneCellControlCharacterLabel,
  type ControlCharacterInfo,
} from './text/textCharacters'
export { RTL_BIDI_CHARACTER } from './text/bidiClassData'
export { sliceTextContent } from './text/textContent'
export { suspiciousCharacterRanges } from './text/suspiciousCharacterRanges'
export { INVISIBLE_CODE_POINT_DATA } from './text/unicodeHighlightData'
export {
  amendEditorHistory,
  checkoutEditorHistory,
  clearEditorHistoryRedo,
  commitEditorHistory,
  createEditorHistory,
  editorHistoryNodes,
  editorHistoryPath,
  preferEditorHistoryBranch,
  redoEditorHistory,
  replaceEditorHistoryState,
  type EditorHistory,
  undoEditorHistory,
} from './document/model/history'
export { TextStorageMaintenance } from './document/model/textStorageMaintenance'
export {
  compileEditorColorValue,
  EDITOR_THEME_COLORS,
  EDITOR_SYNTAX_THEME_COLORS,
  editorColorVariable,
  editorColorDefault,
  editorColorRegistrations,
  isEditorColorRegistered,
  onEditorColorRegistration,
  type RegisteredEditorColor,
} from './theme'
export { EDITOR_SYNTAX_TEXTMATE_SCOPES } from './vscodeThemes'
export {
  DEFAULT_TAB_SIZE,
  normalizeTabSize,
  bufferColumnToVisualColumn,
  visualColumnToBufferColumn,
  visualColumnLength,
  clampColumn,
  visualWidthForChar,
  type TransformBias,
} from './text/tabColumns'
export type { SealDocumentTransactionResult } from './document/model/documentSession'
export { createEvlogError, EditorEvlogError, type EditorEvlogErrorOptions } from './logging/errors'
export { nowMs } from './runtime/clock'
