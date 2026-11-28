import {
  type CancellationContext,
  isCancelled,
  measurePhase,
  assertNotCancelled,
  SyntaxRequestCancelled,
  incrementCount,
} from './workerCancellation'
import type {
  TreeSitterSyntaxRange,
  TreeSitterCapture,
  TreeSitterLanguageId,
  FoldRange,
} from './types'
import type { Query, Tree, Node, QueryCapture } from 'web-tree-sitter'
import {
  type HighlightRuntime,
  ensureHighlightQuery,
  type Runtime,
  ensureQuery,
} from './workerLanguageRuntime'
import { indexesIntersectRange } from './workerSyntaxRanges'
import { SLICE_QUERY_PROGRESS_LIMIT } from './sliceLimits'
import {
  type PackedEditorTokens,
  treeSitterCapturesToEditorTokens,
  packEditorTokens,
} from '@singapore-editor/core/syntax'

export const queryOptions = (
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

export const collectCaptures = (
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

export const collectFolds = (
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

export const packHighlights = (
  captures: readonly TreeSitterCapture[],
  includeHighlights: boolean,
  context: CancellationContext,
): PackedEditorTokens => {
  const tokens = measurePhase(context, 'overlapResolution', () =>
    includeHighlights ? treeSitterCapturesToEditorTokens(captures) : [],
  )
  return measurePhase(context, 'packing', () => packEditorTokens(tokens))
}
