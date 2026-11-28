export {
  createEditorSyntaxSession,
  createEditorRuntimeSessionId,
  createEmptySyntaxResult,
  createEmptySyntaxSession,
  createPackedEditorTokenWriter,
  createSyntaxLanguageConfiguration,
  createSyntaxProjectionTag,
  createSyntaxSnapshotTag,
  EditorTokenStore,
  finishPackedEditorTokenWriter,
  isEditorSyntaxLanguage,
  packEditorTokens,
  packedEditorTokenTransfers,
  styleForTreeSitterCapture,
  toEditorTokenStore,
  treeSitterCapturesToEditorTokens,
  unpackEditorTokens,
  writePackedEditorToken,
} from '../syntax'
export { createSnippetDocument } from '../document/model/snippetDocument'
export type {
  EditorTokenInput,
  EditorTokenStoreOrigin,
  PackedEditorTokenPatch,
  PackedEditorTokens,
  PackedEditorTokenWriter,
} from '../syntax'
export type {
  BracketInfo,
  EditorSyntaxCapture,
  EditorSyntaxDegradedState,
  EditorSyntaxEditSummary,
  EditorSyntaxError,
  EditorSyntaxInjection,
  EditorSyntaxLanguageId,
  EditorSyntaxLanguageConfiguration,
  EditorSyntaxMode,
  EditorSyntaxProjectionTag,
  EditorSyntaxAnalysis,
  EditorSyntaxProvider,
  EditorSyntaxRange,
  EditorSyntaxResult,
  EditorSyntaxResultOptions,
  EditorSyntaxServiceRequest,
  EditorSyntaxSession,
  EditorSyntaxRuntime,
  EditorSyntaxFoldingSupport,
  EditorSyntaxSessionOptions,
  EditorSyntaxSnapshotTag,
  FoldRange,
} from '../syntax'
export type { EditorToken, EditorTokenStyle } from '../tokens'
export { createSemanticTokenStyles } from '../syntax'
export type {
  SemanticTokenDropReason,
  SemanticTokenPayload,
  SemanticTokenPushResult,
  SemanticTokenRangeRequest,
  SemanticTokenSpan,
  SemanticTokenStyleOptions,
  SemanticTokenStyles,
} from '../syntax'
// The trie the capture table and the semantic table both resolve through. Exported so a package
// outside this one can build a scope table of its own against the same resolution rules rather than
// inventing a second, subtly different, longest-prefix match.
export { createEditorScopeStyles } from '../theme'
export type { EditorScopeStyleRule, EditorScopeStyles } from '../theme'
