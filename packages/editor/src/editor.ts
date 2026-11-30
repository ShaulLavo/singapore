export type { EditorPointHit, EditorMarkerHit } from './pointQueries'
export { createBracketMatchPlugin, EDITOR_BRACKET_MATCH_PLUGIN_ID } from './bracketMatchPlugin'
export type { EditorBracketMatchPluginOptions } from './bracketMatchPlugin'
export {
  bracketJumpTargetOffset,
  collectBracketLevels,
  findBracketMatchAtCaret,
} from './editor/bracketMatching'
export type { BracketLevel, BracketLevelOptions, BracketMatch } from './editor/bracketMatching'
export { createDocumentLinkPlugin, EDITOR_DOCUMENT_LINK_PLUGIN_ID } from './documentLinkPlugin'
export type { EditorDocumentLinkPluginOptions } from './documentLinkPlugin'
export {
  createOccurrenceHighlightPlugin,
  EDITOR_OCCURRENCE_HIGHLIGHT_PLUGIN_ID,
} from './occurrenceHighlightPlugin'
export type { EditorOccurrenceHighlightPluginOptions } from './occurrenceHighlightPlugin'
export type { EditorSuspiciousCharactersOptions } from '@singapore-editor/core/internals'
export type { SuspiciousCharacterKind } from '@singapore-editor/core/internals'
export type { SuspiciousCharacterRange } from '@singapore-editor/core/internals'
export { suspiciousCharacterRanges } from '@singapore-editor/core/internals'
export {
  createMergeConflictPlugin,
  EDITOR_MERGE_CONFLICT_FEATURE,
  EDITOR_MERGE_CONFLICT_FEATURE_ID,
} from './mergeConflictPlugin'
export type { EditorFindFeature } from './editor/findFeature'
export { Editor } from './editor/Editor'
export { EditorWorkScheduler } from '@singapore-editor/core'
export type { EditorWorkSchedulerOptions } from '@singapore-editor/core'
export { createPaintSnapshotPlugin } from './paintSnapshotPlugin'
export { EDITOR_PAINT_SNAPSHOT_FEATURE_ID } from './editor/view/paintSnapshotSupport'
export { createEditorPreparedDocument } from './editor/preparedDocument'
export type {
  CreateEditorPreparedDocumentOptions,
  EditorPreparedDocument,
  EditorPreparedDocumentMatch,
  EditorPreparedDocumentPayload,
  EditorPreparedHighlighterBorrow,
  EditorPreparedStageOutcome,
  EditorPreparedStageRequest,
  EditorPreparedStructuralConfiguration,
  EditorPreparedStructuralBorrow,
  EditorPreparedTagValue,
  EditorPreparedTabSizePolicy,
} from './editor/preparedDocument'
export {
  observeEditorMountTiming,
  resetEditorInstanceCount,
  setHighlightRegistry,
} from './editor/runtime'
export {
  createEditorConsoleLogger,
  createEditorConsoleLoggingPlugin,
  createEditorLoggingPlugin,
} from './logging'
export { createMergeConflictDocumentText } from '@singapore-editor/core'
export { parseMergeConflicts } from '@singapore-editor/core'
export { resolveMergeConflict } from '@singapore-editor/core'
export type { EditorSetSelectionOptions } from './editor/view/selectionReveal'
export type {
  EditorChangeHandler,
  EditorDocumentMode,
  EditorEditability,
  EditorEditHistoryMode,
  EditorEditInput,
  EditorEditOptions,
  EditorEditSelection,
  EditorOpenDocumentOptions,
  EditorOptions,
  EditorRangeDecoration,
  EditorHeight,
  EditorScrollMode,
  EditorGutterScroll,
  EditorScrollPosition,
  EditorSelectionSyncMode,
  EditorTouchSelectionAnchor,
  EditorTouchSelectionEvent,
  EditorInputCommand,
  EditorInputCommandState,
  EditorSessionChangeHandler,
  EditorSessionOptions,
  EditorSetTextOptions,
  EditorState,
  EditorSyntaxStatus,
  EditorTokenPainting,
  HighlightRegistry,
} from './editor/types'
export type { EditorCommandContext, EditorCommandId } from './editor/commands'
export type { EditorAnyCommandId } from '@singapore-editor/core'
export {
  baseEditorKeymap,
  defaultEditorPacks,
  vscodeNavigationPack,
  vscodeSelectionPack,
  vscodeEditingPack,
  vscodeAdvancedEditingPack,
  vscodeMultiCursorPack,
  vscodeFindPack,
  vscodeFoldingPack,
  vscodeLspNavigationPack,
  vscodeLspEditingPack,
  vscodeInlineSuggestPack,
  suggestPack,
  markdownPack,
  readonlyDiffPack,
} from './keymap/presets'
export type { EditorKeymapOptions, EditorKeymapPack } from './keymap/presets'
export type {
  EditorHotkeysHost,
  EditorKeymapContext,
  EditorKeymapMetadata,
  EditorKeymapNodeOptions,
} from './editor/hotkeys'
export type {
  EditorMergeConflictFeature,
  EditorMergeConflictPluginOptions,
} from './mergeConflictPlugin'
export type { CreateMergeConflictDocumentTextOptions } from '@singapore-editor/core'
export type { MergeConflictRegion } from '@singapore-editor/core'
export type { MergeConflictResolution } from '@singapore-editor/core'
export type { MergeConflictResolutionResult } from '@singapore-editor/core'
export type { MergeConflictSide } from '@singapore-editor/core'
export type { TextOffsetRange } from '@singapore-editor/core'
export type {
  EditorCursorLineHighlightOptions,
  HiddenCharactersMode,
} from './virtualization/virtualizedTextViewTypes'
export type { EditorSyntaxTheme } from '@singapore-editor/core'
export type { EditorSyntaxThemeColor } from '@singapore-editor/core'
export type { EditorTheme } from '@singapore-editor/core'
export type { EditorSyntaxProvider } from '@singapore-editor/core'
export type {
  EditorCapabilityContribution,
  EditorCapabilityContributionContext,
  EditorCapabilityContributionProvider,
  EditorCommandContribution,
  EditorCommandContributionContext,
  EditorCommandContributionProvider,
  EditorCommandHandler,
  EditorDecorationContribution,
  EditorDecorationContributionContext,
  EditorDecorationContributionProvider,
  EditorEditContribution,
  EditorEditContributionContext,
  EditorEditContributionProvider,
  EditorGutterContribution,
  EditorGutterRowContext,
  EditorGutterWidthContext,
  EditorInitialHighlightStatus,
  EditorInitialPaintEvent,
  EditorInjectedTextRow,
  EditorInjectedTextRowProvider,
  EditorInjectedTextRowProviderContext,
  EditorLogEditorContext,
  EditorLogError,
  EditorLogEvent,
  EditorLogInput,
  EditorLogger,
  EditorLogLevel,
  EditorMountedChunkPaintJSON,
  EditorMountedChunkPaintPartJSON,
  EditorPlugin,
  EditorPluginContext,
  EditorPluginLifecycleState,
  EditorResolvedSelection,
  EditorSelectionRange,
  EditorThemeJSON,
  EditorTokenStyleJSON,
  EditorViewContribution,
  EditorViewContributionContext,
  EditorViewContributionProvider,
  EditorViewContributionUpdateKind,
  EditorViewportSnapshot,
  EditorViewportSnapshotJSON,
  EditorViewSnapshot,
  EditorViewSnapshotJSON,
  EditorVisibleChunkSnapshot,
  EditorVisibleChunkSnapshotJSON,
  EditorVisibleGutterLayoutJSON,
  EditorVisiblePaintCapture,
  EditorVisiblePaintLayer,
  EditorVisiblePaintRectangle,
  EditorVisiblePaintChunkJSON,
  EditorVisiblePaintRowJSON,
  EditorVisiblePaintRunJSON,
  EditorVisibleRowSnapshot,
  EditorVisibleRowSnapshotJSON,
  EditorVisibleSnapshot,
  EditorVisibleSnapshotJSON,
} from './plugins'
export type { EditorDisposable } from '@singapore-editor/core'
export type { EditorHighlightResult } from '@singapore-editor/core'
export type { EditorHighlighterProvider } from '@singapore-editor/core'
export type { EditorHighlighterSession } from '@singapore-editor/core'
export type { EditorHighlighterSessionOptions } from '@singapore-editor/core'
export type { JumpCause } from './editor/jumpHistory'
export { createEditorDocumentAnalysis } from '@singapore-editor/core/internals'
export type { EditorDocumentAnalysis } from '@singapore-editor/core/internals'
export type { EditorDocumentContributions } from '@singapore-editor/core/internals'
export type { EditorStructuralContributionRequest } from '@singapore-editor/core/internals'
export type { EditorHighlighterContributionRequest } from '@singapore-editor/core/internals'
export type { EditorAnalysisRead } from '@singapore-editor/core/internals'
export type { EditorAnalysisStructuralRequest } from '@singapore-editor/core/internals'
export type { EditorAnalysisHighlighterRequest } from '@singapore-editor/core/internals'
export type { EditorRetainedSyntaxSession } from '@singapore-editor/core/internals'
export type { EditorRetainedHighlighterSession } from '@singapore-editor/core/internals'
export type { EditorAnalysisDisplayDemand } from '@singapore-editor/core/internals'
export type { EditorAnalysisRangeInterest } from '@singapore-editor/core/internals'
export { editorCommandMutates } from '@singapore-editor/core'
export { editorCommandDeclaration } from '@singapore-editor/core'
export type { DocumentRead } from '@singapore-editor/core/internals'
export type { DocumentRevision } from '@singapore-editor/core/internals'
export type { EditorStructuralOperation } from '@singapore-editor/core/internals'
export type { EditorHighlighterOperation } from '@singapore-editor/core/internals'
export { createEditorStructuralOperation } from '@singapore-editor/core/internals'
export { createEditorHighlighterOperation } from '@singapore-editor/core/internals'
export type { EditorStructuralOperationContext } from '@singapore-editor/core/internals'
export type { EditorHighlighterOperationContext } from '@singapore-editor/core/internals'
export type { DocumentOperation } from '@singapore-editor/core/internals'
export type { DocumentOperationOptions } from '@singapore-editor/core/internals'
export type { DocumentContributionLease } from '@singapore-editor/core/internals'
export type { DocumentContributionAudience } from '@singapore-editor/core/internals'
export type { DocumentContributionOwner } from '@singapore-editor/core/internals'
export type { DocumentContributionDemand } from '@singapore-editor/core/internals'
export type { DocumentContributionTask } from '@singapore-editor/core/internals'
export type { DocumentContributionOutcome } from '@singapore-editor/core/internals'
