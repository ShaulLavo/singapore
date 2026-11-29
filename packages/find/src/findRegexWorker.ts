import type { TextReadSnapshot } from '@singapore-editor/core/document'
import type { FindTextSource } from './search'
import {
  regexSearchWindows,
  type FindSearchRequest,
  type RegexWorkerInput,
  type RegexWorkerOutput,
} from './findSearchRequest'

export const FIND_REGEX_DEADLINE_MS = 2_000
const FIND_REGEX_CHUNK_UNITS = 262_144

export type RegexSearchResult =
  | Extract<RegexWorkerOutput, { readonly type: 'matches' }>
  | { readonly type: 'timeout' | 'unavailable' }

export class FindRegexWorker {
  #active: { readonly snapshot: TextReadSnapshot | null; readonly cancel: () => void } | null = null

  cancel(): void {
    this.#active?.cancel()
  }

  cancelIfSnapshotChanged(snapshot: TextReadSnapshot | null): void {
    if (this.#active?.snapshot !== snapshot) this.cancel()
  }

  start(
    source: FindTextSource,
    request: FindSearchRequest,
    snapshot: TextReadSnapshot | null,
    onResult: (result: RegexSearchResult) => void,
  ): void {
    this.cancel()
    const worker = createWorker()
    if (!worker) {
      onResult({ type: 'unavailable' })
      return
    }
    this.#run(worker, source, request, snapshot, onResult)
  }

  #run(
    worker: Worker,
    source: FindTextSource,
    request: FindSearchRequest,
    snapshot: TextReadSnapshot | null,
    onResult: (result: RegexSearchResult) => void,
  ): void {
    const deadline = performance.now() + FIND_REGEX_DEADLINE_MS
    const windows = regexSearchWindows(source, request)
    let offset = 0
    let windowEnd = 0
    // @justification The editor thread must terminate a worker that is blocked inside RegExp.exec.
    // Completion and cancellation both clear this deadline.
    const timeout = setTimeout(() => finish({ type: 'timeout' }), FIND_REGEX_DEADLINE_MS)
    const fail = () => finish({ type: 'unavailable' })
    const active = { snapshot, cancel: () => finish(null) }
    const finish = (result: RegexSearchResult | null) => {
      if (this.#active !== active) return
      this.#active = null
      clearTimeout(timeout)
      worker.removeEventListener('message', receive)
      worker.removeEventListener('error', fail)
      worker.removeEventListener('messageerror', fail)
      worker.terminate()
      if (result) onResult(result)
    }
    const receive = ({ data }: MessageEvent<RegexWorkerOutput>) => {
      if (performance.now() >= deadline) {
        finish({ type: 'timeout' })
        return
      }
      if (data.type === 'matches') {
        finish(data)
        return
      }
      try {
        post(replyToRead(data))
      } catch {
        fail()
      }
    }
    const replyToRead = (
      data: Exclude<RegexWorkerOutput, { type: 'matches' }>,
    ): RegexWorkerInput => {
      if (data.type === 'next-chunk') return { type: 'text', text: readChunk() }
      const next = windows.next()
      if (next.done) return { type: 'end' }
      const window = next.value
      offset = window.span.start
      windowEnd = window.span.end
      return { type: 'window', window, text: readChunk() }
    }
    const readChunk = () => {
      if (offset === windowEnd) return ''
      const end = Math.min(offset + FIND_REGEX_CHUNK_UNITS, windowEnd)
      const text = source.readRange(offset, end)
      offset = end
      return text
    }
    const post = (message: RegexWorkerInput) => worker.postMessage(message)
    this.#active = active
    worker.addEventListener('message', receive)
    worker.addEventListener('error', fail)
    worker.addEventListener('messageerror', fail)
    try {
      post({ type: 'search', query: request.query, operation: request.operation })
    } catch {
      fail()
    }
  }
}

function createWorker(): Worker | null {
  try {
    return new Worker(new URL('./findRegex.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return null
  }
}
