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
export {
  createMergeConflictPlugin,
  EDITOR_MERGE_CONFLICT_FEATURE,
  EDITOR_MERGE_CONFLICT_FEATURE_ID,
} from './mergeConflictPlugin'
export type { EditorFindFeature } from './editor/findFeature'
export { Editor } from './editor/Editor'
export {
  syntaxHighlighting,
  type HighlightRequest,
  type HighlightSource,
  type HighlightingOptions,
} from './viewportHighlighting'
export { createFoldingPlugin } from './foldingPlugin'
export { multiCursor } from './multiCursorPlugin'
export { inlineReplacements } from './inlineReplacements'
export {
  definePlugin,
  type PluginOptions,
  type PluginScope,
  type PluginDefinition,
} from './definePlugin'
export type { PluginFactory } from './editor/configuration/pluginRequests'
export type { PluginRegistration } from './editor/configuration/pluginGroup'
export type {
  EditorConfigurationOptions,
  EditorPatch,
} from './editor/configuration/editorConfiguration'
export {
  createEditorDocumentOptionSync,
  type EditorBindingControlledDocument,
  type EditorBindingDocument,
  type EditorBindingLiveDocument,
  type EditorBindingUncontrolledDocument,
  type EditorDocumentOptionSync,
} from './editor/documentOptionSync'
export { createPaintSnapshotPlugin } from './paintSnapshotPlugin'
export { EDITOR_PAINT_SNAPSHOT_FEATURE_ID } from './editor/view/paintSnapshotSupport'
export { createEditorPreparedDocument } from './editor/preparedDocument'
export { EditorViewContributionUpdateKind } from './viewContributionUpdateKind'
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
export type { EditorSetSelectionOptions } from './editor/view/selectionReveal'
export type {
  EditorChangeHandler,
  EditorDocumentConfiguration,
  EditorDocumentMode,
  EditorDiagnostic,
  EditorEditability,
  EditorEditHistoryMode,
  EditorEditInput,
  EditorEditOptions,
  EditorEditSelection,
  EditorOpenDocumentOptions,
  EditorOptions,
  PluginInput,
  EditorRangeDecoration,
  EditorHeight,
  EditorScrollMode,
  EditorGutterScroll,
  EditorScrollPosition,
  EditorSelectionSyncMode,
  EditorSessionChangeHandler,
  EditorSessionOptions,
  EditorSetTextOptions,
  EditorState,
  EditorSyntaxStatus,
  EditorThemeCommitEvent,
  EditorTokenPainting,
  HighlightRegistry,
} from './editor/types'
export type { EditorCommandContext } from './editor/commands'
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
export type {
  EditorCursorLineHighlightOptions,
  HiddenCharactersMode,
} from './virtualization/virtualizedTextViewTypes'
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
export type { JumpCause } from './editor/jumpHistory'
export { createEditorWidgetKeymap } from './editor/hotkeys'
export type { EditorRowPresentation } from './rowPresentation'
export {
  createEditorCapabilityToken,
  createEditorLanguageFeatureToken,
  EDITOR_MINIMAP_FEATURE,
  EDITOR_MINIMAP_FEATURE_ID,
  EDITOR_PASTE_HANDLER,
  EDITOR_PASTE_HANDLER_ID,
} from './plugins'
export {
  EditorDecorationStore,
  projectDecorationRangeThroughEdits,
} from './editor/view/decorationStore'
export type { EditorDemandPluginLoader } from './plugins'
export type {
  EditorDecoration,
  EditorDecorationRange,
  EditorDecorationSpec,
  EditorDecorationSurface,
} from './editor/view/decorationStore'
export {
  createSemanticTokenLayer,
  SEMANTIC_TOKEN_Z_INDEX,
  type SemanticTokenLayer,
  type SemanticTokenLayerController,
  type SemanticTokenLayerOptions,
} from './semanticTokenLayer'
export { EDITOR_FIND_FEATURE, EDITOR_FIND_FEATURE_ID } from './editor/findFeature'
export {
  EDITOR_SNIPPET_TOKENS_FEATURE,
  EDITOR_SNIPPET_TOKENS_FEATURE_ID,
} from './editor/language/snippetTokensFeature'
export type {
  EditorSnippetTokenSource,
  EditorSnippetTokensFeature,
} from './editor/language/snippetTokensFeature'
export type { EditorSnippetMirror, EditorSnippetStop } from './plugins'
export {
  createChannel,
  createPlugin,
  derive,
  documentInput,
  selectionInput,
  textInput,
  themeInput,
  tokensInput,
  viewportInput,
  visibleRowsInput,
} from './createPlugin'
export type { EditorCursorStyle } from './plugins'
export type {
  EditorChannel,
  EditorChannelPolicy,
  EditorInput,
  EditorPluginDefinition,
  EditorViewScope,
  EditorViewState,
} from './createPlugin'
export { reindentEditsForRanges } from './editor/editing/reindent'
export type { EditorReindentOptions } from './editor/editing/reindent'
export type {
  EditorCapabilityToken,
  EditorInlineReplacementContext,
  EditorInlineReplacementProvider,
  EditorInlineReplacementProviderOptions,
  EditorInlineReplacementRegistration,
  EditorInlineReplacementTrigger,
  EditorLanguageFeatureSelector,
  EditorLanguageFeatureToken,
  EditorMinimapDecoration,
  EditorMinimapDecorationPosition,
  EditorMinimapFeature,
  EditorMinimapSectionHeaderStyle,
  EditorOverlaySide,
  EditorPasteContext,
  EditorPasteHandler,
  EditorPasteTarget,
  EditorSelectionRangeContext,
  EditorSelectionRangeProvider,
  EditorSyntaxProviderRegistration,
  EditorSyntaxProviderRole,
  EditorSyntaxRegistration,
  EditorViewportHighlighter,
  EditorViewportHighlightRequest,
  EditorTextAnchor,
  EditorTrackedPoint,
  EditorTrackedRanges,
  EditorPressParticipant,
  EditorViewContributionInput,
} from './plugins'
export { registerWheelScrollTarget } from './virtualization/viewport/wheelScrollTarget'
export { parseSnippet, snippetInitialSelection } from './editor/editing/snippet'
export { serializeEditorViewSnapshot } from './editor/view/viewSnapshot'
export type { EditorContributionChange, EditorLineStartsView } from './plugins'
export type { ParsedSnippet, SnippetRange } from './editor/editing/snippet'
export { applyEditorTheme } from './theme'
export {
  createInlineMap,
  inlineReplacementsForBufferRow,
  inlineRowForBufferRow,
  revealInlineMap,
  updateInlineMapForEdit,
} from './text/inlineMap'
export type {
  InlineMap,
  InlineMapUpdate,
  InlineReplacementRange,
  InlineReplacementReveal,
  InlineReplacementSpec,
} from './text/inlineMap'
export type {
  InlineColumnRange,
  InlineCursorStops,
  InlineReplacement,
  InlineReplacementRender,
  InlineWrapStyleRun,
  InlineRow,
  InlineRowSegment,
  MaterializedInlineRow,
} from './text/displayTransforms'
export type {
  VirtualizedFoldMarker,
  VirtualizedTextHighlightRange,
  VirtualizedTextHighlightStyle,
  VirtualizedTextRowDecoration,
} from './virtualization'
export { scheduleFrame, type ScheduledFrame } from './runtime/scheduleFrame'
export { EditorWorkScheduler as EditorSecondaryViewScheduler } from '@singapore-editor/core'
export type {
  EditorScheduleWorkOptions as EditorSecondaryScheduleWorkOptions,
  EditorScheduledWorkHandle as EditorSecondaryScheduledWorkHandle,
  EditorWorkContext as EditorSecondaryWorkContext,
  EditorWorkEvent as EditorSecondaryWorkEvent,
  EditorWorkEventType as EditorSecondaryWorkEventType,
  EditorWorkPriority as EditorSecondaryWorkPriority,
  EditorWorkTags as EditorSecondaryWorkTags,
  EditorWorkTaskClass as EditorSecondaryWorkTaskClass,
} from '@singapore-editor/core'
export { decodeSnapshot as decodePaintSnapshot } from './paint/documentPaint'
export type { PaintSnapshot, SavedDocumentPaint, DocumentPaintCapture } from './paint/documentPaint'
export type { MountedPaintSnapshot } from './virtualization/paint/documentPaintRows'
export type { ActivatedPaintSnapshotHighlights } from './virtualization/paint/documentPaintHighlights'
export { DEFAULT_OVERSCAN } from './virtualization/virtualizedTextViewHelpers'
export { createEditorOptionSync, EDITOR_OPTION_DESCRIPTORS } from './editor/optionDescriptors'
export type {
  EditorControlledOptionName,
  EditorControlledSelection,
  EditorOptionDescriptor,
  EditorOptionSync,
} from './editor/optionDescriptors'
export type {
  BrowserTextMetrics,
  EditorInputKind,
  EditorInputRoute,
  EditorWrapBreak,
} from './virtualization'
export { createEditorSyntaxController } from './editor/language/syntaxController'
export {
  mountPaintSnapshot,
  preparePaintSnapshotHighlights,
  activatePaintSnapshotHighlights,
  installPaintSnapshotCopy,
} from './paint'
export type { EditorWorkSchedulerOptions as EditorSecondaryWorkSchedulerOptions } from '@singapore-editor/core'
export {
  createEditorSecondaryTextView,
  createEditorSecondaryViewProjection,
  type EditorSecondaryTextView,
  type EditorSecondaryTextViewOptions,
  type EditorSecondaryViewProjection,
  type EditorSecondaryViewProjectionOptions,
  type EditorSecondaryViewTextProjection,
  type EditorSecondaryViewLineModel,
  type EditorSecondaryViewSyntaxColors,
  type EditorSecondaryViewDecoration,
  type EditorSecondaryViewFoldSummary,
} from './public/secondaryViews'
export type { EditorConsoleLoggingPluginOptions, EditorLoggingPluginOptions } from './logging'
export type { EditorSyntaxControllerFactory } from './editor/language/syntaxController'
export { suspiciousCharacterRanges } from './unicode/suspiciousCharacterRanges'
export type {
  SuspiciousCharacterKind,
  SuspiciousCharacterRange,
  EditorSuspiciousCharactersOptions,
} from './unicode/unicodeHighlight'
