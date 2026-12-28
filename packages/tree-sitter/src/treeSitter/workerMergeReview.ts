import { MarkdownLanguage, ReviewRequest } from './types'
import type {
  TreeSitterReviewBatchRequest,
  TreeSitterReviewBatchResult,
  TreeSitterProjectedMergeUnitsResult,
  TreeSitterMergeUnit,
  TreeSitterProjectedMergeUnitsRequest,
  TreeSitterSyntaxRange,
  TreeSitterMergeUnitRequest,
  TreeSitterMergeUnitResult,
} from './types'
import {
  createCancellationContext,
  PARSE_BUDGET_MS,
  isCancelled,
  yieldWorker,
  type CancellationContext,
  assertNotCancelled,
  SyntaxRequestCancelled,
} from './workerCancellation'
import { REVIEW_BATCH_YIELD_RANGES } from './reviewBatch'
import {
  type TreeSitterPieceTableInput,
  readTreeSitterPieceTableInput,
  readTreeSitterInputRange,
} from './source'
import {
  cachedDocumentForVersion,
  retainProjectedDocument,
  disposeProjectedSnapshot,
  projectionEntries,
} from './workerSnapshots'
import { type ProjectedDocument, type ParsedDocument, nextSnapshotUse } from './parsedDocument'
import { ensureRuntime, type Runtime, loadMarkdown } from './workerLanguageRuntime'
import { parseTreeSlices, rootLayerForTree } from './workerTreeParsing'
import { Edit, Parser, Query, type Node } from 'web-tree-sitter'
import { parseProjectedTree } from './projection'
import {
  type ParseParsedDocumentOptions,
  parseParsedDocument,
  parseMarkdownFences,
} from './workerLayerParsing'
import { normalizedSyntaxRange } from './workerSyntaxRanges'
import { deepestLayerForSelection } from './workerSelection'
import {
  analyzeLineMergeUnit,
  lineMergeUnit,
  touchingMergeUnits,
  enclosingMergeUnit,
} from './mergeUnits'

export const queryReviewBatch = async (
  request: TreeSitterReviewBatchRequest,
  resolveRequestSource: (
    request: TreeSitterProjectedMergeUnitsRequest,
  ) => TreeSitterPieceTableInput,
  assertRuntimeSessionActive: (runtimeSessionId: string) => void,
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
    if (query.type === ReviewRequest.projectMergeUnits) {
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
      const result = await queryMergeUnit(
        { ...query, type: ReviewRequest.mergeUnit, range },
        assertRuntimeSessionActive,
        context,
      )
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

export const queryProjectedMergeUnits = async (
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
  const entries = projectionEntries(request.runtimeSessionId)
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
        Edit,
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
      languageScope: base.languageScope,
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
  if (options.languageId !== MarkdownLanguage.markdown) return parseParsedDocument(options)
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
        languageScope: options.languageScope,
        layers: [],
        degraded: [],
        missingLanguages: [],
        size: source.length,
        lastUsed: nextSnapshotUse(),
      },
      options.context,
      options.oldDocument,
      options.inputEdits,
    )
    return { ...document, layers: [options.rootLayer].concat(document.layers) }
  } catch (error) {
    markdown.dispose()
    source.dispose()
    throw error
  }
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
    // oxlint-disable-next-line eslint-js/no-restricted-syntax -- only documents reviewed for merges carry this cache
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

export const queryMergeUnit = async (
  request: TreeSitterMergeUnitRequest,
  assertRuntimeSessionActive: (runtimeSessionId: string) => void,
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
    // oxlint-disable-next-line eslint-js/no-restricted-syntax -- only documents reviewed for merges carry this cache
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
