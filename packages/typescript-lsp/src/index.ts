export {
  TypeScriptVersion,
  defaultTypeScriptVersion,
  TypeScript7Engine,
  defaultTypeScript7Engine,
} from './version'
export { TypeScriptLspWorkspace } from './workspace'
export { type TypeScriptLspResolvedOptions } from './plugin'
export { typescriptLsp, createTypeScriptLspPlugin } from './pluginWithWorker'
export {
  TypeScriptLspWorkerOwner,
  createTypeScriptLspWorkerOwner,
  type TypeScriptLspWorkerLifecycleState,
  type TypeScriptLspWorkerOwnerOptions,
  type TypeScriptLspWorkerOwnerSnapshot,
} from './workerOwner'
export {
  diagnosticHighlightGroups,
  summarizeDiagnostics,
  type LanguageServerDiagnosticHighlightGroups as TypeScriptLspDiagnosticHighlightGroups,
  type LanguageServerDiagnosticSeverity as TypeScriptLspDiagnosticSeverity,
} from '@singapore-editor/lsp'
export type {
  ApplyWorkspaceEditRequest as TypeScriptLspWorkspaceEditRequest,
  ApplyWorkspaceEditResult as TypeScriptLspWorkspaceEditResult,
} from '@singapore-editor/lsp/editor'
export {
  documentUriToFileName,
  fileNameToDocumentUri,
  isTypeScriptFileName,
  isTypeScriptLspSourceFileName,
  pathOrUriToDocumentUri,
  sourcePathToFileName,
} from './paths'
export type {
  TypeScriptLspDiagnosticCounts,
  TypeScriptLspDefinitionTarget,
  TypeScriptLspDiagnosticSummary,
  TypeScriptLspLibraryLoader,
  TypeScriptLspLibrarySource,
  TypeScriptLspNavigationKind,
  TypeScriptLspNavigationOpenMode,
  TypeScriptLspNavigationOptions,
  TypeScriptLspPlugin,
  TypeScriptLspPluginOptions,
  TypeScriptLspReferencesResult,
  TypeScriptLspSourceFile,
  TypeScriptLspStatus,
} from './types'
