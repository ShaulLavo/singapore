import {
  findMatches,
  findLineRange,
  findNextMatchFrom,
  findPreviousMatchFrom,
  forwardScanStart,
  isLineLocalPlan,
  lineScanWindows,
  planFindQuery,
  reverseLineRanges,
  searchRanges,
  wholeRangeWindow,
  type FindMatch,
  type FindMatchFromOptions,
  type FindQuery,
  type FindQueryPlan,
  type FindRange,
  type FindTextSource,
} from './search'

export type FindSearchOperation =
  | { readonly kind: 'list'; readonly limit: number; readonly captureMatches: boolean }
  | {
      readonly kind: 'next' | 'previous'
      readonly offset: number
      readonly options: FindMatchFromOptions
    }

export type FindSearchRequest = {
  readonly query: FindQuery
  readonly ranges: readonly FindRange[] | null
  readonly operation: FindSearchOperation
}

export type RegexWorkerInput =
  | { readonly type: 'search'; readonly query: FindQuery; readonly operation: FindSearchOperation }
  | { readonly type: 'window'; readonly window: RegexSearchWindow; readonly text: string }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'end' }

export type RegexWorkerOutput =
  | { readonly type: 'next-window' }
  | { readonly type: 'next-chunk' }
  | { readonly type: 'matches'; readonly matches: readonly FindMatch[] }

export type RegexSearchWindow = {
  readonly span: FindRange
  readonly range: FindRange
  readonly cursor: { readonly offset: number; readonly skipEmpty: boolean } | null
}

export function* regexSearchWindows(
  source: FindTextSource,
  { query, ranges, operation }: FindSearchRequest,
): Generator<RegexSearchWindow, void> {
  const plan = planFindQuery(query)
  const scopes = searchRanges(source, ranges)
  if (operation.kind === 'list') {
    for (const scope of scopes) yield* scopeWindows(source, scope, plan, null)
    return
  }

  const orderedScopes = operation.kind === 'next' ? scopes : scopes.toReversed()
  const offset = Math.min(source.length, Math.max(0, operation.offset))
  const cursor = { offset, skipEmpty: operation.options.escapeEmptyMatchAtOffset ?? false }
  yield* navigationWindows(source, orderedScopes, plan, operation.kind, cursor)
  if (operation.options.loop === false) return

  yield* navigationWindows(source, orderedScopes, plan, operation.kind, {
    offset: operation.kind === 'next' ? (scopes[0]?.start ?? 0) : source.length,
    skipEmpty: false,
  })
}

function* navigationWindows(
  source: FindTextSource,
  scopes: readonly FindRange[],
  plan: FindQueryPlan,
  direction: 'next' | 'previous',
  cursor: NonNullable<RegexSearchWindow['cursor']>,
): Generator<RegexSearchWindow, void> {
  for (const scope of scopes) {
    if (direction === 'next') {
      if (scope.end >= cursor.offset) yield* nextWindows(source, scope, plan, cursor)
      continue
    }
    if (scope.start <= cursor.offset) yield* previousWindows(source, scope, plan, cursor)
  }
}

function* nextWindows(
  source: FindTextSource,
  scope: FindRange,
  plan: FindQueryPlan,
  cursor: NonNullable<RegexSearchWindow['cursor']>,
): Generator<RegexSearchWindow, void> {
  if (!isLineLocalPlan(plan)) {
    yield* scopeWindows(source, scope, plan, cursor)
    return
  }

  // Try just the current line first. A local capture or next match can finish
  // without transferring any other lines, even in the same batch of the index.
  const start = forwardScanStart(source, plan, scope, cursor.offset)
  const span = findLineRange(source, start)
  yield { span, range: { start, end: Math.min(span.end, scope.end) }, cursor }
  if (span.end < scope.end) {
    yield* scopeWindows(source, { start: span.end + 1, end: scope.end }, plan, cursor)
  }
}

function* previousWindows(
  source: FindTextSource,
  scope: FindRange,
  plan: FindQueryPlan,
  cursor: NonNullable<RegexSearchWindow['cursor']>,
): Generator<RegexSearchWindow, void> {
  if (!isLineLocalPlan(plan)) {
    yield* scopeWindows(source, scope, plan, cursor)
    return
  }
  for (const range of reverseLineRanges(source, scope, cursor.offset)) {
    const spans = Array.from(lineScanWindows(source, range))
    spans.reverse()
    for (const span of spans) {
      yield { span, range, cursor }
    }
  }
}

function* scopeWindows(
  source: FindTextSource,
  range: FindRange,
  plan: FindQueryPlan,
  cursor: RegexSearchWindow['cursor'],
): Generator<RegexSearchWindow, void> {
  if (isLineLocalPlan(plan)) {
    for (const span of lineScanWindows(source, range)) yield { span, range, cursor }
    return
  }
  yield { span: wholeRangeWindow(source, range), range, cursor }
}

export function runFindSearch(
  source: FindTextSource,
  { query, ranges, operation }: FindSearchRequest,
): readonly FindMatch[] {
  if (operation.kind === 'list') {
    return findMatches(source, query, ranges, operation.captureMatches, operation.limit)
  }
  const find = operation.kind === 'next' ? findNextMatchFrom : findPreviousMatchFrom
  const match = find(source, query, operation.offset, ranges, operation.options)
  return match ? [match] : []
}
