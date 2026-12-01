export { createTreeSitterInputEdits } from './treeSitter/edits'
export {
  computeCanonicalContentDigest,
  computeVscodeThemeRevision,
} from './treeSitter/themeRevision'
export {
  resolveTreeSitterSourceLanguage,
  resolveTreeSitterSourceLanguage as treeSitterHighlightLanguageForDocument,
  treeSitterLanguageUsesFilename,
  type ResolvedTreeSitterSourceLanguage as ResolvedTreeSitterHighlightLanguage,
  type ResolvedTreeSitterSourceLanguage,
  type TreeSitterHighlightLanguageMap,
  type TreeSitterLanguageSource,
} from './treeSitter/sourceLanguage'
export {
  createTreeSitterSliceHighlighter,
  TreeSitterSliceHighlighter,
  type TreeSitterHighlightedSlice,
  type TreeSitterHighlightSlice,
  type TreeSitterSliceHighlighterOptions,
  type TreeSitterSliceHighlightLimits,
  type TreeSitterSliceHighlightResult,
} from './sliceHighlighting'
export {
  createTreeSitterReviewSyntax,
  type TreeSitterReviewSyntax,
  type TreeSitterReviewRead,
  type TreeSitterReviewUnit,
} from './mergeReview'
export {
  TreeSitterLanguageRegistry,
  createTreeSitterLanguageRegistry,
  isTreeSitterLanguageId,
  resolveTreeSitterLanguageAlias,
  resolveTreeSitterLanguageContribution,
  type TreeSitterLanguageAssets,
  type TreeSitterLanguageContribution,
  type TreeSitterLanguageDescriptor,
  type TreeSitterLanguageDisposable,
  type TreeSitterLanguageId,
  type TreeSitterLanguageRegistrationOptions,
  type TreeSitterLanguageResolver,
} from './treeSitter/registry'
export type {
  BracketInfo,
  FoldRange,
  TreeSitterCapture,
  TreeSitterColorReceipt,
  TreeSitterError,
  TreeSitterInjectionInfo,
  TreeSitterParseResult,
  TreeSitterMergeUnit,
  TreeSitterMergeUnitResult,
  TreeSitterProjectedMergeUnitsResult,
  TreeSitterRequestTheme,
  TreeSitterSyntaxRange,
  TreeSitterPoint,
  TreeSitterWorkerRetentionSnapshot,
} from './treeSitter/types'
export {
  DEFAULT_TREE_SITTER_MAX_TOKENIZATION_LINE_LENGTH,
  canUseTreeSitterWorker,
  createTreeSitterWorkerOwner,
  TreeSitterWorkerOwner,
  type TreeSitterWorkerCacheSnapshot,
  type TreeSitterWorkerLifecycleState,
  type TreeSitterWorkerOwnerOptions,
  type TreeSitterWorkerOwnerSnapshot,
  type TreeSitterMergeUnitPayload,
  type TreeSitterProjectedMergeUnitsPayload,
} from './treeSitter/workerClient'
export {
  expandTreeSitterSelection,
  selectTreeSitterToken,
  shrinkTreeSitterSelection,
  type TreeSitterSelectionCommandOptions,
  type TreeSitterSelectionCommandResult,
  type TreeSitterSelectionExpansionState,
} from './structuralSelection'
export {
  createTreeSitterSyntaxProvider,
  createViewTreeSitterProvider,
  isTreeSitterSyntaxProvider,
  retainTreeSitterFallbackLanguage,
  sharesTreeSitterRegistry,
  type TreeSitterSyntaxProvider,
  type TreeSitterSyntaxProviderOptions,
  type TreeSitterThemeOptions,
  type TreeSitterThemeSelection,
} from './syntaxProvider'
export {
  createTreeSitterLanguagePlugin,
  createTreeSitterSyntaxPlugin,
  type TreeSitterLanguagePluginOptions,
  type TreeSitterSyntaxPluginOptions,
} from './syntaxPlugin'
export type { TreeSitterWorkerLease } from './workerResource'
