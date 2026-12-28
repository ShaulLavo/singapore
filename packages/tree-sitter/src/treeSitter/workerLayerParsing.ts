import { MarkdownLanguage } from './types'
import {
  type LayerKey,
  type LayerKind,
  type ParsedDocument,
  type ParsedLayer,
  nextSnapshotUse,
  appendItems,
} from './parsedDocument'
import type {
  TreeSitterLanguageId,
  TreeSitterEditRequest,
  TreeSitterDegradedState,
  TreeSitterSyntaxRange,
} from './types'
import {
  Edit,
  type Range as TreeSitterRange,
  type Tree,
  type Node,
  type Query,
} from 'web-tree-sitter'
import type { TreeSitterLanguageScope } from './registry'
import {
  type CancellationContext,
  isWorkerCancellationError,
  runOptionalAsyncWorkerPhase,
  recordOptionalWorkerPhaseFailure,
  measurePhase,
  assertNotCancelled,
  incrementCount,
  yieldWorker,
} from './workerCancellation'
import {
  currentLanguageRegistryVersion,
  resolveInjectionLanguageId,
  loadedMarkdown,
  isLanguageRegistered,
  ensureRuntime,
  retainRuntime,
  type Runtime,
  ensureQuery,
} from './workerLanguageRuntime'
import {
  editedRanges,
  rangeIntersectsChangedRanges,
  maxRangeEndIndex,
  rangeSpan,
  enclosingRanges,
  treeChangedRanges,
  rangesOverlap,
  sortRanges,
  rangeForNode,
} from './workerSyntaxRanges'
import { readTreeSitterInputRange, type TreeSitterPieceTableInput } from './source'
import {
  disposeLayer,
  prebuildInjectedMarkdown,
  releaseInjectedMarkdown,
  retainInjectedMarkdown,
} from './workerMarkdown'
import { readInjectedInput, parseInjectedSource, parseTreeSlices } from './workerTreeParsing'
import type { MarkdownDocument } from 'tree-sitter-md'
import { editReusableTree } from './reuse'
import { injectionsStayInRootChildren } from './injectionLocality'
import { queryOptions } from './workerQueries'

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

const MAX_INJECTION_DEPTH = 8

export const parseMarkdownFences = async (
  document: ParsedDocument,
  context: CancellationContext,
  oldDocument: ParsedDocument | null,
  inputEdits: readonly TreeSitterEditRequest['inputEdits'][number][],
): Promise<ParsedDocument> => {
  const markdown = document.markdown!
  const fences = markdown.injections(0, document.size)
  const scope = document.languageScope
  const layers: ParsedLayer[] = []
  const missingLanguages = new Set<string>()
  const degraded: TreeSitterDegradedState[] = []
  const reusableLayers = prepareReusableLayers(oldDocument, inputEdits)
  const reservedLayerIds = new Set(reusableLayers.map((layer) => layer.layer.id))
  const registryVersion = currentLanguageRegistryVersion()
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
      const languageId = resolveInjectionLanguageId(name, scope)
      if (scope && !languageId) continue
      if (!languageId || !isLanguageRegistered(languageId, scope)) {
        missingLanguages.add(languageId ?? name)
        continue
      }
      if (languageId === MarkdownLanguage.markdown) continue
      const plan: InjectionPlan = {
        id: `fence:${offset}`,
        key: `fence:${offset}`,
        kind: 'injection',
        parentId: 'markdown',
        parentLanguageId: MarkdownLanguage.markdown,
        languageId,
        depth: 1,
        ranges: [loadedMarkdown().markdownRange(markdown, fences[offset]!, fences[offset + 1]!)],
      }
      const reusable = takeReusableLayer(reusableLayers, plan)
      if (
        canSkipUntouched &&
        currentLanguageRegistryVersion() === registryVersion &&
        reusable &&
        reusable.keepsShape &&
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
        languageId: MarkdownLanguage.markdown,
        languageScope: document.languageScope,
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
    await prebuildInjectedMarkdown(layers, context)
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
        !isLanguageRegistered(candidate.layer.languageId) ||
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
      if (!isLanguageRegistered(reusable.layer.languageId)) continue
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
    assertNotCancelled(context)
    const releaseRuntime = retainRuntime(runtime)
    try {
      const identity = reusable?.layer ?? reserveInjectionPlanIdentity(plan, reservedIds)
      const tree = parseInjectedSource(runtime.parser, source, plan.ranges, oldTree, context)
      return { ...plan, id: identity.id, key: identity.key, tree }
    } finally {
      releaseRuntime()
    }
  } finally {
    releaseInjectedMarkdown(reusable?.layer.injectedMarkdown)
    if (reusable) reusable.layer.injectedMarkdown = undefined
    oldTree?.delete()
  }
}

export type ParseParsedDocumentOptions = {
  readonly readOnly: boolean
  readonly markdown?: MarkdownDocument
  readonly documentId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly languageScope?: TreeSitterLanguageScope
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

const recordAvailableReusableLayerRanges = (
  reusableLayers: readonly ReusableLayer[],
  layerInvalidationRanges: TreeSitterSyntaxRange[],
): void => {
  for (const reusable of reusableLayers) {
    if (reusable.state !== 'available') continue
    recordLayerRanges(layerInvalidationRanges, reusable.layer.ranges)
  }
}

export const parseParsedDocument = async (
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
    await prebuildInjectedMarkdown(layers, options.context)

    return {
      readOnly: options.readOnly,
      markdown: options.markdown,
      snapshotVersion: options.snapshotVersion,
      languageId: options.languageId,
      languageScope: options.languageScope,
      source: options.source.retain(),
      layers,
      degraded: options.degraded,
      missingLanguages: [...context.missingLanguages],
      size: options.source.length,
      lastUsed: nextSnapshotUse(),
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
    for (const reusable of reusableLayers) disposeLayer(reusable.layer)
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
    const injectedMarkdown = layer.injectedMarkdown
      ? retainInjectedMarkdown(layer.injectedMarkdown)
      : undefined
    reusableLayers.push({
      layer: { ...layer, tree: layer.tree.copy(), injectedMarkdown },
      keepsShape: true,
      state: 'available',
    })
    return
  }

  const keepsShape = keepsLayerShape(layer.ranges, inputEdits)
  const tree = editReusableTree(layer.tree, inputEdits, Edit)
  const injectedMarkdown =
    keepsShape && layer.injectedMarkdown
      ? retainInjectedMarkdown(layer.injectedMarkdown)
      : undefined
  reusableLayers.push({
    layer: { ...layer, tree, ranges: tree.getIncludedRanges(), injectedMarkdown },
    keepsShape,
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
  assertNotCancelled(options.context)
  const releaseRuntime = retainRuntime(runtime)
  let plans: InjectionPlan[]
  try {
    plans = await runOptionalAsyncWorkerPhase('find injections', [], options.degraded, () =>
      findInjections(
        parent,
        runtime,
        options.source,
        options.context,
        options.injectionRanges,
        options.languageScope,
      ),
    )
  } finally {
    releaseRuntime()
  }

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
    if (options.languageScope && !Object.hasOwn(options.languageScope.ids, plan.languageId))
      continue
    if (!isLanguageRegistered(plan.languageId, options.languageScope)) {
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
      if (isWorkerCancellationError(error)) throw error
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
  assertNotCancelled(options.context)
  const reusable = takeReusableLayer(options.reusableLayers, plan)
  if (reusable && options.layerInvalidationRanges) {
    recordLayerRanges(options.layerInvalidationRanges, reusable.layer.ranges)
  }
  const resolvedPlan = resolveInjectionPlan(plan, reusable, options)
  const oldTree = reusable?.layer.tree ?? null
  const releaseRuntime = retainRuntime(runtime)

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
    releaseRuntime()
    releaseInjectedMarkdown(reusable?.layer.injectedMarkdown)
    if (reusable) reusable.layer.injectedMarkdown = undefined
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

const injectionScopes = new WeakMap<Runtime, boolean>()

const allQueryScopes = new WeakMap<Runtime, boolean>()

/** Whether the language's injection matches each stay inside one child of `root`. */
export const runtimeInjectionsStayInRootChildren = (runtime: Runtime, root: Node): boolean => {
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
export const runtimeQueriesStayInRootChildren = (runtime: Runtime, root: Node): boolean => {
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
    if (isWorkerCancellationError(error)) throw error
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
    if (isWorkerCancellationError(error)) throw error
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
  const childLayers = children.get(parentId) ?? []
  childLayers.sort(compareParsedLayers)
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
    disposeLayer(reusable.layer)
  }
}

const findInjections = async (
  parent: ParsedLayer,
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
  changedRanges: TreeSitterSyntaxRange[] | null,
  languageScope?: TreeSitterLanguageScope,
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
      languageScope,
      matchSpans: changedRanges ? matchSpans : null,
    })
  }

  // A match touched by the edit owns all of its content: an edit to a fence's language leaves the
  // content untouched, and the layer carried over from before would outlive its injection.
  if (changedRanges) appendItems(changedRanges, matchSpans)

  const plans = singlesToPlans(singles).concat(groupsToPlans(groups, source))
  plans.sort(compareInjectionPlans)
  return plans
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
    readonly languageScope?: TreeSitterLanguageScope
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
      results.languageScope,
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
  languageScope?: TreeSitterLanguageScope,
): void => {
  for (const match of matches) {
    const key = injectionMatchKey(match)
    if (seen.has(key)) continue

    seen.add(key)
    addInjectionMatchPlan(parent, match, source, singles, groups, languageScope)
  }
}

const injectionMatchKey = (match: ReturnType<Query['matches']>[number]): string => {
  const captures = match.captures.map((capture) => {
    return `${capture.name}:${capture.node.startIndex}:${capture.node.endIndex}`
  })
  return `${match.patternIndex}:${captures.join('|')}`
}

const addInjectionMatchPlan = (
  parent: ParsedLayer,
  match: ReturnType<Query['matches']>[number],
  source: TreeSitterPieceTableInput,
  singles: PendingInjectionPlan[],
  groups: Map<string, InjectionGroup>,
  languageScope?: TreeSitterLanguageScope,
): void => {
  const languageId = languageIdForInjectionMatch(match, source, languageScope)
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

const languageIdForInjectionMatch = (
  match: ReturnType<Query['matches']>[number],
  source: TreeSitterPieceTableInput,
  languageScope?: TreeSitterLanguageScope,
): TreeSitterLanguageId | null => {
  const setLanguage = propertyValue(match.setProperties, ['injection.language', 'language'])
  const languageId = resolveInjectionLanguageId(setLanguage, languageScope)
  if (languageId) return languageId
  if (setLanguage?.trim()) return setLanguage.trim().toLowerCase()

  const languageCapture = match.captures.find(isInjectionLanguageCapture)
  if (!languageCapture) return null

  const languageName = readTreeSitterInputRange(
    source,
    languageCapture.node.startIndex,
    languageCapture.node.endIndex,
  )
  return (
    resolveInjectionLanguageId(languageName, languageScope) ??
    (languageName.trim().toLowerCase() || null)
  )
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
  const row = startPosition.row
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
