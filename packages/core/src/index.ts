export * from './public/document'
export * from './syntax'
export type {
  EditorHighlightResult,
  EditorHighlighterProvider,
  EditorHighlighterSession,
  EditorHighlighterSessionOptions,
} from './syntax/highlighter'
export type { DocumentEditAuthor } from './document/model/documentSession'
export { createSnippetDocument } from './document/model/snippetDocument'
export {
  EDITOR_COMMAND_IDS,
  editorCommandMutates,
  isEditorCommandId,
} from './editor/commandCatalog'
export { EDITOR_COMMANDS, editorCommandDeclaration } from './editor/commandText'
export type {
  EditorAnyCommandId,
  EditorCommandId,
  EditorCommandCategory,
  EditorCommandDeclaration,
  EditorContributedCommandDeclaration,
  EditorContributedCommandId,
  EditorCommandPack,
} from './editor/commandCatalog'
export {
  editorLanguageConfiguration,
  registerEditorLanguageConfiguration,
  type EditorAutoClosingPair,
  type EditorBlockCommentTokens,
  type EditorBracketPair,
  type EditorCommentTokens,
  type EditorEnterAction,
  type EditorFoldingRules,
  type EditorIndentationRules,
  type EditorLanguageConfiguration,
  type EditorOnEnterRule,
} from './editor/languageConfiguration'
export {
  createEditorScopeStyles,
  darkenEditorColor,
  editorColorReference,
  editorColorValue,
  editorThemesEqual,
  effectiveEditorTheme,
  resolveEditorThemeColor,
  firstEditorColor,
  lightenEditorColor,
  mergeEditorThemes,
  registerEditorColor,
  transparentEditorColor,
  EDITOR_SYNTAX_COLOR_VARIABLES,
} from './theme'
export type {
  EditorColorDefaults,
  EditorColorId,
  EditorColorTransform,
  EditorColorValue,
  EditorScopeStyleRule,
  EditorScopeStyles,
  EditorSyntaxTheme,
  EditorSyntaxThemeColor,
  EditorTheme,
  EditorThemeType,
} from './theme'
export { importVscodeTheme } from './vscodeThemes'
export type { VscodeTheme, VscodeThemeTokenSetting } from './vscodeThemes'
export { RangeText, type TextContent } from './text/textContent'
export {
  EditorDisposableStore,
  MutableEditorDisposable,
  type EditorDisposable,
} from './runtime/disposables'
export {
  createAbortError,
  createPortableAbortController,
  isAbortError,
  withAbortSignals,
  type PortableAbortController,
  type PortableAbortSignal,
} from './runtime/cancellation'
export { EditorEventSource, type EditorEventSubscription } from './runtime/emitter'
export {
  EditorWorkScheduler,
  type EditorScheduleWorkOptions,
  type EditorScheduledWorkHandle,
  type EditorWorkContext,
  type EditorWorkEvent,
  type EditorWorkEventType,
  type EditorWorkPriority,
  type EditorWorkSchedulerOptions,
  type EditorWorkTags,
  type EditorWorkTaskClass,
} from './runtime/workScheduler'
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
  type EditorPerformanceContext,
  type EditorPerformanceDiagnostic,
  type EditorPerformanceOperation,
  type EditorPerformancePass,
  type EditorPerformanceScope,
  type EditorPerformanceView,
} from './runtime/performanceDiagnostics'
export {
  createError,
  createEvlogError,
  EditorEvlogError,
  type EditorEvlogErrorOptions,
} from './logging/errors'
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
  type GraphemeText,
  type TextSegment,
} from './text/graphemes'
export {
  forEachTextWindow,
  forEachTextWindowBackward,
  readLeadingWhitespace,
} from './text/textWindows'
export {
  nextWordPartOffset,
  nextWordStartOffset,
  previousWordEndOffset,
  previousWordPartOffset,
  wordSeparatorsForLanguage,
} from './text/textRanges'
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
export {
  createMergeConflictDocumentText,
  type CreateMergeConflictDocumentTextOptions,
} from './mergeConflictDocument'
export {
  parseMergeConflicts,
  resolveMergeConflict,
  type MergeConflictRegion,
  type MergeConflictResolution,
  type MergeConflictResolutionResult,
  type MergeConflictSide,
} from './mergeConflicts'
export type { EditorToken, EditorTokenStyle } from './tokens'
