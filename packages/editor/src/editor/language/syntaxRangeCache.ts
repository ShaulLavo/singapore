import {
  SyntaxRangeCoverage,
  type EditorSyntaxLoadSource,
  type HistorySource,
} from './syntaxRangeKinds'
import type {
  DocumentTextSnapshot,
  BracketInfo,
  EditorSyntaxCapture,
  EditorSyntaxInjection,
  EditorSyntaxRange,
  EditorSyntaxResult,
  FoldRange,
  EditorTokenStore,
} from '@singapore-editor/core'

import { foldRangeKey } from '../../syntax/foldRangeKey'
import {
  compareFoldRanges,
  foldIntersectsSyntaxRange,
  intersectSyntaxRanges,
  mergeSyntaxRanges,
  offsetInSyntaxRanges,
  projectResultThroughSteps,
  sameSyntaxRange,
  sameSyntaxRanges,
  syntaxRangeCoverage,
  syntaxRangeListsIntersect,
  syntaxRangesIntersect,
  type IncrementalInvalidationStep,
} from '@singapore-editor/core/internals'

export type CachedSyntaxRangeEntry = {
  readonly range: EditorSyntaxRange
  readonly result: EditorSyntaxResult
  readonly snapshot: DocumentTextSnapshot
  /** A partial answer, first rows or saved colors provide token coverage only. */
  readonly tokensOnly: boolean
  readonly firstRows: boolean
  readonly source: Exclude<EditorSyntaxLoadSource, 'full'> | typeof HistorySource
  /** Whether this entry's tokens are eligible to populate `copyTokens`. */
  readonly copyEligible: boolean
  /** Pairwise-disjoint sub-ranges of `range` for which this entry owns tokens. */
  readonly tokenOwnedRanges: readonly EditorSyntaxRange[]
  /** Pairwise-disjoint sub-ranges of `range` for which this entry owns complete scope facts. */
  readonly scopeOwnedRanges: readonly EditorSyntaxRange[]
  readonly folds: readonly FoldRange[]
  readonly brackets: readonly BracketInfo[]
  readonly injections: readonly EditorSyntaxInjection[]
  readonly captures: readonly EditorSyntaxCapture[]
  readonly tokens: EditorTokenStore
}

export const ViewportCompositionKind = {
  composed: 'composed',
  needsAuthoritativeRecordsQuery: 'needs-authoritative-records-query',
} as const

type ViewportCompositionResult =
  | {
      readonly kind: typeof ViewportCompositionKind.composed
      readonly contributors: readonly CachedSyntaxRangeEntry[]
      readonly folds: readonly FoldRange[]
      readonly brackets: readonly BracketInfo[]
      readonly injections: readonly EditorSyntaxInjection[]
      readonly captures: readonly EditorSyntaxCapture[]
      readonly records: EditorSyntaxResult['records']
      readonly degraded: boolean
    }
  | { readonly kind: typeof ViewportCompositionKind.needsAuthoritativeRecordsQuery }

export function composeViewportScope(
  entries: readonly CachedSyntaxRangeEntry[],
  visibleRange: EditorSyntaxRange,
  options: {
    readonly consumesRecords: boolean
    needsSyntaxCaptures?(): boolean
  },
): ViewportCompositionResult {
  const isEmpty = visibleRange.endIndex <= visibleRange.startIndex
  const contributors = viewportScopeContributors(entries, visibleRange, isEmpty)

  // Exact unsuperseded single-entry fast path.
  const sole = contributors[0]
  if (
    contributors.length === 1 &&
    sole &&
    (isEmpty || sameSyntaxRanges(sole.scopeOwnedRanges, [sole.range]))
  ) {
    return {
      kind: ViewportCompositionKind.composed,
      contributors,
      folds: sole.folds,
      brackets: sole.brackets,
      injections: sole.injections,
      captures: sole.captures,
      records: sole.result.records,
      degraded: sole.result.degraded !== null,
    }
  }

  // Multi-entry or partially superseded entry: records-bearing providers require one authoritative
  // answer when a downstream consumer reads syntax records/captures.
  if (options.consumesRecords && contributors.some((entry) => entry.result.records !== undefined)) {
    return { kind: ViewportCompositionKind.needsAuthoritativeRecordsQuery }
  }

  const mergedOwned = mergeSyntaxRanges(contributors.flatMap((entry) => entry.scopeOwnedRanges))
  const contiguousSpan =
    mergedOwned.find(
      (span) =>
        span.startIndex <= visibleRange.startIndex && span.endIndex >= visibleRange.endIndex,
    ) ?? visibleRange

  const bracketsByIndex = new Map<number, BracketInfo>()
  const foldsByKey = new Map<string, FoldRange>()
  const injectionsByKey = new Map<string, EditorSyntaxInjection>()
  const includeCaptures = options.needsSyntaxCaptures?.() ?? false
  const capturesByKey = includeCaptures ? new Map<string, EditorSyntaxCapture>() : null
  let degraded = false

  for (const contributor of contributors) {
    if (contributor.result.degraded !== null) degraded = true
    const ownedInScope = intersectSyntaxRanges(contributor.scopeOwnedRanges, [contiguousSpan])
    const ownedInViewport = intersectSyntaxRanges(contributor.scopeOwnedRanges, [visibleRange])

    for (const bracket of contributor.brackets) {
      if (!offsetInSyntaxRanges(bracket.index, ownedInScope)) continue
      bracketsByIndex.set(bracket.index, bracket)
    }
    for (const fold of contributor.folds) {
      if (!foldIntersectsSyntaxRange(fold, visibleRange)) continue
      if (!syntaxRangeListsIntersect([fold], ownedInViewport)) continue
      foldsByKey.set(foldRangeKey(fold), fold)
    }
    for (const injection of contributor.injections) {
      if (!syntaxRangeListsIntersect([injection], ownedInScope)) continue
      const key = `${injection.parentLanguageId}\0${injection.languageId}\0${injection.startIndex}\0${injection.endIndex}`
      injectionsByKey.set(key, injection)
    }
    if (!capturesByKey) continue
    for (const capture of contributor.captures) {
      if (!syntaxRangeListsIntersect([capture], ownedInScope)) continue
      const key = `${capture.startIndex}:${capture.endIndex}:${capture.captureName}:${capture.languageId ?? ''}:${capture.injectionDepth ?? 0}`
      capturesByKey.set(key, capture)
    }
  }

  const folds = Array.from(foldsByKey.values())
  folds.sort(compareFoldRanges)
  const brackets = Array.from(bracketsByIndex.values())
  brackets.sort((left, right) => left.index - right.index)
  const injections = Array.from(injectionsByKey.values())
  injections.sort(
    (left, right) =>
      left.startIndex - right.startIndex ||
      left.endIndex - right.endIndex ||
      left.parentLanguageId.localeCompare(right.parentLanguageId) ||
      left.languageId.localeCompare(right.languageId),
  )
  const captures = capturesByKey ? Array.from(capturesByKey.values()) : []
  captures.sort(
    (left, right) =>
      left.startIndex - right.startIndex ||
      left.endIndex - right.endIndex ||
      (left.injectionDepth ?? 0) - (right.injectionDepth ?? 0) ||
      left.captureName.localeCompare(right.captureName),
  )
  return {
    kind: ViewportCompositionKind.composed,
    contributors,
    folds,
    brackets,
    injections,
    captures,
    records: undefined,
    degraded,
  }
}

export function entriesNeedAuthoritativeRecordsQuery(
  visibleRange: EditorSyntaxRange,
  entries: readonly CachedSyntaxRangeEntry[],
): boolean {
  const isEmpty = visibleRange.endIndex <= visibleRange.startIndex
  const completeIntersecting = viewportScopeContributors(entries, visibleRange, isEmpty)
  if (!completeIntersecting.some((entry) => entry.result.records !== undefined)) return false
  if (completeIntersecting.length !== 1) return true
  const sole = completeIntersecting[0]
  if (!sole) return false
  if (isEmpty) return !sameSyntaxRange(sole.range, visibleRange)
  if (!sameSyntaxRanges(sole.scopeOwnedRanges, [sole.range])) return true
  return syntaxRangeCoverage(visibleRange, [sole.range]) !== SyntaxRangeCoverage.full
}

function viewportScopeContributors(
  entries: readonly CachedSyntaxRangeEntry[],
  visibleRange: EditorSyntaxRange,
  isEmpty: boolean,
): readonly CachedSyntaxRangeEntry[] {
  return entries.filter(
    (entry) =>
      !entry.tokensOnly &&
      (isEmpty
        ? sameSyntaxRange(entry.range, visibleRange)
        : syntaxRangeListsIntersect(entry.scopeOwnedRanges, [visibleRange])),
  )
}

export function promoteSyntaxRangeEntries(
  entries: readonly CachedSyntaxRangeEntry[],
  steps: readonly IncrementalInvalidationStep<EditorSyntaxResult>[],
  currentSnapshot: DocumentTextSnapshot | null,
): readonly CachedSyntaxRangeEntry[] {
  const promotedEntries: CachedSyntaxRangeEntry[] = []
  for (const entry of entries) {
    if (entry.tokensOnly) continue
    const promoted = projectResultThroughSteps(entry.range, entry.result, steps, entry.tokens)
    if (!promoted) continue
    const delta = promoted.offsetDelta
    const shiftOwned = (owned: readonly EditorSyntaxRange[]): readonly EditorSyntaxRange[] =>
      delta === 0
        ? owned
        : owned.map((r) => ({ startIndex: r.startIndex + delta, endIndex: r.endIndex + delta }))
    const shiftedOwned = shiftOwned(entry.tokenOwnedRanges)
    const nextSnapshot = steps.at(-1)?.afterSnapshot ?? currentSnapshot ?? entry.snapshot
    promotedEntries.push({
      ...entry,
      range: promoted.range,
      result: promoted.result,
      snapshot: nextSnapshot,
      tokensOnly: false,
      firstRows: false,
      tokenOwnedRanges: shiftedOwned,
      scopeOwnedRanges: shiftedOwned,
      folds: promoted.result.folds,
      brackets: promoted.result.brackets,
      injections: promoted.result.injections,
      captures: promoted.result.captures,
      tokens: promoted.tokens,
    })
  }
  return promotedEntries
}

const BACKGROUND_SYNTAX_TILE_CHARS = 120_000

export const nextUncachedSyntaxWarmRange = (
  documentLength: number,
  seedRange: EditorSyntaxRange,
  cachedRanges: readonly EditorSyntaxRange[],
): EditorSyntaxRange | null => {
  if (documentLength <= 0) return null

  const tileCount = Math.ceil(documentLength / BACKGROUND_SYNTAX_TILE_CHARS)
  const seedCenter = boundedIndex(
    Math.floor((seedRange.startIndex + seedRange.endIndex) / 2),
    documentLength,
  )
  const seedTile = Math.min(tileCount - 1, Math.floor(seedCenter / BACKGROUND_SYNTAX_TILE_CHARS))
  for (let distance = 0; distance < tileCount; distance += 1) {
    const forward = syntaxWarmTileRange(seedTile + distance, documentLength)
    if (isUncachedSyntaxWarmRange(forward, cachedRanges, seedRange)) return forward
    if (distance === 0) continue

    const backward = syntaxWarmTileRange(seedTile - distance, documentLength)
    if (isUncachedSyntaxWarmRange(backward, cachedRanges, seedRange)) return backward
  }

  return null
}

const syntaxWarmTileRange = (
  tileIndex: number,
  documentLength: number,
): EditorSyntaxRange | null => {
  if (tileIndex < 0) return null

  const startIndex = tileIndex * BACKGROUND_SYNTAX_TILE_CHARS
  if (startIndex >= documentLength) return null

  return {
    startIndex,
    endIndex: Math.min(documentLength, startIndex + BACKGROUND_SYNTAX_TILE_CHARS),
  }
}

const isUncachedSyntaxWarmRange = (
  range: EditorSyntaxRange | null,
  cachedRanges: readonly EditorSyntaxRange[],
  seedRange: EditorSyntaxRange,
): range is EditorSyntaxRange => {
  if (!range) return false
  if (syntaxRangesIntersect(range, seedRange)) return false
  return syntaxRangeCoverage(range, cachedRanges) !== SyntaxRangeCoverage.full
}

const boundedIndex = (index: number, documentLength: number): number =>
  Math.max(0, Math.min(index, Math.max(0, documentLength - 1)))
