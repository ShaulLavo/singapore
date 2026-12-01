import type * as ScopeCompatSupportModule from './scopeCompat'
import type { MarkdownDocument } from 'tree-sitter-md'
import {
  type ParsedDocument,
  type ParsedLayer,
  nextSnapshotUse,
  rootLayerForDocument,
  type FlattenedDocument,
  appendItems,
} from './parsedDocument'
import { Parser, type Tree } from 'web-tree-sitter'
import type {
  TreeSitterEditRequest,
  TreeSitterWorkerResult,
  TreeSitterParseRequest,
  TreeSitterProjectedMergeUnitsRequest,
  TreeSitterParseResult,
  TreeSitterParseAckResult,
  TreeSitterMissingThemeResult,
  TreeSitterDegradedState,
  TreeSitterSyntaxRange,
  TreeSitterParseInvalidation,
  TreeSitterRangeRequest,
  TreeSitterRangeResult,
  TreeSitterRequestTheme,
  TreeSitterWorkerRequest,
  TreeSitterWorkerResponse,
} from './types'
import {
  type TreeSitterPieceTableInput,
  createTreeSitterInput,
  readTreeSitterInputRange,
  TREE_SITTER_BOOTSTRAP_UNITS,
  readTreeSitterPieceTableInput,
} from './source'
import { DocumentWorkerReader } from '@singapore-editor/core/internals'
import {
  SyntaxRequestCancelled,
  type CancellationContext,
  assertNotCancelled,
  currentGrammarReplacementVersion,
  nowMs,
  phaseTimings,
  runAsyncWorkerPhase,
  runWorkerPhase,
  measurePhase,
  editStatistics,
  incrementCount,
  createCancellationContext,
  QUERY_BUDGET_MS,
  cancellationAnalysis,
  RangeSnapshotReleased,
  PARSE_BUDGET_MS,
  yieldWorker,
  disposeIdleYieldChannel,
  createErrorMessage,
} from './workerCancellation'
import {
  ensureParserRuntime,
  loadMarkdown,
  loadScopeCompat,
  loadedScopeCompat,
  ensureRuntime,
  retainRuntime,
  resolveRegisteredLanguageAlias,
  isLanguageRegistered,
  type Runtime,
  disposeAllScopeCompat,
  disposeLanguageRuntimes,
  registerLanguages as registerLanguageRuntimes,
  warmLanguages,
} from './workerLanguageRuntime'
import {
  getMarkdownSnapshot,
  setMarkdownSnapshot,
  commitMarkdownSnapshot,
  prepareMdxMarkdown,
  disposeLayer,
  disposeMarkdownDocument,
  disposeAllMarkdownDocuments,
} from './workerMarkdown'
import {
  cachedDocumentForVersion,
  detachCachedSnapshot,
  replaceCachedDocument,
  dropCachedDocument,
  disposeCachedSnapshot,
  isCachedSnapshot,
  detachCachedSnapshots,
  disposeAllCachedSnapshots,
  dropSnapshotProjections,
  disposeCachedSnapshotsForLanguage,
} from './workerSnapshots'
import {
  parseMarkdownFences,
  parseParsedDocument,
  runtimeInjectionsStayInRootChildren,
  runtimeQueriesStayInRootChildren,
} from './workerLayerParsing'
import {
  flattenDocument,
  flattenDocumentRange,
  flattenLayerSlices,
  rangeSlices,
  sortFolds,
  type ThemeFlattenContext,
} from './workerDocumentAnalysis'
import {
  parseCompleteRoot,
  parseRootLayer,
  parseSource,
  rootLayerForTree,
  parseTreeSlice,
  resumeTreeSlices,
} from './workerTreeParsing'
import { editReusableTree } from './reuse'
import {
  treeChangedRanges,
  enclosingRootChildren,
  editedRanges,
  sameDegradedStates,
  mergeWorkerSyntaxRanges,
  normalizedSyntaxRange,
  rangeSpan,
} from './workerSyntaxRanges'
import {
  disposeAllSliceLanguages,
  disposeSliceLanguage,
  prepareSliceLanguage,
  highlightSlice,
} from './workerSliceLanguages'
import { selectDocument } from './workerSelection'
import { queryReviewBatch, queryMergeUnit, queryProjectedMergeUnits } from './workerMergeReview'
import { inspectRetention } from './workerRetention'
import type { TreeSitterLanguageDescriptor } from './registry'
import { collectBracket, collectError, collectTreeData } from './workerTreeDiagnostics'
import { collectCaptures, collectFolds } from './workerQueries'
import { packEditorTokens } from '@singapore-editor/core'

import {
  applyTextEdit,
  applyTextEdits,
  bootstrapDocuments,
  disposeBootstrap,
  disposeBootstrapForLanguage,
  disposeStagedEdit,
  parseAckResult,
  queryBootstrapRange,
  responseTransfers,
  resultStatistics,
  sourceTag,
  type StagedEdit,
} from './workerBootstrap'
type ResolvedRequestTheme =
  | { readonly kind: 'none'; readonly release: () => void }
  | { readonly kind: 'missing'; readonly missingTheme: string; readonly release: () => void }
  | {
      readonly kind: 'ready'
      readonly flatten: ThemeFlattenContext
      readonly release: () => void
    }
  | {
      readonly kind: 'failed'
      readonly themeRevision: string
      readonly error: string
      readonly release: () => void
    }

const NOOP_RELEASE = () => undefined

const prepareRequestTheme = async (
  themeRequest: TreeSitterRequestTheme | undefined,
  includeHighlights: boolean,
  resultMode: 'full' | 'parseOnly' | 'bootstrap' | undefined,
  allowFailureFallback: boolean,
  context: CancellationContext,
): Promise<ResolvedRequestTheme> => {
  if (
    !themeRequest ||
    !includeHighlights ||
    resultMode === 'parseOnly' ||
    resultMode === 'bootstrap'
  ) {
    return { kind: 'none', release: NOOP_RELEASE }
  }
  if (!themeRequest.themeRegistration) {
    const support = loadedScopeCompat()
    const pinned = support?.pinCompiledThemeIfPresent(themeRequest.themeRevision) ?? null
    if (!pinned || !support) {
      return { kind: 'missing', missingTheme: themeRequest.themeRevision, release: NOOP_RELEASE }
    }
    try {
      const compat = await support.ensureScopeCompat()
      assertNotCancelled(context)
      return {
        kind: 'ready',
        flatten: { support, themeRequest, pinnedTheme: pinned, compat },
        release: () => support.releaseCompiledTheme(pinned),
      }
    } catch (error) {
      support.releaseCompiledTheme(pinned)
      throw error
    }
  }

  let pinnedTheme: ScopeCompatSupportModule.CompiledThemeEntry | null = null
  let loadedSupport: typeof ScopeCompatSupportModule | null = null
  try {
    const support = await loadScopeCompat()
    loadedSupport = support
    assertNotCancelled(context)
    const compat = await support.ensureScopeCompat()
    assertNotCancelled(context)
    pinnedTheme = support.acquireCompiledTheme(
      compat,
      themeRequest.themeRevision,
      themeRequest.themeRegistration,
    )
    const entry = pinnedTheme
    return {
      kind: 'ready',
      flatten: { support, themeRequest, pinnedTheme: entry, compat },
      release: () => support.releaseCompiledTheme(entry),
    }
  } catch (error) {
    if (pinnedTheme && loadedSupport) loadedSupport.releaseCompiledTheme(pinnedTheme)
    if (error instanceof SyntaxRequestCancelled || !allowFailureFallback) throw error
    return {
      kind: 'failed',
      themeRevision: themeRequest.themeRevision,
      error: createErrorMessage(error),
      release: NOOP_RELEASE,
    }
  }
}

const applyFailedThemeToResult = (
  result: FlattenedDocument,
  resolvedTheme: Extract<ResolvedRequestTheme, { kind: 'failed' }>,
): FlattenedDocument => ({
  ...result,
  tokensPacked: packEditorTokens([]),
  theme: null,
  colorReceipt: {
    themeRevision: resolvedTheme.themeRevision,
    status: 'failed',
    error: resolvedTheme.error,
  },
})

const latestSnapshotVersions = new Map<string, number>()

const activeDocumentRequestIds = new Set<number>()

const supersededRequestIds = new Set<number>()

const viewportFirstSessions = new Set<string>()

const sourceReader = new DocumentWorkerReader()

const activeRuntimeTasks = new Map<string, Set<Promise<TreeSitterWorkerResult>>>()

const activeWorkerTasks = new Set<Promise<TreeSitterWorkerResult>>()

const disposedRuntimeSessions = new Set<string>()

const MAX_DISPOSED_RUNTIME_SESSIONS = 1_024

const assertRuntimeSessionActive = (runtimeSessionId: string): void => {
  if (!disposedRuntimeSessions.has(runtimeSessionId)) return
  throw new SyntaxRequestCancelled()
}

// Capture before any parser await; later source deliveries may advance the same document.
const resolveRequestSource = (
  request: TreeSitterParseRequest | TreeSitterEditRequest | TreeSitterProjectedMergeUnitsRequest,
): TreeSitterPieceTableInput => {
  const read = sourceReader.acquire(request.source)
  if (!read) throw new DOMException('Document source read is unavailable', 'AbortError')
  return createTreeSitterInput(read)
}

const parseMarkdownDocument = async (
  request: TreeSitterParseRequest | TreeSitterEditRequest,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
  resolvedTheme: Exclude<ResolvedRequestTheme, { kind: 'missing' }>,
): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> => {
  assertNotCancelled(context)
  await ensureParserRuntime()
  const support = await loadMarkdown()
  assertRuntimeSessionActive(request.runtimeSessionId)
  assertNotCancelled(context)
  const prior = getMarkdownSnapshot(request.runtimeSessionId)
  const languageScope = request.type === 'parse' ? request.languageScope : prior?.languageScope
  if (prior && prior.snapshotVersion > request.snapshotVersion) return undefined

  const isIncrementalEdit =
    request.type === 'edit' && prior?.snapshotVersion === request.previousSnapshotVersion
  const isSameVersionRetry = prior?.snapshotVersion === request.snapshotVersion
  const start = nowMs()

  let oldDocument: ParsedDocument | null = null
  let detachedOldDocument = false
  if (request.type === 'edit') {
    oldDocument = cachedDocumentForVersion(
      request.runtimeSessionId,
      request.languageId,
      request.previousSnapshotVersion,
    )
  }

  let ownedNewMarkdown: MarkdownDocument | null = null
  let document: MarkdownDocument
  if (isIncrementalEdit && prior) {
    // Detach the old cached snapshot before mutating `prior.document` in place so no concurrent
    // reader observes the newer text through the stale snapshot version.
    if (oldDocument) {
      detachedOldDocument = detachCachedSnapshot(request.runtimeSessionId, oldDocument)
    }
    support.editMarkdown(prior.document, request.edits)
    setMarkdownSnapshot(request.runtimeSessionId, {
      document: prior.document,
      snapshotVersion: request.snapshotVersion,
      languageScope,
    })
    document = prior.document
  } else if (isSameVersionRetry && prior) {
    document = prior.document
  } else {
    ownedNewMarkdown = new support.MarkdownDocument({ frontmatter: true })
    ownedNewMarkdown.setText(readTreeSitterInputRange(source, 0, source.length))
    document = ownedNewMarkdown
  }

  const retainedSource = source.retain()
  let committed = false
  let prepared: ParsedDocument | null = null
  try {
    const parsed: ParsedDocument = {
      readOnly: request.type === 'parse' && request.readOnly === true,
      markdown: document,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      languageScope,
      source: retainedSource,
      layers: [],
      degraded: [],
      missingLanguages: [],
      size: source.length,
      lastUsed: nextSnapshotUse(),
    }
    prepared = await parseMarkdownFences(
      parsed,
      context,
      oldDocument,
      request.type === 'edit' ? request.inputEdits : [],
    )
    assertRuntimeSessionActive(request.runtimeSessionId)
    assertNotCancelled(context)
    if (ownedNewMarkdown) {
      commitMarkdownSnapshot(request.runtimeSessionId, {
        document: ownedNewMarkdown,
        snapshotVersion: request.snapshotVersion,
        languageScope,
      })
      ownedNewMarkdown = null
    }
    replaceCachedDocument(request.runtimeSessionId, prepared)
    committed = true
  } catch (error) {
    if (!committed) {
      if (prepared) disposeCachedSnapshot(prepared)
      else retainedSource.dispose()
      ownedNewMarkdown?.dispose()
    }
    throw error
  } finally {
    if (detachedOldDocument && oldDocument) disposeCachedSnapshot(oldDocument)
  }

  const timings = [{ name: 'treeSitter.parse', durationMs: nowMs() - start }].concat(
    phaseTimings(context),
  )
  if (request.resultMode === 'parseOnly') {
    return parseAckResult(
      request,
      [{ startIndex: 0, endIndex: source.length }],
      timings,
      prepared.degraded,
      prepared.missingLanguages,
    )
  }
  const assertLive = () => {
    assertNotCancelled(context)
    if (!isCachedSnapshot(request.runtimeSessionId, prepared) || !prepared.source.read.isValid()) {
      throw new RangeSnapshotReleased()
    }
  }
  const flattened = await flattenDocument(
    prepared,
    context,
    resolvedTheme.kind === 'failed' ? false : request.includeHighlights,
    request.includeCaptures ?? true,
    {
      theme: resolvedTheme.kind === 'ready' ? resolvedTheme.flatten : undefined,
      allowColorFailureFallback: true,
      assertSnapshotLive: assertLive,
      pacing: {
        isCurrent: () => isCachedSnapshot(request.runtimeSessionId, prepared),
        resumedAt: nowMs(),
      },
    },
  )
  const result =
    resolvedTheme.kind === 'failed' ? applyFailedThemeToResult(flattened, resolvedTheme) : flattened
  return {
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    ...result,
    statistics: resultStatistics(prepared, result, context),
    missingLanguages: prepared.missingLanguages,
    timings,
  }
}

const parseDocument = async (
  request: TreeSitterParseRequest,
  source: TreeSitterPieceTableInput,
  requestId: number,
): Promise<
  TreeSitterParseResult | TreeSitterParseAckResult | TreeSitterMissingThemeResult | undefined
> =>
  runCancellableRequest(
    request,
    (context) => parseRequestedDocument(request, source, context),
    requestId,
  )

const parseRequestedDocument = async (
  request: TreeSitterParseRequest,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
): Promise<
  TreeSitterParseResult | TreeSitterParseAckResult | TreeSitterMissingThemeResult | undefined
> => {
  if (request.resultMode === 'bootstrap') {
    viewportFirstSessions.add(request.runtimeSessionId)
    disposeBootstrap(request.runtimeSessionId)
    bootstrapDocuments.set(request.runtimeSessionId, {
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      grammarVersion: currentGrammarReplacementVersion(),
      source: source.retain(),
      preview: null,
      edit: null,
    })
    return {
      ...parseAckResult(request, [], phaseTimings(context)),
      analysis: { kind: 'partial', coveredRange: { startIndex: 0, endIndex: 0 } },
    }
  }
  const resolvedTheme = await prepareRequestTheme(
    request.theme,
    request.includeHighlights,
    request.resultMode,
    true,
    context,
  )
  if (resolvedTheme.kind === 'missing') {
    return { status: 'missing-theme', missingTheme: resolvedTheme.missingTheme }
  }
  try {
    if (request.languageId === 'markdown') {
      return await parseMarkdownDocument(request, source, context, resolvedTheme)
    }
    if (
      request.languageId === 'mdx' &&
      (getMarkdownSnapshot(request.runtimeSessionId)?.snapshotVersion ?? 0) >
        request.snapshotVersion
    )
      return undefined
    const runtime = await runAsyncWorkerPhase('load runtime', () =>
      ensureRuntime(request.languageId),
    )
    assertNotCancelled(context)
    const releaseRuntime = retainRuntime(runtime)
    let parsedDocument: ParsedDocument
    const parseStart = nowMs()
    try {
      parsedDocument =
        (await reusableParsedDocument(request, source, context)) ??
        (await parseFullDocument(request, runtime, source, context))
    } finally {
      releaseRuntime()
    }
    const parseMs = nowMs() - parseStart
    if (request.resultMode === 'parseOnly') {
      assertNotCancelled(context)
      return {
        ...parseAckResult(
          request,
          [],
          [{ name: 'treeSitter.parse', durationMs: parseMs }].concat(phaseTimings(context)),
          parsedDocument.degraded,
          parsedDocument.missingLanguages,
        ),
        analysis: { kind: 'full', coveredRange: { startIndex: 0, endIndex: source.length } },
        statistics: { parseSlices: context.counts?.get('parseSlices') ?? 1 },
      }
    }

    const queryStart = nowMs()
    const assertLive = () => {
      assertNotCancelled(context)
      if (
        !isCachedSnapshot(request.runtimeSessionId, parsedDocument) ||
        !parsedDocument.source.read.isValid()
      ) {
        throw new RangeSnapshotReleased()
      }
    }
    const flattened = await runAsyncWorkerPhase('flatten', () =>
      flattenDocument(
        parsedDocument,
        context,
        resolvedTheme.kind === 'failed' ? false : request.includeHighlights,
        request.includeCaptures ?? true,
        {
          theme: resolvedTheme.kind === 'ready' ? resolvedTheme.flatten : undefined,
          allowColorFailureFallback: true,
          assertSnapshotLive: assertLive,
          pacing: {
            isCurrent: () => isCachedSnapshot(request.runtimeSessionId, parsedDocument),
            resumedAt: queryStart,
          },
        },
      ),
    )
    assertNotCancelled(context)
    const result =
      resolvedTheme.kind === 'failed'
        ? applyFailedThemeToResult(flattened, resolvedTheme)
        : flattened
    const queryMs = nowMs() - queryStart

    return {
      documentId: request.documentId,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      grammarId: result.grammarId,
      source: sourceTag(source),
      analysis: { kind: 'full', coveredRange: { startIndex: 0, endIndex: source.length } },
      statistics: resultStatistics(parsedDocument, result, context),
      missingLanguages: parsedDocument.missingLanguages,
      captures: result.captures,
      folds: result.folds,
      brackets: result.brackets,
      errors: result.errors,
      injections: result.injections,
      degraded: result.degraded,
      tokens: result.tokens,
      tokensPacked: result.tokensPacked,
      theme: result.theme,
      untokenizedLines: result.untokenizedLines,
      colorReceipt: result.colorReceipt,
      records: result.records,
      timings: phaseTimings(context).concat([
        { name: 'treeSitter.parse', durationMs: parseMs },
        { name: 'treeSitter.query', durationMs: queryMs },
      ]),
    }
  } finally {
    resolvedTheme.release()
  }
}

// One document state exists per runtime session, so a cached snapshot with the
// same language and snapshotVersion is the same content (the source length
// check guards against upstream bugs). Reparsing it would briefly hold two
// full trees for one document — the dev StrictMode double-mount OOM'd the
// worker WASM on a 48MB file exactly that way.
const reusableParsedDocument = async (
  request: TreeSitterParseRequest,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
): Promise<ParsedDocument | null> => {
  const cached = cachedDocumentForVersion(
    request.runtimeSessionId,
    request.languageId,
    request.snapshotVersion,
  )
  if (!cached) return null
  if (cached.readOnly && request.readOnly !== true) {
    dropCachedDocument(request.runtimeSessionId, cached)
    return null
  }
  if (cached.size === source.length) {
    if (
      !cached.missingLanguages.some((id) =>
        request.languageScope
          ? isLanguageRegistered(id, request.languageScope)
          : resolveRegisteredLanguageAlias(id) !== null,
      )
    )
      return cached
    return reloadInjections(request, cached, context)
  }

  // Same version with different content is stale state; free the old tree
  // before reparsing so peak memory stays at one tree per document.
  dropCachedDocument(request.runtimeSessionId, cached)
  return null
}

const reloadInjections = async (
  request: TreeSitterParseRequest,
  cached: ParsedDocument,
  context: CancellationContext,
): Promise<ParsedDocument> => {
  assertNotCancelled(context)
  if (!isCachedSnapshot(request.runtimeSessionId, cached) || !cached.source.read.isValid()) {
    throw new SyntaxRequestCancelled()
  }
  const root = cached.layers[0]!
  const copiedRoot = { ...root, tree: root.tree.copy() }
  let document: ParsedDocument | null = null
  try {
    document = await parseParsedDocument({
      readOnly: cached.readOnly,
      documentId: request.documentId,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      languageScope: request.languageScope,
      source: cached.source,
      rootLayer: copiedRoot,
      markdown: cached.markdown,
      context,
      oldDocument: cached,
      inputEdits: [],
      injectionRanges: null,
      degraded: [],
    })
    assertNotCancelled(context)
    assertRuntimeSessionActive(request.runtimeSessionId)
    replaceCachedDocument(request.runtimeSessionId, document)
    return document
  } catch (error) {
    if (document) disposeCachedSnapshot(document)
    else copiedRoot.tree.delete()
    throw error
  }
}

const parseFullDocument = async (
  request: TreeSitterParseRequest,
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
): Promise<ParsedDocument> => {
  const edit = takeStagedEdit(request, source)
  if (edit) return completeStagedEdit(request, runtime, source, edit, context)
  const viewportFirst = bootstrapDocuments.has(request.runtimeSessionId)
  const rootLayer = viewportFirst
    ? await parseCompleteRoot(runtime, source, context)
    : runWorkerPhase('parse root', () =>
        measurePhase(context, 'parseRoot', () => parseRootLayer(runtime, source, null, context)),
      )
  let parsedDocument: ParsedDocument | null = null
  let mdxMarkdown: MarkdownDocument | undefined
  let committed = false
  try {
    const degraded: TreeSitterDegradedState[] = []
    mdxMarkdown = await prepareMdxMarkdown(request, source, rootLayer, context)
    parsedDocument = await parseParsedDocument({
      readOnly: request.readOnly === true,
      documentId: request.documentId,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      languageScope: request.languageScope,
      source,
      rootLayer,
      markdown: mdxMarkdown,
      context,
      oldDocument: null,
      inputEdits: [],
      injectionRanges: null,
      degraded,
    })
    assertNotCancelled(context)
    assertRuntimeSessionActive(request.runtimeSessionId)
    if (mdxMarkdown) {
      commitMarkdownSnapshot(request.runtimeSessionId, {
        document: mdxMarkdown,
        snapshotVersion: request.snapshotVersion,
      })
    }
    replaceCachedDocument(request.runtimeSessionId, parsedDocument)
    disposeBootstrap(request.runtimeSessionId)
    committed = true
    return parsedDocument
  } catch (error) {
    if (!committed) {
      mdxMarkdown?.dispose()
      if (parsedDocument) disposeCachedSnapshot(parsedDocument)
      else rootLayer.tree.delete()
    }
    throw error
  }
}

const editDocument = async (
  request: TreeSitterEditRequest,
  source: TreeSitterPieceTableInput,
  requestId: number,
): Promise<
  TreeSitterParseResult | TreeSitterParseAckResult | TreeSitterMissingThemeResult | undefined
> =>
  runCancellableRequest(
    request,
    async (context) => {
      const resolvedTheme = await prepareRequestTheme(
        request.theme,
        request.includeHighlights,
        request.resultMode,
        true,
        context,
      )
      if (resolvedTheme.kind === 'missing') {
        return { status: 'missing-theme', missingTheme: resolvedTheme.missingTheme }
      }
      try {
        if (request.languageId === 'markdown') {
          return await parseMarkdownDocument(request, source, context, resolvedTheme)
        }
        if (
          request.languageId === 'mdx' &&
          (getMarkdownSnapshot(request.runtimeSessionId)?.snapshotVersion ?? 0) >
            request.snapshotVersion
        )
          return undefined
        const runtime = await runAsyncWorkerPhase('load runtime', () =>
          ensureRuntime(request.languageId),
        )
        assertNotCancelled(context)
        assertRuntimeSessionActive(request.runtimeSessionId)
        const cached = cachedDocumentForVersion(
          request.runtimeSessionId,
          request.languageId,
          request.previousSnapshotVersion,
        )
        if (!cached) return undefined
        if (cached.readOnly) {
          assertNotCancelled(context)
          dropCachedDocument(request.runtimeSessionId, cached)
          return await parseRequestedDocument(
            { ...request, type: 'parse', readOnly: false, languageScope: cached.languageScope },
            source,
            context,
          )
        }

        const releaseRuntime = retainRuntime(runtime)
        const editStart = nowMs()
        const oldRootLayer = rootLayerForDocument(cached)
        const reusableTree = runWorkerPhase('prepare reusable tree', () =>
          editReusableTree(oldRootLayer.tree, request.inputEdits),
        )
        const editMs = nowMs() - editStart
        const parseStart = nowMs()
        let ownsReusableTree = true
        let rootTree: Tree | null = null
        let builtDocument: ParsedDocument | null = null
        let mdxMarkdown: MarkdownDocument | undefined
        let cachedNewDocument = false
        let parsedDocument: ParsedDocument
        let changedRanges: readonly TreeSitterSyntaxRange[]
        let invalidation: TreeSitterParseInvalidation
        let parseMs: number
        try {
          rootTree = stagesSlowEdit(request)
            ? parseEditOrStage(
                request,
                runtime,
                source,
                { reusableTree, oldDocument: cached },
                context,
              )
            : runWorkerPhase('parse root', () =>
                measurePhase(context, 'parseRoot', () =>
                  parseSource(runtime.parser, source, reusableTree, context),
                ),
              )
          if (!rootTree) {
            ownsReusableTree = false
            return {
              ...parseAckResult(request, [], phaseTimings(context)),
              analysis: { kind: 'partial', coveredRange: { startIndex: 0, endIndex: 0 } },
              statistics: editStatistics(context),
            }
          }
          const edited = await parseEditedDocument(
            request,
            runtime,
            source,
            {
              rootLayer: rootLayerForTree(runtime, rootTree),
              reusableTree,
              oldDocument: cached,
              inputEdits: request.inputEdits,
            },
            context,
          )
          builtDocument = edited.parsedDocument
          mdxMarkdown = edited.mdxMarkdown
          changedRanges = edited.changedRanges
          invalidation = edited.invalidation
          parseMs = nowMs() - parseStart
          assertNotCancelled(context)
          assertRuntimeSessionActive(request.runtimeSessionId)
          if (mdxMarkdown) {
            commitMarkdownSnapshot(request.runtimeSessionId, {
              document: mdxMarkdown,
              snapshotVersion: request.snapshotVersion,
            })
          }
          replaceCachedDocument(request.runtimeSessionId, builtDocument)
          cachedNewDocument = true
          parsedDocument = builtDocument
        } catch (error) {
          if (!cachedNewDocument) disposeUncommittedEdit(mdxMarkdown, builtDocument, rootTree)
          throw error
        } finally {
          releaseRuntime()
          if (ownsReusableTree) reusableTree.delete()
        }
        if (request.resultMode === 'parseOnly') {
          return {
            ...parseAckResult(
              request,
              changedRanges,
              phaseTimings(context).concat([
                { name: 'treeSitter.edit', durationMs: editMs },
                { name: 'treeSitter.parse', durationMs: parseMs },
              ]),
              parsedDocument.degraded,
              parsedDocument.missingLanguages,
              invalidation,
            ),
            statistics: editStatistics(context),
          }
        }

        const queryStart = nowMs()
        const assertLive = () => {
          assertNotCancelled(context)
          if (
            !isCachedSnapshot(request.runtimeSessionId, parsedDocument) ||
            !parsedDocument.source.read.isValid()
          ) {
            throw new RangeSnapshotReleased()
          }
        }
        const flattened = await runAsyncWorkerPhase('flatten', () =>
          flattenDocument(
            parsedDocument,
            context,
            resolvedTheme.kind === 'failed' ? false : request.includeHighlights,
            request.includeCaptures ?? true,
            {
              theme: resolvedTheme.kind === 'ready' ? resolvedTheme.flatten : undefined,
              allowColorFailureFallback: true,
              assertSnapshotLive: assertLive,
              pacing: {
                isCurrent: () => isCachedSnapshot(request.runtimeSessionId, parsedDocument),
                resumedAt: queryStart,
              },
            },
          ),
        )
        assertNotCancelled(context)
        const result =
          resolvedTheme.kind === 'failed'
            ? applyFailedThemeToResult(flattened, resolvedTheme)
            : flattened
        const queryMs = nowMs() - queryStart

        return {
          documentId: request.documentId,
          snapshotVersion: request.snapshotVersion,
          languageId: request.languageId,
          grammarId: result.grammarId,
          statistics: {
            ...resultStatistics(parsedDocument, result, context),
            ...editStatistics(context),
          },
          missingLanguages: parsedDocument.missingLanguages,
          captures: result.captures,
          folds: result.folds,
          brackets: result.brackets,
          errors: result.errors,
          injections: result.injections,
          degraded: result.degraded,
          tokens: result.tokens,
          tokensPacked: result.tokensPacked,
          theme: result.theme,
          untokenizedLines: result.untokenizedLines,
          colorReceipt: result.colorReceipt,
          records: result.records,
          timings: phaseTimings(context).concat([
            { name: 'treeSitter.edit', durationMs: editMs },
            { name: 'treeSitter.parse', durationMs: parseMs },
            { name: 'treeSitter.query', durationMs: queryMs },
          ]),
        }
      } finally {
        resolvedTheme.release()
      }
    },
    requestId,
  )

type EditedRoot = {
  readonly rootLayer: ParsedLayer
  readonly reusableTree: Tree
  /** The snapshot the edit applies to, or null when it is gone and every layer is parsed anew. */
  readonly oldDocument: ParsedDocument | null
  readonly inputEdits: TreeSitterEditRequest['inputEdits']
}

/** The injection layers of an edited root, carried over from the old snapshot where they can be. */
const parseEditedDocument = async (
  request: TreeSitterParseRequest | TreeSitterEditRequest,
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  edited: EditedRoot,
  context: CancellationContext,
): Promise<{
  parsedDocument: ParsedDocument
  mdxMarkdown: MarkdownDocument | undefined
  changedRanges: TreeSitterSyntaxRange[]
  invalidation: TreeSitterParseInvalidation
}> => {
  const { rootLayer, reusableTree, oldDocument } = edited
  const changedRanges = runWorkerPhase('changed ranges', () =>
    treeChangedRanges(reusableTree, rootLayer.tree),
  )
  // A delimiter edit that moves structure outside the edited range shows up in the root's
  // changed ranges; an edit inside an injection's text may change no root structure at all.
  // When injection queries stay inside one root child, closing over the enclosing root children
  // drives both injection discovery/carry and cache invalidation.
  const injectionsLocal = runtimeInjectionsStayInRootChildren(runtime, rootLayer.tree.rootNode)
  const injectionRanges =
    oldDocument && injectionsLocal
      ? enclosingRootChildren(
          changedRanges.concat(editedRanges(edited.inputEdits, source.length)),
          [reusableTree, rootLayer.tree],
        )
      : null
  const layerInvalidationRanges: TreeSitterSyntaxRange[] = []
  const mdxMarkdown = await prepareMdxMarkdown(request, source, rootLayer, context)
  let parsedDocument: ParsedDocument
  try {
    parsedDocument = await runAsyncWorkerPhase('parse injections', () =>
      parseParsedDocument({
        readOnly: false,
        documentId: request.documentId,
        snapshotVersion: request.snapshotVersion,
        languageId: request.languageId,
        languageScope:
          request.type === 'parse' ? request.languageScope : oldDocument?.languageScope,
        source,
        rootLayer,
        markdown: mdxMarkdown,
        context,
        oldDocument,
        inputEdits: oldDocument ? edited.inputEdits : [],
        injectionRanges,
        layerInvalidationRanges,
        degraded: [],
      }),
    )
  } catch (error) {
    mdxMarkdown?.dispose()
    throw error
  }
  const canEmitNarrowInvalidation =
    request.type === 'edit' &&
    request.resultMode === 'parseOnly' &&
    request.invalidationPolicy !== 'all' &&
    oldDocument !== null &&
    request.languageId !== 'markdown' &&
    request.languageId !== 'mdx' &&
    parsedDocument.missingLanguages.length === 0 &&
    sameDegradedStates(oldDocument.degraded, parsedDocument.degraded) &&
    runtimeQueriesStayInRootChildren(runtime, rootLayer.tree.rootNode) &&
    injectionRanges !== null
  const invalidation: TreeSitterParseInvalidation = canEmitNarrowInvalidation
    ? {
        kind: 'ranges',
        baseSnapshotVersion: request.previousSnapshotVersion,
        ranges: mergeWorkerSyntaxRanges(
          enclosingRootChildren(injectionRanges.concat(layerInvalidationRanges), [
            reusableTree,
            rootLayer.tree,
          ]),
          source.length,
        ),
      }
    : { kind: 'all' }
  return { parsedDocument, mdxMarkdown, changedRanges, invalidation }
}

/**
 * Whether an edit whose reparse outlasts one parse slice is answered the way an open is. Only a
 * document that opened viewport first has that answer, a prefix parse, and a prefix parse colors
 * nothing past its end: an edit below it is most likely looked at there, and staging it would
 * only add a round trip before the complete analysis.
 */
const stagesSlowEdit = (request: TreeSitterEditRequest): boolean =>
  request.resultMode === 'parseOnly' &&
  viewportFirstSessions.has(request.runtimeSessionId) &&
  request.inputEdits.some((edit) => edit.startIndex < TREE_SITTER_BOOTSTRAP_UNITS)

/**
 * The edited root tree when its reparse fits in one parse slice. Otherwise the paused reparse is
 * staged as the session's bootstrap and null is returned: visible ranges are then colored from a
 * prefix parse, as when the document opened, and the complete analysis resumes the reparse.
 */
const parseEditOrStage = (
  request: TreeSitterEditRequest,
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  base: Pick<StagedEdit, 'reusableTree' | 'oldDocument'>,
  context: CancellationContext,
): Tree | null => {
  const parser = new Parser()
  try {
    parser.setLanguage(runtime.language)
    const options = { phase: 'parseRoot', oldTree: base.reusableTree } as const
    const tree = parseTreeSlice(parser, rootInput(source), context, options)
    incrementCount(context, 'parseSlices', 1)
    if (tree) {
      parser.delete()
      return tree
    }
    assertNotCancelled(context)
  } catch (error) {
    parser.delete()
    throw error
  }
  const grammarVersion = currentGrammarReplacementVersion()
  disposeBootstrap(request.runtimeSessionId)
  bootstrapDocuments.set(request.runtimeSessionId, {
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    grammarVersion,
    source: source.retain(),
    preview: null,
    edit: {
      languageId: request.languageId,
      grammarVersion,
      parser,
      ...base,
      inputEdits: request.inputEdits,
    },
  })
  return null
}

/** The staged edit this parse completes, handed over to it, or null. */
const takeStagedEdit = (
  request: TreeSitterParseRequest,
  source: TreeSitterPieceTableInput,
): StagedEdit | null => {
  const staged = bootstrapDocuments.get(request.runtimeSessionId)
  const edit = staged?.edit
  if (!staged || !edit) return null
  const currentGrammar = currentGrammarReplacementVersion()
  if (
    staged.snapshotVersion !== request.snapshotVersion ||
    staged.languageId !== request.languageId ||
    staged.grammarVersion !== currentGrammar ||
    edit.languageId !== request.languageId ||
    edit.grammarVersion !== currentGrammar
  ) {
    return null
  }
  if (staged.source.length !== source.length) return null
  staged.edit = null
  return edit
}

const completeStagedEdit = async (
  request: TreeSitterParseRequest,
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  edit: StagedEdit,
  context: CancellationContext,
): Promise<ParsedDocument> => {
  let tree: Tree
  try {
    const options = { phase: 'parseRoot', oldTree: edit.reusableTree } as const
    tree = await resumeTreeSlices(edit.parser, rootInput(source), context, options)
  } catch (error) {
    disposeStagedEdit(edit)
    throw error
  }
  edit.parser.delete()
  let parsedDocument: ParsedDocument | null = null
  let mdxMarkdown: MarkdownDocument | undefined
  let committed = false
  try {
    const { reusableTree, inputEdits } = edit
    // Evicted while the edit waited: its layers are then parsed anew rather than carried.
    const oldDocument = isCachedSnapshot(request.runtimeSessionId, edit.oldDocument)
      ? edit.oldDocument
      : null
    const rootLayer = rootLayerForTree(runtime, tree)
    const edited = { rootLayer, reusableTree, oldDocument, inputEdits }
    ;({ parsedDocument, mdxMarkdown } = await parseEditedDocument(
      request,
      runtime,
      source,
      edited,
      context,
    ))
    assertNotCancelled(context)
    assertRuntimeSessionActive(request.runtimeSessionId)
    if (mdxMarkdown) {
      commitMarkdownSnapshot(request.runtimeSessionId, {
        document: mdxMarkdown,
        snapshotVersion: request.snapshotVersion,
      })
    }
    replaceCachedDocument(request.runtimeSessionId, parsedDocument)
    disposeBootstrap(request.runtimeSessionId)
    committed = true
    return parsedDocument
  } catch (error) {
    if (!committed) {
      mdxMarkdown?.dispose()
      if (parsedDocument) disposeCachedSnapshot(parsedDocument)
      else tree.delete()
    }
    throw error
  } finally {
    edit.reusableTree.delete()
  }
}

const rootInput =
  (source: TreeSitterPieceTableInput) =>
  (index: number, _position?: unknown, endIndex?: number): string | undefined =>
    readTreeSitterPieceTableInput(source, index, endIndex)

const queryDocumentRange = async (
  request: TreeSitterRangeRequest,
): Promise<TreeSitterRangeResult | TreeSitterMissingThemeResult | undefined> => {
  const context: CancellationContext = {
    ...createCancellationContext(request.cancellationBuffer, QUERY_BUDGET_MS),
    isStale: () =>
      disposedRuntimeSessions.has(request.runtimeSessionId) ||
      latestSnapshotVersions.get(request.runtimeSessionId) !== request.snapshotVersion,
  }
  try {
    return await queryDocumentRangeWithContext(request, context)
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled)
      return {
        ...parseAckResult(request, [], phaseTimings(context)),
        range: request.range,
        captures: [],
        folds: [],
        brackets: [],
        errors: [],
        injections: [],
        analysis: cancellationAnalysis(context),
      }
    throw error
  }
}

const disposeUncommittedEdit = (
  mdxMarkdown: MarkdownDocument | undefined,
  builtDocument: ParsedDocument | null,
  rootTree: Tree | null,
): void => {
  mdxMarkdown?.dispose()
  if (builtDocument) {
    disposeCachedSnapshot(builtDocument)
    return
  }
  rootTree?.delete()
}

const queryDocumentRangeWithContext = async (
  request: TreeSitterRangeRequest,
  context: CancellationContext,
): Promise<TreeSitterRangeResult | TreeSitterMissingThemeResult | undefined> => {
  const resolvedTheme = await prepareRequestTheme(
    request.theme,
    request.includeHighlights,
    'full',
    false,
    context,
  )
  if (resolvedTheme.kind === 'missing') {
    return { status: 'missing-theme', missingTheme: resolvedTheme.missingTheme }
  }
  const themeFlatten = resolvedTheme.kind === 'ready' ? resolvedTheme.flatten : undefined
  try {
    return await queryRangeWithRetries(request, context, themeFlatten)
  } finally {
    resolvedTheme.release()
  }
}

const queryRangeWithRetries = async (
  request: TreeSitterRangeRequest,
  context: CancellationContext,
  themeFlatten: ThemeFlattenContext | undefined,
): Promise<TreeSitterRangeResult | undefined> => {
  // A parse of the same text again (injected grammars that have just loaded) or a bootstrap
  // preview recut replaces the snapshot a paused query was reading. Retry a bounded number of times.
  for (let attempt = 0; ; attempt += 1) {
    const cached = cachedDocumentForVersion(
      request.runtimeSessionId,
      request.languageId,
      request.snapshotVersion,
    )
    try {
      if (!cached)
        return await queryBootstrapRange(request, context, themeFlatten, assertRuntimeSessionActive)
      assertNotCancelled(context)
      return await queryCachedDocumentRange(request, cached, context, themeFlatten)
    } catch (error) {
      if (!(error instanceof RangeSnapshotReleased) || attempt >= RANGE_SNAPSHOT_RETRIES) {
        throw error
      }
    }
  }
}

const RANGE_SNAPSHOT_RETRIES = 2

const queryCachedDocumentRange = async (
  request: TreeSitterRangeRequest,
  cached: ParsedDocument,
  context: CancellationContext,
  themeFlatten: ThemeFlattenContext | undefined,
): Promise<TreeSitterRangeResult> => {
  const range = normalizedSyntaxRange(request.range, cached.size)
  const queryStart = nowMs()
  const assertLive = () => {
    assertNotCancelled(context)
    if (!isCachedSnapshot(request.runtimeSessionId, cached) || !cached.source.read.isValid()) {
      throw new RangeSnapshotReleased()
    }
  }
  const result = await runAsyncWorkerPhase('flatten range', () =>
    flattenDocumentRange(cached, context, {
      range,
      includeHighlights: request.includeHighlights,
      includeCaptures: request.includeCaptures ?? true,
      theme: themeFlatten,
      assertSnapshotLive: assertLive,
      pacing: {
        isCurrent: () => isCachedSnapshot(request.runtimeSessionId, cached),
        resumedAt: queryStart,
      },
    }),
  )
  assertNotCancelled(context)

  return {
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    grammarId: result.grammarId,
    range,
    source: sourceTag(cached.source),
    analysis: { kind: 'full', coveredRange: { startIndex: 0, endIndex: cached.size } },
    captures: result.captures,
    folds: result.folds,
    brackets: result.brackets,
    errors: result.errors,
    injections: result.injections,
    degraded: result.degraded,
    tokens: result.tokens,
    tokensPacked: result.tokensPacked,
    theme: result.theme,
    untokenizedLines: result.untokenizedLines,
    colorReceipt: result.colorReceipt,
    records: result.records,
    statistics: resultStatistics(cached, result, context, range),
    timings: [{ name: 'treeSitter.queryRange', durationMs: nowMs() - queryStart }].concat(
      phaseTimings(context),
    ),
  }
}

const runCancellableRequest = async <
  TRequest extends TreeSitterParseRequest | TreeSitterEditRequest,
>(
  request: TRequest,
  run: (
    context: CancellationContext,
  ) => Promise<
    TreeSitterParseResult | TreeSitterParseAckResult | TreeSitterMissingThemeResult | undefined
  >,
  requestId?: number,
): Promise<
  TreeSitterParseResult | TreeSitterParseAckResult | TreeSitterMissingThemeResult | undefined
> => {
  const context: CancellationContext = {
    ...createCancellationContext(request.cancellationBuffer, PARSE_BUDGET_MS),
    yieldParsing: viewportFirstSessions.has(request.runtimeSessionId),
    isStale: () =>
      disposedRuntimeSessions.has(request.runtimeSessionId) ||
      (requestId !== undefined && supersededRequestIds.has(requestId)) ||
      latestSnapshotVersions.get(request.runtimeSessionId) !== request.snapshotVersion,
  }

  try {
    return await run(context)
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled)
      return {
        ...parseAckResult(request, [], phaseTimings(context)),
        status: 'cancelled',
        analysis: cancellationAnalysis(context),
        statistics: { parseSlices: context.counts?.get('parseSlices') ?? 0 },
      }
    throw error
  }
}

const disposeDocument = (runtimeSessionId: string): void => {
  for (const snapshot of detachDocument(runtimeSessionId)) disposeCachedSnapshot(snapshot)
}

/** Forgets the document and returns its snapshots, which nothing can reach any more, to free. */
const detachDocument = (runtimeSessionId: string): readonly ParsedDocument[] => {
  markRuntimeSessionDisposed(runtimeSessionId)
  disposeBootstrap(runtimeSessionId)
  latestSnapshotVersions.delete(runtimeSessionId)
  viewportFirstSessions.delete(runtimeSessionId)
  disposeMarkdownDocument(runtimeSessionId)
  return detachCachedSnapshots(runtimeSessionId)
}

const DOCUMENT_RELEASE_BUDGET_MS = 4

const DOCUMENT_RELEASE_QUIET_MS = 20

const DOCUMENT_RELEASE_MAX_ROUNDS = 100

let requestsReceived = 0

/**
 * Frees a closed document's trees once no request has arrived for a moment, and then a few
 * milliseconds at a time. Freeing a large document takes tens of milliseconds, and the document
 * opened in its place is queued right behind this request: its first colors need a handful of
 * short requests, which now run before the release instead of after it. What follows them
 * (the new document's complete parse, later range queries) runs between the releases.
 */
const releaseDocument = async (runtimeSessionId: string): Promise<undefined> => {
  const snapshots = detachDocument(runtimeSessionId)
  if (snapshots.length === 0) return undefined

  await waitForQuiet(() => requestsReceived, releaseQuietRound, DOCUMENT_RELEASE_MAX_ROUNDS)
  let resumedAt = nowMs()
  for (const snapshot of snapshots) {
    dropSnapshotProjections(snapshot)
    snapshot.mergeUnitTree?.delete()
    for (const layer of snapshot.layers) {
      disposeLayer(layer)
      if (nowMs() - resumedAt < DOCUMENT_RELEASE_BUDGET_MS) continue
      await yieldWorker()
      resumedAt = nowMs()
    }
    snapshot.source.dispose()
  }
  return undefined
}

/**
 * Resolves after the first round in which no request arrived, or after `rounds` of them: a worker
 * that never goes quiet still gets to free memory. It counts arrivals and reads no clock, so it
 * also ends in a test worker whose clock stands still.
 */
const waitForQuiet = async (
  received: () => number,
  round: () => Promise<void>,
  rounds: number,
): Promise<void> => {
  for (let waited = 0; waited < rounds; waited += 1) {
    const before = received()
    await round()
    if (received() === before) return
  }
}

const releaseQuietRound = (): Promise<void> =>
  new Promise((resolve) => {
    // @justification One quiet round before a closed document is freed. A timer, not a posted
    // message: it has to outlast the round trips between the requests of a document opened in
    // its place. `waitForQuiet` bounds the rounds.
    setTimeout(resolve, DOCUMENT_RELEASE_QUIET_MS)
  })

const markRuntimeSessionDisposed = (runtimeSessionId: string): void => {
  disposedRuntimeSessions.add(runtimeSessionId)
  if (disposedRuntimeSessions.size <= MAX_DISPOSED_RUNTIME_SESSIONS) return

  const oldest = disposedRuntimeSessions.values().next().value
  if (oldest) disposedRuntimeSessions.delete(oldest)
}

const disposeAll = (): void => {
  disposeAllScopeCompat()
  for (const runtimeSessionId of bootstrapDocuments.keys()) disposeBootstrap(runtimeSessionId)
  latestSnapshotVersions.clear()
  activeDocumentRequestIds.clear()
  supersededRequestIds.clear()
  viewportFirstSessions.clear()
  disposeAllCachedSnapshots()
  disposeAllMarkdownDocuments()
  sourceReader.dispose()
  disposeAllSliceLanguages()
  disposeLanguageRuntimes()
  activeRuntimeTasks.clear()
  activeWorkerTasks.clear()
  disposedRuntimeSessions.clear()
  disposeIdleYieldChannel()
}

const registerLanguages = (languages: readonly TreeSitterLanguageDescriptor[]): void => {
  registerLanguageRuntimes(languages, (languageId) => {
    disposeCachedSnapshotsForLanguage(languageId)
    disposeBootstrapForLanguage(languageId)
  })
}

const handleRequest = async (
  request: TreeSitterWorkerRequest,
  source?: TreeSitterPieceTableInput,
): Promise<TreeSitterWorkerResult> => {
  const { payload } = request

  if (payload.type === 'init') {
    await ensureParserRuntime()
    return undefined
  }

  if (payload.type === 'registerLanguages') {
    registerLanguages(payload.languages)
    return undefined
  }

  if (payload.type === 'warmLanguages') return warmLanguages(payload.languageIds)
  if (payload.type === 'prepareSliceLanguage') return prepareSliceLanguage(payload)
  if (payload.type === 'highlightSlice') return highlightSlice(payload)
  if (payload.type === 'disposeSliceLanguage') {
    disposeSliceLanguage(payload.sliceLanguageId)
    return undefined
  }

  if (payload.type === 'parse') return parseDocument(payload, source!, request.id)
  if (payload.type === 'edit') return editDocument(payload, source!, request.id)
  if (payload.type === 'queryRange') return queryDocumentRange(payload)
  if (payload.type === 'selection') return selectDocument(payload)
  if (payload.type === 'reviewBatch')
    return queryReviewBatch(payload, resolveRequestSource, assertRuntimeSessionActive)
  if (payload.type === 'mergeUnit') return queryMergeUnit(payload, assertRuntimeSessionActive)
  if (payload.type === 'projectMergeUnits') return queryProjectedMergeUnits(payload, source!)

  disposeAll()
  return undefined
}

const executeRequest = async (
  request: TreeSitterWorkerRequest,
): Promise<TreeSitterWorkerResult> => {
  const { payload } = request
  requestsReceived += 1
  if (payload.type === 'source') return Promise.resolve(sourceReader.apply(payload.command))
  if (payload.type === 'runtimeBarrier') {
    return awaitRuntimeTasks(payload.runtimeSessionId)
  }
  if (payload.type === 'idleFence') {
    return awaitAllWorkerTasks().then(() =>
      payload.includeRetention ? inspectRetention(sourceReader, bootstrapDocuments) : undefined,
    )
  }
  if (payload.type === 'closeRuntimeSession') {
    // The close itself follows once the session's requests have settled. This reaches a request
    // that is running in slices at its next pause, and stops it there.
    markRuntimeSessionDisposed(payload.runtimeSessionId)
    return Promise.resolve(undefined)
  }
  if (payload.type === 'supersedeDocument') {
    if (activeDocumentRequestIds.has(payload.requestId)) {
      supersededRequestIds.add(payload.requestId)
    }
    return Promise.resolve(undefined)
  }
  if (payload.type === 'disposeDocument') {
    markRuntimeSessionDisposed(payload.runtimeSessionId)
    const released = awaitRuntimeTasks(payload.runtimeSessionId).then(() =>
      releaseDocument(payload.runtimeSessionId),
    )
    // An idle fence waits for the trees to be freed, as it did when this was one step.
    trackWorkerTask(released)
    return released
  }
  if (payload.type === 'dispose') {
    return awaitAllWorkerTasks().then(() => handleRequest(request))
  }

  const runtimeSessionId = runtimeSessionIdForRequest(payload)
  const source =
    payload.type === 'parse' || payload.type === 'edit' || payload.type === 'projectMergeUnits'
      ? resolveRequestSource(payload)
      : undefined
  const isDocumentRequest = payload.type === 'parse' || payload.type === 'edit'
  if (isDocumentRequest) {
    activeDocumentRequestIds.add(request.id)
    latestSnapshotVersions.set(
      payload.runtimeSessionId,
      Math.max(latestSnapshotVersions.get(payload.runtimeSessionId) ?? 0, payload.snapshotVersion),
    )
  }
  const markdown =
    'languageId' in payload && (payload.languageId === 'markdown' || payload.languageId === 'mdx')
  const task =
    (markdown || payload.type === 'projectMergeUnits' || payload.type === 'reviewBatch') &&
    runtimeSessionId
      ? awaitRuntimeTasks(runtimeSessionId).then(() => handleRequest(request, source))
      : handleRequest(request, source)
  const completed = task.finally(() => {
    if (isDocumentRequest) {
      activeDocumentRequestIds.delete(request.id)
      supersededRequestIds.delete(request.id)
    }
    source?.dispose()
  })
  trackWorkerTask(completed)
  if (runtimeSessionId) trackRuntimeTask(runtimeSessionId, completed)
  return completed
}

const trackWorkerTask = (task: Promise<TreeSitterWorkerResult>): void => {
  activeWorkerTasks.add(task)
  void task.finally(() => activeWorkerTasks.delete(task)).catch(() => undefined)
}

const runtimeSessionIdForRequest = (payload: TreeSitterWorkerRequest['payload']): string | null => {
  if (!('runtimeSessionId' in payload)) return null
  return payload.runtimeSessionId
}

const trackRuntimeTask = (
  runtimeSessionId: string,
  task: Promise<TreeSitterWorkerResult>,
): void => {
  const tasks = activeRuntimeTasks.get(runtimeSessionId) ?? new Set()
  tasks.add(task)
  activeRuntimeTasks.set(runtimeSessionId, tasks)
  void task.finally(() => clearRuntimeTask(runtimeSessionId, task)).catch(() => undefined)
}

const clearRuntimeTask = (
  runtimeSessionId: string,
  task: Promise<TreeSitterWorkerResult>,
): void => {
  const tasks = activeRuntimeTasks.get(runtimeSessionId)
  if (!tasks) return

  tasks.delete(task)
  if (tasks.size === 0) activeRuntimeTasks.delete(runtimeSessionId)
}

const awaitRuntimeTasks = (runtimeSessionId: string): Promise<TreeSitterWorkerResult> => {
  const tasks = [...(activeRuntimeTasks.get(runtimeSessionId) ?? [])]
  return Promise.allSettled(tasks).then(() => undefined)
}

const awaitAllWorkerTasks = (): Promise<TreeSitterWorkerResult> =>
  Promise.allSettled(Array.from(activeWorkerTasks)).then(() => undefined)

const workerScope = globalThis as typeof globalThis & {
  readonly importScripts?: unknown
  onmessage?: (event: MessageEvent<TreeSitterWorkerRequest>) => void
  postMessage?: (response: TreeSitterWorkerResponse, transfer?: Transferable[]) => void
}

export const handleTreeSitterWorkerMessage = (
  event: MessageEvent<TreeSitterWorkerRequest>,
): void => {
  const request = event.data
  void executeRequest(request)
    .then((result) => postResponse({ id: request.id, ok: true, result }))
    .catch((error) => {
      postResponse({ id: request.id, ok: false, error: createErrorMessage(error) })
    })
}

export const __treeSitterWorkerInternalsForTests = {
  applyTextEdit,
  applyTextEdits,
  collectBracket,
  collectCaptures,
  collectError,
  collectFolds,
  collectTreeData,
  flattenLayerSlices,
  rangeSlices,
  sortFolds,
  appendItems,
  rangeSpan,
  readTreeSitterPieceTableInput,
  replaceCachedDocument,
  reusableParsedDocument,
  disposeDocument,
  releaseDocument,
  waitForQuiet,
  runCancellableRequest,
  assertNotCancelled,
  cancellationAnalysis,
  parseFullDocument,
  registerLanguages,
  yieldWorker,
}

const postResponse = (response: TreeSitterWorkerResponse): void => {
  workerScope.postMessage?.(response, responseTransfers(response))
}
