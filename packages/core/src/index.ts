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
export {
  EDITOR_VSCODE_SYNTAX_SCOPE_MAPPINGS,
  editorThemeFromVscodeTheme,
  VSCODE_THEMES,
} from './vscodeThemes'
export type {
  EditorVscodeSyntaxScopeMapping,
  VscodeThemeColorMode,
  VscodeThemeDefinition,
  VscodeThemeLike,
  VscodeThemeRegistration,
  VscodeThemeTokenSetting,
} from './vscodeThemes'
export { RangeText, type TextContent } from './text/textContent'
export type { EditorDisposable } from './runtime/disposables'
export type { PortableAbortSignal } from './runtime/cancellation'
export { EditorWorkScheduler, type EditorWorkSchedulerOptions } from './runtime/workScheduler'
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
