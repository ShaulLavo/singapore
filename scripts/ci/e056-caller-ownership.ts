export type Ownership =
  | 'document'
  | 'behavior'
  | 'rendering'
  | 'execution'
  | 'application'
  | 'tooling'
  | 'unresolved'

function members(groups: readonly (readonly [Ownership, readonly string[]])[]) {
  return new Map(groups.flatMap(([role, names]) => names.map((name) => [name, role] as const)))
}

const core = members([
  [
    'application',
    [
      'EDITOR_OPTION_DESCRIPTORS',
      'Editor',
      'EditorCapabilityContribution',
      'EditorCapabilityContributionContext',
      'EditorCapabilityContributionProvider',
      'EditorCapabilityToken',
      'EditorChangeHandler',
      'EditorDisposable',
      'EditorOptionDescriptor',
      'EditorOptionSync',
      'EditorOptions',
      'EditorPlugin',
      'EditorPluginContext',
      'EditorState',
      'createEditorCapabilityToken',
      'createEditorLanguageFeatureToken',
      'createEditorOptionSync',
      'createPlugin',
      'registerAmbientEditorPlugin',
    ],
  ],
  [
    'behavior',
    [
      'EDITOR_FIND_FEATURE',
      'EDITOR_FIND_FEATURE_ID',
      'EditorCommandContext',
      'EditorCommandContribution',
      'EditorCommandContributionContext',
      'EditorCommandContributionProvider',
      'EditorCommandId',
      'EditorControlledSelection',
      'EditorEditability',
      'EditorFindFeature',
      'EditorInput',
      'EditorKeymapContext',
      'EditorKeymapOptions',
      'EditorLanguageConfiguration',
      'EditorResolvedSelection',
      'EditorSelectionRange',
      'EditorSetSelectionOptions',
      'EditorTouchSelectionAnchor',
      'EditorTouchSelectionEvent',
      'ParsedSnippet',
      'SnippetRange',
      'collectBracketLevels',
      'createBracketMatchPlugin',
      'createDocumentLinkPlugin',
      'createEditorWidgetKeymap',
      'createMergeConflictDocumentText',
      'createMergeConflictPlugin',
      'createOccurrenceHighlightPlugin',
      'editorCommandMutates',
      'editorLanguageConfiguration',
      'parseMergeConflicts',
      'parseSnippet',
      'reindentEditsForRanges',
      'selectionInput',
      'snippetInitialSelection',
    ],
  ],
  [
    'document',
    [
      'DocumentEditAuthor',
      'DocumentRead',
      'EditorDocumentMode',
      'EditorEditContribution',
      'EditorEditContributionContext',
      'EditorEditContributionProvider',
      'EditorEditInput',
      'EditorEditOptions',
      'EditorOpenDocumentOptions',
      'EditorSetTextOptions',
      'EditorTextAnchor',
      'EditorTrackedPoint',
      'EditorTrackedRanges',
      'TextEdit',
      'createStringTextSnapshot',
    ],
  ],
  [
    'execution',
    [
      'EDITOR_SNIPPET_TOKENS_FEATURE',
      'EditorAnalysisRead',
      'EditorContributionChange',
      'EditorDocumentAnalysis',
      'EditorDocumentContributions',
      'EditorHighlightResult',
      'EditorHighlighterProvider',
      'EditorHighlighterSession',
      'EditorPreparedDocument',
      'EditorPreparedTagValue',
      'EditorSnippetTokenSource',
      'EditorSnippetTokensFeature',
      'EditorStructuralOperationContext',
      'SemanticTokenDropReason',
      'SemanticTokenRangeRequest',
      'createEditorDocumentAnalysis',
      'createEditorPreparedDocument',
      'createEditorStructuralOperation',
      'documentInput',
    ],
  ],
  [
    'rendering',
    [
      'BrowserTextMetrics',
      'EDITOR_MINIMAP_FEATURE',
      'EditorDecorationContribution',
      'EditorDecorationContributionContext',
      'EditorGutterContribution',
      'EditorGutterRowContext',
      'EditorInitialPaintEvent',
      'EditorInjectedTextRow',
      'EditorInlineReplacementContext',
      'EditorMinimapDecoration',
      'EditorMinimapDecorationPosition',
      'EditorMinimapFeature',
      'EditorMinimapSectionHeaderStyle',
      'EditorPointHit',
      'EditorRangeDecoration',
      'EditorRowPresentation',
      'EditorScrollMode',
      'EditorScrollPosition',
      'EditorSuspiciousCharactersOptions',
      'EditorTheme',
      'EditorViewContribution',
      'EditorViewContributionContext',
      'EditorViewContributionInput',
      'EditorViewContributionProvider',
      'EditorViewContributionUpdateKind',
      'EditorViewScope',
      'EditorViewSnapshot',
      'EditorViewportSnapshot',
      'EditorVisiblePaintCapture',
      'EditorVisiblePaintRectangle',
      'EditorVisibleRowSnapshot',
      'SemanticTokenLayer',
      'SemanticTokenLayerController',
      'SemanticTokenLayerOptions',
      'createPaintSnapshotPlugin',
      'createSemanticTokenLayer',
      'projectDecorationRangeThroughEdits',
      'registerWheelScrollTarget',
    ],
  ],
])

const worker = members([
  [
    'document',
    [
      'DocumentRead',
      'DocumentWorkerPoint',
      'createEditorSnapshotBuffer',
      'documentWorkerPointsEqual',
    ],
  ],
  [
    'execution',
    [
      'DocumentContributionSource',
      'DocumentDelivery',
      'DocumentOperationContext',
      'DocumentProjectionConnection',
      'DocumentProjectionReceipt',
      'DocumentProjectionUpdate',
      'DocumentSourceConnection',
      'DocumentSourceEndpoint',
      'DocumentWorkerIdentity',
      'DocumentWorkerRead',
      'DocumentWorkerReadReference',
      'DocumentWorkerReader',
      'DocumentWorkerSourceCommand',
      'DocumentWorkerSourceResult',
      'EditorHighlighterRuntime',
      'HighlighterOperationContext',
      'acquireEditorDocumentAnalysis',
      'decodeDocumentWorkerReply',
      'defineDocumentOperation',
      'defineHighlighterOperation',
      'defineStructuralOperation',
      'waitForDocumentWork',
    ],
  ],
])

const syntax = members([
  ['document', ['createSnippetDocument']],
  [
    'execution',
    [
      'BracketInfo',
      'EditorSyntaxAnalysis',
      'EditorSyntaxCapture',
      'EditorSyntaxDegradedState',
      'EditorSyntaxFoldingSupport',
      'EditorSyntaxLanguageId',
      'EditorSyntaxProvider',
      'EditorSyntaxRange',
      'EditorSyntaxResult',
      'EditorSyntaxRuntime',
      'EditorSyntaxServiceRequest',
      'FoldRange',
      'PackedEditorTokenPatch',
      'PackedEditorTokenWriter',
      'PackedEditorTokens',
      'createEditorRuntimeSessionId',
      'createEmptySyntaxResult',
      'createPackedEditorTokenWriter',
      'createSyntaxLanguageConfiguration',
      'createSyntaxSnapshotTag',
      'finishPackedEditorTokenWriter',
      'packEditorTokens',
      'packedEditorTokenTransfers',
      'treeSitterCapturesToEditorTokens',
      'writePackedEditorToken',
    ],
  ],
  [
    'rendering',
    [
      'EditorToken',
      'EditorTokenInput',
      'EditorTokenStore',
      'EditorTokenStyle',
      'SemanticTokenSpan',
      'toEditorTokenStore',
    ],
  ],
])

const collaboration = members([
  ['application', ['CollaborationPluginOptions', 'createCollaborationPlugin']],
  ['document', ['EditEnvelope']],
  ['execution', ['CollaborationConnection']],
])

const diff = members([
  ['application', ['DiffPlugin', 'createDiffEditorOptions', 'createDiffPlugin']],
  [
    'behavior',
    [
      'DiffFile',
      'DiffHunk',
      'DiffHunkLine',
      'DiffRegionStore',
      'DiffTextFile',
      'createDiffRegionStore',
      'createTextDiff',
      'parseGitPatch',
      'splitTextLines',
    ],
  ],
  [
    'execution',
    [
      'DiffSyntaxBackend',
      'DiffSyntaxSourceReader',
      'PreparedDiffSyntaxInput',
      'PreparedDiffSyntaxSource',
      'prepareDiffSyntax',
    ],
  ],
  [
    'rendering',
    [
      'DiffGutterSide',
      'DiffRenderRow',
      'DiffRowHit',
      'createSplitProjection',
      'createStackedProjection',
      'diffRowAtEvent',
      'joinRenderLines',
    ],
  ],
])

const highlighting = members([
  ['application', ['createHighlightingPlugin']],
  [
    'execution',
    [
      'HIGHLIGHTING_DOCUMENT_LANGUAGES',
      'HighlightResult',
      'HighlightingLanguage',
      'HighlightingService',
      'createHighlightingService',
    ],
  ],
  [
    'rendering',
    ['HighlightTheme', 'HighlightingThemeSelection', 'HighlightingThemeSource', 'highlightLines'],
  ],
])

const lsp = members([
  [
    'document',
    [
      'LspDocument',
      'LspLineStarts',
      'LspPreparedDocumentSource',
      'LspTextDocumentSnapshot',
      'LspTextSnapshot',
      'LspWorkspaceDocumentAttachment',
      'arrayLspLineStarts',
      'lspPositionToOffset',
      'lspPositionToOffsetInSnapshot',
      'offsetToLspPositionInSnapshot',
    ],
  ],
  [
    'execution',
    [
      'LSP_SERVER_EXITED',
      'LspClient',
      'LspManagedTransport',
      'LspNotificationHandler',
      'LspRequestCancelledError',
      'LspRequestOptions',
      'LspServerExitedError',
      'LspServerExitedParams',
      'LspServerRequestHandler',
      'LspTransportClosedError',
      'LspTransportHandler',
      'LspWebSocketLike',
      'LspWebSocketTransportOptions',
      'LspWorkerLike',
      'LspWorkspace',
      'PublishDiagnosticsNotificationParams',
      'SEMANTIC_TOKEN_TYPES',
      'composeWorkspaceEditClientCapabilities',
      'createStdioLspTransport',
      'createWebSocketLspTransport',
      'createWorkerLspTransport',
      'lsp',
      'semanticTokensClientCapability',
    ],
  ],
])

const lspPlugin = members([
  [
    'application',
    [
      'LanguageServerAdapterPluginOptions',
      'LanguageServerPlugin',
      'createLanguageServerAdapterPlugin',
      'createLanguageServerSetPlugin',
      'fileUriToPath',
      'pathToFileUri',
    ],
  ],
  [
    'behavior',
    [
      'LanguageServerDefinitionTarget',
      'LanguageServerDiagnosticActions',
      'LanguageServerFeatureRanks',
      'LanguageServerNavigationKind',
      'LanguageServerNavigationOpenMode',
      'LanguageServerNavigationOptions',
      'LanguageServerReferencesResult',
    ],
  ],
  [
    'document',
    [
      'ApplyWorkspaceEditRequest',
      'ApplyWorkspaceEditResult',
      'LanguageServerDocument',
      'LanguageServerDocumentSyncOptions',
      'LanguageServerSemanticTokensDocument',
      'OnApplyWorkspaceEdit',
      'createLanguageServerDocument',
    ],
  ],
  [
    'execution',
    [
      'AcquiredLanguageServerLane',
      'LanguageServerConnectionContext',
      'LanguageServerDiagnosticCounts',
      'LanguageServerDiagnosticSummary',
      'LanguageServerDiagnosticsFreshness',
      'LanguageServerLaneOptions',
      'LanguageServerSemanticTokensFactory',
      'LanguageServerSemanticTokensOptions',
      'LanguageServerSet',
      'LanguageServerStatus',
      'LspConnectionPool',
      'LspConnectionPoolEvent',
      'LspConnectionProvider',
      'LspConnectionTransportFactory',
      'LspReconnectOptions',
      'LspWebSocketFactoryOptions',
      'acquireLanguageServerLane',
      'createWebSocketLspTransportFactory',
      'createWorkerLspTransportFactory',
      'decodeSemanticTokens',
    ],
  ],
  ['rendering', ['LanguageServerDiagnosticMarkerClaim', 'LanguageServerDiagnosticMarkerEvent']],
])

const markdown = members([
  ['behavior', ['createMarkdownAuthoringPlugin']],
  ['rendering', ['createMarkdownPreviewPlugin']],
])

const paged = members([
  [
    'document',
    [
      'PAGED_POSITION_POLICY',
      'PAGED_PROOF_OPTIONS',
      'PagedCursor',
      'PagedDocument',
      'PagedDocumentView',
      'PagedEndpoint',
      'PagedFragment',
      'PagedIndex',
      'PagedSourceError',
      'PagedSourceInvalidatedError',
      'PagedUnavailable',
      'PagedWindow',
    ],
  ],
  ['execution', ['RangeSource', 'blobRangeSource']],
])

const spellcheck = members([
  ['application', ['createSpellcheckPlugin']],
  ['behavior', ['EDITOR_SPELLCHECK_FEATURE', 'EditorSpellcheckFeature', 'SpellIssue']],
  ['execution', ['SpellcheckService']],
])

const namedRoles: Readonly<Record<string, ReadonlyMap<string, Ownership>>> = {
  core,
  'core/editor': core,
  'core/extensions': core,
  'core/internal/document-worker': worker,
  'core/syntax': syntax,
  collaboration,
  diff,
  highlighting,
  lsp,
  'lsp/types': lsp,
  'lsp-plugin': lspPlugin,
  'lsp-plugin/websocket': lspPlugin,
  markdown,
  paged,
  spellcheck,
}

const dedicatedCallers: Readonly<Record<string, Ownership>> = {
  'core/logging': 'application',
  'core/logging/evlog': 'application',
  find: 'behavior',
  minimap: 'rendering',
  panes: 'rendering',
  'plugin-ui': 'application',
  'plugin-ui/anchored-surface': 'rendering',
  'plugin-ui/hover-participant': 'behavior',
  'plugin-ui/hover-registry': 'rendering',
  'plugin-ui/tooltip': 'rendering',
  'plugin-ui/touch-selection-plugin': 'behavior',
  shiki: 'execution',
  'tree-sitter': 'execution',
}

export function importedApiOwnership(
  entry: string,
  members: readonly string[] | undefined,
  owners: readonly Ownership[],
): readonly Ownership[] {
  const dedicated = dedicatedCallers[entry]
  if (dedicated) return [dedicated]
  const rules = namedRoles[entry]
  if (rules && members?.length)
    return Array.from(new Set(members.map((member) => rules.get(member) ?? 'unresolved'))).sort()
  if (owners.length === 1) return owners
  return ['unresolved']
}
