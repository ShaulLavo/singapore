import {
  findMatches,
  findNextMatchFrom,
  findPreviousMatchFrom,
  type FindMatch,
  type FindMatchFromOptions,
  type FindQuery,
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
  | { readonly type: 'search'; readonly length: number; readonly request: FindSearchRequest }
  | { readonly type: 'text'; readonly text: string }

export type RegexWorkerOutput =
  | { readonly type: 'read'; readonly offset: number }
  | { readonly type: 'matches'; readonly matches: readonly FindMatch[] }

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
