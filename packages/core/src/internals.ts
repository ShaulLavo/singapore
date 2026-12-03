export {
  MAX_HEAP_OPERATION_LENGTH,
  attachBufferWorkScheduler,
  createEditorDocumentSession,
  createEditorSnapshotBuffer,
  exceedsHeapOperationBudget,
  rotateDocumentSyncSegment,
  subscribeDocumentTransactions,
  withDocumentSessionChangeTimings,
} from './document/model/documentSession'
export type { DocumentLogicalRevisionScope, DocumentSyncSegment } from './document/model/editChain'
export { DocumentEditChain, createDocumentLogicalRevisionScope } from './document/model/editChain'
export * from './document/analysis/workerReader'
export { WorkerTaskTracker } from './document/analysis/workerTaskTracker'
export {
  DocumentDelivery,
  type DocumentContributionSource,
  type DocumentRead,
  type DocumentRevision,
  type DocumentSourceConnection,
  type DocumentSourceEndpoint,
  type DocumentProjectionEndpoint,
  type DocumentProjectionConnection,
  type DocumentProjectionUpdate,
  type DocumentProjectionReceipt,
} from './document/analysis/documentDelivery'
export {
  createEditorHighlighterOperation,
  createEditorStructuralOperation,
  defineDocumentOperation,
  defineHighlighterOperation,
  defineStructuralOperation,
  type HighlighterOperationContext,
  type DocumentOperationContext,
} from './document/analysis/operationDefinitions'
export {
  acquireEditorDocumentAnalysis,
  createEditorDocumentAnalysis,
  readRetainedHighlighterResult,
  retainedSyntaxCanWarm,
  setRetainedSyntaxDisplayDemand,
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
export { waitForDocumentWork } from './document/analysis/documentWork'
export type { EditorHighlighterRuntime } from './syntax/highlighter'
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
  getPieceTreeSnapshot,
  measureTextSnapshotRange,
  textSnapshotRangeContent,
} from './document/model/documentTextSnapshot'
export { projectReconciliationEdits } from './document/model/reconciliation'
export { anchorManualFolds, resolveManualFolds } from './document/model/viewFolds'
export { publishedSelectionForView } from './document/viewSession'
export {
  injectedLanguageIdsAtOffset,
  syntaxResultCoversRange,
  type EditorSyntaxRecords,
} from './syntax/session'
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
  DEFAULT_AUTO_CLOSING_PAIRS,
  EditorRegionMarkerClassifier,
  indentationFoldingRules,
  matches,
  onEnterAction,
  type EditorRegionMarker,
} from './editor/languageConfiguration'
export { nextWorkSchedulerScopeId } from './runtime/workScheduler'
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
export {
  amendEditorHistory,
  checkoutEditorHistory,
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
export { nowMs } from './runtime/clock'
