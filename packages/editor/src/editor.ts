// Everything the package exports, plus the core seams its own tests and testing entry reach
// through this module.
export * from './index'
export {
  EditorWorkScheduler,
  createMergeConflictDocumentText,
  parseMergeConflicts,
  resolveMergeConflict,
  editorCommandMutates,
  editorCommandDeclaration,
} from '@singapore-editor/core'
export type {
  EditorWorkSchedulerOptions,
  EditorAnyCommandId,
  CreateMergeConflictDocumentTextOptions,
  MergeConflictRegion,
  MergeConflictResolution,
  MergeConflictResolutionResult,
  MergeConflictSide,
  TextOffsetRange,
  EditorSyntaxTheme,
  EditorSyntaxThemeColor,
  EditorTheme,
  EditorSyntaxProvider,
  EditorDisposable,
  EditorHighlightResult,
  EditorHighlighterProvider,
  EditorHighlighterSession,
  EditorHighlighterSessionOptions,
} from '@singapore-editor/core'
export type { EditorCommandId } from './editor/commands'
export {
  createEditorDocumentAnalysis,
  createEditorStructuralOperation,
  createEditorHighlighterOperation,
} from '@singapore-editor/core/internals'
export type {
  EditorDocumentAnalysis,
  EditorDocumentContributions,
  EditorStructuralContributionRequest,
  EditorHighlighterContributionRequest,
  EditorAnalysisRead,
  EditorAnalysisStructuralRequest,
  EditorAnalysisHighlighterRequest,
  EditorRetainedSyntaxSession,
  EditorRetainedHighlighterSession,
  EditorAnalysisDisplayDemand,
  EditorAnalysisRangeInterest,
  DocumentRead,
  DocumentRevision,
  EditorStructuralOperation,
  EditorHighlighterOperation,
  EditorStructuralOperationContext,
  EditorHighlighterOperationContext,
  DocumentOperation,
  DocumentOperationOptions,
  DocumentContributionLease,
  DocumentContributionAudience,
  DocumentContributionOwner,
  DocumentContributionDemand,
  DocumentContributionTask,
  DocumentContributionOutcome,
} from '@singapore-editor/core/internals'
