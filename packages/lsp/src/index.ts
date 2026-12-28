export {
  clientSupportsDidSave,
  defaultClientCapabilities,
  documentSyncModeFromCapabilities,
  documentSyncOptionsFromCapabilities,
  mergeClientCapabilities,
  composeWorkspaceEditClientCapabilities,
} from './capabilities'
export {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  semanticTokensClientCapability,
  type SemanticTokensClientCapabilityOptions,
  type SemanticTokenFormat,
  type SemanticTokensRequestOptions,
} from './semanticTokens'
export {
  LspClient,
  type LspClientConfig,
  type LspClientState,
  type RequestOptions as LspRequestOptions,
} from './client'
export {
  createLspContentChanges,
  createLspContentChangesInSnapshot,
  lspPositionToOffset,
  lspPositionToOffsetInSnapshot,
  offsetToLspPosition,
  offsetToLspPositionInSnapshot,
  textEditsToLspContentChanges,
  textEditsToLspContentChangesInSnapshot,
  textEditToLspContentChange,
  textEditToLspContentChangeInSnapshot,
  type LspContentChangeOptions,
} from './positions'
export {
  LSP_SERVER_EXITED,
  LspRequestCancelledError,
  LspRequestTimeoutError,
  LspResponseError,
  LspServerExitedError,
  METHOD_NOT_FOUND,
  REQUEST_CANCELLED,
  type LspServerExitedParams,
} from './protocol'
export {
  documentUriToFileName,
  fileNameToDocumentUri,
  fileUriToPath,
  pathOrUriToDocumentUri,
  pathToFileUri,
  sameFileUri,
  sourcePathToFileName,
} from './paths'
export {
  LspTransportClosedError,
  type LspConnectionTransportFactory,
  type LspManagedTransport,
} from './transport'
export type {
  LspLineStarts,
  LspDocument,
  LspPreparedDocumentSource,
  LspDocumentSourcePreparation,
  LspDocumentChange,
  LspDocumentOpenSnapshotOptions,
  LspDocumentOpenSnapshotResult,
  LspDocumentSaveSync,
  LspDocumentSyncMode,
  LspDocumentSyncOptions,
  LspDocumentTransitionOptions,
  LspDocumentTransitionNotification,
  LspDocumentTransitionResult,
  LspClientWorkspace,
  LspNotificationHandler,
  LspRequestHandle,
  LspServerRequestHandler,
  LspServerMessageHandler,
  LspServerMessageNotification,
  PublishDiagnosticsNotificationParams,
  LspTextDocumentSnapshot,
  LspTextEdit,
  LspTextSnapshot,
  LspTransport,
  LspTransportHandler,
  LspUnhandledNotificationHandler,
  LspWorkspaceSyncTarget,
  LspWorkspaceDocumentAttachment,
  LspWorkspaceFactory,
  LspWorkspaceSnapshotEditOptions,
  LspWorkspaceUnchangedSourceOptions,
} from './types'
export { LspWorkspace, arrayLspLineStarts } from './workspace'
export type * as lsp from 'vscode-languageserver-protocol'
export { recordLspPerformanceDiagnostic } from './performanceDiagnostics'
export {
  combineDiagnosticsFreshness,
  diagnosticHighlightGroups,
  summarizeDiagnostics,
  type LanguageServerDiagnosticHighlightGroups,
  type LanguageServerDiagnosticHighlightLayer,
  type LanguageServerDiagnosticCounts,
  type LanguageServerDiagnosticSummary,
  type LanguageServerDiagnosticsFreshness,
  type LanguageServerDiagnosticSeverity,
} from './diagnostics'
export {
  decodeSemanticTokens,
  type SemanticTokenDecodeDocument,
  type SemanticTokenDecodeDrops,
  type SemanticTokenDecodeResult,
} from './semanticTokenDecoder'
export * from './workspaceEdit'
