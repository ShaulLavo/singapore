import type { TextReadSnapshot } from '@singapore-editor/core/document'
import type { FindTextSource } from './search'
import type { FindSearchRequest, RegexWorkerInput, RegexWorkerOutput } from './findSearchRequest'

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
      const end = Math.min(data.offset + FIND_REGEX_CHUNK_UNITS, source.length)
      try {
        post({ type: 'text', text: source.readRange(data.offset, end) })
      } catch {
        fail()
      }
    }
    const post = (message: RegexWorkerInput) => worker.postMessage(message)
    this.#active = active
    worker.addEventListener('message', receive)
    worker.addEventListener('error', fail)
    worker.addEventListener('messageerror', fail)
    try {
      post({ type: 'search', request, length: source.length })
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
