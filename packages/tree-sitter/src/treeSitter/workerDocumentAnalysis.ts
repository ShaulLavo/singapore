import { ParseResultMode } from './types'
import { packEditorTokens } from '@singapore-editor/core'
import type * as ScopeCompatSupportModule from './scopeCompat'
import type {
  TreeSitterSyntaxRange,
  TreeSitterCapture,
  FoldRange,
  TreeSitterParseResult,
  BracketInfo,
  TreeSitterError,
  TreeSitterInjectionInfo,
  TreeSitterRequestTheme,
  TreeSitterDegradedState,
} from './types'
import {
  type ParsedDocument,
  type FlattenedDocument,
  appendItems,
  type ParsedLayer,
  type Writable,
} from './parsedDocument'
import {
  type CancellationContext,
  QUERY_BUDGET_MS,
  SyntaxRequestCancelled,
  createErrorMessage,
  measurePhase,
  runOptionalWorkerPhase,
  RangeSnapshotReleased,
  nowMs,
  yieldWorker,
  assertNotCancelled,
  runOptionalAsyncWorkerPhase,
} from './workerCancellation'
import { appendMarkdownResult, appendInjectedMarkdown } from './workerMarkdown'
import { packHighlights, collectCaptures, collectFolds } from './workerQueries'
import { ensureLayerRangeIndex, layerFullBounds, queryLayerRangeIndex } from './scopeCompatSweep'
import {
  ensureHighlightQuery,
  ensureRuntime,
  loadScopeCompat,
  loadedScopeCompat,
  retainRuntime,
  type Runtime,
} from './workerLanguageRuntime'
import {
  emptyTreeData,
  collectTreeData,
  type TreeWalkVisitors,
  walkTreeCursorRange,
} from './workerTreeDiagnostics'
import type { Tree } from 'web-tree-sitter'

export type ThemeFlattenContext = {
  readonly support: typeof ScopeCompatSupportModule
  readonly themeRequest: TreeSitterRequestTheme
  readonly pinnedTheme: ScopeCompatSupportModule.CompiledThemeEntry
  readonly compat: Awaited<ReturnType<typeof ScopeCompatSupportModule.ensureScopeCompat>>
}

export type ResolvedRequestTheme =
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

export const prepareRequestTheme = async (
  themeRequest: TreeSitterRequestTheme | undefined,
  includeHighlights: boolean,
  resultMode: ParseResultMode | undefined,
  allowFailureFallback: boolean,
  context: CancellationContext,
): Promise<ResolvedRequestTheme> => {
  if (
    !themeRequest ||
    !includeHighlights ||
    resultMode === ParseResultMode.parseOnly ||
    resultMode === ParseResultMode.bootstrap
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

export const applyFailedThemeToResult = (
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

type FullFlattenOptions = {
  readonly theme?: ThemeFlattenContext
  readonly allowColorFailureFallback?: boolean
  readonly assertSnapshotLive?: () => void
  readonly pacing?: RangePacing
}

type RangeFlattenOptions = {
  readonly range: TreeSitterSyntaxRange
  readonly includeHighlights: boolean
  readonly includeCaptures: boolean
  /** Runs a long range in slices that return to the message loop between them. */
  readonly pacing?: RangePacing
  readonly theme?: ThemeFlattenContext
  readonly assertSnapshotLive?: () => void
}

type RangePacing = {
  /** False once the queried snapshot was released while the query was paused. */
  readonly isCurrent: () => boolean
  resumedAt: number
}

export const flattenDocument = async (
  document: ParsedDocument,
  context: CancellationContext,
  includeHighlights: boolean,
  includeCaptures: boolean,
  options: FullFlattenOptions = {},
): Promise<FlattenedDocument> => {
  const result = createEmptyFlattenedDocument()
  const assertSnapshotLive = options.assertSnapshotLive ?? (() => undefined)
  const queryContext = { ...context, budgetMs: QUERY_BUDGET_MS }
  const themed = options.theme && includeHighlights ? options.theme : undefined
  const reusedCapturesByLayer =
    themed && includeCaptures
      ? new Map<string, ScopeCompatSupportModule.ReusedLayerCaptures>()
      : undefined

  const pacing = options.pacing ?? { isCurrent: () => true, resumedAt: nowMs() }
  let coloredResult: ScopeCompatSupportModule.ColorizeDocumentRangeResult | null = null
  let colorFailure: { readonly themeRevision: string; readonly error: string } | null = null
  if (themed) {
    try {
      coloredResult = await themed.support.colorizeDocumentRange({
        document,
        range: { startIndex: 0, endIndex: document.size },
        themeRequest: themed.themeRequest,
        pinnedTheme: themed.pinnedTheme,
        compat: themed.compat,
        context: queryContext,
        includeCaptures,
        pacing,
        assertSnapshotLive,
        degraded: result.degraded,
        reusedCapturesByLayer,
      })
    } catch (error) {
      if (error instanceof SyntaxRequestCancelled || !options.allowColorFailureFallback) throw error
      colorFailure = {
        themeRevision: themed.themeRequest.themeRevision,
        error: createErrorMessage(error),
      }
    }
  }

  const collectStructuralCaptures = coloredResult
    ? includeCaptures
    : includeHighlights || includeCaptures
  appendMarkdownResult(
    document,
    result,
    { startIndex: 0, endIndex: document.size },
    collectStructuralCaptures,
  )
  appendItems(result.degraded, document.degraded)

  const fullRange = { startIndex: 0, endIndex: document.size }
  for (const layer of document.layers) {
    assertNotCancelled(queryContext)
    assertSnapshotLive()
    await flattenLayer(layer, result, queryContext, {
      documentSize: document.size,
      activeRanges: layer.kind === 'root' ? [fullRange] : layer.ranges,
      withCaptures: collectStructuralCaptures,
      theme: themed,
      pacing,
      reusedCapturesByLayer,
      assertSnapshotLive,
    })
  }

  const captures = measurePhase(context, 'captureSorting', () => sortCaptures(result.captures))
  if (coloredResult) {
    return {
      records: result.records,
      captures: includeCaptures ? captures : [],
      folds: sortFolds(result.folds),
      brackets: sortBrackets(result.brackets),
      errors: sortErrors(result.errors),
      injections: sortInjections(result.injections),
      degraded: result.degraded,
      tokensPacked: coloredResult.tokensPacked,
      theme: coloredResult.theme,
      untokenizedLines: coloredResult.untokenizedLines,
      grammarId: coloredResult.grammarId,
      colorReceipt: coloredResult.colorReceipt,
    }
  }
  if (colorFailure) {
    return {
      records: result.records,
      captures: includeCaptures ? captures : [],
      folds: sortFolds(result.folds),
      brackets: sortBrackets(result.brackets),
      errors: sortErrors(result.errors),
      injections: sortInjections(result.injections),
      degraded: result.degraded,
      tokensPacked: packHighlights([], false, context),
      theme: null,
      colorReceipt: {
        themeRevision: colorFailure.themeRevision,
        status: 'failed',
        error: colorFailure.error,
      },
    }
  }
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

export const flattenDocumentRange = async (
  document: ParsedDocument,
  context: CancellationContext,
  options: RangeFlattenOptions,
): Promise<FlattenedDocument> => {
  const result = createEmptyFlattenedDocument()
  const assertSnapshotLive = options.assertSnapshotLive ?? (() => undefined)
  const themed = options.theme && options.includeHighlights ? options.theme : undefined
  const collectStructuralCaptures = themed
    ? options.includeCaptures
    : options.includeHighlights || options.includeCaptures
  const reusedCapturesByLayer =
    themed && options.includeCaptures
      ? new Map<string, ScopeCompatSupportModule.ReusedLayerCaptures>()
      : undefined

  let coloredResult: ScopeCompatSupportModule.ColorizeDocumentRangeResult | null = null
  if (themed) {
    coloredResult = await themed.support.colorizeDocumentRange({
      document,
      range: options.range,
      themeRequest: themed.themeRequest,
      pinnedTheme: themed.pinnedTheme,
      compat: themed.compat,
      context,
      includeCaptures: options.includeCaptures,
      pacing: options.pacing,
      assertSnapshotLive,
      degraded: result.degraded,
      reusedCapturesByLayer,
    })
  }

  appendMarkdownResult(document, result, options.range, collectStructuralCaptures)
  appendItems(result.degraded, document.degraded)
  if (options.range.endIndex <= options.range.startIndex) {
    if (!coloredResult) return result
    return {
      ...result,
      tokensPacked: coloredResult.tokensPacked,
      theme: coloredResult.theme,
      untokenizedLines: coloredResult.untokenizedLines,
      grammarId: coloredResult.grammarId,
      colorReceipt: coloredResult.colorReceipt,
    }
  }

  for (const { layer, activeRanges } of queryLayerRangeIndex(
    ensureLayerRangeIndex(document),
    options.range,
  )) {
    if (options.pacing) await pauseRangeQuery(context, options.pacing, assertSnapshotLive)
    await flattenLayerRange(layer, result, context, {
      ...options,
      activeRanges,
      withCaptures: collectStructuralCaptures,
      reusedCapturesByLayer,
      assertSnapshotLive,
    })
  }

  const captures = measurePhase(context, 'captureSorting', () => sortCaptures(result.captures))
  if (coloredResult) {
    return {
      records: result.records,
      captures: options.includeCaptures ? captures : [],
      folds: sortFolds(result.folds),
      brackets: sortBrackets(result.brackets),
      errors: sortErrors(result.errors),
      injections: sortInjections(result.injections),
      degraded: result.degraded,
      tokensPacked: coloredResult.tokensPacked,
      theme: coloredResult.theme,
      untokenizedLines: coloredResult.untokenizedLines,
      grammarId: coloredResult.grammarId,
      colorReceipt: coloredResult.colorReceipt,
    }
  }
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

type LayerFlattenContext = {
  readonly documentSize: number
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
  readonly withCaptures: boolean
  readonly theme?: ThemeFlattenContext
  readonly pacing?: RangePacing
  readonly reusedCapturesByLayer?: Map<string, ScopeCompatSupportModule.ReusedLayerCaptures>
  readonly assertSnapshotLive: () => void
}

const collectOptionalLayerCaptures = (
  layer: ParsedLayer,
  runtime: Runtime,
  context: CancellationContext,
  degraded: TreeSitterDegradedState[],
  range?: TreeSitterSyntaxRange,
): readonly TreeSitterCapture[] => {
  const phase = range ? 'collect range highlights' : 'collect highlights'
  return runOptionalWorkerPhase(phase, [] as readonly TreeSitterCapture[], degraded, () =>
    withInjectionDepth(collectCaptures(layer.tree, runtime, context, range), layer.depth),
  )
}

const appendGapSubRangeCaptures = async (input: {
  readonly layer: ParsedLayer
  readonly runtime: Runtime
  readonly query: ReturnType<typeof ensureHighlightQuery>
  readonly capturePhase: string
  readonly rangeStart: number
  readonly rangeEnd: number
  readonly chunkOwnership: { claimedStart: boolean }
  readonly result: Writable<FlattenedDocument>
  readonly context: CancellationContext
  readonly theme: ThemeFlattenContext | undefined
  readonly pacing?: RangePacing
  readonly assertSnapshotLive?: () => void
}): Promise<void> => {
  const {
    layer,
    runtime,
    query,
    capturePhase,
    rangeStart,
    rangeEnd,
    chunkOwnership,
    result,
    context,
    theme,
  } = input
  for (let start = rangeStart; start < rangeEnd; start += RANGE_SLICE_UNITS) {
    if (input.pacing) await pauseRangeQuery(context, input.pacing, input.assertSnapshotLive)
    const chunk = { startIndex: start, endIndex: Math.min(rangeEnd, start + RANGE_SLICE_UNITS) }
    const sliceIndex = chunkOwnership.claimedStart ? 1 : 0
    chunkOwnership.claimedStart = true
    if (theme && query) {
      const raw = runOptionalWorkerPhase(capturePhase, null, result.degraded, () =>
        theme.support.collectBoundedFallbackSliceCaptures(
          layer,
          query,
          chunk,
          context,
          result.degraded,
        ),
      )
      if (!raw) continue
      appendOwnedRawCaptures(result.captures, layer, raw, chunk, sliceIndex)
      continue
    }
    const captures = collectOptionalLayerCaptures(layer, runtime, context, result.degraded, chunk)
    for (const capture of captures) {
      if (belongsToSlice(capture, chunk, sliceIndex)) result.captures.push(capture)
    }
  }
}

const appendOwnedRawCaptures = (
  target: TreeSitterCapture[],
  layer: ParsedLayer,
  rawCaptures: readonly {
    readonly startIndex: number
    readonly endIndex: number
    readonly name: string
  }[],
  chunk: TreeSitterSyntaxRange,
  sliceIndex: number,
): void => {
  for (const capture of rawCaptures) {
    if (capture.startIndex >= capture.endIndex) continue
    if (!belongsToSlice(capture, chunk, sliceIndex)) continue
    target.push({
      startIndex: capture.startIndex,
      endIndex: capture.endIndex,
      captureName: capture.name,
      languageId: layer.languageId,
      ...(layer.depth > 0 ? { injectionDepth: layer.depth } : {}),
    })
  }
}

const appendGapCaptures = async (input: {
  readonly layer: ParsedLayer
  readonly runtime: Runtime
  readonly query: ReturnType<typeof ensureHighlightQuery>
  readonly capturePhase: string
  readonly gap: TreeSitterSyntaxRange
  readonly chunkOwnership: { claimedStart: boolean }
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
  readonly rangeCursor: { index: number }
  readonly result: Writable<FlattenedDocument>
  readonly context: CancellationContext
  readonly theme: ThemeFlattenContext | undefined
  readonly pacing?: RangePacing
  readonly assertSnapshotLive?: () => void
}): Promise<void> => {
  const {
    layer,
    runtime,
    query,
    capturePhase,
    gap,
    chunkOwnership,
    activeRanges,
    rangeCursor,
    result,
    context,
    theme,
  } = input
  while (rangeCursor.index < activeRanges.length) {
    const candidate = activeRanges[rangeCursor.index]!
    if (candidate.endIndex > gap.startIndex) break
    rangeCursor.index += 1
  }
  for (let index = rangeCursor.index; index < activeRanges.length; index += 1) {
    const active = activeRanges[index]!
    if (active.startIndex >= gap.endIndex) break
    const rangeStart = Math.max(gap.startIndex, active.startIndex)
    const rangeEnd = Math.min(gap.endIndex, active.endIndex)
    if (rangeEnd > rangeStart) {
      await appendGapSubRangeCaptures({
        layer,
        runtime,
        query,
        capturePhase,
        rangeStart,
        rangeEnd,
        chunkOwnership,
        result,
        context,
        theme,
        pacing: input.pacing,
        assertSnapshotLive: input.assertSnapshotLive,
      })
    }
    if (active.endIndex <= gap.endIndex) rangeCursor.index = index + 1
  }
}

export const appendLayerCapturesWithReuse = async (input: {
  readonly layer: ParsedLayer
  readonly runtime: Runtime
  readonly targetRange: TreeSitterSyntaxRange
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
  readonly unfilteredFallbackRange: TreeSitterSyntaxRange | undefined
  readonly result: Writable<FlattenedDocument>
  readonly context: CancellationContext
  readonly theme: ThemeFlattenContext | undefined
  readonly pacing?: RangePacing
  readonly assertSnapshotLive?: () => void
  readonly reused: ScopeCompatSupportModule.ReusedLayerCaptures | undefined
}): Promise<void> => {
  const { layer, runtime, targetRange, activeRanges, result, context, theme, reused } = input
  const reusedSlices = reused?.slices ?? []
  if (!theme && reusedSlices.length === 0) {
    appendItems(
      result.captures,
      collectOptionalLayerCaptures(
        layer,
        runtime,
        context,
        result.degraded,
        input.unfilteredFallbackRange,
      ),
    )
    return
  }
  const capturePhase = input.unfilteredFallbackRange
    ? 'collect range highlights'
    : 'collect highlights'
  const query = theme
    ? runOptionalWorkerPhase(capturePhase, null, result.degraded, () =>
        ensureHighlightQuery(runtime),
      )
    : null
  const rangeCursor = { index: 0 }
  const chunkOwnership = { claimedStart: false }
  let cursor = targetRange.startIndex
  for (const entry of reusedSlices) {
    const sliceStart = Math.max(cursor, entry.slice.startIndex)
    const sliceEnd = Math.min(targetRange.endIndex, entry.slice.endIndex)
    if (sliceStart > cursor && (!theme || query !== null)) {
      const gap = { startIndex: cursor, endIndex: Math.min(sliceStart, targetRange.endIndex) }
      await appendGapCaptures({
        layer,
        runtime,
        query,
        capturePhase,
        gap,
        chunkOwnership,
        activeRanges,
        rangeCursor,
        result,
        context,
        theme,
        pacing: input.pacing,
        assertSnapshotLive: input.assertSnapshotLive,
      })
    }
    if (sliceEnd <= sliceStart) continue
    const sliceIndex = chunkOwnership.claimedStart ? 1 : 0
    chunkOwnership.claimedStart = true
    const clippedSlice = { startIndex: sliceStart, endIndex: sliceEnd }
    appendItems(
      result.captures,
      entry.captures.filter((capture) => belongsToSlice(capture, clippedSlice, sliceIndex)),
    )
    cursor = sliceEnd
  }
  if (cursor < targetRange.endIndex && (!theme || query !== null)) {
    const tail = { startIndex: cursor, endIndex: targetRange.endIndex }
    await appendGapCaptures({
      layer,
      runtime,
      query,
      capturePhase,
      gap: tail,
      chunkOwnership,
      activeRanges,
      rangeCursor,
      result,
      context,
      theme,
      pacing: input.pacing,
      assertSnapshotLive: input.assertSnapshotLive,
    })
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
  layerContext: LayerFlattenContext,
): Promise<void> => {
  const runtime = await ensureRuntime(layer.languageId)
  assertNotCancelled(context)
  layerContext.assertSnapshotLive()
  const releaseRuntime = retainRuntime(runtime)
  try {
    await appendInjectedMarkdown(
      layer,
      result,
      undefined,
      layerContext.assertSnapshotLive,
      layerContext.withCaptures,
    )
    const treeData = runOptionalWorkerPhase(
      'collect diagnostics',
      emptyTreeData(),
      result.degraded,
      () => measurePhase(context, 'structuralWalk', () => collectTreeData(layer.tree)),
    )
    if (layerContext.withCaptures) {
      await appendLayerCapturesWithReuse({
        layer,
        runtime,
        targetRange: { startIndex: 0, endIndex: layerContext.documentSize },
        activeRanges: layerContext.activeRanges,
        unfilteredFallbackRange: undefined,
        result,
        context,
        theme: layerContext.theme,
        pacing: layerContext.pacing,
        assertSnapshotLive: layerContext.assertSnapshotLive,
        reused: layerContext.reusedCapturesByLayer?.get(layer.id),
      })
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
  } finally {
    releaseRuntime()
  }
}

type LayerRangeFlattenOptions = RangeFlattenOptions & {
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
  readonly withCaptures: boolean
  readonly reusedCapturesByLayer?: Map<string, ScopeCompatSupportModule.ReusedLayerCaptures>
  readonly assertSnapshotLive: () => void
}

const flattenLayerRange = async (
  layer: ParsedLayer,
  result: Writable<FlattenedDocument>,
  context: CancellationContext,
  options: LayerRangeFlattenOptions,
): Promise<void> => {
  const runtime = await ensureRuntime(layer.languageId)
  assertNotCancelled(context)
  options.assertSnapshotLive()
  const releaseRuntime = retainRuntime(runtime)
  try {
    await appendInjectedMarkdown(
      layer,
      result,
      options.range,
      options.assertSnapshotLive,
      options.withCaptures,
    )
    const pacing = options.pacing
    // A grammar that was still loading let other requests run, and one of them may have replaced
    // the snapshot this layer belongs to.
    if (pacing && !pacing.isCurrent()) throw new RangeSnapshotReleased()
    const slices = pacing ? rangeSlices(layer, options.range, options.activeRanges) : []
    if (pacing && slices.length > 1) {
      await flattenLayerSlices(layer, runtime, result, context, { options, pacing, slices })
      return
    }
    const treeData = runOptionalWorkerPhase(
      'collect range diagnostics',
      emptyTreeData(),
      result.degraded,
      () =>
        measurePhase(context, 'structuralWalk', () => collectTreeData(layer.tree, options.range)),
    )
    if (options.withCaptures) {
      await appendLayerCapturesWithReuse({
        layer,
        runtime,
        targetRange: options.range,
        activeRanges: options.activeRanges,
        unfilteredFallbackRange: options.range,
        result,
        context,
        theme: options.theme,
        pacing: options.pacing,
        assertSnapshotLive: options.assertSnapshotLive,
        reused: options.reusedCapturesByLayer?.get(layer.id),
      })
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
  } finally {
    releaseRuntime()
  }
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
  assertSnapshotLive?: () => void,
): Promise<void> => {
  if (!rangeSliceDue(pacing)) return
  await yieldWorker()
  pacing.resumedAt = nowMs()
  assertNotCancelled(context)
  // Its trees are freed with the snapshot; nothing below may touch them again.
  if (!pacing.isCurrent()) throw new RangeSnapshotReleased()
  assertSnapshotLive?.()
}

const resolveSliceBounds = (
  layer: ParsedLayer,
  range: TreeSitterSyntaxRange,
  activeRanges?: readonly TreeSitterSyntaxRange[],
): TreeSitterSyntaxRange => {
  if (layer.kind === 'root') return range
  if (activeRanges && activeRanges.length > 0) {
    return {
      startIndex: activeRanges[0]!.startIndex,
      endIndex: activeRanges[activeRanges.length - 1]!.endIndex,
    }
  }
  return layerFullBounds(layer)
}

/** The part of `range` a layer covers, cut into slices short enough to run between messages. */
export const rangeSlices = (
  layer: ParsedLayer,
  range: TreeSitterSyntaxRange,
  activeRanges?: readonly TreeSitterSyntaxRange[],
): TreeSitterSyntaxRange[] => {
  const bounds = resolveSliceBounds(layer, range, activeRanges)
  const startIndex = Math.max(range.startIndex, bounds.startIndex)
  const endIndex = Math.min(range.endIndex, bounds.endIndex)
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
  readonly options: RangeFlattenOptions & {
    readonly activeRanges?: readonly TreeSitterSyntaxRange[]
    readonly withCaptures?: boolean
    readonly reusedCapturesByLayer?: Map<string, ScopeCompatSupportModule.ReusedLayerCaptures>
    readonly assertSnapshotLive?: () => void
  }
  readonly pacing: RangePacing
  readonly slices: readonly TreeSitterSyntaxRange[]
}

export const flattenLayerSlices = async (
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
    () =>
      collectPacedTreeData(layer.tree, options.range, context, pacing, options.assertSnapshotLive),
  )
  const withCaptures =
    options.withCaptures ?? (options.includeHighlights || options.includeCaptures)
  const reused = withCaptures ? options.reusedCapturesByLayer?.get(layer.id) : undefined
  const useBoundedCapturePass =
    withCaptures &&
    (options.theme !== undefined || (reused !== undefined && reused.slices.length > 0))
  if (useBoundedCapturePass) {
    await appendLayerCapturesWithReuse({
      layer,
      runtime,
      targetRange: options.range,
      activeRanges:
        options.activeRanges ?? (layer.kind === 'root' ? [options.range] : layer.ranges),
      unfilteredFallbackRange: options.range,
      result,
      context,
      theme: options.theme,
      pacing,
      assertSnapshotLive: options.assertSnapshotLive,
      reused,
    })
  }
  const needsSliceCaptures = withCaptures && !useBoundedCapturePass

  for (const [sliceIndex, slice] of slices.entries()) {
    await pauseRangeQuery(context, pacing, options.assertSnapshotLive)
    if (needsSliceCaptures) {
      appendSliceCaptures(layer, runtime, result, context, { slice, sliceIndex })
    }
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
  {
    slice,
    sliceIndex,
  }: {
    readonly slice: TreeSitterSyntaxRange
    readonly sliceIndex: number
  },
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
  assertSnapshotLive?: () => void,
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
      await pauseRangeQuery(context, pacing, assertSnapshotLive)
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

const injectionInfoForLayer = (layer: ParsedLayer): TreeSitterInjectionInfo => {
  const span = layerFullBounds(layer)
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

const sortCaptures = (captures: TreeSitterCapture[]): TreeSitterCapture[] => {
  captures.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex)
  return captures
}

// A total order: folds on the same lines are ordered by where they start and end, then by node
// type. A range answered in slices reports them in another order than one answered whole, and a
// sort that left ties in arrival order would pass that difference on.
export const sortFolds = (folds: FoldRange[]): FoldRange[] => {
  folds.sort(
    (a, b) =>
      a.startLine - b.startLine ||
      a.endLine - b.endLine ||
      a.startIndex - b.startIndex ||
      a.endIndex - b.endIndex ||
      compareText(a.type, b.type) ||
      compareText(a.languageId ?? '', b.languageId ?? ''),
  )
  return folds
}

const compareText = (left: string, right: string): number => {
  if (left === right) return 0
  return left < right ? -1 : 1
}

const sortBrackets = (brackets: BracketInfo[]): BracketInfo[] => {
  brackets.sort((a, b) => a.index - b.index || a.depth - b.depth)
  return brackets
}

const sortErrors = (errors: TreeSitterError[]): TreeSitterError[] => {
  errors.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex)
  return errors
}

const sortInjections = (injections: TreeSitterInjectionInfo[]): TreeSitterInjectionInfo[] => {
  injections.sort((a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex)
  return injections
}
