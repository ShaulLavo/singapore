import {
  type FindSearchRequest,
  type RegexSearchWindow,
  type RegexWorkerInput,
  type RegexWorkerOutput,
} from './findSearchRequest'
import { compileFindWindowMatcher, type FindMatch } from './search'

const worker = self
type ScanWindow = (window: RegexSearchWindow, text: string) => boolean

type WindowRead = {
  readonly window: RegexSearchWindow
  readonly chunks: string[]
  offset: number
}

let scan: ScanWindow | null = null
let read: WindowRead | null = null
let matches: FindMatch[] = []

worker.addEventListener('message', (event: MessageEvent<RegexWorkerInput>) => {
  const message = event.data
  if (message.type === 'search') {
    matches = []
    scan = createScan(message, matches)
    advanceSearch(scan !== null)
    return
  }
  if (message.type === 'window') {
    startWindow(message.window, message.text)
    return
  }
  if (message.type === 'end') {
    advanceSearch(false)
    return
  }
  if (!read) return
  read.chunks.push(message.text)
  read.offset += message.text.length
  requestTextOrScan(read)
})

function startWindow(window: RegexSearchWindow, text: string): void {
  read = { window, chunks: [text], offset: window.span.start + text.length }
  requestTextOrScan(read)
}

function requestTextOrScan({ window, chunks, offset }: WindowRead): void {
  if (offset < window.span.end) {
    post({ type: 'next-chunk' })
    return
  }
  read = null
  advanceSearch(scan?.(window, chunks.join('')) ?? false)
}

function advanceSearch(needsWindow: boolean): void {
  post(needsWindow ? { type: 'next-window' } : { type: 'matches', matches })
}

function createScan(
  { query, operation }: Extract<RegexWorkerInput, { readonly type: 'search' }>,
  results: FindMatch[],
): ScanWindow | null {
  const matchWindow = compileFindWindowMatcher(query)
  if (!matchWindow) return null
  const limit = operation.kind === 'list' ? operation.limit : 1
  if (limit <= 0) return null

  const captureMatches =
    operation.kind === 'list'
      ? operation.captureMatches
      : (operation.options.captureMatches ?? false)
  return (window, text) => {
    const collect = matchCollector(window, operation.kind, results, limit)
    matchWindow(text, window.span.start, window.range, captureMatches, collect)
    return results.length < limit
  }
}

function matchCollector(
  { cursor }: RegexSearchWindow,
  kind: FindSearchRequest['operation']['kind'],
  results: FindMatch[],
  limit: number,
) {
  return (start: number, end: number, captures: FindMatch['matches']): boolean => {
    if (cursor && kind === 'previous' && end > cursor.offset) return false
    if (cursor && kind === 'next' && start < cursor.offset) return true
    if (cursor?.skipEmpty && start === cursor.offset && end === start) return true

    const found = { start, end, matches: captures }
    if (kind === 'previous') {
      results[0] = found
      return true
    }
    results.push(found)
    return results.length < limit
  }
}

function post(message: RegexWorkerOutput): void {
  worker.postMessage(message)
}
