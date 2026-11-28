import { editReusableTree } from './reuse'
import { REVIEW_BATCH_YIELD_RANGES } from './reviewBatch'
import { parseProjectedTree } from './projection'
import { TREE_SITTER_BOOTSTRAP_UNITS } from './source'
import { injectionsStayInRootChildren } from './injectionLocality'
import {
  SLICE_CAPTURE_LIMIT,
  SLICE_GRAMMAR_LIMIT,
  SLICE_PARSE_BUDGET_MS,
  SLICE_PREDICATE_TEXT_LIMIT,
  SLICE_PREDICATE_TOTAL_LIMIT,
  SLICE_QUERY_BUDGET_MS,
  SLICE_QUERY_PROGRESS_LIMIT,
  SLICE_QUERY_SOURCE_LIMIT,
  SLICE_QUERY_WORK_LIMIT,
  SLICE_TEXT_LIMIT,
} from './sliceLimits'
import { OMIT_SLICE_PATTERN, prepareSliceQuery } from './sliceQueryPolicy'
import {
  analyzeLineMergeUnit,
  enclosingMergeUnit,
  touchingMergeUnits,
  lineMergeUnit,
  mergeRangeHasErrors,
} from './mergeUnits'
import type { EditorSyntaxAnalysis } from '@singapore-editor/core/syntax'
import {
  Language,
  Parser,
  Query,
  heap,
  type Node,
  type QueryCapture,
  type Range as TreeSitterRange,
  type Tree,
  type TreeCursor,
} from 'web-tree-sitter'
import {
  packEditorTokens,
  packedEditorTokenTransfers,
  treeSitterCapturesToEditorTokens,
} from '@singapore-editor/core/syntax'
import type { PackedEditorTokens } from '@singapore-editor/core/syntax'
import parserWasmUrl from 'web-tree-sitter/web-tree-sitter.wasm?url'
import type { MarkdownDocument } from 'tree-sitter-md'
import type * as MarkdownSupportModule from './markdown'
import type * as ScopeCompatSupportModule from './scopeCompat'
import type { TreeSitterLanguageDescriptor } from './registry'
import {
  createStringTreeSitterInput,
  createTreeSitterInput,
  limitTreeSitterInput,
  readTreeSitterInputRange,
  readTreeSitterPieceTableInput,
  type TreeSitterPieceTableInput,
} from './source'
import { DocumentWorkerReader } from '@singapore-editor/core/internal/document-worker'
import type {
  BracketInfo,
  FoldRange,
  TreeSitterCapture,
  TreeSitterDegradedState,
  TreeSitterEditRequest,
  TreeSitterError,
  TreeSitterInjectionInfo,
  TreeSitterLanguageId,
  TreeSitterParseAckResult,
  TreeSitterParseInvalidation,
  TreeSitterParseRequest,
  TreeSitterParseResult,
  TreeSitterRangeRequest,
  TreeSitterRangeResult,
  TreeSitterSelectionRange,
  TreeSitterSelectionRequest,
  TreeSitterMergeUnitRequest,
  TreeSitterReviewBatchRequest,
  TreeSitterReviewBatchResult,
  TreeSitterMergeUnitResult,
  TreeSitterMergeUnit,
  TreeSitterProjectedMergeUnitsRequest,
  TreeSitterProjectedMergeUnitsResult,
  TreeSitterSelectionResult,
  TreeSitterSyntaxRange,
  TreeSitterWorkerRequest,
  TreeSitterWorkerResult,
  TreeSitterWorkerResponse,
  TreeSitterWorkerRetentionSnapshot,
  TreeSitterHighlightEditRequest,
  TreeSitterHighlightOpenRequest,
  TreeSitterHighlightRecolorRequest,
  TreeSitterHighlightResult,
  TreeSitterHighlightSliceRequest,
  TreeSitterHighlightSliceResult,
  TreeSitterHighlightThemeRequest,
  TreeSitterPrepareSliceLanguageRequest,
  TreeSitterPrepareSliceLanguageResult,
} from './types'

type HighlightRuntime = {
  readonly descriptor: TreeSitterLanguageDescriptor
  readonly language: Language
  highlightQuery: Query | null
}

type Runtime = HighlightRuntime & {
  readonly parser: Parser
  foldQuery: Query | null
  injectionQuery: Query | null
  mergeUnitQuery: Query | null
}

type SliceRuntime = HighlightRuntime & { readonly queryWeight: number }

type LayerKind = 'root' | 'injection' | 'combined-injection'

type LayerKey = string

type ParsedLayer = {
  readonly id: string
  readonly key: LayerKey
  readonly kind: LayerKind
  readonly parentId: string | null
  readonly parentLanguageId: TreeSitterLanguageId | null
  readonly languageId: TreeSitterLanguageId
  readonly depth: number
  readonly tree: Tree
  readonly ranges: readonly TreeSitterRange[]
}

type ParsedDocument = {
  readonly readOnly: boolean
  readonly markdown?: MarkdownDocument
  markdownDefinitions?: Uint32Array
  mergeUnitTree?: Tree
  mergeUnitParents?: WeakMap<Query, Map<number, boolean>>
  projections?: Set<ProjectedDocument>
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly languageRegistryVersion?: number
  readonly source: TreeSitterPieceTableInput
  readonly layers: readonly ParsedLayer[]
  readonly degraded: readonly TreeSitterDegradedState[]
  readonly missingLanguages: readonly string[]
  readonly size: number
  lastUsed: number
}

type ProjectedDocument = {
  readonly entries: Map<number, ProjectedDocument>
  readonly runtimeSessionId: string
  readonly base: ParsedDocument
  readonly document: ParsedDocument
  readonly parentRange?: TreeSitterSyntaxRange
}
const projectedDocuments = new Map<string, Map<number, ProjectedDocument>>()
let projectionCleanupVisits = 0

type BootstrapPreview = Omit<ParsedDocument, 'layers'> & {
  readonly layers: readonly [ParsedLayer]
}

type DocumentCache = {
  readonly documentId: string
  readonly snapshots: ParsedDocument[]
}

type CancellationContext = {
  readonly startedAt: number
  readonly budgetMs: number
  readonly parent?: CancellationContext
  readonly isStale?: () => boolean
  readonly yieldParsing?: boolean
  readonly flag: Int32Array | null
  readonly measurements?: Map<string, number>
  readonly counts?: Map<string, number>
}

type PredicateBudget = { context: CancellationContext | null; readUnits: number }

type FlattenedDocument = Pick<
  TreeSitterParseResult,
  | 'captures'
  | 'folds'
  | 'brackets'
  | 'errors'
  | 'injections'
  | 'tokens'
  | 'tokensPacked'
  | 'records'
> & {
  readonly degraded: readonly TreeSitterDegradedState[]
}

type RangeFlattenOptions = {
  readonly range: TreeSitterSyntaxRange
  readonly includeHighlights: boolean
  readonly includeCaptures: boolean
  /** Runs a long range in slices that return to the message loop between them. */
  readonly pacing?: RangePacing
}

type RangePacing = {
  /** False once the queried snapshot was released while the query was paused. */
  readonly isCurrent: () => boolean
  resumedAt: number
}

type InjectionPlan = {
  readonly id: string
  readonly key: LayerKey
  readonly kind: Extract<LayerKind, 'injection' | 'combined-injection'>
  readonly parentId: string
  readonly parentLanguageId: TreeSitterLanguageId
  readonly languageId: TreeSitterLanguageId
  readonly depth: number
  readonly ranges: readonly TreeSitterRange[]
}

type TreeWalkVisitors = {
  readonly onBracket: (info: BracketInfo) => void
  readonly onError: (info: TreeSitterError) => void
}

const BRACKET_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
}

const OPEN_BRACKETS = new Set(Object.keys(BRACKET_PAIRS))
const CLOSE_BRACKETS = new Set(Object.values(BRACKET_PAIRS))
const MAX_RETAINED_SNAPSHOTS = 6
const MAX_RETAINED_SOURCE_UNITS = 8_000_000
const MAX_INJECTION_DEPTH = 8
const PARSE_BUDGET_MS = 20_000
const QUERY_BUDGET_MS = 20_000

let parserInitPromise: Promise<void> | null = null
let nextUse = 1
const languageDescriptors = new Map<TreeSitterLanguageId, TreeSitterLanguageDescriptor>()
const languageDescriptorOrder: TreeSitterLanguageId[] = []
let languageRegistryVersion = 0
const runtimePromises = new Map<TreeSitterLanguageId, Promise<Runtime>>()
const sliceRuntimes = new Map<number, Promise<SliceRuntime>>()
const sliceGrammars = new Map<string, Promise<Language>>()
const documentCaches = new Map<string, DocumentCache>()
/**
 * An edit whose reparse outlasted one parse slice, paused. The complete analysis resumes it, so
 * the edit costs what an incremental reparse costs, not a parse from scratch.
 */
type StagedEdit = {
  readonly parser: Parser
  readonly reusableTree: Tree
  readonly oldDocument: ParsedDocument
  readonly inputEdits: TreeSitterEditRequest['inputEdits']
}

const bootstrapDocuments = new Map<
  string,
  {
    readonly snapshotVersion: number
    readonly source: TreeSitterPieceTableInput
    preview: BootstrapPreview | null
    edit: StagedEdit | null
  }
>()
const latestSnapshotVersions = new Map<string, number>()
const activeDocumentRequestIds = new Set<number>()
const supersededRequestIds = new Set<number>()
const viewportFirstSessions = new Set<string>()
const sourceReader = new DocumentWorkerReader()
const injectedMarkdown = new WeakMap<
  Tree,
  { document: MarkdownDocument; offset: number; row: number }
>()
const markdownDocuments = new Map<string, { document: MarkdownDocument; snapshotVersion: number }>()
const activeRuntimeTasks = new Map<string, Set<Promise<TreeSitterWorkerResult>>>()
const activeWorkerTasks = new Set<Promise<TreeSitterWorkerResult>>()
const disposedRuntimeSessions = new Set<string>()
const MAX_DISPOSED_RUNTIME_SESSIONS = 1_024

class SyntaxRequestCancelled extends Error {
  public constructor() {
    super('Tree-sitter request cancelled')
  }
}

/** The snapshot a paced range query was reading was replaced or released while it was paused. */
class RangeSnapshotReleased extends SyntaxRequestCancelled {}

class UnsupportedSliceQuery extends Error {}

const assertRuntimeSessionActive = (runtimeSessionId: string): void => {
  if (!disposedRuntimeSessions.has(runtimeSessionId)) return
  throw new SyntaxRequestCancelled()
}

const createErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message
  return String(error)
}

const ensureParserRuntime = async (): Promise<void> => {
  if (parserInitPromise) return parserInitPromise

  parserInitPromise = Parser.init({ locateFile: () => parserWasmUrl }).catch((error) => {
    parserInitPromise = null
    throw error
  })
  return parserInitPromise
}

const registerLanguages = (descriptors: readonly TreeSitterLanguageDescriptor[]): void => {
  for (const descriptor of descriptors) registerLanguage(descriptor)
}

const registerLanguage = (descriptor: TreeSitterLanguageDescriptor): void => {
  const normalized = normalizeLanguageDescriptor(descriptor)
  const existing = languageDescriptors.get(normalized.id)
  const wasLast = languageDescriptorOrder[languageDescriptorOrder.length - 1] === normalized.id

  languageDescriptors.set(normalized.id, normalized)
  moveLanguageToEnd(normalized.id)

  if (!existing) {
    languageRegistryVersion += 1
    return
  }
  const unchanged = languageDescriptorsEqual(existing, normalized)
  if (!unchanged || !wasLast) languageRegistryVersion += 1
  if (unchanged) return

  disposeRuntimeForLanguage(normalized.id)
  disposeCachedSnapshotsForLanguage(normalized.id)
}

/**
 * Compiles grammars and queries ahead of their first document, one language per macrotask so a
 * parse that arrives meanwhile waits for at most one compile.
 */
const warmLanguages = async (languageIds: readonly TreeSitterLanguageId[]): Promise<undefined> => {
  for (const languageId of languageIds) {
    if (runtimePromises.has(languageId) || !languageDescriptors.has(languageId)) continue
    await yieldWorker()
    await warmLanguage(languageId).catch(() => undefined)
  }
  return undefined
}

type MarkdownSupport = typeof MarkdownSupportModule
let markdownSupport: MarkdownSupport | undefined
type ScopeCompatSupport = typeof ScopeCompatSupportModule
let scopeCompatSupport: ScopeCompatSupport | undefined

const loadScopeCompat = async (): Promise<ScopeCompatSupport> => {
  await ensureParserRuntime()
  scopeCompatSupport ??= await import('./scopeCompat')
  return scopeCompatSupport
}

// Markdown support, tree-sitter-md's document model and the code around it, is about a twelfth of
// this worker and only Markdown and MDX documents use it, so it loads with the first of them.
const loadMarkdown = async (): Promise<MarkdownSupport> => {
  const support = (markdownSupport ??= await import('./markdown'))
  await support.initializeMarkdown(markdownGrammarUrls())
  return support
}

// The Markdown and MDX registrations carry tree-sitter-md's grammars, so the worker itself
// references none and apps without either never emit them.
const markdownGrammarUrls = (): MarkdownSupportModule.MarkdownGrammarUrls => {
  const markdown = languageDescriptors.get('markdown')
  const urls = markdown
    ? { markdown: markdown.wasmUrl, ...markdown.extraWasmUrls }
    : languageDescriptors.get('mdx')?.extraWasmUrls
  const grammar = urls?.['markdown']
  const resolver = urls?.['resolver']
  const math = urls?.['math']
  if (!grammar || !resolver || !math)
    throw new Error('Markdown needs a markdown or mdx language registered with its grammars')
  return { grammar, resolver, math }
}

/** For code that reads a Markdown document, which only exists once `loadMarkdown` has settled. */
const loadedMarkdown = (): MarkdownSupport => {
  if (!markdownSupport) throw new Error('Markdown support was used before it loaded')
  return markdownSupport
}

// A failure stays in `runtimePromises`, so the language's first document reports it.
const warmLanguage = async (languageId: TreeSitterLanguageId): Promise<void> => {
  if (languageId === 'markdown' || languageId === 'mdx') {
    await ensureParserRuntime()
    await loadMarkdown()
    if (languageId === 'markdown') return
  }
  const runtime = await ensureRuntime(languageId)
  ensureQuery(runtime, 'highlight')
  ensureQuery(runtime, 'fold')
  ensureQuery(runtime, 'injection')
}

const ensureRuntime = async (languageId: TreeSitterLanguageId): Promise<Runtime> => {
  const existing = runtimePromises.get(languageId)
  if (existing) return existing

  const promise = createRuntime(languageId)
  runtimePromises.set(languageId, promise)
  return promise
}

const createRuntime = async (languageId: TreeSitterLanguageId): Promise<Runtime> => {
  await ensureParserRuntime()

  const descriptor = languageDescriptors.get(languageId)
  if (!descriptor) throw new Error(`Tree-sitter language "${languageId}" is not registered`)

  const language = await Language.load(descriptor.wasmUrl)
  const parser = new Parser()
  parser.setLanguage(language)

  return {
    descriptor,
    language,
    parser,
    highlightQuery: null,
    foldQuery: null,
    injectionQuery: null,
    mergeUnitQuery: null,
  }
}

const ensureQuery = (runtime: Runtime, kind: 'highlight' | 'fold' | 'injection'): Query | null => {
  if (kind === 'highlight') return ensureHighlightQuery(runtime)
  if (kind === 'fold') return ensureFoldQuery(runtime)
  return ensureInjectionQuery(runtime)
}

const ensureHighlightQuery = (runtime: HighlightRuntime): Query | null => {
  if (!runtime.descriptor.highlightQuerySource) return null
  if (runtime.descriptor.highlightQuerySource.trim().length === 0) return null
  if (runtime.highlightQuery) return runtime.highlightQuery

  runtime.highlightQuery = new Query(runtime.language, runtime.descriptor.highlightQuerySource)
  return runtime.highlightQuery
}

const ensureFoldQuery = (runtime: Runtime): Query | null => {
  if (!runtime.descriptor.foldQuerySource) return null
  if (runtime.foldQuery) return runtime.foldQuery

  runtime.foldQuery = new Query(runtime.language, runtime.descriptor.foldQuerySource)
  return runtime.foldQuery
}

const ensureInjectionQuery = (runtime: Runtime): Query | null => {
  if (!runtime.descriptor.injectionQuerySource) return null
  if (runtime.descriptor.injectionQuerySource.trim().length === 0) return null
  if (runtime.injectionQuery) return runtime.injectionQuery

  runtime.injectionQuery = new Query(runtime.language, runtime.descriptor.injectionQuerySource)
  return runtime.injectionQuery
}

// Capture before any parser await; later source deliveries may advance the same document.
const resolveRequestSource = (
  request:
    | TreeSitterParseRequest
    | TreeSitterEditRequest
    | TreeSitterProjectedMergeUnitsRequest
    | TreeSitterHighlightOpenRequest
    | TreeSitterHighlightEditRequest,
): TreeSitterPieceTableInput => {
  const read = sourceReader.acquire(request.source)
  if (!read) throw new DOMException('Document source read is unavailable', 'AbortError')
  return createTreeSitterInput(read)
}

const ensureScopeThemeRuntime = async (
  languageId: TreeSitterLanguageId,
): Promise<ScopeCompatSupportModule.ScopeThemeRuntime | null> => {
  if (!languageDescriptors.has(languageId)) return null
  const runtime = await ensureRuntime(languageId)
  const highlightQuery = ensureQuery(runtime, 'highlight')
  const injectionQuery = ensureQuery(runtime, 'injection')
  return {
    language: runtime.language,
    parser: runtime.parser,
    highlightQuery,
    hasInjections: injectionQuery !== null || languageId === 'mdx',
  }
}

const disposePreparedLayers = (prepared: ParsedDocument): void => {
  for (const layer of prepared.layers) disposeLayer(layer)
  prepared.source.dispose()
}

const toScopeLayerInputs = async (
  layers: readonly ParsedLayer[],
): Promise<readonly ScopeCompatSupportModule.ScopeLayerInput[]> => {
  const inputs: ScopeCompatSupportModule.ScopeLayerInput[] = []
  for (const layer of layers) {
    const runtimePromise = runtimePromises.get(layer.languageId)
    if (!runtimePromise) continue
    const runtime = await runtimePromise
    inputs.push({
      languageId: layer.languageId,
      depth: layer.depth,
      language: runtime.language,
      parser: runtime.parser,
      ranges: layer.ranges,
    })
  }
  return inputs
}

const createScratchMdxMarkdown = async (
  source: TreeSitterPieceTableInput,
  root: ParsedLayer,
): Promise<MarkdownDocument> => {
  const support = await loadMarkdown()
  const document = new support.MarkdownDocument()
  document.setText(
    support.markdownMdxSource(
      readTreeSitterInputRange(source, 0, source.length),
      root.tree.rootNode,
    ),
  )
  return document
}

const collectMarkdownScopeMultiLayer = async <T>(
  languageId: TreeSitterLanguageId,
  source: TreeSitterPieceTableInput,
  text: string,
  context: CancellationContext,
  consume: (data: ScopeCompatSupportModule.ScopeMultiLayerData) => T,
): Promise<T> => {
  await ensureParserRuntime()
  const support = await loadMarkdown()
  const document = new support.MarkdownDocument({ frontmatter: true })
  try {
    document.setText(text)
    const parsed: ParsedDocument = {
      readOnly: true,
      markdown: document,
      snapshotVersion: 0,
      languageId,
      source: source.retain(),
      layers: [],
      degraded: [],
      missingLanguages: [],
      size: text.length,
      lastUsed: nextUse++,
    }
    let prepared: ParsedDocument = parsed
    try {
      prepared = await parseMarkdownFences(parsed, context, null, [])
      const flattened = await flattenDocument(prepared, context, false, true)
      const layers = await toScopeLayerInputs(prepared.layers)
      return consume({
        layers,
        captures: flattened.captures,
        missingLanguages: prepared.missingLanguages,
      })
    } finally {
      disposePreparedLayers(prepared)
    }
  } finally {
    document.dispose()
  }
}

const collectScopeMultiLayer = async <T>(
  languageId: TreeSitterLanguageId,
  source: TreeSitterPieceTableInput,
  text: string,
  consume: (data: ScopeCompatSupportModule.ScopeMultiLayerData) => T,
): Promise<T> => {
  const context: CancellationContext = {
    startedAt: nowMs(),
    budgetMs: PARSE_BUDGET_MS,
    flag: null,
  }
  if (languageId === 'markdown') {
    return collectMarkdownScopeMultiLayer(languageId, source, text, context, consume)
  }
  if (!languageDescriptors.has(languageId)) {
    return consume({ layers: [], captures: [], missingLanguages: [] })
  }
  const runtime = await ensureRuntime(languageId)
  const rootLayer = parseRootLayer(runtime, source, null, context)
  let mdxMarkdown: MarkdownDocument | undefined
  let parsedDoc: ParsedDocument | null = null
  try {
    const degraded: TreeSitterDegradedState[] = []
    mdxMarkdown =
      languageId === 'mdx' ? await createScratchMdxMarkdown(source, rootLayer) : undefined
    parsedDoc = await parseParsedDocument({
      readOnly: true,
      documentId: '',
      snapshotVersion: 0,
      languageId,
      source,
      rootLayer,
      markdown: mdxMarkdown,
      context,
      oldDocument: null,
      inputEdits: [],
      injectionRanges: null,
      degraded,
    })
    const flattened = await flattenDocument(parsedDoc, context, false, true)
    const layers = await toScopeLayerInputs(parsedDoc.layers)
    return consume({
      layers,
      captures: flattened.captures,
      missingLanguages: parsedDoc.missingLanguages,
    })
  } finally {
    if (parsedDoc) disposeCachedSnapshot(parsedDoc)
    else rootLayer.tree.delete()
    mdxMarkdown?.dispose()
  }
}

const formatSourcePointKey = (point: {
  readonly segment: string
  readonly revision: number
  readonly textVersion: number
}): string => `${point.segment}:${point.revision}:${point.textVersion}`

const collectSanitizedMultiLayer = async <T>(
  languageId: TreeSitterLanguageId,
  source: TreeSitterPieceTableInput,
  originalText: string,
  sanitizedText: string,
  consume: (data: ScopeCompatSupportModule.ScopeMultiLayerData) => T,
): Promise<T> => {
  if (sanitizedText === originalText) {
    return collectScopeMultiLayer(languageId, source, sanitizedText, consume)
  }
  const maskedSource = createStringTreeSitterInput(sanitizedText, source)
  try {
    return await collectScopeMultiLayer(languageId, maskedSource, sanitizedText, consume)
  } finally {
    maskedSource.dispose()
  }
}

const highlightThemeOpen = async (
  request: TreeSitterHighlightOpenRequest,
  source: TreeSitterPieceTableInput,
): Promise<TreeSitterHighlightResult> => {
  const support = await loadScopeCompat()
  const text = readTreeSitterInputRange(source, 0, source.length)
  return support.openScopeDocument({
    runtimeSessionId: request.runtimeSessionId,
    languageId: request.languageId,
    packLanguageId: request.packLanguageId,
    sourcePointKey: formatSourcePointKey(request.source.point),
    text,
    themeRevision: request.themeRevision,
    themeRegistration: request.themeRegistration,
    maxLineLength: request.maxLineLength,
    ensureRuntime: ensureScopeThemeRuntime,
    collectMultiLayer: (langId, sanitizedText, consume) =>
      collectSanitizedMultiLayer(langId, source, text, sanitizedText, consume),
  })
}

const highlightThemeEdit = async (
  request: TreeSitterHighlightEditRequest,
  source: TreeSitterPieceTableInput,
): Promise<TreeSitterHighlightResult> => {
  const support = await loadScopeCompat()
  const text = readTreeSitterInputRange(source, 0, source.length)
  return support.editScopeDocument({
    runtimeSessionId: request.runtimeSessionId,
    languageId: request.languageId,
    packLanguageId: request.packLanguageId,
    sourcePointKey: formatSourcePointKey(request.source.point),
    previousPointKey: formatSourcePointKey(request.previousPoint),
    text,
    themeRevision: request.themeRevision,
    themeRegistration: request.themeRegistration,
    maxLineLength: request.maxLineLength,
    edits: request.edits,
    inputEdits: request.inputEdits,
    ensureRuntime: ensureScopeThemeRuntime,
    collectMultiLayer: (langId, sanitizedText, consume) =>
      collectSanitizedMultiLayer(langId, source, text, sanitizedText, consume),
  })
}

const highlightThemeRecolor = async (
  request: TreeSitterHighlightRecolorRequest,
): Promise<TreeSitterHighlightResult | undefined> => {
  const support = await loadScopeCompat()
  const result = await support.recolorScopeDocument({
    runtimeSessionId: request.runtimeSessionId,
    themeRevision: request.themeRevision,
    themeRegistration: request.themeRegistration,
    maxLineLength: request.maxLineLength,
  })
  return result ?? undefined
}

const highlightThemeLoad = async (
  request: TreeSitterHighlightThemeRequest,
): Promise<TreeSitterHighlightResult> => {
  const support = await loadScopeCompat()
  const theme = await support.loadScopeTheme(request.themeRevision, request.themeRegistration)
  return { theme }
}

const parseMarkdownDocument = async (
  request: TreeSitterParseRequest | TreeSitterEditRequest,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> => {
  assertNotCancelled(context)
  await ensureParserRuntime()
  const support = await loadMarkdown()
  assertRuntimeSessionActive(request.runtimeSessionId)
  assertNotCancelled(context)
  const prior = markdownDocuments.get(request.runtimeSessionId)
  const oldDocument =
    request.type === 'edit'
      ? cachedDocumentForVersion(
          request.runtimeSessionId,
          request.languageId,
          request.previousSnapshotVersion,
        )
      : null
  if (prior && prior.snapshotVersion > request.snapshotVersion) return undefined
  const document = prior?.document ?? new support.MarkdownDocument({ frontmatter: true })
  const start = nowMs()
  if (prior?.snapshotVersion !== request.snapshotVersion) {
    if (request.type === 'edit' && prior?.snapshotVersion === request.previousSnapshotVersion) {
      support.editMarkdown(document, request.edits)
    } else document.setText(readTreeSitterInputRange(source, 0, source.length))
  }
  markdownDocuments.set(request.runtimeSessionId, {
    document,
    snapshotVersion: request.snapshotVersion,
  })
  const parsed: ParsedDocument = {
    readOnly: request.type === 'parse' && request.readOnly === true,
    markdown: document,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    source: source.retain(),
    layers: [],
    degraded: [],
    missingLanguages: [],
    size: source.length,
    lastUsed: nextUse++,
  }
  const prepared = await parseMarkdownFences(
    parsed,
    context,
    oldDocument,
    request.type === 'edit' ? request.inputEdits : [],
  )
  assertRuntimeSessionActive(request.runtimeSessionId)
  assertNotCancelled(context)
  replaceCachedDocument(request.runtimeSessionId, prepared)
  const timings = [{ name: 'treeSitter.parse', durationMs: nowMs() - start }].concat(
    phaseTimings(context),
  )
  if (request.resultMode === 'parseOnly')
    return parseAckResult(
      request,
      [{ startIndex: 0, endIndex: source.length }],
      timings,
      prepared.degraded,
      prepared.missingLanguages,
    )
  const result = await flattenDocument(
    prepared,
    context,
    request.includeHighlights,
    request.includeCaptures ?? true,
  )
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

const parseMarkdownFences = async (
  document: ParsedDocument,
  context: CancellationContext,
  oldDocument: ParsedDocument | null,
  inputEdits: readonly TreeSitterEditRequest['inputEdits'][number][],
): Promise<ParsedDocument> => {
  const markdown = document.markdown!
  const fences = markdown.injections(0, document.size)
  const layers: ParsedLayer[] = []
  const missingLanguages = new Set<string>()
  const degraded: TreeSitterDegradedState[] = []
  const reusableLayers = prepareReusableLayers(oldDocument, inputEdits)
  const reservedLayerIds = new Set(reusableLayers.map((layer) => layer.layer.id))
  const registryVersion = languageRegistryVersion
  const canSkipUntouched =
    oldDocument !== null &&
    inputEdits.length > 0 &&
    oldDocument.languageRegistryVersion === registryVersion &&
    oldDocument.missingLanguages.length === 0 &&
    oldDocument.degraded.length === 0
  const editRanges = canSkipUntouched ? editedRanges(inputEdits, document.size) : []
  try {
    for (let offset = 0; offset < fences.length; offset += 4) {
      const name = readTreeSitterInputRange(
        document.source,
        fences[offset + 2]!,
        fences[offset + 3]!,
      )
      if (!name.trim()) continue
      const languageId = resolveRegisteredLanguageAlias(name)
      if (!languageId) {
        missingLanguages.add(name)
        continue
      }
      if (languageId === 'markdown') continue
      const plan: InjectionPlan = {
        id: `fence:${offset}`,
        key: `fence:${offset}`,
        kind: 'injection',
        parentId: 'markdown',
        parentLanguageId: 'markdown',
        languageId,
        depth: 1,
        ranges: [loadedMarkdown().markdownRange(markdown, fences[offset]!, fences[offset + 1]!)],
      }
      const reusable = takeReusableLayer(reusableLayers, plan)
      if (
        canSkipUntouched &&
        languageRegistryVersion === registryVersion &&
        reusable &&
        canReuseMarkdownFence(reusable.layer, plan.ranges, reusableLayers, editRanges)
      ) {
        rebindReusedTreeSource(reusable.layer.tree, document.source, plan.ranges)
        layers.push({ ...reusable.layer, ranges: plan.ranges })
        carryMarkdownFenceDescendants(layers, reusable.layer.id, reusableLayers, document.source)
        continue
      }
      const layer = await parseMarkdownFence(
        plan,
        document.source,
        reusable,
        reservedLayerIds,
        context,
      )
      layers.push(layer)
      await appendInjectionLayers(layers, layer, {
        readOnly: document.readOnly,
        documentId: '',
        snapshotVersion: document.snapshotVersion,
        languageId: 'markdown',
        source: document.source,
        rootLayer: layer,
        context,
        oldDocument,
        inputEdits,
        injectionRanges: null,
        degraded,
        reusableLayers,
        missingLanguages,
        reservedLayerIds,
      })
    }
    return {
      ...document,
      languageRegistryVersion: registryVersion,
      layers,
      degraded,
      missingLanguages: [...missingLanguages],
    }
  } catch (error) {
    for (const layer of layers) disposeLayer(layer)
    throw error
  } finally {
    disposeAvailableReusableLayers(reusableLayers)
  }
}

type TreeWithTextCallback = Tree & {
  textCallback?: (index: number, position?: unknown, endIndex?: number) => string | undefined
}

const canRebindTreeSource = (tree: Tree): boolean =>
  typeof (tree as TreeWithTextCallback).textCallback === 'function'

const rebindReusedTreeSource = (
  tree: Tree,
  source: TreeSitterPieceTableInput,
  ranges: readonly TreeSitterRange[],
): void => {
  const handle = tree as TreeWithTextCallback
  if (typeof handle.textCallback !== 'function') return
  handle.textCallback = (index, _position, endIndex?: number) =>
    readInjectedInput(source, ranges, index, endIndex)
}

const canReuseMarkdownFence = (
  fence: ParsedLayer,
  planRanges: readonly TreeSitterRange[],
  reusableLayers: readonly ReusableLayer[],
  editRanges: readonly TreeSitterSyntaxRange[],
): boolean => {
  if (!canRebindTreeSource(fence.tree)) return false
  if (!rangesEqualWithPositions(fence.ranges, planRanges)) return false
  if (rangeIntersectsChangedRanges(planRanges[0]!, editRanges)) return false
  const descendantIds = new Set([fence.id])
  let grew = true
  while (grew) {
    grew = false
    for (const candidate of reusableLayers) {
      if (candidate.state !== 'available') continue
      if (!candidate.layer.parentId || !descendantIds.has(candidate.layer.parentId)) continue
      if (descendantIds.has(candidate.layer.id)) continue
      if (
        !languageDescriptors.has(candidate.layer.languageId) ||
        !canRebindTreeSource(candidate.layer.tree)
      )
        return false
      descendantIds.add(candidate.layer.id)
      grew = true
    }
  }
  return true
}

const carryMarkdownFenceDescendants = (
  layers: ParsedLayer[],
  rootFenceId: string,
  reusableLayers: readonly ReusableLayer[],
  source: TreeSitterPieceTableInput,
): void => {
  const carriedIds = new Set([rootFenceId])
  let progressed = true
  while (progressed) {
    progressed = false
    for (const reusable of reusableLayers) {
      if (reusable.state !== 'available') continue
      if (!reusable.layer.parentId || !carriedIds.has(reusable.layer.parentId)) continue
      if (!languageDescriptors.has(reusable.layer.languageId)) continue
      rebindReusedTreeSource(reusable.layer.tree, source, reusable.layer.ranges)
      reusable.state = 'consumed'
      layers.push(reusable.layer)
      carriedIds.add(reusable.layer.id)
      progressed = true
    }
  }
}

const rangesEqualWithPositions = (
  left: readonly TreeSitterRange[],
  right: readonly TreeSitterRange[],
): boolean =>
  left.length === right.length &&
  left.every((range, index) => {
    const other = right[index]
    return (
      other !== undefined &&
      range.startIndex === other.startIndex &&
      range.endIndex === other.endIndex &&
      range.startPosition.row === other.startPosition.row &&
      range.startPosition.column === other.startPosition.column &&
      range.endPosition.row === other.endPosition.row &&
      range.endPosition.column === other.endPosition.column
    )
  })

const parseMarkdownFence = async (
  plan: InjectionPlan,
  source: TreeSitterPieceTableInput,
  reusable: ReusableLayer | null,
  reservedIds: Set<string>,
  context: CancellationContext,
): Promise<ParsedLayer> => {
  const oldTree = reusable?.layer.tree ?? null
  try {
    const runtime = await ensureRuntime(plan.languageId)
    const identity = reusable?.layer ?? reserveInjectionPlanIdentity(plan, reservedIds)
    const tree = parseInjectedSource(runtime.parser, source, plan.ranges, oldTree, context)
    return { ...plan, id: identity.id, key: identity.key, tree }
  } finally {
    oldTree?.delete()
  }
}

const prepareMdxMarkdown = async (
  request: TreeSitterParseRequest | TreeSitterEditRequest,
  source: TreeSitterPieceTableInput,
  root: ParsedLayer,
): Promise<MarkdownDocument | undefined> => {
  if (request.languageId !== 'mdx') return undefined
  const support = await loadMarkdown()
  const document =
    markdownDocuments.get(request.runtimeSessionId)?.document ?? new support.MarkdownDocument()
  document.setText(
    support.markdownMdxSource(
      readTreeSitterInputRange(source, 0, source.length),
      root.tree.rootNode,
    ),
  )
  markdownDocuments.set(request.runtimeSessionId, {
    document,
    snapshotVersion: request.snapshotVersion,
  })
  return document
}

const appendMarkdownResult = (
  document: ParsedDocument,
  result: Writable<FlattenedDocument>,
  range: TreeSitterSyntaxRange,
): void => {
  if (!document.markdown) return
  const markdown = document.markdown
  const support = loadedMarkdown()
  result.records = {
    languageId: 'markdown',
    data: support.markdownRecords(markdown, range, (links) => {
      const hasReference = links.some(
        (link) =>
          readTreeSitterInputRange(document.source, link.endIndex - 1, link.endIndex) === ']',
      )
      if (!hasReference) return new Uint32Array()
      return (document.markdownDefinitions ??= support.markdownDefinitions(markdown, document.size))
    }),
  }
  appendItems(result.captures, support.markdownCaptures(markdown, range))
  appendItems(result.folds, support.markdownFolds(markdown, range))
}

const markdownSelection = (
  document: ParsedDocument,
  range: TreeSitterSelectionRange,
): TreeSitterSelectionRange => {
  const fence = document.layers.find((layer) => layerContainsSelection(layer, range))
  if (fence) return expandedRangeAt(fence.tree.rootNode, range)
  const records = document.markdown!.decorations(range.startIndex, range.endIndex + 1)
  let best = { startIndex: 0, endIndex: document.size }
  for (let index = 0; index < records.length; index += 4) {
    const startIndex = records[index]!,
      endIndex = records[index + 1]!
    if (startIndex > range.startIndex || endIndex < range.endIndex) continue
    if (startIndex === range.startIndex && endIndex === range.endIndex) continue
    if (endIndex - startIndex < best.endIndex - best.startIndex) best = { startIndex, endIndex }
  }
  return best
}

const parseDocument = async (
  request: TreeSitterParseRequest,
  source: TreeSitterPieceTableInput,
  requestId: number,
): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> =>
  runCancellableRequest(
    request,
    (context) => parseRequestedDocument(request, source, context),
    requestId,
  )

const parseRequestedDocument = async (
  request: TreeSitterParseRequest,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> => {
  if (request.resultMode === 'bootstrap') {
    viewportFirstSessions.add(request.runtimeSessionId)
    disposeBootstrap(request.runtimeSessionId)
    bootstrapDocuments.set(request.runtimeSessionId, {
      snapshotVersion: request.snapshotVersion,
      source: source.retain(),
      preview: null,
      edit: null,
    })
    return {
      ...parseAckResult(request, [], phaseTimings(context)),
      analysis: { kind: 'partial', coveredRange: { startIndex: 0, endIndex: 0 } },
    }
  }
  if (request.languageId === 'markdown') return parseMarkdownDocument(request, source, context)
  if (
    request.languageId === 'mdx' &&
    (markdownDocuments.get(request.runtimeSessionId)?.snapshotVersion ?? 0) >
      request.snapshotVersion
  )
    return undefined
  const runtime = await runAsyncWorkerPhase('load runtime', () => ensureRuntime(request.languageId))
  const parseStart = nowMs()
  const parsedDocument =
    (await reusableParsedDocument(request, source, context)) ??
    (await parseFullDocument(request, runtime, source, context))
  const parseMs = nowMs() - parseStart
  if (request.resultMode === 'parseOnly') {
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
  const result = await runAsyncWorkerPhase('flatten', () =>
    flattenDocument(
      parsedDocument,
      context,
      request.includeHighlights,
      request.includeCaptures ?? true,
    ),
  )
  assertNotCancelled(context)
  const queryMs = nowMs() - queryStart

  return {
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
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
    records: result.records,
    timings: phaseTimings(context).concat([
      { name: 'treeSitter.parse', durationMs: parseMs },
      { name: 'treeSitter.query', durationMs: queryMs },
    ]),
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
    if (!cached.missingLanguages.some((id) => resolveRegisteredLanguageAlias(id))) return cached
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
  const root = cached.layers[0]!
  const document = await parseParsedDocument({
    readOnly: cached.readOnly,
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    source: cached.source,
    rootLayer: { ...root, tree: root.tree.copy() },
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
}

const isCachedSnapshot = (documentId: string, snapshot: ParsedDocument): boolean =>
  documentCaches.get(documentId)?.snapshots.includes(snapshot) ?? false

const dropCachedDocument = (documentId: string, snapshot: ParsedDocument): void => {
  const cache = documentCaches.get(documentId)
  if (!cache) return

  const index = cache.snapshots.indexOf(snapshot)
  if (index === -1) return

  cache.snapshots.splice(index, 1)
  disposeCachedSnapshot(snapshot)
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
  try {
    const degraded: TreeSitterDegradedState[] = []
    const markdown = await prepareMdxMarkdown(request, source, rootLayer)
    parsedDocument = await parseParsedDocument({
      readOnly: request.readOnly === true,
      documentId: request.documentId,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      source,
      rootLayer,
      markdown,
      context,
      oldDocument: null,
      inputEdits: [],
      injectionRanges: null,
      degraded,
    })
    assertNotCancelled(context)
    assertRuntimeSessionActive(request.runtimeSessionId)
    replaceCachedDocument(request.runtimeSessionId, parsedDocument)
    disposeBootstrap(request.runtimeSessionId)
    return parsedDocument
  } catch (error) {
    if (parsedDocument) disposeCachedSnapshot(parsedDocument)
    else rootLayer.tree.delete()
    throw error
  }
}

const editDocument = async (
  request: TreeSitterEditRequest,
  source: TreeSitterPieceTableInput,
  requestId: number,
): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> =>
  runCancellableRequest(
    request,
    async (context) => {
      const cached = cachedDocumentForVersion(
        request.runtimeSessionId,
        request.languageId,
        request.previousSnapshotVersion,
      )
      if (cached?.readOnly) {
        assertNotCancelled(context)
        dropCachedDocument(request.runtimeSessionId, cached)
        return parseRequestedDocument(
          { ...request, type: 'parse', readOnly: false },
          source,
          context,
        )
      }
      if (request.languageId === 'markdown') return parseMarkdownDocument(request, source, context)
      if (
        request.languageId === 'mdx' &&
        (markdownDocuments.get(request.runtimeSessionId)?.snapshotVersion ?? 0) >
          request.snapshotVersion
      )
        return undefined
      const runtime = await runAsyncWorkerPhase('load runtime', () =>
        ensureRuntime(request.languageId),
      )
      if (!cached) return undefined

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
        changedRanges = edited.changedRanges
        invalidation = edited.invalidation
        parseMs = nowMs() - parseStart
        assertNotCancelled(context)
        assertRuntimeSessionActive(request.runtimeSessionId)
        replaceCachedDocument(request.runtimeSessionId, builtDocument)
        cachedNewDocument = true
        parsedDocument = builtDocument
      } catch (error) {
        if (!cachedNewDocument) {
          if (builtDocument) disposeCachedSnapshot(builtDocument)
          else rootTree?.delete()
        }
        throw error
      } finally {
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
      const result = await runAsyncWorkerPhase('flatten', () =>
        flattenDocument(
          parsedDocument,
          context,
          request.includeHighlights,
          request.includeCaptures ?? true,
        ),
      )
      assertNotCancelled(context)
      const queryMs = nowMs() - queryStart

      return {
        documentId: request.documentId,
        snapshotVersion: request.snapshotVersion,
        languageId: request.languageId,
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
        records: result.records,
        timings: phaseTimings(context).concat([
          { name: 'treeSitter.edit', durationMs: editMs },
          { name: 'treeSitter.parse', durationMs: parseMs },
          { name: 'treeSitter.query', durationMs: queryMs },
        ]),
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
  const markdown = await prepareMdxMarkdown(request, source, rootLayer)
  const parsedDocument = await runAsyncWorkerPhase('parse injections', () =>
    parseParsedDocument({
      readOnly: false,
      documentId: request.documentId,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      source,
      rootLayer,
      markdown,
      context,
      oldDocument,
      inputEdits: oldDocument ? edited.inputEdits : [],
      injectionRanges,
      layerInvalidationRanges,
      degraded: [],
    }),
  )
  const canEmitNarrowInvalidation =
    request.type === 'edit' &&
    request.resultMode === 'parseOnly' &&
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
  return { parsedDocument, changedRanges, invalidation }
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
  disposeBootstrap(request.runtimeSessionId)
  bootstrapDocuments.set(request.runtimeSessionId, {
    snapshotVersion: request.snapshotVersion,
    source: source.retain(),
    preview: null,
    edit: { parser, ...base, inputEdits: request.inputEdits },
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
  if (staged.snapshotVersion !== request.snapshotVersion) return null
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
  try {
    const { reusableTree, inputEdits } = edit
    // Evicted while the edit waited: its layers are then parsed anew rather than carried.
    const oldDocument = isCachedSnapshot(request.runtimeSessionId, edit.oldDocument)
      ? edit.oldDocument
      : null
    const rootLayer = rootLayerForTree(runtime, tree)
    const edited = { rootLayer, reusableTree, oldDocument, inputEdits }
    ;({ parsedDocument } = await parseEditedDocument(request, runtime, source, edited, context))
    assertNotCancelled(context)
    assertRuntimeSessionActive(request.runtimeSessionId)
    replaceCachedDocument(request.runtimeSessionId, parsedDocument)
    disposeBootstrap(request.runtimeSessionId)
    return parsedDocument
  } catch (error) {
    if (parsedDocument) disposeCachedSnapshot(parsedDocument)
    else tree.delete()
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
): Promise<TreeSitterRangeResult | undefined> => {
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

const queryDocumentRangeWithContext = async (
  request: TreeSitterRangeRequest,
  context: CancellationContext,
): Promise<TreeSitterRangeResult | undefined> => {
  // A parse of the same text again (injected grammars that have just loaded) replaces the snapshot
  // a paused query was reading. The query starts over on the replacement, a bounded number of times.
  for (let attempt = 0; ; attempt += 1) {
    const cached = cachedDocumentForVersion(
      request.runtimeSessionId,
      request.languageId,
      request.snapshotVersion,
    )
    if (!cached) return queryBootstrapRange(request, context)
    try {
      return await queryCachedDocumentRange(request, cached, context)
    } catch (error) {
      if (!(error instanceof RangeSnapshotReleased) || attempt >= RANGE_SNAPSHOT_RETRIES)
        throw error
    }
  }
}

const RANGE_SNAPSHOT_RETRIES = 2

const queryCachedDocumentRange = async (
  request: TreeSitterRangeRequest,
  cached: ParsedDocument,
  context: CancellationContext,
): Promise<TreeSitterRangeResult> => {
  const range = normalizedSyntaxRange(request.range, cached.size)
  const queryStart = nowMs()
  const result = await runAsyncWorkerPhase('flatten range', () =>
    flattenDocumentRange(cached, context, {
      range,
      includeHighlights: request.includeHighlights,
      includeCaptures: request.includeCaptures ?? true,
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
  ) => Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined>,
  requestId?: number,
): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> => {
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

const cancellationAnalysis = (
  context: CancellationContext,
): Extract<EditorSyntaxAnalysis, { kind: 'cancelled' }> => ({
  kind: 'cancelled',
  coveredRange: { startIndex: 0, endIndex: 0 },
  reason:
    context.isStale?.() || (context.flag && Atomics.load(context.flag, 0) === 1)
      ? 'superseded'
      : 'budget',
  elapsedMs: nowMs() - context.startedAt,
  budgetMs: context.budgetMs,
  timings: phaseTimings(context),
})

const parseAckResult = (
  request: Pick<
    TreeSitterParseRequest | TreeSitterEditRequest,
    'documentId' | 'languageId' | 'snapshotVersion'
  > & { readonly source?: TreeSitterParseRequest['source'] },
  changedRanges: readonly TreeSitterSyntaxRange[],
  timings: TreeSitterParseAckResult['timings'],
  degraded: readonly TreeSitterDegradedState[] = [],
  missingLanguages: readonly string[] = [],
  invalidation?: TreeSitterParseInvalidation,
): Extract<TreeSitterParseAckResult, { status: 'parsed' }> => ({
  documentId: request.documentId,
  snapshotVersion: request.snapshotVersion,
  languageId: request.languageId,
  status: 'parsed',
  source: request.source
    ? { identity: request.source.identity, point: request.source.point }
    : undefined,
  missingLanguages,
  changedRanges,
  invalidation,
  degraded,
  timings,
})

const treeChangedRanges = (oldTree: Tree, newTree: Tree): TreeSitterSyntaxRange[] =>
  oldTree
    .getChangedRanges(newTree)
    .map((range) => ({ startIndex: range.startIndex, endIndex: range.endIndex }))

const createCancellationContext = (
  cancellationBuffer: SharedArrayBuffer | undefined,
  budgetMs: number,
): CancellationContext => ({
  startedAt: nowMs(),
  budgetMs,
  measurements: new Map(),
  counts: new Map(),
  flag: cancellationBuffer ? new Int32Array(cancellationBuffer) : null,
})

const incrementCount = (context: CancellationContext, name: string, value: number): void => {
  context.counts?.set(name, (context.counts.get(name) ?? 0) + value)
}

const resultStatistics = (
  document: ParsedDocument,
  result: FlattenedDocument,
  context: CancellationContext,
  range?: TreeSitterSyntaxRange,
): Readonly<Record<string, number>> => ({
  layers: document.layers.length,
  rawCaptures: context.counts?.get('rawCaptures') ?? 0,
  uniqueCaptures: context.counts?.get('uniqueCaptures') ?? 0,
  duplicateCaptures:
    (context.counts?.get('rawCaptures') ?? 0) - (context.counts?.get('uniqueCaptures') ?? 0),
  tokens: result.tokensPacked?.starts.length ?? 0,
  transferredTokenBytes:
    (result.tokensPacked?.starts.byteLength ?? 0) +
    (result.tokensPacked?.ends.byteLength ?? 0) +
    (result.tokensPacked?.styleIds.byteLength ?? 0),
  rangeStart: range?.startIndex ?? 0,
  rangeEnd: range?.endIndex ?? document.size,
})

/** How much of the document an edit scanned for injections, in UTF-16 units. */
const editStatistics = (context: CancellationContext): Readonly<Record<string, number>> => ({
  injectionScanUnits: context.counts?.get('injectionScanUnits') ?? 0,
})

const measurePhase = <T>(context: CancellationContext, name: string, run: () => T): T => {
  const start = nowMs()
  try {
    return run()
  } finally {
    context.measurements?.set(name, (context.measurements.get(name) ?? 0) + nowMs() - start)
  }
}

const phaseTimings = (context: CancellationContext): TreeSitterParseResult['timings'] =>
  Array.from(context.measurements ?? [], ([name, durationMs]) => ({
    name: `treeSitter.${name}`,
    durationMs,
  }))

const runWorkerPhase = <T>(phase: string, run: () => T): T => {
  try {
    return run()
  } catch (error) {
    throw workerPhaseError(phase, error)
  }
}

const runAsyncWorkerPhase = async <T>(phase: string, run: () => Promise<T>): Promise<T> => {
  try {
    return await run()
  } catch (error) {
    throw workerPhaseError(phase, error)
  }
}

const runOptionalWorkerPhase = <T>(
  phase: string,
  fallback: T,
  degraded: TreeSitterDegradedState[],
  run: () => T,
): T => {
  try {
    return run()
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled) throw error

    recordOptionalWorkerPhaseFailure(phase, error, degraded, 'optional-phase-failed')
    return fallback
  }
}

const runOptionalAsyncWorkerPhase = async <T>(
  phase: string,
  fallback: T,
  degraded: TreeSitterDegradedState[],
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run()
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled) throw error
    recordOptionalWorkerPhaseFailure(phase, error, degraded, 'optional-phase-failed')
    return fallback
  }
}

const workerPhaseError = (phase: string, error: unknown): Error => {
  if (error instanceof SyntaxRequestCancelled) return error

  const message = `Tree-sitter ${phase} failed: ${createErrorMessage(error)}`
  const nextError = new Error(message)
  if (error instanceof Error) {
    nextError.name = error.name
    nextError.stack = error.stack
  }

  return nextError
}

const recordOptionalWorkerPhaseFailure = (
  phase: string,
  error: unknown,
  degraded: TreeSitterDegradedState[],
  kind: TreeSitterDegradedState['kind'],
): void => {
  const message = createErrorMessage(error)
  degraded.push({ kind, phase, message })
  console.warn(`[tree-sitter-worker] optional phase failed: ${phase}: ${message}`)
}

const sourceTag = (
  source: TreeSitterPieceTableInput,
): NonNullable<TreeSitterParseResult['source']> => ({
  identity: source.read.identity,
  point: source.read.point,
})

const disposeBootstrap = (runtimeSessionId: string): void => {
  const staged = bootstrapDocuments.get(runtimeSessionId)
  if (!staged) return
  if (staged.preview) disposeCachedSnapshot(staged.preview)
  if (staged.edit) disposeStagedEdit(staged.edit)
  staged.source.dispose()
  bootstrapDocuments.delete(runtimeSessionId)
}

const disposeStagedEdit = (edit: StagedEdit): void => {
  edit.parser.delete()
  edit.reusableTree.delete()
}

// Slices yield through a posted message: nested zero-delay timeouts are clamped to 4 ms after five levels,
// which left the worker idle a third of the time between 8 ms parse slices. A message is still a
// macrotask, so requests and cancellations queued meanwhile run between slices.
const pendingYields: (() => void)[] = []
let yieldChannel: MessageChannel | null = null
const yieldWorker = (): Promise<void> =>
  new Promise((resolve) => {
    if (!yieldChannel) {
      yieldChannel = new MessageChannel()
      yieldChannel.port1.onmessage = () => pendingYields.shift()?.()
      // Node keeps a port with a listener alive; the worker's lifetime is its owner's decision.
      ;(yieldChannel.port1 as { unref?: () => void }).unref?.()
      ;(yieldChannel.port2 as { unref?: () => void }).unref?.()
    }
    pendingYields.push(resolve)
    yieldChannel.port2.postMessage(null)
  })

const parseCompleteRoot = async (
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
): Promise<ParsedLayer> =>
  rootLayerForTree(runtime, await parseTreeSlices(runtime, source, context, { phase: 'parseRoot' }))

const parseTreeSlices = async (
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
  options: {
    readonly phase: 'parseRoot' | 'parseInjection'
    readonly oldTree?: Tree | null
    readonly ranges?: readonly TreeSitterRange[]
  },
): Promise<Tree> => {
  const ranges = options.ranges ? Array.from(options.ranges) : undefined
  const input = (index: number, _position?: unknown, endIndex?: number) =>
    ranges
      ? readInjectedInput(source, ranges, index, endIndex)
      : readTreeSitterPieceTableInput(source, index, endIndex)
  return parseTreeInput(runtime.language, input, context, { ...options, ranges })
}

const parseTreeInput = async (
  language: Language,
  input: (index: number) => string | undefined,
  context: CancellationContext,
  options: TreeSliceOptions,
): Promise<Tree> => {
  const parser = new Parser()
  try {
    parser.setLanguage(language)
    return await resumeTreeSlices(parser, input, context, options)
  } finally {
    parser.delete()
  }
}

type TreeSliceOptions = {
  readonly phase: 'parseRoot' | 'parseInjection'
  readonly oldTree?: Tree | null
  readonly ranges?: TreeSitterRange[]
}

const resumeTreeSlices = async (
  parser: Parser,
  input: (index: number) => string | undefined,
  context: CancellationContext,
  options: TreeSliceOptions,
): Promise<Tree> => {
  for (;;) {
    assertNotCancelled(context)
    const tree = parseTreeSlice(parser, input, context, options)
    incrementCount(context, options.phase === 'parseRoot' ? 'parseSlices' : 'injectionSlices', 1)
    if (tree) return tree
    assertNotCancelled(context)
    await yieldWorker()
  }
}

const parseTreeSlice = (
  parser: Parser,
  input: (index: number) => string | undefined,
  context: CancellationContext,
  options: TreeSliceOptions,
): Tree | null => {
  const started = nowMs()
  return measurePhase(context, options.phase, () =>
    parser.parse(input, options.oldTree ?? null, {
      includedRanges: options.ranges,
      progressCallback: () => isCancelled(context) || nowMs() - started >= 8,
    }),
  )
}

const parseBootstrapPreview = (
  request: TreeSitterRangeRequest,
  completeSource: TreeSitterPieceTableInput,
  runtime: Runtime,
  end: number,
  context: CancellationContext,
): BootstrapPreview => {
  const source = limitTreeSitterInput(completeSource, end)
  let root: ParsedLayer | null = null
  try {
    root = measurePhase(context, 'bootstrapRoot', () =>
      parseRootLayer(runtime, source, null, context),
    )
    return {
      readOnly: true,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      source: source.retain(),
      layers: [root],
      degraded: [],
      missingLanguages: [],
      size: source.length,
      lastUsed: nextUse++,
    }
  } catch (error) {
    root?.tree.delete()
    throw error
  } finally {
    source.dispose()
  }
}

// Source parsed past the requested range, so that constructs which are still open at its end
// (parameter lists, generics, JSX) see the text that settles them. 16K units costs about 3 ms.
const BOOTSTRAP_LOOKAHEAD_UNITS = 16_384

// After the full lookahead, the cut moves on to the next line end when one is near. A cut inside a
// string or comment can make recovery wrap everything before it in one ERROR node; a cut between
// lines leaves a MISSING delimiter at the cut.
const BOOTSTRAP_LINE_END_SEARCH_UNITS = 4096

const bootstrapPreviewEnd = (source: TreeSitterPieceTableInput, rangeEnd: number): number => {
  const prefixEnd = Math.min(source.length, TREE_SITTER_BOOTSTRAP_UNITS)
  const end = Math.min(prefixEnd, rangeEnd + BOOTSTRAP_LOOKAHEAD_UNITS)
  const limit = Math.min(prefixEnd, end + BOOTSTRAP_LINE_END_SEARCH_UNITS)
  if (limit <= end) return end
  const newline = readTreeSitterInputRange(source, end, limit).indexOf('\n')
  return newline === -1 ? end : end + newline + 1
}

// The lookahead to fall back on near the end of the prefix, where the full one does not fit. The
// prefix limit can fall inside a comment or string that a cut this close to the range stops short of.
const BOOTSTRAP_SHORT_LOOKAHEAD_UNITS = 4096

/** Where to cut the prefix for a range that ends at `rangeEnd`, most lookahead first. */
const bootstrapPreviewEnds = (
  source: TreeSitterPieceTableInput,
  rangeEnd: number,
): readonly number[] => {
  const prefixEnd = Math.min(source.length, TREE_SITTER_BOOTSTRAP_UNITS)
  const end = bootstrapPreviewEnd(source, rangeEnd)
  if (rangeEnd + BOOTSTRAP_LOOKAHEAD_UNITS <= prefixEnd) return [end]
  const shortEnd = Math.min(prefixEnd, rangeEnd + BOOTSTRAP_SHORT_LOOKAHEAD_UNITS)
  return shortEnd < end ? [end, shortEnd] : [end]
}

type StagedBootstrap = NonNullable<ReturnType<typeof bootstrapDocuments.get>>

/**
 * The staged preview cut at `end`: one already parsed that far or further, or exactly that far
 * when `exact` is set. Null when the document was replaced during the parse.
 */
const stageBootstrapPreview = (
  staged: StagedBootstrap,
  request: TreeSitterRangeRequest,
  runtime: Runtime,
  cut: { readonly end: number; readonly exact: boolean },
  context: CancellationContext,
): BootstrapPreview | null => {
  const cached = staged.preview
  if (cached && (cut.exact ? cached.size === cut.end : cached.size >= cut.end)) return cached
  const preview = parseBootstrapPreview(request, staged.source, runtime, cut.end, context)
  if (bootstrapDocuments.get(request.runtimeSessionId) !== staged) {
    disposeCachedSnapshot(preview)
    return null
  }
  if (cached) disposeCachedSnapshot(cached)
  staged.preview = preview
  return preview
}

/**
 * A preview that agrees with the complete tree inside `range`, or null to wait for that tree.
 * Near the end of the prefix a second, shorter cut is tried before waiting.
 */
const settledBootstrapPreview = (
  staged: StagedBootstrap,
  request: TreeSitterRangeRequest,
  runtime: Runtime,
  range: TreeSitterSyntaxRange,
  context: CancellationContext,
): BootstrapPreview | null => {
  const [end, shortEnd] = bootstrapPreviewEnds(staged.source, request.range.endIndex)
  if (end === undefined) return null
  const preview = stageBootstrapPreview(staged, request, runtime, { end, exact: false }, context)
  if (!preview) return null
  if (!bootstrapPreviewUnsettled(preview, range, staged.source.length)) return preview
  if (shortEnd === undefined) return null
  const cut = { end: shortEnd, exact: true }
  const short = stageBootstrapPreview(staged, request, runtime, cut, context)
  if (!short || bootstrapPreviewUnsettled(short, range, staged.source.length)) return null
  return short
}

/** Whether the preview may disagree with the complete tree inside `range`. */
const bootstrapPreviewUnsettled = (
  preview: BootstrapPreview,
  range: TreeSitterSyntaxRange,
  sourceLength: number,
): boolean => {
  // Cutting the source almost always leaves an error at the cut, past the requested range.
  // Recovery that reinterprets earlier tokens wraps them in an ERROR node, so with the full
  // lookahead parsed, only an error between the start of the source and the end of the range
  // puts the range in doubt: the range is then what a prefix with nothing wrong up to its end
  // reads, the rule for a first screen that starts at offset zero. An error above a range that
  // starts lower down counts too; it can be the opener of a block comment or string that runs past
  // the cut, whose recovery reads the range as code.
  // Text past the cut can still change how a token in the range reads (an arrow's `=>` after a
  // parameter list longer than the lookahead, a call's `(` after a long run of blank lines), as it
  // could for an error-free prefix; the complete analysis replaces the preview when it lands.
  const lookaheadEnd = Math.min(sourceLength, range.endIndex + BOOTSTRAP_LOOKAHEAD_UNITS)
  const fromStart = { startIndex: 0, endIndex: range.endIndex }
  if (preview.size >= lookaheadEnd)
    return preview.layers.some((layer) => mergeRangeHasErrors(layer.tree.rootNode, fromStart))
  // Near the end of the prefix there is less lookahead than that, and recovery in a tree cut that
  // close can reinterpret tokens before its error. Any error then waits for the complete tree.
  return preview.layers.some((layer) => layer.tree.rootNode.hasError)
}

const queryBootstrapRange = async (
  request: TreeSitterRangeRequest,
  context: CancellationContext,
): Promise<TreeSitterRangeResult | undefined> => {
  const staged = bootstrapDocuments.get(request.runtimeSessionId)
  if (!staged || staged.snapshotVersion !== request.snapshotVersion) return undefined
  // A prefix preserves the grammar's entry state. Distant ranges wait for the complete tree.
  if (request.range.endIndex > TREE_SITTER_BOOTSTRAP_UNITS) return undefined
  const runtime = await ensureRuntime(request.languageId)
  assertRuntimeSessionActive(request.runtimeSessionId)
  if (bootstrapDocuments.get(request.runtimeSessionId) !== staged) return undefined
  const range = normalizedSyntaxRange(request.range, staged.source.length)
  const preview = settledBootstrapPreview(staged, request, runtime, range, context)
  if (!preview) return undefined
  const result = await flattenDocumentRange(preview, context, {
    range,
    includeHighlights: request.includeHighlights,
    includeCaptures: request.includeCaptures ?? true,
  })
  assertNotCancelled(context)
  return {
    ...result,
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    range,
    source: sourceTag(staged.source),
    analysis: { kind: 'partial', coveredRange: { startIndex: 0, endIndex: preview.size } },
    folds: [],
    errors: [],
    brackets: [],
    injections: [],
    missingLanguages: preview.missingLanguages,
    statistics: {
      ...resultStatistics(preview, result, context, range),
      bootstrapUnits: preview.size,
    },
    timings: phaseTimings(context),
  }
}

const parseSource = (
  parser: Parser,
  source: TreeSitterPieceTableInput,
  oldTree: Tree | null,
  context: CancellationContext,
): Tree => {
  const tree = parser.parse(
    (index, _position, endIndex?: number) => readTreeSitterPieceTableInput(source, index, endIndex),
    oldTree,
    {
      progressCallback: () => isCancelled(context),
    },
  )
  if (tree) return tree
  parser.reset()
  if (isCancelled(context)) throw new SyntaxRequestCancelled()
  throw new Error('Tree-sitter parse returned no tree')
}

type ParseParsedDocumentOptions = {
  readonly readOnly: boolean
  readonly markdown?: MarkdownDocument
  readonly documentId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly source: TreeSitterPieceTableInput
  readonly rootLayer: ParsedLayer
  readonly context: CancellationContext
  readonly oldDocument: ParsedDocument | null
  readonly inputEdits: readonly TreeSitterEditRequest['inputEdits'][number][]
  // Grows as reparsed layers report their own changed ranges, so their children are found too.
  readonly injectionRanges: TreeSitterSyntaxRange[] | null
  readonly layerInvalidationRanges?: TreeSitterSyntaxRange[]
  readonly degraded: TreeSitterDegradedState[]
}

type PendingInjectionPlan = Omit<InjectionPlan, 'id' | 'key'> & {
  readonly patternIndex: number
}

type InjectionGroup = Omit<PendingInjectionPlan, 'kind' | 'patternIndex' | 'ranges'> & {
  ranges: TreeSitterRange[]
}

type ReusableLayer = {
  readonly layer: ParsedLayer
  /** The edits left its text and the column it starts at as they were; see `keepsLayerShape`. */
  readonly keepsShape: boolean
  state: 'available' | 'consumed'
}

type ParseInjectionContext = ParseParsedDocumentOptions & {
  readonly reusableLayers: ReusableLayer[]
  readonly missingLanguages: Set<string>
  readonly reservedLayerIds: Set<string>
}

const parseRootLayer = (
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  oldTree: Tree | null,
  context: CancellationContext,
): ParsedLayer => {
  return rootLayerForTree(runtime, parseSource(runtime.parser, source, oldTree, context))
}

const rootLayerForTree = (runtime: Runtime, tree: Tree): ParsedLayer => {
  return {
    id: 'root',
    key: 'root',
    kind: 'root',
    parentId: null,
    parentLanguageId: null,
    languageId: runtime.descriptor.id,
    depth: 0,
    tree,
    ranges: [rangeForNode(tree.rootNode)],
  }
}

const recordAvailableReusableLayerRanges = (
  reusableLayers: readonly ReusableLayer[],
  layerInvalidationRanges: TreeSitterSyntaxRange[],
): void => {
  for (const reusable of reusableLayers) {
    if (reusable.state !== 'available') continue
    recordLayerRanges(layerInvalidationRanges, reusable.layer.ranges)
  }
}

const parseParsedDocument = async (
  options: ParseParsedDocumentOptions,
): Promise<ParsedDocument> => {
  const reusableLayers = prepareReusableLayers(options.oldDocument, options.inputEdits)
  const context: ParseInjectionContext = {
    ...options,
    reusableLayers,
    missingLanguages: new Set(),
    reservedLayerIds: reservedLayerIds(options.rootLayer, reusableLayers),
  }

  const parsedLayers: ParsedLayer[] = []
  try {
    await appendInjectionLayers(parsedLayers, options.rootLayer, context)
    if (options.injectionRanges) {
      await appendCarriedLayers(parsedLayers, context)
    }
    if (options.layerInvalidationRanges) {
      recordAvailableReusableLayerRanges(reusableLayers, options.layerInvalidationRanges)
    }
    const layers = orderParsedLayers(options.rootLayer, parsedLayers)

    return {
      readOnly: options.readOnly,
      markdown: options.markdown,
      snapshotVersion: options.snapshotVersion,
      languageId: options.languageId,
      source: options.source.retain(),
      layers,
      degraded: options.degraded,
      missingLanguages: [...context.missingLanguages],
      size: options.source.length,
      lastUsed: nextUse++,
    }
  } catch (error) {
    for (const layer of parsedLayers) disposeLayer(layer)
    throw error
  } finally {
    disposeAvailableReusableLayers(reusableLayers)
  }
}

const prepareReusableLayers = (
  oldDocument: ParsedDocument | null,
  inputEdits: ParseParsedDocumentOptions['inputEdits'],
): ReusableLayer[] => {
  if (!oldDocument) return []

  const reusableLayers: ReusableLayer[] = []
  try {
    for (const layer of oldDocument.layers) {
      appendReusableLayer(reusableLayers, layer, inputEdits)
    }

    return reusableLayers
  } catch (error) {
    for (const reusable of reusableLayers) reusable.layer.tree.delete()
    throw error
  }
}

const appendReusableLayer = (
  reusableLayers: ReusableLayer[],
  layer: ParsedLayer,
  inputEdits: ParseParsedDocumentOptions['inputEdits'],
): void => {
  if (layer.kind === 'root') return

  if (isStrictlyBeforeEdits(layer.ranges, inputEdits)) {
    reusableLayers.push({
      layer: { ...layer, tree: layer.tree.copy() },
      keepsShape: true,
      state: 'available',
    })
    return
  }

  const tree = editReusableTree(layer.tree, inputEdits)
  reusableLayers.push({
    layer: { ...layer, tree, ranges: tree.getIncludedRanges() },
    keepsShape: keepsLayerShape(layer.ranges, inputEdits),
    state: 'available',
  })
}

/**
 * Whether every edit comes after the layer or ends on a row above its first. Its text and the
 * column it starts at are then unchanged, and its edited tree is the tree a fresh parse builds,
 * moved. An edit on the layer's first row moves that column, which an indentation-sensitive
 * scanner reads, so that layer is reparsed. Edits are checked in the old text's coordinates
 * only: each must end before the one applied ahead of it.
 */
const keepsLayerShape = (
  ranges: readonly TreeSitterRange[],
  edits: ParseParsedDocumentOptions['inputEdits'],
): boolean => {
  const first = ranges[0]
  if (!first) return false
  const end = maxRangeEndIndex(ranges)
  let previousStart = Number.POSITIVE_INFINITY
  for (const edit of edits) {
    if (edit.oldEndIndex > previousStart) return false
    previousStart = edit.startIndex
    if (edit.startIndex > end) continue
    if (edit.oldEndPosition.row >= first.startPosition.row) return false
  }
  return true
}

const isStrictlyBeforeEdits = (
  ranges: readonly TreeSitterRange[],
  edits: readonly TreeSitterEditRequest['inputEdits'][number][],
): boolean => {
  if (edits.length === 0 || ranges.length === 0) return false
  let maxEnd = 0
  for (const range of ranges) {
    if (range.endIndex > maxEnd) maxEnd = range.endIndex
  }
  return edits.every((edit) => maxEnd < edit.startIndex)
}

const reservedLayerIds = (
  rootLayer: ParsedLayer,
  reusableLayers: readonly ReusableLayer[],
): Set<string> => {
  const ids = new Set([rootLayer.id])
  for (const reusable of reusableLayers) ids.add(reusable.layer.id)
  return ids
}

const appendInjectionLayers = async (
  layers: ParsedLayer[],
  parent: ParsedLayer,
  options: ParseInjectionContext,
): Promise<void> => {
  const runtime = await ensureRuntime(parent.languageId)
  const plans = await runOptionalAsyncWorkerPhase('find injections', [], options.degraded, () =>
    findInjections(parent, runtime, options.source, options.context, options.injectionRanges),
  )

  for (const plan of plans) {
    if (isNonProgressingInjection(plan, parent, layers, options.rootLayer)) continue
    if (parent.depth >= MAX_INJECTION_DEPTH) {
      options.degraded.push({
        kind: 'injection-failed',
        phase: 'parse injection',
        message: 'Injection nesting exceeds the supported depth.',
      })
      break
    }
    if (!languageDescriptors.has(plan.languageId)) {
      options.missingLanguages.add(plan.languageId)
      continue
    }
    try {
      const layer = await parseInjectionLayer(plan, options)
      layers.push(layer)
      // Full-parent nested rediscovery: any reparsed non-root parent scans its full span so
      // nested injections in untouched segments of a reparsed combined parent are never carried stale.
      await appendInjectionLayers(layers, layer, { ...options, injectionRanges: null })
    } catch (error) {
      if (error instanceof SyntaxRequestCancelled) throw error
      if (options.layerInvalidationRanges) {
        recordLayerRanges(options.layerInvalidationRanges, plan.ranges)
      }
      recordOptionalWorkerPhaseFailure(
        'parse injection',
        error,
        options.degraded,
        'injection-failed',
      )
    }
  }
}

const isNonProgressingInjection = (
  plan: InjectionPlan,
  parent: ParsedLayer,
  layers: readonly ParsedLayer[],
  root: ParsedLayer,
): boolean => {
  let ancestor: ParsedLayer | undefined = parent
  while (ancestor) {
    if (ancestor.languageId === plan.languageId && rangesEqual(ancestor.ranges, plan.ranges))
      return true
    const parentId: string | null = ancestor.parentId
    if (parentId === null) return false
    ancestor = parentId === root.id ? root : layers.find((layer) => layer.id === parentId)
  }
  return false
}

const rangesEqual = (
  left: readonly TreeSitterRange[],
  right: readonly TreeSitterRange[],
): boolean =>
  left.length === right.length &&
  left.every(
    (range, index) =>
      range.startIndex === right[index]?.startIndex && range.endIndex === right[index]?.endIndex,
  )

const parseInjectionLayer = async (
  plan: InjectionPlan,
  options: ParseInjectionContext,
): Promise<ParsedLayer> => {
  const runtime = await ensureRuntime(plan.languageId)
  const reusable = takeReusableLayer(options.reusableLayers, plan)
  if (reusable && options.layerInvalidationRanges) {
    recordLayerRanges(options.layerInvalidationRanges, reusable.layer.ranges)
  }
  const resolvedPlan = resolveInjectionPlan(plan, reusable, options)
  const oldTree = reusable?.layer.tree ?? null

  try {
    const tree = options.context.yieldParsing
      ? await parseTreeSlices(runtime, options.source, options.context, {
          phase: 'parseInjection',
          oldTree,
          ranges: resolvedPlan.ranges,
        })
      : measurePhase(options.context, 'parseInjection', () =>
          parseInjectedSource(
            runtime.parser,
            options.source,
            resolvedPlan.ranges,
            oldTree,
            options.context,
          ),
        )
    recordLayerChanges(options.injectionRanges, resolvedPlan.ranges, oldTree, tree)
    if (options.layerInvalidationRanges) {
      recordLayerRanges(options.layerInvalidationRanges, resolvedPlan.ranges)
    }
    return { ...resolvedPlan, tree }
  } finally {
    oldTree?.delete()
  }
}

const recordLayerRanges = (
  target: TreeSitterSyntaxRange[],
  ranges: readonly TreeSitterRange[],
): void => {
  if (ranges.length === 0) return
  for (const range of ranges) {
    target.push({ startIndex: range.startIndex, endIndex: range.endIndex })
  }
  target.push(rangeSpan(ranges))
}

const recordLayerChanges = (
  injectionRanges: TreeSitterSyntaxRange[] | null,
  ranges: readonly TreeSitterRange[],
  oldTree: Tree | null,
  tree: Tree,
): void => {
  if (!injectionRanges) return
  if (!oldTree) {
    injectionRanges.push(rangeSpan(ranges))
    return
  }
  appendItems(injectionRanges, enclosingRanges(treeChangedRanges(oldTree, tree), [oldTree, tree]))
}

// Changed ranges miss structure that moved without its first node changing: deleting a fence's
// opening leaves the heading it becomes as the only change, and the fence's content turns into a
// paragraph unreported. Each range grows to the smallest named node holding it in either tree.
// When that node is the root and every injection match stays inside one root child, the range
// grows to the root children it touches instead: a range across two top-level statements would
// otherwise rescan the whole document.
const enclosingRanges = (
  ranges: readonly TreeSitterSyntaxRange[],
  trees: readonly Tree[],
  matchesStayInRootChildren = false,
): TreeSitterSyntaxRange[] =>
  ranges.map((range) => {
    let { startIndex, endIndex } = range
    for (const tree of trees) {
      const span = enclosingSpan(tree.rootNode, range, matchesStayInRootChildren)
      if (!span) continue
      startIndex = Math.min(startIndex, span.startIndex)
      endIndex = Math.max(endIndex, span.endIndex)
    }
    return { startIndex, endIndex }
  })

const enclosingSpan = (
  root: Node,
  range: TreeSitterSyntaxRange,
  matchesStayInRootChildren: boolean,
): TreeSitterSyntaxRange | null => {
  const node = root.namedDescendantForIndex(range.startIndex, range.endIndex)
  if (!node) return null
  if (!matchesStayInRootChildren || node.id !== root.id) return node
  const first = root.firstChildForIndex(range.startIndex)
  if (!first) return null
  const last = root.firstChildForIndex(Math.max(range.startIndex, range.endIndex - 1)) ?? first
  return { startIndex: first.startIndex, endIndex: Math.max(range.endIndex, last.endIndex) }
}

const enclosingRootChildren = (
  ranges: readonly TreeSitterSyntaxRange[],
  trees: readonly Tree[],
): TreeSitterSyntaxRange[] =>
  ranges.map((range) => {
    let { startIndex, endIndex } = range
    for (const tree of trees) {
      const root = tree.rootNode
      const first = root.firstChildForIndex(range.startIndex)
      if (!first) {
        const tail = root.lastChild
        if (tail) {
          startIndex = Math.min(startIndex, tail.startIndex)
          endIndex = Math.max(endIndex, tail.endIndex)
        } else {
          startIndex = 0
          endIndex = Math.max(endIndex, root.endIndex)
        }
        continue
      }
      const last =
        root.firstChildForIndex(Math.max(range.startIndex, range.endIndex - 1)) ??
        root.lastChild ??
        first
      startIndex = Math.min(startIndex, first.startIndex)
      endIndex = Math.max(endIndex, last.endIndex)
    }
    return { startIndex, endIndex }
  })

const mergeWorkerSyntaxRanges = (
  ranges: readonly TreeSitterSyntaxRange[],
  length: number,
): TreeSitterSyntaxRange[] => {
  const clamped: TreeSitterSyntaxRange[] = []
  for (const range of ranges) {
    const startIndex = Math.max(0, Math.min(range.startIndex, length))
    const endIndex = Math.max(startIndex, Math.min(range.endIndex, length))
    if (endIndex > startIndex) clamped.push({ startIndex, endIndex })
  }
  clamped.sort(
    (left, right) => left.startIndex - right.startIndex || left.endIndex - right.endIndex,
  )
  const merged: TreeSitterSyntaxRange[] = []
  for (const current of clamped) {
    const previous = merged.at(-1)
    if (!previous || current.startIndex > previous.endIndex) {
      merged.push(current)
      continue
    }
    merged[merged.length - 1] = {
      startIndex: previous.startIndex,
      endIndex: Math.max(previous.endIndex, current.endIndex),
    }
  }
  return merged
}

const sameDegradedStates = (
  left: readonly TreeSitterDegradedState[],
  right: readonly TreeSitterDegradedState[],
): boolean =>
  left.length === right.length &&
  left.every(
    (entry, index) =>
      entry.kind === right[index]?.kind &&
      entry.phase === right[index]?.phase &&
      entry.message === right[index]?.message,
  )

const injectionScopes = new WeakMap<Runtime, boolean>()
const allQueryScopes = new WeakMap<Runtime, boolean>()

/** Whether the language's injection matches each stay inside one child of `root`. */
const runtimeInjectionsStayInRootChildren = (runtime: Runtime, root: Node): boolean => {
  const known = injectionScopes.get(runtime)
  if (known !== undefined) return known
  try {
    const query = ensureQuery(runtime, 'injection')
    const source = runtime.descriptor.injectionQuerySource ?? ''
    const stays = query === null || injectionsStayInRootChildren(query, source, root.type)
    injectionScopes.set(runtime, stays)
    return stays
  } catch {
    injectionScopes.set(runtime, false)
    return false
  }
}

/** Whether highlight, fold, and injection queries all stay inside one child of `root`. */
const runtimeQueriesStayInRootChildren = (runtime: Runtime, root: Node): boolean => {
  const known = allQueryScopes.get(runtime)
  if (known !== undefined) return known
  try {
    const rootType = root.type
    const highlightQuery = ensureQuery(runtime, 'highlight')
    const foldQuery = ensureQuery(runtime, 'fold')
    const stays =
      runtimeInjectionsStayInRootChildren(runtime, root) &&
      (highlightQuery === null ||
        injectionsStayInRootChildren(
          highlightQuery,
          runtime.descriptor.highlightQuerySource ?? '',
          rootType,
        )) &&
      (foldQuery === null ||
        injectionsStayInRootChildren(foldQuery, runtime.descriptor.foldQuerySource ?? '', rootType))
    allQueryScopes.set(runtime, stays)
    return stays
  } catch {
    allQueryScopes.set(runtime, false)
    return false
  }
}

/** Each edit's inserted text in the final document, widened by one unit to catch adjacency. */
const editedRanges = (
  edits: readonly TreeSitterEditRequest['inputEdits'][number][],
  length: number,
): TreeSitterSyntaxRange[] => {
  const ranges: TreeSitterSyntaxRange[] = []
  for (const edit of edits) {
    for (let index = 0; index < ranges.length; index += 1) {
      ranges[index] = rangeAfterEdit(ranges[index]!, edit)
    }
    ranges.push({ startIndex: edit.startIndex, endIndex: edit.newEndIndex })
  }
  return ranges.map((range) => ({
    startIndex: Math.max(0, range.startIndex - 1),
    endIndex: Math.min(length, range.endIndex + 1),
  }))
}

const rangeAfterEdit = (
  range: TreeSitterSyntaxRange,
  edit: TreeSitterEditRequest['inputEdits'][number],
): TreeSitterSyntaxRange => ({
  startIndex: indexAfterEdit(range.startIndex, edit, edit.startIndex),
  endIndex: indexAfterEdit(range.endIndex, edit, edit.newEndIndex),
})

const indexAfterEdit = (
  index: number,
  edit: TreeSitterEditRequest['inputEdits'][number],
  inside: number,
): number => {
  if (index <= edit.startIndex) return index
  if (index >= edit.oldEndIndex) return index + edit.newEndIndex - edit.oldEndIndex
  return inside
}

const takeReusableLayer = (
  reusableLayers: readonly ReusableLayer[],
  plan: InjectionPlan,
): ReusableLayer | null => {
  const reusable =
    reusableLayers.find((candidate) => reusableLayerOverlapsPlan(candidate, plan)) ??
    reusableLayers.find((candidate) => reusableCombinedLayerMatchesPlan(candidate, plan)) ??
    null
  if (!reusable) return null

  reusable.state = 'consumed'
  return reusable
}

const reusableLayerOverlapsPlan = (reusable: ReusableLayer, plan: InjectionPlan): boolean => {
  if (!reusableLayerMatchesPlan(reusable, plan)) return false
  return rangesOverlap(reusable.layer.ranges, plan.ranges)
}

const reusableCombinedLayerMatchesPlan = (
  reusable: ReusableLayer,
  plan: InjectionPlan,
): boolean => {
  if (plan.kind !== 'combined-injection') return false
  if (!reusableLayerMatchesPlan(reusable, plan)) return false
  return reusable.layer.key === plan.key
}

const reusableLayerMatchesPlan = (reusable: ReusableLayer, plan: InjectionPlan): boolean => {
  if (reusable.state !== 'available') return false
  if (reusable.layer.kind !== plan.kind) return false
  if (reusable.layer.languageId !== plan.languageId) return false
  return reusable.layer.parentId === plan.parentId
}

const resolveInjectionPlan = (
  plan: InjectionPlan,
  reusable: ReusableLayer | null,
  options: ParseInjectionContext,
): InjectionPlan => {
  if (!reusable) return reserveInjectionPlanIdentity(plan, options.reservedLayerIds)

  // Full discovery (`injectionRanges === null`) is authoritative: do not merge obsolete
  // ranges back from `reusable.layer.ranges`, while still reusing its tree and identity.
  const ranges =
    options.injectionRanges === null
      ? plan.ranges.slice()
      : mergedCombinedRanges(plan, reusable.layer.ranges, options.injectionRanges, options.source)
  return { ...plan, id: reusable.layer.id, key: reusable.layer.key, ranges }
}

const reserveInjectionPlanIdentity = (
  plan: InjectionPlan,
  reservedIds: Set<string>,
): InjectionPlan => {
  if (!reservedIds.has(plan.id)) {
    reservedIds.add(plan.id)
    return plan
  }

  let ordinal = 1
  while (reservedIds.has(`${plan.id}:new-${ordinal}`)) ordinal += 1

  const id = `${plan.id}:new-${ordinal}`
  reservedIds.add(id)
  return { ...plan, id, key: id }
}

const mergedCombinedRanges = (
  plan: InjectionPlan,
  reusableRanges: readonly TreeSitterRange[],
  changedRanges: readonly TreeSitterSyntaxRange[],
  source: TreeSitterPieceTableInput,
): TreeSitterRange[] => {
  if (plan.kind !== 'combined-injection') return [...plan.ranges]

  const ranges = rangesWithoutBridgeNewlines(plan.ranges, source)
  const reusableContentRanges = rangesWithoutBridgeNewlines(reusableRanges, source)
  for (const range of reusableContentRanges) {
    if (rangeIntersectsChangedRanges(range, changedRanges)) continue
    appendUniqueRange(ranges, range)
  }

  return rangesWithBridgeNewlines(sortRanges(ranges), source)
}

const rangesWithoutBridgeNewlines = (
  ranges: readonly TreeSitterRange[],
  source: TreeSitterPieceTableInput,
): TreeSitterRange[] =>
  ranges.filter((range, index) => !isBridgeNewlineRange(range, ranges, index, source))

const isBridgeNewlineRange = (
  range: TreeSitterRange,
  ranges: readonly TreeSitterRange[],
  index: number,
  source: TreeSitterPieceTableInput,
): boolean => {
  const previous = ranges[index - 1]
  const next = ranges[index + 1]
  if (!previous || !next) return false
  if (range.endIndex !== range.startIndex + 1) return false
  if (range.endPosition.row !== range.startPosition.row + 1) return false
  if (range.endPosition.column !== 0) return false
  if (range.startPosition.row !== previous.endPosition.row) return false
  if (range.endIndex > next.startIndex) return false
  return readTreeSitterInputRange(source, range.startIndex, range.endIndex) === '\n'
}

const appendUniqueRange = (ranges: TreeSitterRange[], range: TreeSitterRange): void => {
  const exists = ranges.some((candidate) => {
    return candidate.startIndex === range.startIndex && candidate.endIndex === range.endIndex
  })
  if (!exists) ranges.push(range)
}

const appendCarriedLayers = async (
  layers: ParsedLayer[],
  options: ParseInjectionContext,
): Promise<void> => {
  // Only the root layer and layers carried untouched may keep their old descendants blindly.
  // Any reparsed parent already ran full nested rediscovery (`injectionRanges = null`), and any
  // dropped parent disqualifies all of its transitive descendants.
  const carriedParentIds = new Set([options.rootLayer.id])

  for (const reusable of options.reusableLayers) {
    if (reusable.state !== 'available') continue
    if (!reusable.layer.parentId) continue
    if (!carriedParentIds.has(reusable.layer.parentId)) continue

    const carried = await carryReusableLayer(reusable, options)
    if (!carried) continue

    layers.push(carried.layer)
    if (carried.keptUntouched) {
      carriedParentIds.add(carried.layer.id)
    } else {
      await appendInjectionLayers(layers, carried.layer, { ...options, injectionRanges: null })
    }
  }
}

const carryReusableLayer = async (
  reusable: ReusableLayer,
  options: ParseInjectionContext,
): Promise<{ readonly layer: ParsedLayer; readonly keptUntouched: boolean } | null> => {
  const changedRanges = options.injectionRanges ?? []
  const layerChanged = reusable.layer.ranges.some((range) => {
    return rangeIntersectsChangedRanges(range, changedRanges)
  })
  // A kept tree still reads its text through the old parse's source; it reads the new one instead.
  if (!layerChanged && reusable.keepsShape && canRebindTreeSource(reusable.layer.tree)) {
    rebindReusedTreeSource(reusable.layer.tree, options.source, reusable.layer.ranges)
    reusable.state = 'consumed'
    return { layer: reusable.layer, keptUntouched: true }
  }
  // Reparsed when an edit moved the column it starts at. An unchanged reparse is cheap.
  if (!layerChanged) {
    const reparsed = await reparseCarriedLayer(reusable, options)
    return reparsed ? { layer: reparsed, keptUntouched: false } : null
  }

  if (reusable.layer.kind !== 'combined-injection') return null
  const contentRanges = rangesWithoutBridgeNewlines(reusable.layer.ranges, options.source)
  const untouchedRanges = contentRanges.filter((range) => {
    return !rangeIntersectsChangedRanges(range, changedRanges)
  })
  if (untouchedRanges.length === 0) return null
  const reparsed = await reparsePartialCombinedLayer(reusable, untouchedRanges, options)
  return reparsed ? { layer: reparsed, keptUntouched: false } : null
}

const reparseCarriedLayer = async (
  reusable: ReusableLayer,
  options: ParseInjectionContext,
): Promise<ParsedLayer | null> => {
  const plan = injectionPlanForLayer(reusable.layer, reusable.layer.ranges)
  try {
    return await parseInjectionLayer(plan, options)
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled) throw error
    if (options.layerInvalidationRanges) {
      recordLayerRanges(options.layerInvalidationRanges, plan.ranges)
    }
    recordOptionalWorkerPhaseFailure('parse injection', error, options.degraded, 'injection-failed')
    return null
  }
}

const reparsePartialCombinedLayer = async (
  reusable: ReusableLayer,
  ranges: readonly TreeSitterRange[],
  options: ParseInjectionContext,
): Promise<ParsedLayer | null> => {
  const plan = injectionPlanForLayer(reusable.layer, ranges)
  try {
    return await parseInjectionLayer(plan, options)
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled) throw error
    if (options.layerInvalidationRanges) {
      recordLayerRanges(options.layerInvalidationRanges, plan.ranges)
    }
    recordOptionalWorkerPhaseFailure('parse injection', error, options.degraded, 'injection-failed')
    return null
  }
}

const injectionPlanForLayer = (
  layer: ParsedLayer,
  ranges: readonly TreeSitterRange[],
): InjectionPlan => ({
  id: layer.id,
  key: layer.key,
  kind: layer.kind as InjectionPlan['kind'],
  parentId: layer.parentId ?? 'root',
  parentLanguageId: layer.parentLanguageId ?? layer.languageId,
  languageId: layer.languageId,
  depth: layer.depth,
  ranges,
})

const rangeIntersectsChangedRanges = (
  range: Pick<TreeSitterRange, 'startIndex' | 'endIndex'>,
  changedRanges: readonly TreeSitterSyntaxRange[],
): boolean =>
  changedRanges.some((changedRange) => {
    return indexesIntersectRange(range.startIndex, range.endIndex, changedRange)
  })

const orderParsedLayers = (
  rootLayer: ParsedLayer,
  injectionLayers: readonly ParsedLayer[],
): ParsedLayer[] => {
  const children = new Map<string, ParsedLayer[]>()
  for (const layer of injectionLayers) {
    if (!layer.parentId) continue
    const siblings = children.get(layer.parentId) ?? []
    siblings.push(layer)
    children.set(layer.parentId, siblings)
  }

  const ordered = [rootLayer]
  appendOrderedChildren(ordered, rootLayer.id, children)
  return ordered
}

const appendOrderedChildren = (
  ordered: ParsedLayer[],
  parentId: string,
  children: ReadonlyMap<string, ParsedLayer[]>,
): void => {
  const childLayers = children.get(parentId)?.sort(compareParsedLayers) ?? []
  for (const layer of childLayers) {
    ordered.push(layer)
    appendOrderedChildren(ordered, layer.id, children)
  }
}

const compareParsedLayers = (left: ParsedLayer, right: ParsedLayer): number => {
  const leftRange = rangeSpan(left.ranges)
  const rightRange = rangeSpan(right.ranges)
  return leftRange.startIndex - rightRange.startIndex || leftRange.endIndex - rightRange.endIndex
}

const disposeAvailableReusableLayers = (reusableLayers: readonly ReusableLayer[]): void => {
  for (const reusable of reusableLayers) {
    if (reusable.state !== 'available') continue
    reusable.layer.tree.delete()
  }
}

const rangesOverlap = (
  left: readonly TreeSitterRange[],
  right: readonly TreeSitterRange[],
): boolean =>
  left.some((a) => right.some((b) => a.startIndex < b.endIndex && b.startIndex < a.endIndex))

const findInjections = async (
  parent: ParsedLayer,
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
  changedRanges: TreeSitterSyntaxRange[] | null,
): Promise<InjectionPlan[]> => {
  const query = ensureQuery(runtime, 'injection')
  if (!query) return []

  const singles: PendingInjectionPlan[] = []
  const groups = new Map<string, InjectionGroup>()
  const seen = new Set<string>()
  const matchSpans: TreeSitterSyntaxRange[] = []
  const spans = changedRanges ?? [rangeSpan(parent.ranges)]
  for (const span of spans) {
    await findInjectionSpan(parent, query, source, context, span, {
      singles,
      groups,
      seen,
      matchSpans: changedRanges ? matchSpans : null,
    })
  }

  // A match touched by the edit owns all of its content: an edit to a fence's language leaves the
  // content untouched, and the layer carried over from before would outlive its injection.
  if (changedRanges) appendItems(changedRanges, matchSpans)

  return singlesToPlans(singles).concat(groupsToPlans(groups, source)).sort(compareInjectionPlans)
}

const findInjectionSpan = async (
  parent: ParsedLayer,
  query: Query,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
  span: TreeSitterSyntaxRange,
  results: {
    readonly singles: PendingInjectionPlan[]
    readonly groups: Map<string, InjectionGroup>
    readonly seen: Set<string>
    readonly matchSpans: TreeSitterSyntaxRange[] | null
  },
): Promise<void> => {
  for (let startIndex = span.startIndex; startIndex < span.endIndex; startIndex += 262_144) {
    assertNotCancelled(context)
    const range = { startIndex, endIndex: Math.min(span.endIndex, startIndex + 262_144) }
    incrementCount(context, 'injectionScanUnits', range.endIndex - range.startIndex)
    const matches = measurePhase(context, 'injectionDiscovery', () =>
      query.matches(parent.tree.rootNode, queryOptions(context, range)),
    )
    assertNotCancelled(context)
    addUniqueInjectionMatches(
      parent,
      matches,
      source,
      results.singles,
      results.groups,
      results.seen,
    )
    if (results.matchSpans) appendItems(results.matchSpans, matches.map(injectionMatchSpan))
    // Between chunks only: a yield after the last one would put an edit's small scan behind
    // whatever else is queued, for nothing.
    if (range.endIndex < span.endIndex) await yieldWorker()
  }
}

const injectionMatchSpan = (match: ReturnType<Query['matches']>[number]): TreeSitterSyntaxRange => {
  let startIndex = Number.POSITIVE_INFINITY
  let endIndex = 0
  for (const capture of match.captures) {
    startIndex = Math.min(startIndex, capture.node.startIndex)
    endIndex = Math.max(endIndex, capture.node.endIndex)
  }
  return { startIndex: Number.isFinite(startIndex) ? startIndex : 0, endIndex }
}

const addUniqueInjectionMatches = (
  parent: ParsedLayer,
  matches: ReturnType<Query['matches']>,
  source: TreeSitterPieceTableInput,
  singles: PendingInjectionPlan[],
  groups: Map<string, InjectionGroup>,
  seen: Set<string>,
): void => {
  for (const match of matches) {
    const key = injectionMatchKey(match)
    if (seen.has(key)) continue

    seen.add(key)
    addInjectionMatchPlan(parent, match, source, singles, groups)
  }
}

const injectionMatchKey = (match: ReturnType<Query['matches']>[number]): string => {
  const captures = match.captures.map((capture) => {
    return `${capture.name}:${capture.node.startIndex}:${capture.node.endIndex}`
  })
  return `${match.patternIndex}:${captures.join('|')}`
}

const openingTagHasVuePre = (tag: Node, source: TreeSitterPieceTableInput): boolean => {
  for (let index = 0; index < tag.namedChildCount; index += 1) {
    const child = tag.namedChild(index)
    if (!child || child.type !== 'directive_attribute') continue
    const name = child.namedChild(0)
    if (!name || name.type !== 'directive_name') continue
    const second = child.namedChild(1)
    if (second && (second.type === 'directive_value' || second.type === 'directive_modifier')) {
      continue
    }
    if (readTreeSitterInputRange(source, name.startIndex, name.endIndex) === 'v-pre') return true
  }
  return false
}

const elementHasVuePre = (element: Node, source: TreeSitterPieceTableInput): boolean => {
  const opening = element.namedChild(0)
  if (!opening) return false
  if (opening.type !== 'start_tag' && opening.type !== 'self_closing_tag') return false
  return openingTagHasVuePre(opening, source)
}

const isVueTemplateInjectionNode = (node: Node): boolean => {
  let current: Node | null = node
  while (current) {
    if (current.type === 'interpolation' || current.type === 'directive_attribute') return true
    if (
      current.type === 'element' ||
      current.type === 'template_element' ||
      current.type === 'script_element' ||
      current.type === 'style_element'
    ) {
      return false
    }
    current = current.parent
  }
  return false
}

const isSuppressedVuePreInjection = (
  parent: ParsedLayer,
  match: ReturnType<Query['matches']>[number],
  source: TreeSitterPieceTableInput,
): boolean => {
  if (parent.languageId !== 'vue') return false
  const content = match.captures.find((capture) => capture.name === 'injection.content')?.node
  if (!content || !isVueTemplateInjectionNode(content)) return false
  let current: Node | null = content
  while (current) {
    if (
      (current.type === 'element' || current.type === 'template_element') &&
      elementHasVuePre(current, source)
    ) {
      return true
    }
    current = current.parent
  }
  return false
}

const addInjectionMatchPlan = (
  parent: ParsedLayer,
  match: ReturnType<Query['matches']>[number],
  source: TreeSitterPieceTableInput,
  singles: PendingInjectionPlan[],
  groups: Map<string, InjectionGroup>,
): void => {
  if (isSuppressedVuePreInjection(parent, match, source)) return
  const languageId = languageIdForInjectionMatch(match, source)
  if (!languageId) return

  const ranges = rangesForInjectionMatch(match)
  if (ranges.length === 0) return

  const basePlan = {
    parentId: parent.id,
    parentLanguageId: parent.languageId,
    languageId,
    depth: parent.depth + 1,
    ranges: sortRanges(ranges),
    patternIndex: match.patternIndex,
  }
  if (!isCombinedInjectionMatch(match)) {
    singles.push({ ...basePlan, kind: 'injection' })
    return
  }

  const key = `${parent.id}:combined-injection:${languageId}`
  const existing = groups.get(key)
  if (existing) {
    appendItems(existing.ranges, basePlan.ranges)
    return
  }

  groups.set(key, {
    parentId: basePlan.parentId,
    parentLanguageId: basePlan.parentLanguageId,
    languageId,
    depth: basePlan.depth,
    ranges: [...basePlan.ranges],
  })
}

const singlesToPlans = (singles: readonly PendingInjectionPlan[]): InjectionPlan[] => {
  const ordinals = new Map<string, number>()

  return singles.map((plan) => {
    const baseKey = `${plan.parentId}:${plan.kind}:${plan.languageId}:${plan.patternIndex}`
    const ordinal = ordinals.get(baseKey) ?? 0
    ordinals.set(baseKey, ordinal + 1)
    const key = `${baseKey}:${ordinal}`
    return {
      ...plan,
      id: key,
      key,
    }
  })
}

const groupsToPlans = (
  groups: Map<string, InjectionGroup>,
  source: TreeSitterPieceTableInput,
): InjectionPlan[] =>
  Array.from(groups.entries(), ([key, group]) => {
    const ranges = rangesWithBridgeNewlines(sortRanges(group.ranges), source)
    return {
      parentId: group.parentId,
      parentLanguageId: group.parentLanguageId,
      languageId: group.languageId,
      depth: group.depth,
      kind: 'combined-injection',
      ranges,
      id: key,
      key,
    }
  })

const compareInjectionPlans = (left: InjectionPlan, right: InjectionPlan): number => {
  const leftRange = rangeSpan(left.ranges)
  const rightRange = rangeSpan(right.ranges)
  return leftRange.startIndex - rightRange.startIndex || leftRange.endIndex - rightRange.endIndex
}

const queryOptions = (
  context: CancellationContext,
  range?: TreeSitterSyntaxRange,
): NonNullable<Parameters<Query['matches']>[1]> => {
  const options: NonNullable<Parameters<Query['matches']>[1]> = {
    progressCallback: () => isCancelled(context),
  }
  if (!range) return options

  return {
    ...options,
    startIndex: range.startIndex,
    endIndex: range.endIndex,
  }
}

const collectCaptures = (
  tree: Tree | null,
  runtime: HighlightRuntime,
  context: CancellationContext,
  range?: TreeSitterSyntaxRange,
  captureLimit?: number,
): TreeSitterCapture[] => {
  const query = ensureHighlightQuery(runtime)
  if (!query) return []
  const rootNode = tree?.rootNode
  if (!rootNode) return []

  if (range) return collectRangeCaptures(rootNode, query, runtime, context, range)

  const bounded = captureLimit === undefined ? null : limitSliceQuery(context)
  const queryCaptures = measurePhase(context, 'highlightQueryAndPredicates', () =>
    query.captureRanges(rootNode, bounded?.options ?? queryOptions(context)),
  )
  assertNotCancelled(context)
  if (
    captureLimit !== undefined &&
    (queryCaptures.length > captureLimit || bounded?.exceeded() || query.didExceedMatchLimit())
  )
    throw new SyntaxRequestCancelled()
  incrementCount(context, 'rawCaptures', queryCaptures.length)

  // Stable sorting keeps accepted-match precedence within equal spans.
  queryCaptures.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex)
  const captures = uniqueSpanCaptures(queryCaptures, runtime.descriptor.id)
  incrementCount(context, 'uniqueCaptures', captures.length)
  return captures
}

/**
 * Range highlights keep tree-sitter's capture iterator, not the completed matches the full document
 * reads. The two disagree: the iterator can emit a capture from a match it is sure will finish
 * before it does, and it orders captures that share a span differently. Overlap resolution settles a
 * tie between equally specific names by arrival order, so that order is part of the colours.
 *
 * Deduplication is a stable sort by span and a first-wins pass over each span. That is the same
 * result as the string-keyed set this used to build, which cost a quarter to a half again on top
 * of the query.
 */
const collectRangeCaptures = (
  rootNode: Node,
  query: Query,
  runtime: HighlightRuntime,
  context: CancellationContext,
  range: TreeSitterSyntaxRange,
): TreeSitterCapture[] => {
  const queryCaptures = measurePhase(context, 'highlightQueryAndPredicates', () =>
    query.captures(rootNode, queryOptions(context, range)),
  )
  incrementCount(context, 'rawCaptures', queryCaptures.length)
  assertNotCancelled(context)

  const captures = measurePhase(context, 'captureNormalization', () => {
    const spans = capturedSpansInRange(queryCaptures, range)
    spans.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex)
    return uniqueSpanCaptures(spans, runtime.descriptor.id)
  })
  incrementCount(context, 'uniqueCaptures', captures.length)
  return captures
}

type CapturedSpan = {
  readonly name?: string
  readonly startIndex: number
  readonly endIndex: number
}

/** Reads each node's offsets once, so the sort compares numbers instead of crossing into Wasm. */
const capturedSpansInRange = (
  queryCaptures: readonly QueryCapture[],
  range: TreeSitterSyntaxRange,
): CapturedSpan[] => {
  const spans: CapturedSpan[] = []
  for (const capture of queryCaptures) {
    const node = capture.node
    if (!node) continue
    const startIndex = node.startIndex
    const endIndex = node.endIndex
    if (!indexesIntersectRange(startIndex, endIndex, range)) continue
    spans.push({ name: capture.name, startIndex, endIndex })
  }

  return spans
}

/** One capture per name per span, in order, from captures sorted by span. Empty spans paint nothing. */
const uniqueSpanCaptures = (
  sorted: readonly CapturedSpan[],
  languageId: TreeSitterLanguageId,
): TreeSitterCapture[] => {
  const captures: TreeSitterCapture[] = []
  const lastSpanByName = new Map<string, number>()
  let span = 0
  let previousStart = -1
  let previousEnd = -1
  for (const capture of sorted) {
    const { startIndex, endIndex } = capture
    if (startIndex >= endIndex) continue
    if (startIndex !== previousStart || endIndex !== previousEnd) {
      span++
      previousStart = startIndex
      previousEnd = endIndex
    }
    const captureName = capture.name ?? ''
    if (lastSpanByName.get(captureName) === span) continue
    lastSpanByName.set(captureName, span)
    captures.push({ startIndex, endIndex, captureName, languageId })
  }

  return captures
}

const limitSliceQuery = (context: CancellationContext) => {
  let progressChecks = 0
  const exceeded = () => progressChecks > SLICE_QUERY_PROGRESS_LIMIT
  return {
    exceeded,
    options: {
      matchLimit: 1024,
      progressCallback: () => ++progressChecks > SLICE_QUERY_PROGRESS_LIMIT || isCancelled(context),
    },
  }
}

const collectFolds = (
  tree: Tree | null,
  runtime: Runtime,
  context: CancellationContext,
  range?: TreeSitterSyntaxRange,
): FoldRange[] => {
  const query = ensureQuery(runtime, 'fold')
  if (!query) return []
  const rootNode = tree?.rootNode
  if (!rootNode) return []

  const folds: FoldRange[] = []
  const seen = new Set<string>()
  const matches = measurePhase(context, 'foldQueryAndPredicates', () =>
    query.matches(rootNode, queryOptions(context, range)),
  )
  assertNotCancelled(context)

  for (const match of matches) {
    collectMatchFolds(match.captures, folds, seen, runtime.descriptor.id, range)
  }

  return folds
}

const collectMatchFolds = (
  matchCaptures: ReturnType<Query['matches']>[number]['captures'],
  folds: FoldRange[],
  seen: Set<string>,
  languageId: TreeSitterLanguageId,
  range?: TreeSitterSyntaxRange,
): void => {
  for (const capture of matchCaptures) {
    const node = capture.node
    if (!node) continue

    const startLine = node.startPosition.row
    const endLine = node.endPosition.row
    if (endLine <= startLine) continue
    if (range && !indexesIntersectRange(node.startIndex, node.endIndex, range)) continue

    const key = `${node.startIndex}:${node.endIndex}:${node.type}:${languageId}`
    if (seen.has(key)) continue

    seen.add(key)
    folds.push({
      startIndex: node.startIndex,
      endIndex: node.endIndex,
      startLine,
      endLine,
      type: node.type,
      languageId,
    })
  }
}

const languageIdForInjectionMatch = (
  match: ReturnType<Query['matches']>[number],
  source: TreeSitterPieceTableInput,
): TreeSitterLanguageId | null => {
  const setLanguage = propertyValue(match.setProperties, ['injection.language', 'language'])
  const languageId = resolveRegisteredLanguageAlias(setLanguage)
  if (languageId) return languageId
  if (setLanguage?.trim()) return setLanguage.trim().toLowerCase()

  const languageCapture = match.captures.find(isInjectionLanguageCapture)
  if (!languageCapture) return null

  const languageName = readTreeSitterInputRange(
    source,
    languageCapture.node.startIndex,
    languageCapture.node.endIndex,
  )
  return resolveRegisteredLanguageAlias(languageName) ?? (languageName.trim().toLowerCase() || null)
}

const rangesForInjectionMatch = (match: ReturnType<Query['matches']>[number]): TreeSitterRange[] =>
  match.captures.filter(isInjectionContentCapture).map((capture) => rangeForNode(capture.node))

const isInjectionContentCapture = (
  capture: ReturnType<Query['matches']>[number]['captures'][number],
): boolean => capture.name === 'injection.content' || capture.name === 'content'

const isInjectionLanguageCapture = (
  capture: ReturnType<Query['matches']>[number]['captures'][number],
): boolean => capture.name === 'injection.language' || capture.name === 'language'

const isCombinedInjectionMatch = (match: ReturnType<Query['matches']>[number]): boolean =>
  hasProperty(match.setProperties, 'injection.combined') ||
  hasProperty(match.setProperties, 'combined')

const propertyValue = (
  properties: Record<string, string | null> | undefined,
  names: readonly string[],
): string | null => {
  if (!properties) return null

  for (const name of names) {
    if (!hasProperty(properties, name)) continue
    return properties[name] ?? null
  }

  return null
}

const hasProperty = (
  properties: Record<string, string | null> | undefined,
  name: string,
): boolean => Boolean(properties && Object.prototype.hasOwnProperty.call(properties, name))

const resolveRegisteredLanguageAlias = (
  alias: string | null | undefined,
): TreeSitterLanguageId | null => {
  if (!alias) return null

  const normalized = alias.trim().toLowerCase()
  if (!normalized) return null

  for (let index = languageDescriptorOrder.length - 1; index >= 0; index -= 1) {
    const languageId = languageDescriptorOrder[index]!
    const descriptor = languageDescriptors.get(languageId)
    if (!descriptor) continue
    if (descriptor.id.toLowerCase() === normalized) return descriptor.id
    if (descriptor.aliases.map((item) => item.toLowerCase()).includes(normalized)) {
      return descriptor.id
    }
  }

  return null
}

const parseInjectedSource = (
  parser: Parser,
  source: TreeSitterPieceTableInput,
  ranges: readonly TreeSitterRange[],
  oldTree: Tree | null,
  context: CancellationContext,
): Tree => {
  const tree = parser.parse(
    (index, _position, endIndex?: number) => readInjectedInput(source, ranges, index, endIndex),
    oldTree,
    {
      includedRanges: [...ranges],
      progressCallback: () => isCancelled(context),
    },
  )
  if (tree) return tree
  parser.reset()
  if (isCancelled(context)) throw new SyntaxRequestCancelled()
  throw new Error('Tree-sitter injection parse returned no tree')
}

// A read stops at the end of the range it starts in: past it the parser jumps to the next range,
// and a batch read there would copy text the layer never sees into wasm memory.
const readInjectedInput = (
  source: TreeSitterPieceTableInput,
  ranges: readonly TreeSitterRange[],
  index: number,
  endIndex?: number,
): string | undefined => {
  const end = readEndForRanges(ranges, index)
  if (end === null) return undefined

  const text = readTreeSitterPieceTableInput(source, index, endIndex)
  if (text === undefined || index + text.length <= end) return text
  return text.slice(0, end - index)
}

const readEndForRanges = (ranges: readonly TreeSitterRange[], index: number): number | null => {
  for (const range of ranges) {
    if (index < range.endIndex) return range.endIndex
  }
  return null
}

const packHighlights = (
  captures: readonly TreeSitterCapture[],
  includeHighlights: boolean,
  context: CancellationContext,
): PackedEditorTokens => {
  const tokens = measurePhase(context, 'overlapResolution', () =>
    includeHighlights ? treeSitterCapturesToEditorTokens(captures) : [],
  )
  return measurePhase(context, 'packing', () => packEditorTokens(tokens))
}

const highlightSlice = async (
  request: TreeSitterHighlightSliceRequest,
): Promise<TreeSitterHighlightSliceResult> => {
  if (request.text.length > SLICE_TEXT_LIMIT) return { sliceStatus: 'over-budget' }
  const { sliceLanguageId, cancellationBuffer, text } = request
  const registration = sliceRuntimes.get(sliceLanguageId)
  if (!registration) return { sliceStatus: 'unavailable' }
  const currentLanguage = () => sliceRuntimes.get(sliceLanguageId) === registration

  const started = nowMs()
  const runtime = await registration
  if (!currentLanguage()) return { sliceStatus: 'unavailable' }
  const parse = {
    ...createCancellationContext(cancellationBuffer, SLICE_PARSE_BUDGET_MS),
    isStale: () => !currentLanguage(),
  }
  const predicateBudget: PredicateBudget = { context: null, readUnits: 0 }
  const input = (index: number, _point?: unknown, endIndex?: number) => {
    if (endIndex !== undefined) spendPredicateText(predicateBudget, endIndex - index)
    return index < text.length ? text.slice(index, endIndex) : undefined
  }
  let tree: Tree | null = null
  try {
    tree = await parseTreeInput(runtime.language, input, parse, { phase: 'parseRoot' })
    assertNotCancelled(parse)
    if (tree.rootNode.descendantCount * runtime.queryWeight > SLICE_QUERY_WORK_LIMIT)
      return { sliceStatus: 'over-budget' }
    const query = {
      ...createCancellationContext(cancellationBuffer, SLICE_QUERY_BUDGET_MS),
      isStale: parse.isStale,
    }
    predicateBudget.context = query
    const captures = collectCaptures(tree, runtime, query, undefined, SLICE_CAPTURE_LIMIT)
    const tokensPacked = packHighlights(captures, true, query)
    assertNotCancelled(query)
    if (tokensPacked.starts.length > SLICE_CAPTURE_LIMIT) return { sliceStatus: 'over-budget' }
    return {
      sliceStatus: 'highlighted',
      tokensPacked,
      timings: {
        parseMs: parse.measurements?.get('parseRoot') ?? 0,
        queryMs: nowMs() - query.startedAt,
        workerMs: nowMs() - started,
      },
    }
  } catch (error) {
    if (!currentLanguage()) return { sliceStatus: 'unavailable' }
    if (error instanceof SyntaxRequestCancelled) return { sliceStatus: 'over-budget' }
    throw error
  } finally {
    tree?.delete()
  }
}

const spendPredicateText = (budget: PredicateBudget, units: number): void => {
  const context = budget.context
  if (!context) return
  budget.readUnits += units
  if (units > SLICE_PREDICATE_TEXT_LIMIT || budget.readUnits > SLICE_PREDICATE_TOTAL_LIMIT)
    throw new SyntaxRequestCancelled()
  assertNotCancelled(context)
}

const prepareSliceLanguage = async (
  request: TreeSitterPrepareSliceLanguageRequest,
): Promise<TreeSitterPrepareSliceLanguageResult> => {
  const { sliceLanguageId, descriptor } = request
  const runtime = loadSliceRuntime(descriptor)
  sliceRuntimes.set(sliceLanguageId, runtime)
  try {
    await runtime
    return { slicePreparation: 'ready' }
  } catch (error) {
    if (sliceRuntimes.get(sliceLanguageId) === runtime) sliceRuntimes.delete(sliceLanguageId)
    if (error instanceof UnsupportedSliceQuery) return { slicePreparation: 'unsupported-query' }
    throw error
  }
}

const loadSliceRuntime = async (
  descriptor: TreeSitterLanguageDescriptor,
): Promise<SliceRuntime> => {
  const query = descriptor.highlightQuerySource
  if (!query || query.length > SLICE_QUERY_SOURCE_LIMIT) throw new UnsupportedSliceQuery()
  const prepared = prepareSliceQuery(query)
  if (prepared === null || prepared.length > SLICE_QUERY_SOURCE_LIMIT)
    throw new UnsupportedSliceQuery()
  await ensureParserRuntime()
  const language = await sliceGrammar(descriptor)
  const highlightQuery = new Query(language, prepared)
  if (!enableSupportedSlicePatterns(highlightQuery)) {
    highlightQuery.delete()
    throw new UnsupportedSliceQuery()
  }
  const references = query.match(/@[\w.-]+/g)?.length ?? 0
  const queryWeight = Math.max(highlightQuery.patternCount(), references)
  return { descriptor, language, highlightQuery, queryWeight }
}

const enableSupportedSlicePatterns = (query: Query): boolean => {
  let enabled = 0
  const count = query.patternCount()
  for (let index = 0; index < count; index++) {
    const predicates = query.predicatesForPattern(index)
    if (predicates.some(({ operator }) => operator === OMIT_SLICE_PATTERN)) {
      query.disablePattern(index)
      continue
    }
    enabled++
  }
  return enabled > 0
}

const sliceGrammar = (descriptor: TreeSitterLanguageDescriptor): Promise<Language> => {
  const url = descriptor.wasmUrl
  const existing = sliceGrammars.get(url)
  if (existing) return existing
  if (sliceGrammars.size >= SLICE_GRAMMAR_LIMIT) throw new Error('Slice grammar limit reached')

  const resident = runtimePromises.get(descriptor.id)
  const loaded =
    resident && languageDescriptors.get(descriptor.id)?.wasmUrl === url
      ? resident.then(
          (runtime) => (runtime.descriptor.wasmUrl === url ? runtime.language : Language.load(url)),
          () => Language.load(url),
        )
      : Language.load(url)
  const grammar = loaded.catch((error: unknown) => {
    if (sliceGrammars.get(url) === grammar) sliceGrammars.delete(url)
    throw error
  })
  sliceGrammars.set(url, grammar)
  return grammar
}

const disposeSliceLanguage = (sliceLanguageId: number): void => {
  const runtime = sliceRuntimes.get(sliceLanguageId)
  sliceRuntimes.delete(sliceLanguageId)
  if (runtime) void runtime.then((loaded) => loaded.highlightQuery?.delete()).catch(() => undefined)
}

const flattenDocument = async (
  document: ParsedDocument,
  context: CancellationContext,
  includeHighlights: boolean,
  includeCaptures: boolean,
): Promise<FlattenedDocument> => {
  const result = createEmptyFlattenedDocument()
  appendMarkdownResult(document, result, { startIndex: 0, endIndex: document.size })
  appendItems(result.degraded, document.degraded)
  const queryContext = { ...context, budgetMs: QUERY_BUDGET_MS }

  for (const layer of document.layers) {
    await flattenLayer(layer, result, queryContext, includeHighlights || includeCaptures)
  }

  const captures = measurePhase(context, 'captureSorting', () => sortCaptures(result.captures))
  return {
    records: result.records,
    captures: includeCaptures ? captures : [],
    folds: sortFolds(result.folds),
    brackets: sortBrackets(result.brackets),
    errors: sortErrors(result.errors),
    injections: sortInjections(result.injections),
    degraded: result.degraded,
    tokensPacked: packHighlights(captures, includeHighlights, context),
  }
}

const flattenDocumentRange = async (
  document: ParsedDocument,
  context: CancellationContext,
  options: RangeFlattenOptions,
): Promise<FlattenedDocument> => {
  const result = createEmptyFlattenedDocument()
  appendMarkdownResult(document, result, options.range)
  appendItems(result.degraded, document.degraded)
  if (options.range.endIndex <= options.range.startIndex) return result

  for (const layer of document.layers) {
    if (!layerIntersectsSyntaxRange(layer, options.range)) continue
    if (options.pacing) await pauseRangeQuery(context, options.pacing)
    await flattenLayerRange(layer, result, context, options)
  }

  const captures = measurePhase(context, 'captureSorting', () => sortCaptures(result.captures))
  return {
    records: result.records,
    captures: options.includeCaptures ? captures : [],
    folds: sortFolds(result.folds),
    brackets: sortBrackets(result.brackets),
    errors: sortErrors(result.errors),
    injections: sortInjections(result.injections),
    degraded: result.degraded,
    tokensPacked: packHighlights(captures, options.includeHighlights, context),
  }
}

/**
 * `withCaptures` covers both consumers of the highlight query: the tokens to paint, and the raw
 * captures an inline replacement provider derives markdown preview from. A caller that wants only
 * the captures still needs the query to run, so the gate is not `includeHighlights`.
 */
const flattenLayer = async (
  layer: ParsedLayer,
  result: Writable<FlattenedDocument>,
  context: CancellationContext,
  withCaptures: boolean,
): Promise<void> => {
  const runtime = await ensureRuntime(layer.languageId)
  await appendInjectedMarkdown(layer, result)
  const treeData = runOptionalWorkerPhase(
    'collect diagnostics',
    emptyTreeData(),
    result.degraded,
    () => measurePhase(context, 'structuralWalk', () => collectTreeData(layer.tree)),
  )
  if (withCaptures) {
    appendItems(
      result.captures,
      runOptionalWorkerPhase(
        'collect highlights',
        [] as readonly TreeSitterCapture[],
        result.degraded,
        () => withInjectionDepth(collectCaptures(layer.tree, runtime, context), layer.depth),
      ),
    )
  }
  appendItems(
    result.folds,
    runOptionalWorkerPhase('collect folds', [] as FoldRange[], result.degraded, () =>
      collectFolds(layer.tree, runtime, context),
    ),
  )
  appendItems(result.brackets, treeData.brackets)
  appendItems(result.errors, treeData.errors)
  if (layer.kind !== 'root') result.injections.push(injectionInfoForLayer(layer))
}

const flattenLayerRange = async (
  layer: ParsedLayer,
  result: Writable<FlattenedDocument>,
  context: CancellationContext,
  options: RangeFlattenOptions,
): Promise<void> => {
  const runtime = await ensureRuntime(layer.languageId)
  await appendInjectedMarkdown(layer, result, options.range)
  const pacing = options.pacing
  // A grammar that was still loading let other requests run, and one of them may have replaced
  // the snapshot this layer belongs to.
  if (pacing && !pacing.isCurrent()) throw new RangeSnapshotReleased()
  const slices = pacing ? rangeSlices(layer, options.range) : []
  if (pacing && slices.length > 1) {
    await flattenLayerSlices(layer, runtime, result, context, { options, pacing, slices })
    return
  }
  const treeData = runOptionalWorkerPhase(
    'collect range diagnostics',
    emptyTreeData(),
    result.degraded,
    () => measurePhase(context, 'structuralWalk', () => collectTreeData(layer.tree, options.range)),
  )
  if (options.includeHighlights || options.includeCaptures) {
    appendItems(
      result.captures,
      runOptionalWorkerPhase(
        'collect range highlights',
        [] as readonly TreeSitterCapture[],
        result.degraded,
        () =>
          withInjectionDepth(
            collectCaptures(layer.tree, runtime, context, options.range),
            layer.depth,
          ),
      ),
    )
  }
  appendItems(
    result.folds,
    runOptionalWorkerPhase('collect range folds', [] as FoldRange[], result.degraded, () =>
      collectFolds(layer.tree, runtime, context, options.range),
    ),
  )
  appendItems(result.brackets, treeData.brackets)
  appendItems(result.errors, treeData.errors)
  if (layer.kind !== 'root') result.injections.push(injectionInfoForLayer(layer))
}

// A page cannot interrupt a running worker without shared memory, which only cross-origin-isolated
// pages have. A range of hundreds of thousands of units (look-ahead while scrolling, warm-up after
// an edit) therefore runs in slices and returns to the message loop between them: a request queued
// behind it, such as a newly opened document or the rows just scrolled into view, waits for one
// slice, and a released document's query stops at its next slice.
// Every step of an edit (source, parse, the visible rows' query) is a round trip that can land in
// one of those slices, so the budget is short: on a 50,000-line file one 8,192-unit slice takes about
// 3 ms, and an edit made during a background tile waited 64 ms for its colors with an 8 ms budget
// against 30 ms with this one. The extra pauses cost the tile about 0.1 ms each.
const RANGE_SLICE_UNITS = 8_192
const RANGE_SLICE_BUDGET_MS = 2

const rangeSliceDue = (pacing: RangePacing): boolean =>
  nowMs() - pacing.resumedAt >= RANGE_SLICE_BUDGET_MS

const pauseRangeQuery = async (
  context: CancellationContext,
  pacing: RangePacing,
): Promise<void> => {
  if (!rangeSliceDue(pacing)) return
  await yieldWorker()
  pacing.resumedAt = nowMs()
  assertNotCancelled(context)
  // Its trees are freed with the snapshot; nothing below may touch them again.
  if (!pacing.isCurrent()) throw new RangeSnapshotReleased()
}

/** The part of `range` a layer covers, cut into slices short enough to run between messages. */
const rangeSlices = (layer: ParsedLayer, range: TreeSitterSyntaxRange): TreeSitterSyntaxRange[] => {
  const startIndex =
    layer.kind === 'root'
      ? range.startIndex
      : Math.max(range.startIndex, minRangeStartIndex(layer.ranges))
  const endIndex =
    layer.kind === 'root'
      ? range.endIndex
      : Math.min(range.endIndex, maxRangeEndIndex(layer.ranges))
  if (endIndex - startIndex <= RANGE_SLICE_UNITS) return [range]

  const slices: TreeSitterSyntaxRange[] = []
  for (let start = startIndex; start < endIndex;) {
    const end = sliceEnd(layer.tree, start + RANGE_SLICE_UNITS, endIndex)
    slices.push({ startIndex: start, endIndex: end })
    start = end
  }
  return slices
}

/**
 * Where a slice that would end at `boundary` ends: there, or at the end of the token it would cut.
 * A node without children that crossed the boundary would be matched by every slice it reaches,
 * and each of them would run its predicates over its whole text; a two-million-character
 * identifier was read 245 times. A node with children still meets every slice it spans, which
 * costs its matches again but reads no text unless a predicate is written on it.
 */
const sliceEnd = (tree: Tree, boundary: number, limit: number): number => {
  if (boundary >= limit) return limit
  const token = tree.rootNode.descendantForIndex(boundary)
  if (!token || token.childCount > 0) return boundary
  if (token.startIndex >= boundary || token.endIndex <= boundary) return boundary
  return Math.min(limit, token.endIndex)
}

/**
 * A node that crosses a slice boundary is reported by every slice it touches. The slice that
 * contains its start keeps it; a node that starts before the range belongs to the first slice.
 */
const belongsToSlice = (
  item: { readonly startIndex: number; readonly endIndex: number },
  slice: TreeSitterSyntaxRange,
  sliceIndex: number,
): boolean => {
  if (item.startIndex >= slice.endIndex) return false
  if (sliceIndex === 0) return item.endIndex > slice.startIndex
  return item.startIndex >= slice.startIndex
}

type LayerSlices = {
  readonly options: RangeFlattenOptions
  readonly pacing: RangePacing
  readonly slices: readonly TreeSitterSyntaxRange[]
}

const flattenLayerSlices = async (
  layer: ParsedLayer,
  runtime: Runtime,
  result: Writable<FlattenedDocument>,
  context: CancellationContext,
  { options, pacing, slices }: LayerSlices,
): Promise<void> => {
  // One walk over the whole range: a bracket's depth counts the brackets open since its start.
  const treeData = await runOptionalAsyncWorkerPhase(
    'collect range diagnostics',
    emptyTreeData(),
    result.degraded,
    () => collectPacedTreeData(layer.tree, options.range, context, pacing),
  )
  const withCaptures = options.includeHighlights || options.includeCaptures
  for (const [sliceIndex, slice] of slices.entries()) {
    await pauseRangeQuery(context, pacing)
    if (withCaptures) appendSliceCaptures(layer, runtime, result, context, { slice, sliceIndex })
    const folds = runOptionalWorkerPhase(
      'collect range folds',
      [] as FoldRange[],
      result.degraded,
      () => collectFolds(layer.tree, runtime, context, slice),
    )
    appendItems(
      result.folds,
      folds.filter((fold) => belongsToSlice(fold, slice, sliceIndex)),
    )
  }
  appendItems(result.brackets, treeData.brackets)
  appendItems(result.errors, treeData.errors)
  if (layer.kind !== 'root') result.injections.push(injectionInfoForLayer(layer))
}

const appendSliceCaptures = (
  layer: ParsedLayer,
  runtime: Runtime,
  result: Writable<FlattenedDocument>,
  context: CancellationContext,
  { slice, sliceIndex }: { readonly slice: TreeSitterSyntaxRange; readonly sliceIndex: number },
): void => {
  const captures = runOptionalWorkerPhase(
    'collect range highlights',
    [] as readonly TreeSitterCapture[],
    result.degraded,
    () => collectCaptures(layer.tree, runtime, context, slice),
  )
  appendItems(
    result.captures,
    withInjectionDepth(
      captures.filter((capture) => belongsToSlice(capture, slice, sliceIndex)),
      layer.depth,
    ),
  )
}

const collectPacedTreeData = async (
  tree: Tree,
  range: TreeSitterSyntaxRange,
  context: CancellationContext,
  pacing: RangePacing,
): Promise<Pick<TreeSitterParseResult, 'brackets' | 'errors'>> => {
  const brackets: BracketInfo[] = []
  const errors: TreeSitterError[] = []
  const bracketStack: { char: string; index: number }[] = []
  const visitors: TreeWalkVisitors = {
    onBracket: (info) => brackets.push(info),
    onError: (info) => errors.push(info),
  }
  const cursor = tree.walk()
  try {
    const hasErrors = tree.rootNode.hasError
    for (;;) {
      const finished = measurePhase(context, 'structuralWalk', () =>
        walkTreeCursorRange(cursor, range, visitors, hasErrors, bracketStack, () =>
          rangeSliceDue(pacing),
        ),
      )
      if (finished) return { brackets, errors }
      await pauseRangeQuery(context, pacing)
    }
  } finally {
    cursor.delete()
  }
}

const withInjectionDepth = (
  captures: readonly TreeSitterCapture[],
  depth: number,
): readonly TreeSitterCapture[] => {
  if (depth === 0) return captures
  return captures.map((capture) => ({ ...capture, injectionDepth: depth }))
}

type Writable<T> = {
  -readonly [K in keyof T]: T[K] extends readonly (infer U)[] ? U[] : T[K]
}

const injectionInfoForLayer = (layer: ParsedLayer): TreeSitterInjectionInfo => {
  const span = rangeSpan(layer.ranges)
  return {
    parentLanguageId: layer.parentLanguageId ?? layer.languageId,
    languageId: layer.languageId,
    startIndex: span.startIndex,
    endIndex: span.endIndex,
  }
}

const createEmptyFlattenedDocument = (): Writable<FlattenedDocument> => ({
  captures: [],
  folds: [],
  brackets: [],
  errors: [],
  injections: [],
  degraded: [],
  tokens: [],
})

const emptyTreeData = (): Pick<TreeSitterParseResult, 'brackets' | 'errors'> => ({
  brackets: [],
  errors: [],
})

const rangeForNode = (node: Node): TreeSitterRange => ({
  startIndex: node.startIndex,
  endIndex: node.endIndex,
  startPosition: node.startPosition,
  endPosition: node.endPosition,
})

const sortRanges = (ranges: TreeSitterRange[]): TreeSitterRange[] =>
  ranges.sort((left, right) => left.startIndex - right.startIndex || left.endIndex - right.endIndex)

const rangeSpan = (
  ranges: readonly TreeSitterRange[],
): Pick<TreeSitterRange, 'startIndex' | 'endIndex'> => ({
  startIndex: minRangeStartIndex(ranges),
  endIndex: maxRangeEndIndex(ranges),
})

const normalizedSyntaxRange = (
  range: TreeSitterSyntaxRange,
  documentLength: number,
): TreeSitterSyntaxRange => {
  const startIndex = Math.max(0, Math.min(range.startIndex, documentLength))
  const endIndex = Math.max(startIndex, Math.min(range.endIndex, documentLength))
  return { startIndex, endIndex }
}

const layerIntersectsSyntaxRange = (layer: ParsedLayer, range: TreeSitterSyntaxRange): boolean => {
  if (layer.kind === 'root') return true
  return layer.ranges.some((layerRange) =>
    indexesIntersectRange(layerRange.startIndex, layerRange.endIndex, range),
  )
}

const indexesIntersectRange = (
  startIndex: number,
  endIndex: number,
  range: TreeSitterSyntaxRange,
): boolean => startIndex < range.endIndex && endIndex > range.startIndex

const minRangeStartIndex = (ranges: readonly TreeSitterRange[]): number => {
  let result = Infinity
  for (const range of ranges) result = Math.min(result, range.startIndex)
  return result
}

const maxRangeEndIndex = (ranges: readonly TreeSitterRange[]): number => {
  let result = -Infinity
  for (const range of ranges) result = Math.max(result, range.endIndex)
  return result
}

const rangesWithBridgeNewlines = (
  ranges: readonly TreeSitterRange[],
  source: TreeSitterPieceTableInput,
): TreeSitterRange[] => {
  const nextRanges: TreeSitterRange[] = []
  for (const range of ranges) {
    appendBridgeNewline(nextRanges, range, source)
    nextRanges.push(range)
  }

  return nextRanges
}

const appendBridgeNewline = (
  ranges: TreeSitterRange[],
  nextRange: TreeSitterRange,
  source: TreeSitterPieceTableInput,
): void => {
  const previous = ranges[ranges.length - 1]
  if (!previous) return
  if (previous.endPosition.row >= nextRange.startPosition.row) return
  if (previous.endPosition.column === 0) return

  const bridge = bridgeNewlineRange(
    source,
    previous.endIndex,
    nextRange.startIndex,
    previous.endPosition,
  )
  if (bridge) ranges.push(bridge)
}

const bridgeNewlineRange = (
  source: TreeSitterPieceTableInput,
  startIndex: number,
  endIndex: number,
  startPosition: TreeSitterRange['startPosition'],
): TreeSitterRange | null => {
  const text = readTreeSitterInputRange(source, startIndex, endIndex)
  let row = startPosition.row
  let column = startPosition.column

  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\n') {
      return {
        startIndex: startIndex + index,
        endIndex: startIndex + index + 1,
        startPosition: { row, column },
        endPosition: { row: row + 1, column: 0 },
      }
    }

    column += 1
  }

  return null
}

const sortCaptures = (captures: TreeSitterCapture[]): TreeSitterCapture[] =>
  captures.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex)

// A total order: folds on the same lines are ordered by where they start and end, then by node
// type. A range answered in slices reports them in another order than one answered whole, and a
// sort that left ties in arrival order would pass that difference on.
const sortFolds = (folds: FoldRange[]): FoldRange[] =>
  folds.sort(
    (a, b) =>
      a.startLine - b.startLine ||
      a.endLine - b.endLine ||
      a.startIndex - b.startIndex ||
      a.endIndex - b.endIndex ||
      compareText(a.type, b.type) ||
      compareText(a.languageId ?? '', b.languageId ?? ''),
  )

const compareText = (left: string, right: string): number => {
  if (left === right) return 0
  return left < right ? -1 : 1
}

const sortBrackets = (brackets: BracketInfo[]): BracketInfo[] =>
  brackets.sort((a, b) => a.index - b.index || a.depth - b.depth)

const sortErrors = (errors: TreeSitterError[]): TreeSitterError[] =>
  errors.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex)

const sortInjections = (injections: TreeSitterInjectionInfo[]): TreeSitterInjectionInfo[] =>
  injections.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex)

const collectTreeData = (
  tree: Tree | null,
  range?: TreeSitterSyntaxRange,
): Pick<TreeSitterParseResult, 'brackets' | 'errors'> => {
  const brackets: BracketInfo[] = []
  const errors: TreeSitterError[] = []
  const bracketStack: { char: string; index: number }[] = []
  if (!tree) return emptyTreeData()
  const cursor = tree.walk()
  if (!cursor) return emptyTreeData()

  try {
    // The subtree error flag includes missing descendants.
    const hasErrors = tree.rootNode.hasError
    if (range) {
      walkTreeCursorRange(
        cursor,
        range,
        {
          onBracket: (info) => brackets.push(info),
          onError: (info) => errors.push(info),
        },
        hasErrors,
      )
      return { brackets, errors }
    }

    walkTreeCursor(
      cursor,
      {
        onBracket: (info) => brackets.push(info),
        onError: (info) => errors.push(info),
      },
      bracketStack,
      hasErrors,
    )
  } finally {
    cursor.delete()
  }

  return { brackets, errors }
}

/** How many nodes a paced walk visits between two looks at the clock. */
const WALK_PAUSE_CHECK_NODES = 1_024

/**
 * Walks the nodes that intersect `range`. With `shouldPause` it returns false when asked to stop
 * early, leaving the cursor on the next node and `bracketStack` as it stands: calling it again
 * with both continues the same walk.
 */
const walkTreeCursorRange = (
  cursor: TreeCursor,
  range: TreeSitterSyntaxRange,
  visitors: TreeWalkVisitors,
  hasErrors: boolean,
  bracketStack: { char: string; index: number }[] = [],
  shouldPause?: () => boolean,
): boolean => {
  let visited = 0
  while (true) {
    visited += 1
    if (shouldPause && visited % WALK_PAUSE_CHECK_NODES === 0 && shouldPause()) return false
    if (cursor.endIndex <= range.startIndex) {
      if (!advanceCursorPastSubtree(cursor)) return true
      continue
    }
    // Following subtrees start at or after this position in tree-sitter's source order.
    if (cursor.startIndex >= range.endIndex) return true

    collectCursorDiagnostics(cursor, visitors, bracketStack, hasErrors)
    if (cursor.gotoFirstChild()) continue
    if (advanceCursorPastSubtree(cursor)) continue
    return true
  }
}

const advanceCursorPastSubtree = (cursor: TreeCursor): boolean => {
  if (cursor.gotoNextSibling()) return true
  return advanceCursorToAncestorSibling(cursor)
}

const advanceCursorToAncestorSibling = (cursor: TreeCursor): boolean => {
  while (cursor.gotoParent()) {
    if (cursor.gotoNextSibling()) return true
  }

  return false
}

const walkTreeCursor = (
  cursor: TreeCursor,
  visitors: TreeWalkVisitors,
  bracketStack: { char: string; index: number }[],
  hasErrors: boolean,
): void => {
  while (true) {
    collectCursorDiagnostics(cursor, visitors, bracketStack, hasErrors)

    if (cursor.gotoFirstChild()) continue
    if (cursor.gotoNextSibling()) continue

    while (true) {
      if (!cursor.gotoParent()) return
      if (cursor.gotoNextSibling()) break
    }
  }
}

const collectCursorDiagnostics = (
  cursor: TreeCursor,
  visitors: TreeWalkVisitors,
  bracketStack: { char: string; index: number }[],
  hasErrors: boolean,
): void => {
  const type = cursor.nodeType
  const isMissing = hasErrors && cursor.nodeIsMissing
  const isBracket = OPEN_BRACKETS.has(type) || CLOSE_BRACKETS.has(type)
  const isError = type === 'ERROR' || isMissing
  if (!isBracket && !isError) return

  const startIndex = cursor.startIndex
  if (isBracket) {
    const bracket = collectBracketInfo(type, startIndex, bracketStack)
    if (bracket) visitors.onBracket(bracket)
  }
  if (!isError) return

  visitors.onError({
    startIndex,
    endIndex: cursor.endIndex,
    isMissing,
    message: type,
  })
}

const collectBracket = (
  node: Node,
  bracketStack: { char: string; index: number }[],
): BracketInfo | null => collectBracketInfo(node.type, node.startIndex, bracketStack)

const collectBracketInfo = (
  type: string,
  startIndex: number,
  bracketStack: { char: string; index: number }[],
): BracketInfo | null => {
  if (OPEN_BRACKETS.has(type)) {
    bracketStack.push({ char: type, index: startIndex })
    return { index: startIndex, char: type, depth: bracketStack.length }
  }

  if (!CLOSE_BRACKETS.has(type)) return null

  const depth = bracketStack.length > 0 ? bracketStack.length : 1
  const last = bracketStack[bracketStack.length - 1]
  if (last && BRACKET_PAIRS[last.char] === type) bracketStack.pop()
  return { index: startIndex, char: type, depth }
}

const collectError = (node: Node): TreeSitterError | null => {
  if (!node.isError && !node.isMissing) return null

  return {
    startIndex: node.startIndex,
    endIndex: node.endIndex,
    isMissing: node.isMissing,
    message: node.type,
  }
}

const queryReviewBatch = async (
  request: TreeSitterReviewBatchRequest,
): Promise<TreeSitterReviewBatchResult> => {
  const results: TreeSitterProjectedMergeUnitsResult[] = []
  const context = createCancellationContext(request.cancellationBuffer, PARSE_BUDGET_MS)
  let selections = 0
  for (const query of request.queries) {
    if (isCancelled(context)) {
      results.push({
        documentId: query.documentId,
        snapshotVersion: query.snapshotVersion,
        languageId: query.languageId,
        status: 'cancelled',
        units: [],
      })
      continue
    }
    if (query.type === 'projectMergeUnits') {
      const source = resolveRequestSource(query)
      try {
        results.push(await queryProjectedMergeUnits(query, source, context))
      } finally {
        source.dispose()
      }
      await yieldWorker()
      continue
    }
    const identity = {
      documentId: query.documentId,
      snapshotVersion: query.snapshotVersion,
      languageId: query.languageId,
    }
    const units: (TreeSitterMergeUnit & { readonly languageId: string })[][] = []
    let status: 'ok' | 'stale' | 'cancelled' = 'ok'
    for (const range of query.ranges) {
      if (selections && selections % REVIEW_BATCH_YIELD_RANGES === 0) await yieldWorker()
      selections++
      const result = await queryMergeUnit({ ...query, type: 'mergeUnit', range }, context)
      if (result.status !== 'ok') {
        status = result.status
        break
      }
      units.push(
        (result.units ?? [result.unit]).map((unit) => ({ ...unit, languageId: result.languageId })),
      )
    }
    results.push(
      status === 'ok' ? { ...identity, status, units } : { ...identity, status, units: [] },
    )
  }
  return { results }
}

const queryProjectedMergeUnits = async (
  request: TreeSitterProjectedMergeUnitsRequest,
  source: TreeSitterPieceTableInput,
  parent?: CancellationContext,
): Promise<TreeSitterProjectedMergeUnitsResult> => {
  const identity = {
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
  }
  const base = cachedDocumentForVersion(
    request.runtimeSessionId,
    request.languageId,
    request.baseSnapshotVersion,
  )
  if (!base) return { ...identity, status: 'stale', units: [] }
  const context: CancellationContext = {
    ...createCancellationContext(request.cancellationBuffer, PARSE_BUDGET_MS),
    parent,
    isStale: () =>
      cachedDocumentForVersion(
        request.runtimeSessionId,
        request.languageId,
        request.baseSnapshotVersion,
      ) !== base,
  }
  let prepared: { readonly entry: ProjectedDocument; readonly retained: boolean } | undefined
  let committed = false
  try {
    assertNotCancelled(context)
    const runtime = await ensureRuntime(request.languageId)
    assertNotCancelled(context)
    prepared = await projectedDocument(request, source, base, runtime, context)
    assertNotCancelled(context)
    const units = await projectedUnits(request, prepared.entry, context)
    assertNotCancelled(context)
    if (!prepared.retained) retainProjectedDocument(prepared.entry)
    committed = true
    return { ...identity, status: 'ok', units }
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled)
      return { ...identity, status: 'cancelled', units: [] }
    throw error
  } finally {
    if (prepared && !prepared.retained && !committed)
      disposeProjectedSnapshot(prepared.entry.document)
  }
}

const projectedDocument = async (
  request: TreeSitterProjectedMergeUnitsRequest,
  source: TreeSitterPieceTableInput,
  base: ParsedDocument,
  runtime: Runtime,
  context: CancellationContext,
): Promise<{ readonly entry: ProjectedDocument; readonly retained: boolean }> => {
  const entries =
    projectedDocuments.get(request.runtimeSessionId) ?? new Map<number, ProjectedDocument>()
  const existing = entries.get(request.snapshotVersion)
  const expanded =
    existing?.parentRange &&
    request.ranges.some((range) => {
      const root = existing.document.layers[0]!.tree.rootNode
      return range.startIndex < root.startIndex || range.endIndex > root.endIndex
    })
  if (existing && existing.base === base && existing.document.size === source.length && !expanded) {
    return { entry: existing, retained: true }
  }
  let baseTree = base.layers.find((layer) => layer.kind === 'root')?.tree ?? base.mergeUnitTree
  if (!baseTree) {
    baseTree = await parseTreeSlices(runtime, base.source, context, { phase: 'parseRoot' })
    base.mergeUnitTree = baseTree
  }
  assertNotCancelled(context)
  const parser = new Parser().setLanguage(runtime.language)
  let projected
  try {
    projected = parseProjectedTree(
      parser,
      baseTree,
      (index, _position, end) => readTreeSitterPieceTableInput(source, index, end),
      source.read.text,
      request.inputEdits,
      {
        ranges: request.ranges,
        cancelled: () => isCancelled(context),
        bounded: !expanded && base.layers.every((layer) => layer.kind === 'root'),
      },
    )
  } finally {
    parser.delete()
  }
  if (isCancelled(context)) {
    projected?.tree.delete()
    throw new SyntaxRequestCancelled()
  }
  if (!projected) throw new SyntaxRequestCancelled()
  const rootLayer = rootLayerForTree(runtime, projected.tree)
  let document: ParsedDocument
  try {
    document = await parseProjectedDocument({
      readOnly: true,
      documentId: request.documentId,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      source,
      rootLayer,
      context,
      oldDocument: base,
      inputEdits: request.inputEdits,
      injectionRanges: null,
      degraded: [],
    })
  } catch (error) {
    rootLayer.tree.delete()
    throw error
  }
  if (isCancelled(context)) {
    disposeProjectedSnapshot(document)
    throw new SyntaxRequestCancelled()
  }
  return {
    entry: {
      base,
      document,
      entries,
      runtimeSessionId: request.runtimeSessionId,
      parentRange: projected.parentRange,
    },
    retained: false,
  }
}

const parseProjectedDocument = async (
  options: ParseParsedDocumentOptions,
): Promise<ParsedDocument> => {
  if (options.languageId !== 'markdown') return parseParsedDocument(options)
  const support = await loadMarkdown()
  // Native Markdown takes a string; the projection owns this separate document and its fences.
  const markdown = new support.MarkdownDocument({ frontmatter: true })
  const source = options.source.retain()
  try {
    markdown.setText(readTreeSitterInputRange(source, 0, source.length))
    const document = await parseMarkdownFences(
      {
        readOnly: true,
        markdown,
        source,
        snapshotVersion: options.snapshotVersion,
        languageId: options.languageId,
        layers: [],
        degraded: [],
        missingLanguages: [],
        size: source.length,
        lastUsed: nextUse++,
      },
      options.context,
      options.oldDocument,
      options.inputEdits,
    )
    return { ...document, layers: [options.rootLayer, ...document.layers] }
  } catch (error) {
    markdown.dispose()
    source.dispose()
    throw error
  }
}

const disposeProjectedSnapshot = (snapshot: ParsedDocument): void => {
  snapshot.markdown?.dispose()
  disposeCachedSnapshot(snapshot)
}

const projectedUnits = async (
  request: TreeSitterProjectedMergeUnitsRequest,
  projected: ProjectedDocument,
  context: CancellationContext,
): Promise<TreeSitterProjectedMergeUnitsResult['units']> => {
  const result: Array<TreeSitterProjectedMergeUnitsResult['units'][number]> = []
  let selections = 0
  for (const requested of request.ranges) {
    if (selections && selections % REVIEW_BATCH_YIELD_RANGES === 0) await yieldWorker()
    selections++
    assertNotCancelled(context)
    const range = normalizedSyntaxRange(requested, projected.document.size)
    const layer =
      deepestLayerForSelection(projected.document, range) ?? projected.document.layers[0]!
    const runtime = await ensureRuntime(layer.languageId)
    assertNotCancelled(context)
    const source = runtime.descriptor.mergeUnitQuerySource
    const query = source?.trim()
      ? (runtime.mergeUnitQuery ??= new Query(runtime.language, source))
      : null
    const parents = (projected.document.mergeUnitParents ??= new WeakMap())
    const eligibility = query ? (parents.get(query) ?? new Map<number, boolean>()) : undefined
    if (query && eligibility) parents.set(query, eligibility)
    const queryContext = {
      analysis: request.analysis,
      contentKey: request.contentKey,
      parents: eligibility,
      parentRange: layer.kind === 'root' ? projected.parentRange : undefined,
      parentRoot: projected.parentRange
        ? (projected.base.layers[0]?.tree.rootNode ?? projected.base.mergeUnitTree?.rootNode)
        : undefined,
      progressCallback: () => isCancelled(context),
    }
    const units = selectProjectedUnits(
      layer.tree.rootNode,
      query,
      range,
      request.selection,
      queryContext,
    )
    const selected = units.length
      ? units
      : [
          analyzeLineMergeUnit(
            layer.tree.rootNode,
            lineMergeUnit(projected.document.source.read.text, range),
            queryContext,
          ),
        ]
    result.push(selected.map((unit) => ({ ...unit, languageId: layer.languageId })))
  }
  return result
}

const selectProjectedUnits = (
  root: Node,
  query: Query | null,
  range: TreeSitterSyntaxRange,
  selection: 'enclosing' | 'touching' | undefined,
  context: import('./mergeUnits').MergeUnitQueryContext,
): readonly TreeSitterMergeUnit[] => {
  if (!query) return []
  if (selection === 'touching') return touchingMergeUnits(root, query, range, context)
  const unit = enclosingMergeUnit(root, query, range, context)
  return unit ? [unit] : []
}

const retainProjectedDocument = (entry: ProjectedDocument): void => {
  const existing = entry.entries.get(entry.document.snapshotVersion)
  if (existing) releaseProjectedDocument(existing)
  entry.entries.set(entry.document.snapshotVersion, entry)
  const dependencies = (entry.base.projections ??= new Set())
  dependencies.add(entry)
  projectedDocuments.set(entry.runtimeSessionId, entry.entries)
  evictProjectedDocuments(entry.entries)
}

const releaseProjectedDocument = (entry: ProjectedDocument): void => {
  entry.entries.delete(entry.document.snapshotVersion)
  entry.base.projections!.delete(entry)
  if (entry.base.projections!.size === 0) entry.base.projections = undefined
  if (entry.entries.size === 0) projectedDocuments.delete(entry.runtimeSessionId)
  disposeProjectedSnapshot(entry.document)
}

const evictProjectedDocuments = (entries: Map<number, ProjectedDocument>): void => {
  const units = () =>
    Array.from(entries.values()).reduce((sum, entry) => sum + entry.document.size, 0)
  while (
    entries.size > MAX_RETAINED_SNAPSHOTS ||
    (entries.size > 1 && units() > MAX_RETAINED_SOURCE_UNITS)
  ) {
    const oldest = entries.entries().next().value
    if (!oldest) return
    releaseProjectedDocument(oldest[1])
  }
}

const dropProjectedDocuments = (entries: Set<ProjectedDocument>): void => {
  for (const entry of entries) {
    projectionCleanupVisits++
    releaseProjectedDocument(entry)
  }
}

const queryMergeUnit = async (
  request: TreeSitterMergeUnitRequest,
  parent?: CancellationContext,
): Promise<TreeSitterMergeUnitResult> => {
  const identity = {
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
  }
  const cached = cachedDocumentForVersion(
    request.runtimeSessionId,
    request.languageId,
    request.snapshotVersion,
  )
  if (!cached) return { ...identity, status: 'stale', unit: null }
  const startIndex = Math.max(
    0,
    Math.min(request.range.startIndex, request.range.endIndex, cached.size),
  )
  const endIndex = Math.max(
    startIndex,
    Math.min(Math.max(request.range.startIndex, request.range.endIndex), cached.size),
  )
  const range = { startIndex, endIndex }
  const layer = deepestLayerForSelection(cached, range)
  const languageId = layer?.languageId ?? cached.languageId
  const runtime = await ensureRuntime(languageId)
  assertRuntimeSessionActive(request.runtimeSessionId)
  if (
    cachedDocumentForVersion(
      request.runtimeSessionId,
      request.languageId,
      request.snapshotVersion,
    ) !== cached
  )
    return { ...identity, status: 'stale', unit: null }
  const context: CancellationContext = {
    ...createCancellationContext(request.cancellationBuffer, PARSE_BUDGET_MS),
    parent,
    isStale: () =>
      cachedDocumentForVersion(
        request.runtimeSessionId,
        request.languageId,
        request.snapshotVersion,
      ) !== cached,
  }
  try {
    assertNotCancelled(context)
    const source = runtime.descriptor.mergeUnitQuerySource
    if (!source?.trim() && !request.analysis && !request.contentKey)
      return {
        ...identity,
        languageId,
        status: 'ok',
        unit: lineMergeUnit(cached.source.read.text, range),
      }

    // The native Markdown renderer does not expose its block tree.
    let tree = layer?.tree ?? cached.mergeUnitTree
    if (!tree) {
      const parsed = await parseTreeSlices(runtime, cached.source, context, { phase: 'parseRoot' })
      if (isCancelled(context)) {
        parsed.delete()
        return { ...identity, status: 'cancelled', unit: null }
      }
      tree = cached.mergeUnitTree ??= parsed
      if (tree !== parsed) parsed.delete()
    }
    const query = source?.trim()
      ? (runtime.mergeUnitQuery ??= new Query(runtime.language, source))
      : null
    const parents = (cached.mergeUnitParents ??= new WeakMap())
    const eligibility = query ? (parents.get(query) ?? new Map<number, boolean>()) : undefined
    if (query && eligibility) parents.set(query, eligibility)
    const queryContext = {
      analysis: request.analysis,
      contentKey: request.contentKey,
      parents: eligibility,
      progressCallback: () => isCancelled(context),
    }
    const units =
      query && request.selection === 'touching'
        ? touchingMergeUnits(tree.rootNode, query, range, queryContext)
        : []
    const unit =
      units[0] ?? (query ? enclosingMergeUnit(tree.rootNode, query, range, queryContext) : null)
    assertNotCancelled(context)
    const selected =
      unit ??
      analyzeLineMergeUnit(
        tree.rootNode,
        lineMergeUnit(cached.source.read.text, range),
        queryContext,
      )
    assertNotCancelled(context)
    return {
      ...identity,
      languageId,
      status: 'ok',
      unit: selected,
      ...(request.selection === 'touching' ? { units: units.length ? units : [selected] } : {}),
    }
  } catch (error) {
    if (error instanceof SyntaxRequestCancelled)
      return { ...identity, status: 'cancelled', unit: null }
    throw error
  }
}

const selectDocument = async (
  request: TreeSitterSelectionRequest,
): Promise<TreeSitterSelectionResult> => {
  const cached = cachedDocumentForVersion(
    request.runtimeSessionId,
    request.languageId,
    request.snapshotVersion,
  )

  if (!cached) return staleSelectionResult(request)
  return {
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    status: 'ok',
    ranges: request.ranges.map((range) => {
      if (cached.languageId === 'markdown') return markdownSelection(cached, range)
      return selectionRangeForAction(layerForSelection(cached, range).tree, request.action, range)
    }),
  }
}

const selectionRangeForAction = (
  tree: Tree,
  action: TreeSitterSelectionRequest['action'],
  range: TreeSitterSelectionRange,
): TreeSitterSelectionRange => {
  if (action === 'selectToken') return tokenRangeAt(tree.rootNode, range)
  return expandedRangeAt(tree.rootNode, range)
}

const tokenRangeAt = (root: Node, range: TreeSitterSelectionRange): TreeSitterSelectionRange => {
  const index = clampSelectionIndex(root, range.startIndex)
  const node = nonEmptyNode(root.descendantForIndex(index, index), root)
  return rangeForSelectionNode(node)
}

const expandedRangeAt = (root: Node, range: TreeSitterSelectionRange): TreeSitterSelectionRange => {
  const node = root.namedDescendantForIndex(range.startIndex, range.endIndex) ?? root
  const containing = containingNamedNode(node, range)
  return rangeForSelectionNode(containing)
}

const containingNamedNode = (node: Node, range: TreeSitterSelectionRange): Node => {
  let current: Node | null = node

  while (current) {
    if (current.isNamed && strictlyContainsRange(current, range)) return current
    current = current.parent
  }

  return node.tree.rootNode
}

const nonEmptyNode = (node: Node | null, fallback: Node): Node => {
  let current = node

  while (current) {
    if (current.endIndex > current.startIndex) return current
    current = current.parent
  }

  return fallback
}

const rangeForSelectionNode = (node: Node): TreeSitterSelectionRange => ({
  startIndex: node.startIndex,
  endIndex: node.endIndex,
})

const strictlyContainsRange = (node: Node, range: TreeSitterSelectionRange): boolean => {
  if (node.startIndex > range.startIndex) return false
  if (node.endIndex < range.endIndex) return false
  return node.startIndex < range.startIndex || node.endIndex > range.endIndex
}

const clampSelectionIndex = (root: Node, index: number): number => {
  if (root.endIndex <= root.startIndex) return root.startIndex
  return Math.max(root.startIndex, Math.min(index, root.endIndex - 1))
}

const layerForSelection = (
  document: ParsedDocument,
  range: TreeSitterSelectionRange,
): ParsedLayer => deepestLayerForSelection(document, range) ?? rootLayerForDocument(document)

const deepestLayerForSelection = (
  document: ParsedDocument,
  range: TreeSitterSelectionRange,
): ParsedLayer | null => {
  let best: ParsedLayer | null = null
  for (const layer of document.layers) {
    if (!layerContainsSelection(layer, range)) continue
    if (best && layer.depth < best.depth) continue
    best = layer
  }

  return best
}

const layerContainsSelection = (layer: ParsedLayer, range: TreeSitterSelectionRange): boolean => {
  if (layer.kind === 'root') return true
  return layer.ranges.some((layerRange) => rangeInsideLayerRange(range, layerRange))
}

const rangeInsideLayerRange = (
  range: TreeSitterSelectionRange,
  layerRange: TreeSitterRange,
): boolean => {
  const start = Math.min(range.startIndex, range.endIndex)
  const end = Math.max(range.startIndex, range.endIndex)
  if (start < layerRange.startIndex) return false
  if (end > layerRange.endIndex) return false
  return true
}

const rootLayerForDocument = (document: ParsedDocument): ParsedLayer => {
  const root = document.layers.find((layer) => layer.kind === 'root')
  if (!root) throw new Error('Tree-sitter parsed document is missing a root layer')
  return root
}

const staleSelectionResult = (request: TreeSitterSelectionRequest): TreeSitterSelectionResult => ({
  documentId: request.documentId,
  snapshotVersion: request.snapshotVersion,
  languageId: request.languageId,
  status: 'stale',
  ranges: request.ranges,
})

const replaceCachedDocument = (documentId: string, snapshot: ParsedDocument): void => {
  const cache = ensureDocumentCache(documentId)
  if (snapshot.markdown) {
    for (const old of cache.snapshots) disposeCachedSnapshot(old)
    cache.snapshots.length = 0
  }
  const existingIndex = cache.snapshots.findIndex(
    (item) => item.snapshotVersion === snapshot.snapshotVersion,
  )

  if (existingIndex !== -1) {
    const existing = cache.snapshots.splice(existingIndex, 1, snapshot)[0]
    if (existing) disposeCachedSnapshot(existing)
  } else {
    cache.snapshots.push(snapshot)
  }

  evictCachedSnapshots(cache)
}

const ensureDocumentCache = (documentId: string): DocumentCache => {
  const existing = documentCaches.get(documentId)
  if (existing) return existing

  const cache = { documentId, snapshots: [] }
  documentCaches.set(documentId, cache)
  return cache
}

const cachedDocumentForVersion = (
  documentId: string,
  languageId: TreeSitterLanguageId,
  snapshotVersion: number,
): ParsedDocument | null => {
  const cache = documentCaches.get(documentId)
  if (!cache) return null

  const snapshot = cache.snapshots.find((item) => {
    return item.languageId === languageId && item.snapshotVersion === snapshotVersion
  })
  if (!snapshot || !snapshot.source.read.isValid()) return null
  if (snapshot.markdown && markdownDocuments.get(documentId)?.snapshotVersion !== snapshotVersion)
    return null

  snapshot.lastUsed = nextUse++
  return snapshot
}

const evictCachedSnapshots = (cache: DocumentCache): void => {
  cache.snapshots.sort((left, right) => right.snapshotVersion - left.snapshotVersion)

  while (cache.snapshots.length > MAX_RETAINED_SNAPSHOTS) {
    disposeOldestRetainedSnapshot(cache.snapshots)
  }

  while (retainedSourceUnits(cache.snapshots) > MAX_RETAINED_SOURCE_UNITS) {
    if (cache.snapshots.length <= 2) return
    disposeOldestRetainedSnapshot(cache.snapshots)
  }
}

const disposeOldestRetainedSnapshot = (snapshots: ParsedDocument[]): void => {
  let oldestIndex = Math.min(2, snapshots.length - 1)

  for (let index = oldestIndex + 1; index < snapshots.length; index++) {
    if (snapshots[index]!.lastUsed >= snapshots[oldestIndex]!.lastUsed) continue
    oldestIndex = index
  }

  const [oldest] = snapshots.splice(oldestIndex, 1)
  if (oldest) disposeCachedSnapshot(oldest)
}

const retainedSourceUnits = (snapshots: readonly ParsedDocument[]): number =>
  snapshots.reduce((sum, snapshot) => sum + snapshot.size, 0)

// Injected MDX is a separate language subject. Its resolver sees only that fence's source.
const appendInjectedMarkdown = async (
  layer: ParsedLayer,
  result: Writable<FlattenedDocument>,
  requested?: TreeSitterSyntaxRange,
): Promise<void> => {
  if (layer.kind === 'root' || layer.languageId !== 'mdx') return
  const support = await loadMarkdown()
  let scope = injectedMarkdown.get(layer.tree)
  if (!scope) {
    const root = layer.tree.rootNode
    const document = new support.MarkdownDocument()
    document.setText(support.markdownMdxSource(root.text, root, root.startIndex))
    scope = { document, offset: root.startIndex, row: root.startPosition.row }
    injectedMarkdown.set(layer.tree, scope)
  }
  const { document, offset, row } = scope
  const range = {
    startIndex: Math.max(0, (requested?.startIndex ?? offset) - offset),
    endIndex:
      Math.min(layer.tree.rootNode.endIndex, requested?.endIndex ?? layer.tree.rootNode.endIndex) -
      offset,
  }
  const captures = support.markdownCaptures(document, range).map((capture) => ({
    ...capture,
    startIndex: capture.startIndex + offset,
    endIndex: capture.endIndex + offset,
  }))
  const folds = support.markdownFolds(document, range).map((fold) => ({
    ...fold,
    startIndex: fold.startIndex + offset,
    endIndex: fold.endIndex + offset,
    startLine: fold.startLine + row,
    endLine: fold.endLine + row,
  }))
  appendItems(result.captures, captures)
  appendItems(result.folds, folds)
}

const disposeLayer = (layer: ParsedLayer): void => {
  injectedMarkdown.get(layer.tree)?.document.dispose()
  injectedMarkdown.delete(layer.tree)
  layer.tree.delete()
}

const disposeCachedSnapshot = (snapshot: ParsedDocument): void => {
  if (snapshot.projections) dropProjectedDocuments(snapshot.projections)
  snapshot.mergeUnitTree?.delete()
  for (const layer of snapshot.layers) disposeLayer(layer)
  snapshot.source.dispose()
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
  markdownDocuments.get(runtimeSessionId)?.document.dispose()
  markdownDocuments.delete(runtimeSessionId)
  const cache = documentCaches.get(runtimeSessionId)
  if (!cache) return []

  documentCaches.delete(runtimeSessionId)
  projectedDocuments.delete(runtimeSessionId)
  return cache.snapshots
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
  scopeCompatSupport?.disposeScopeDocument(runtimeSessionId)
  const snapshots = detachDocument(runtimeSessionId)
  if (snapshots.length === 0) return undefined

  await waitForQuiet(() => requestsReceived, releaseQuietRound, DOCUMENT_RELEASE_MAX_ROUNDS)
  let resumedAt = nowMs()
  for (const snapshot of snapshots) {
    if (snapshot.projections) dropProjectedDocuments(snapshot.projections)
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

const disposeCachedSnapshotsForLanguage = (languageId: TreeSitterLanguageId): void => {
  for (const cache of documentCaches.values()) {
    disposeCachedSnapshotsMatchingLanguage(cache, languageId)
  }
}

const disposeCachedSnapshotsMatchingLanguage = (
  cache: DocumentCache,
  languageId: TreeSitterLanguageId,
): void => {
  const retained: ParsedDocument[] = []

  for (const snapshot of cache.snapshots) {
    if (snapshot.languageId !== languageId) {
      retained.push(snapshot)
      continue
    }

    disposeCachedSnapshot(snapshot)
  }

  cache.snapshots.length = 0
  appendItems(cache.snapshots, retained)
}

const disposeAll = (): void => {
  scopeCompatSupport?.disposeAllScopeCompat()
  for (const runtimeSessionId of bootstrapDocuments.keys()) disposeBootstrap(runtimeSessionId)
  latestSnapshotVersions.clear()
  activeDocumentRequestIds.clear()
  supersededRequestIds.clear()
  viewportFirstSessions.clear()
  for (const cache of documentCaches.values()) {
    for (const snapshot of cache.snapshots) disposeCachedSnapshot(snapshot)
  }

  documentCaches.clear()
  projectedDocuments.clear()
  for (const state of markdownDocuments.values()) state.document.dispose()
  markdownDocuments.clear()
  sourceReader.dispose()
  languageDescriptors.clear()
  for (const sliceLanguageId of sliceRuntimes.keys()) disposeSliceLanguage(sliceLanguageId)
  sliceGrammars.clear()
  languageDescriptorOrder.length = 0
  languageRegistryVersion += 1
  for (const promise of runtimePromises.values()) {
    void promise.then(disposeRuntime).catch(() => undefined)
  }
  runtimePromises.clear()
  activeRuntimeTasks.clear()
  activeWorkerTasks.clear()
  disposedRuntimeSessions.clear()
  parserInitPromise = null
  if (yieldChannel && pendingYields.length === 0) {
    yieldChannel.port1.close()
    yieldChannel.port2.close()
    yieldChannel = null
  }
}

const disposeRuntime = (runtime: Runtime): void => {
  runtime.highlightQuery?.delete()
  runtime.foldQuery?.delete()
  runtime.injectionQuery?.delete()
  runtime.mergeUnitQuery?.delete()
  runtime.parser.delete()
}

const disposeRuntimeForLanguage = (languageId: TreeSitterLanguageId): void => {
  scopeCompatSupport?.disposeScopePacksForLanguage(languageId)
  const runtime = runtimePromises.get(languageId)
  if (!runtime) return

  runtimePromises.delete(languageId)
  void runtime.then(disposeRuntime).catch(() => undefined)
}

const normalizeLanguageDescriptor = (
  descriptor: TreeSitterLanguageDescriptor,
): TreeSitterLanguageDescriptor => ({
  id: normalizeLanguageId(descriptor.id),
  wasmUrl: normalizeWasmUrl(descriptor.wasmUrl, descriptor.id),
  extensions: uniqueItems(descriptor.extensions.map(normalizeExtension)),
  aliases: uniqueItems(descriptor.aliases.map(normalizeAlias)),
  highlightQuerySource: descriptor.highlightQuerySource,
  foldQuerySource: descriptor.foldQuerySource,
  injectionQuerySource: descriptor.injectionQuerySource,
  mergeUnitQuerySource: descriptor.mergeUnitQuerySource,
  extraWasmUrls: descriptor.extraWasmUrls,
})

const moveLanguageToEnd = (languageId: TreeSitterLanguageId): void => {
  const index = languageDescriptorOrder.indexOf(languageId)
  if (index !== -1) languageDescriptorOrder.splice(index, 1)
  languageDescriptorOrder.push(languageId)
}

const languageDescriptorsEqual = (
  left: TreeSitterLanguageDescriptor,
  right: TreeSitterLanguageDescriptor,
): boolean =>
  left.id === right.id &&
  left.wasmUrl === right.wasmUrl &&
  sameItems(left.extensions, right.extensions) &&
  sameItems(left.aliases, right.aliases) &&
  left.highlightQuerySource === right.highlightQuerySource &&
  left.foldQuerySource === right.foldQuerySource &&
  left.injectionQuerySource === right.injectionQuerySource &&
  left.mergeUnitQuerySource === right.mergeUnitQuerySource &&
  sameWasmUrls(left.extraWasmUrls, right.extraWasmUrls)

const sameWasmUrls = (
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean => {
  const leftKeys = Object.keys(left ?? {})
  if (leftKeys.length !== Object.keys(right ?? {}).length) return false
  return leftKeys.every((key) => left?.[key] === right?.[key])
}

const sameItems = (left: readonly string[], right: readonly string[]): boolean => {
  if (left.length !== right.length) return false
  return left.every((item, index) => item === right[index])
}

const normalizeLanguageId = (languageId: string): TreeSitterLanguageId => {
  const normalized = languageId.trim()
  if (normalized) return normalized

  throw new Error('Tree-sitter language id cannot be empty')
}

const normalizeWasmUrl = (wasmUrl: string, languageId: string): string => {
  const normalized = wasmUrl.trim()
  if (normalized) return normalized

  throw new Error(`Tree-sitter language "${languageId}" is missing a wasmUrl`)
}

const normalizeExtension = (extension: string): string => {
  const normalized = extension.trim().toLowerCase()
  if (!normalized) throw new Error('Tree-sitter language extension cannot be empty')
  if (normalized.startsWith('.')) return normalized
  return `.${normalized}`
}

const normalizeAlias = (alias: string): string => {
  const normalized = alias.trim().toLowerCase()
  if (normalized) return normalized

  throw new Error('Tree-sitter language alias cannot be empty')
}

const uniqueItems = <T>(items: readonly T[]): readonly T[] => Array.from(new Set(items))

const isCancelled = (context: CancellationContext): boolean => {
  if (context.parent && isCancelled(context.parent)) return true
  if (context.isStale?.()) return true
  if (context.flag && Atomics.load(context.flag, 0) === 1) return true
  return nowMs() - context.startedAt > context.budgetMs
}

const assertNotCancelled = (context: CancellationContext): void => {
  if (isCancelled(context)) throw new SyntaxRequestCancelled()
}

const nowMs = (): number => globalThis.performance?.now() ?? Date.now()

const applyTextEdit = (
  text: string,
  startIndex: number,
  oldEndIndex: number,
  insertedText: string,
): string => text.slice(0, startIndex) + insertedText + text.slice(oldEndIndex)

const applyTextEdits = (
  text: string,
  edits: readonly TreeSitterEditRequest['edits'][number][],
): string => {
  let next = text
  const sorted = edits.toSorted((left, right) => right.from - left.from || right.to - left.to)

  for (const edit of sorted) {
    next = applyTextEdit(next, edit.from, edit.to, edit.text)
  }

  return next
}

const appendItems = <T>(target: T[], items: readonly T[]): void => {
  for (const item of items) target.push(item)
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
  if (payload.type === 'highlightOpen') return highlightThemeOpen(payload, source!)
  if (payload.type === 'highlightEdit') return highlightThemeEdit(payload, source!)
  if (payload.type === 'highlightRecolor') return highlightThemeRecolor(payload)
  if (payload.type === 'highlightTheme') return highlightThemeLoad(payload)

  if (payload.type === 'parse') return parseDocument(payload, source!, request.id)
  if (payload.type === 'edit') return editDocument(payload, source!, request.id)
  if (payload.type === 'queryRange') return queryDocumentRange(payload)
  if (payload.type === 'selection') return selectDocument(payload)
  if (payload.type === 'reviewBatch') return queryReviewBatch(payload)
  if (payload.type === 'mergeUnit') return queryMergeUnit(payload)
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
      payload.includeRetention ? inspectRetention() : undefined,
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
    payload.type === 'parse' ||
    payload.type === 'edit' ||
    payload.type === 'projectMergeUnits' ||
    payload.type === 'highlightOpen' ||
    payload.type === 'highlightEdit'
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
  const isSerializedHighlight =
    payload.type === 'highlightOpen' ||
    payload.type === 'highlightEdit' ||
    payload.type === 'highlightRecolor'
  const task =
    (markdown ||
      isSerializedHighlight ||
      payload.type === 'projectMergeUnits' ||
      payload.type === 'reviewBatch') &&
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

type RetentionResources = {
  readonly snapshots: Set<ParsedDocument>
  readonly trees: Set<Tree>
  readonly markdown: Set<MarkdownDocument>
  readonly injectedMarkdown: Set<MarkdownDocument>
}

const inspectSnapshotRetention = (
  snapshot: ParsedDocument,
  resources: RetentionResources,
): TreeSitterWorkerRetentionSnapshot['documents'][number]['snapshots'][number] => {
  resources.snapshots.add(snapshot)
  const trees = new Set<Tree>()
  if (snapshot.mergeUnitTree) {
    trees.add(snapshot.mergeUnitTree)
    resources.trees.add(snapshot.mergeUnitTree)
  }
  const markdown = new Set<MarkdownDocument>()
  if (snapshot.markdown) markdown.add(snapshot.markdown)
  for (const layer of snapshot.layers) {
    trees.add(layer.tree)
    resources.trees.add(layer.tree)
    const injected = injectedMarkdown.get(layer.tree)
    if (!injected) continue
    markdown.add(injected.document)
    resources.injectedMarkdown.add(injected.document)
  }
  for (const document of markdown) resources.markdown.add(document)
  return {
    snapshotVersion: snapshot.snapshotVersion,
    languageId: snapshot.languageId,
    sourceUnits: snapshot.source.length,
    layerCount: snapshot.layers.length,
    treeCount: trees.size,
    markdownDocumentCount: markdown.size,
  }
}

const inspectSourceRetention = (): TreeSitterWorkerRetentionSnapshot['source'] => {
  const retention = sourceReader.inspect()
  return {
    documentCount: retention.documents,
    readCount: retention.reads,
    pinCount: retention.pins,
    sourceUnits: retention.sourceUnits,
  }
}

const inspectSharedRetention = async (): Promise<TreeSitterWorkerRetentionSnapshot['shared']> => {
  const results = await Promise.allSettled(runtimePromises.values())
  const runtimes = new Set<Runtime>()
  for (const result of results) {
    if (result.status === 'fulfilled') runtimes.add(result.value)
  }
  const parsers = new Set<Parser>()
  const languages = new Set<Language>()
  const queries = new Set<Query>()
  for (const runtime of runtimes) {
    parsers.add(runtime.parser)
    languages.add(runtime.language)
    if (runtime.highlightQuery) queries.add(runtime.highlightQuery)
    if (runtime.foldQuery) queries.add(runtime.foldQuery)
    if (runtime.injectionQuery) queries.add(runtime.injectionQuery)
    if (runtime.mergeUnitQuery) queries.add(runtime.mergeUnitQuery)
  }
  const slices = await Promise.allSettled(sliceRuntimes.values())
  for (const slice of slices) {
    if (slice.status !== 'fulfilled') continue
    languages.add(slice.value.language)
    if (slice.value.highlightQuery) queries.add(slice.value.highlightQuery)
  }
  const grammars = await Promise.allSettled(sliceGrammars.values())
  for (const grammar of grammars) {
    if (grammar.status === 'fulfilled') languages.add(grammar.value)
  }
  const initialization = await Promise.allSettled(parserInitPromise ? [parserInitPromise] : [])
  const memoryBytes = initialization[0]?.status === 'fulfilled' ? heap().buffer.byteLength : null
  return {
    registeredLanguages: languageDescriptors.size,
    wasmMemory:
      memoryBytes === null
        ? { kind: 'uninitialized' }
        : { kind: 'committed', bytes: memoryBytes, pages: memoryBytes / 65_536 },
    runtimeEntries: runtimePromises.size,
    runtimeCount: runtimes.size,
    parserCount: parsers.size,
    languageCount: languages.size,
    queryCount: queries.size,
    sliceLanguageCount: sliceRuntimes.size,
    sliceGrammarCount: sliceGrammars.size,
    runtimes: Array.from(runtimes, (runtime) => ({
      languageId: runtime.descriptor.id,
      highlightQueryCount: Number(runtime.highlightQuery !== null),
      foldQueryCount: Number(runtime.foldQuery !== null),
      injectionQueryCount: Number(runtime.injectionQuery !== null),
      mergeUnitQueryCount: Number(runtime.mergeUnitQuery !== null),
    })),
  }
}

const inspectRetention = async (): Promise<{
  readonly retention: TreeSitterWorkerRetentionSnapshot
}> => {
  const shared = await inspectSharedRetention()
  const resources: RetentionResources = {
    snapshots: new Set(),
    trees: new Set(),
    markdown: new Set(),
    injectedMarkdown: new Set(),
  }
  for (const state of markdownDocuments.values()) resources.markdown.add(state.document)
  const documents = Array.from(documentCaches, ([runtimeSessionId, cache]) => ({
    runtimeSessionId,
    snapshots: cache.snapshots
      .concat(
        Array.from(
          projectedDocuments.get(runtimeSessionId)?.values() ?? [],
          (entry) => entry.document,
        ),
      )
      .map((snapshot) => inspectSnapshotRetention(snapshot, resources)),
  }))
  const previews = Array.from(bootstrapDocuments, ([runtimeSessionId, staged]) => ({
    runtimeSessionId,
    snapshots: staged.preview ? [inspectSnapshotRetention(staged.preview, resources)] : [],
  }))
  const unmeasuredWasm: readonly 'wasm-committed'[] =
    shared.wasmMemory.kind === 'uninitialized' ? ['wasm-committed'] : []
  const unmeasuredBytes: TreeSitterWorkerRetentionSnapshot['unmeasuredBytes'] = [
    'javascript-objects',
    'source-strings',
    'grammars-parsers-queries',
    'trees',
    'markdown-documents',
    'worker-heap',
  ]
  return {
    retention: {
      documentCount: new Set(
        Array.from(documentCaches.keys()).concat(Array.from(bootstrapDocuments.keys())),
      ).size,
      snapshotCount: resources.snapshots.size,
      projectionCleanupVisits,
      treeCount: resources.trees.size,
      markdownDocumentEntries: markdownDocuments.size,
      markdownDocumentCount: resources.markdown.size,
      injectedMarkdownDocumentCount: resources.injectedMarkdown.size,
      documents: documents.concat(previews),
      source: inspectSourceRetention(),
      shared,
      unmeasuredResources: ['markdown-parser-language-query-handles', 'markdown-tree-handles'],
      unmeasuredBytes: unmeasuredBytes.concat(unmeasuredWasm, ['wasm-allocator-live']),
    },
  }
}

const workerScope = globalThis as typeof globalThis & {
  readonly importScripts?: unknown
  onmessage?: (event: MessageEvent<TreeSitterWorkerRequest>) => void
  postMessage?: (response: TreeSitterWorkerResponse, transfer?: Transferable[]) => void
}

const shouldInstallWorkerHandler = (): boolean => {
  if (typeof workerScope.postMessage !== 'function') return false
  return typeof document === 'undefined'
}

if (shouldInstallWorkerHandler()) {
  workerScope.onmessage = (event: MessageEvent<TreeSitterWorkerRequest>): void => {
    const request = event.data
    void executeRequest(request)
      .then((result) => postResponse({ id: request.id, ok: true, result }))
      .catch((error) => {
        postResponse({ id: request.id, ok: false, error: createErrorMessage(error) })
      })
  }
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

function responseTransfers(response: TreeSitterWorkerResponse): Transferable[] {
  if (!response.ok) return []

  const result = response.result
  if (!result) return []
  const transfers: Transferable[] = []
  if ('tokensPacked' in result && result.tokensPacked)
    transfers.push(...packedEditorTokenTransfers(result.tokensPacked))
  if ('records' in result && result.records) transfers.push(result.records.data.buffer)
  return transfers
}
