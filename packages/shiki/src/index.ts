export { createIncrementalTokenizer } from './tokenizer'
export {
  createShikiHighlighterPlugin,
  createShikiHighlighterProvider,
  shikiLanguageForDocument,
} from './plugin'
export { loadShikiGrammar, SHIKI_DOCUMENT_LANGUAGES, shikiHighlightingGrammar } from './languages'
export { editorThemeToShikiTheme, editorThemeToShikiTokenColors } from './theme'
export { SHIKI_THEMES, type ShikiThemePreset } from './theme-presets'
export {
  canUseShikiWorker,
  createShikiWorkerOwner,
  DEFAULT_SHIKI_MAX_TOKENIZATION_LINE_LENGTH,
  ShikiWorkerOwner,
} from './workerClient'

export { snapshotToEditorTokens, tokenLinesToEditorTokens } from './editor-tokens'

export type {
  CreateIncrementalTokenizerOptions,
  CreateIncrementalTokenizerResult,
  IncrementalTokenizer,
  IncrementalTokenizerSnapshot,
  IncrementalTokenizerRetentionSnapshot,
  LineTokens,
  StatesEqualFn,
  TokenizeLineFn,
  TokenLineSnapshot,
  TokenPatch,
} from './tokenizer'
export type {
  ShikiHighlighterPluginOptions,
  ShikiLanguageMap,
  ShikiLanguageRegistrationResolver,
  ShikiThemeRegistrationResolver,
} from './plugin'
export type { EditorShikiTheme, EditorThemeToShikiThemeOptions } from './theme'
export type {
  ShikiWorkerLanguageRegistration,
  ShikiWorkerThemeRegistration,
  ShikiWorkerTransportResult,
  ShikiWorkerRetentionSnapshot,
} from './workerTypes'
export type {
  ShikiPreloadRegistrations,
  ShikiResolvedRegistrations,
  ShikiThemeOptions,
  ShikiWorkerCacheSnapshot,
  ShikiWorkerLifecycleState,
  ShikiWorkerOwnerOptions,
  ShikiWorkerOwnerSnapshot,
} from './workerClient'
