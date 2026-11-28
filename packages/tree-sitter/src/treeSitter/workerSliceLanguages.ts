import {
  type HighlightRuntime,
  ensureParserRuntime,
  registeredRuntime,
} from './workerLanguageRuntime'
import {
  type CancellationContext,
  nowMs,
  createCancellationContext,
  assertNotCancelled,
  SyntaxRequestCancelled,
} from './workerCancellation'
import { Language, type Tree, Query } from 'web-tree-sitter'
import type {
  TreeSitterHighlightSliceRequest,
  TreeSitterHighlightSliceResult,
  TreeSitterPrepareSliceLanguageRequest,
  TreeSitterPrepareSliceLanguageResult,
} from './types'
import {
  SLICE_TEXT_LIMIT,
  SLICE_PARSE_BUDGET_MS,
  SLICE_QUERY_WORK_LIMIT,
  SLICE_QUERY_BUDGET_MS,
  SLICE_CAPTURE_LIMIT,
  SLICE_PREDICATE_TEXT_LIMIT,
  SLICE_PREDICATE_TOTAL_LIMIT,
  SLICE_QUERY_SOURCE_LIMIT,
  SLICE_GRAMMAR_LIMIT,
} from './sliceLimits'
import { parseTreeInput } from './workerTreeParsing'
import { collectCaptures, packHighlights } from './workerQueries'
import type { TreeSitterLanguageDescriptor } from './registry'
import { prepareSliceQuery, OMIT_SLICE_PATTERN } from './sliceQueryPolicy'

type SliceRuntime = HighlightRuntime & { readonly queryWeight: number }

type PredicateBudget = { context: CancellationContext | null; readUnits: number }

const sliceRuntimes = new Map<number, Promise<SliceRuntime>>()

const sliceGrammars = new Map<string, Promise<Language>>()

class UnsupportedSliceQuery extends Error {}

export const highlightSlice = async (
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

export const prepareSliceLanguage = async (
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

  const resident = registeredRuntime(descriptor.id, url)
  const loaded = resident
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

export const disposeSliceLanguage = (sliceLanguageId: number): void => {
  const runtime = sliceRuntimes.get(sliceLanguageId)
  sliceRuntimes.delete(sliceLanguageId)
  if (runtime) void runtime.then((loaded) => loaded.highlightQuery?.delete()).catch(() => undefined)
}

export const disposeAllSliceLanguages = (): void => {
  for (const sliceLanguageId of sliceRuntimes.keys()) disposeSliceLanguage(sliceLanguageId)
  sliceGrammars.clear()
}

export const inspectSliceHandles = async (languages: Set<Language>, queries: Set<Query>) => {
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
}

export const sliceRuntimeCounts = () => ({
  sliceLanguageCount: sliceRuntimes.size,
  sliceGrammarCount: sliceGrammars.size,
})
