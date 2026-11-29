import type { SpellcheckWorkerRequest, SpellcheckWorkerResponse } from './protocol'

export type SpellcheckServiceOptions = {
  /** Replaces the bundled worker, for tests and hosts that serve workers themselves. */
  readonly workerFactory?: () => Worker
  /** Deadline in milliseconds for each worker attempt. Defaults to 5,000. */
  readonly requestDeadlineMs?: number
}

type SpellcheckOperation = Exclude<SpellcheckWorkerRequest, { type: 'setAcceptedWords' }>

type Pending = {
  readonly request: SpellcheckOperation
  readonly resolve: (value: readonly string[]) => void
  readonly reject: (error: unknown) => void
  attempts: number
  deadline?: ReturnType<typeof setTimeout>
}

const DEFAULT_SUGGESTIONS = 5
const DEFAULT_REQUEST_DEADLINE_MS = 5_000
const MAX_ATTEMPTS = 2
const RECOVERY_COOLDOWN_MS = 5_000

/**
 * One dictionary worker, shared by every editor on the page. The host creates it once and hands it
 * to each editor's spellcheck; the worker starts on the first request.
 */
export class SpellcheckService {
  private worker: Worker | null = null
  private disposed = false
  private nextId = 1
  private acceptedWords: readonly string[] = []
  private accepted = new Set<string>()
  private readonly acceptedListeners = new Set<() => void>()
  private readonly dictionaryFailureListeners = new Set<() => void>()
  private readonly pending = new Map<number, Pending>()
  private readonly requestDeadlineMs: number
  private consecutiveFailures = 0
  private cooldown: { readonly until: number; readonly error: Error } | null = null
  private dictionaryError: Error | null = null

  public constructor(private readonly options: SpellcheckServiceOptions = {}) {
    this.requestDeadlineMs = resolveDeadline(options.requestDeadlineMs)
  }

  public get dictionaryFailure(): Error | null {
    return this.dictionaryError
  }

  /** The words among `words` that are misspelled. */
  public check(words: readonly string[]): Promise<readonly string[]> {
    if (words.length === 0) return Promise.resolve([])
    return this.request((id) => ({ type: 'check', id, words: words.slice() }))
  }

  public suggest(word: string, limit = DEFAULT_SUGGESTIONS): Promise<readonly string[]> {
    return this.request((id) => ({ type: 'suggest', id, word, limit }))
  }

  /** Replaces the accepted list for every editor sharing the service; it survives a worker restart. */
  public setAcceptedWords(words: readonly string[]): void {
    this.acceptedWords = words.slice()
    this.accepted = new Set(this.acceptedWords)
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'setAcceptedWords', words: this.acceptedWords })
      } catch (error) {
        this.recover(workerError(error))
      }
    }
    for (const listener of this.acceptedListeners) listener()
  }

  /** Answered here, so a verdict the worker gave before the word was accepted never needs asking again. */
  public isAccepted(word: string): boolean {
    return this.accepted.has(word) || this.accepted.has(word.toLowerCase())
  }

  public onDidChangeAcceptedWords(listener: () => void): { dispose(): void } {
    this.acceptedListeners.add(listener)
    return { dispose: () => this.acceptedListeners.delete(listener) }
  }

  public onDidFailDictionary(listener: () => void): { dispose(): void } {
    this.dictionaryFailureListeners.add(listener)
    return { dispose: () => this.dictionaryFailureListeners.delete(listener) }
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.acceptedListeners.clear()
    this.dictionaryFailureListeners.clear()
    this.stop(new Error('The spellcheck service was disposed'))
  }

  private request(build: (id: number) => SpellcheckOperation): Promise<readonly string[]> {
    if (this.disposed) return Promise.reject(new Error('The spellcheck service was disposed'))
    if (this.dictionaryError) return Promise.reject(this.dictionaryError)
    if (this.cooldown) {
      if (Date.now() < this.cooldown.until) return Promise.reject(this.cooldown.error)
      this.cooldown = null
      this.consecutiveFailures = 0
    }

    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const pending: Pending = { request: build(id), resolve, reject, attempts: 0 }
      this.pending.set(id, pending)
      try {
        this.post(pending)
      } catch (error) {
        this.recover(workerError(error))
      }
    })
  }

  private post(pending: Pending): void {
    pending.attempts += 1
    const worker = this.ensureWorker()
    // @justification Retires a silent worker. Settlement, restart, and disposal clear its timers.
    pending.deadline = setTimeout(
      () => this.crash('The request deadline expired'),
      this.requestDeadlineMs,
    )
    worker.postMessage(pending.request)
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker

    const worker =
      this.options.workerFactory?.() ??
      new Worker(new URL('./spellcheck.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<SpellcheckWorkerResponse>) => {
      if (this.worker === worker) this.receive(event.data)
    }
    worker.onerror = (event: ErrorEvent) => {
      if (this.worker === worker) this.crash(event.message)
    }
    worker.onmessageerror = () => {
      if (this.worker === worker) this.crash('The worker response could not be decoded')
    }
    this.worker = worker
    if (this.acceptedWords.length > 0) {
      worker.postMessage({ type: 'setAcceptedWords', words: this.acceptedWords })
    }
    return worker
  }

  private receive(response: SpellcheckWorkerResponse): void {
    if (response.type === 'dictionary-error') {
      const error = new Error(`Spellcheck dictionary failed: ${response.message}`)
      this.dictionaryError = error
      this.stop(error)
      for (const listener of this.dictionaryFailureListeners) listener()
      return
    }
    if (response.type === 'error') {
      this.settleError(response.id, response.message)
      return
    }

    const pending = this.take(response.id)
    if (!pending) return
    this.consecutiveFailures = 0
    pending.resolve(response.type === 'check' ? response.misspelled : response.suggestions)
  }

  private settleError(id: number | null, message: string): void {
    if (id === null) return this.crash(message)
    this.take(id)?.reject(new Error(`Spellcheck failed: ${message}`))
  }

  private take(id: number): Pending | undefined {
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.deadline)
    return pending
  }

  private crash(message: string): void {
    this.recover(new Error(`The spellcheck worker stopped: ${message}`))
  }

  private recover(error: Error): void {
    this.consecutiveFailures += 1
    if (this.consecutiveFailures >= MAX_ATTEMPTS) {
      this.cooldown = { until: Date.now() + RECOVERY_COOLDOWN_MS, error }
      this.stop(error)
      return
    }

    this.detachWorker()
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.deadline)
      if (pending.attempts >= MAX_ATTEMPTS) this.take(id)?.reject(error)
    }
    try {
      for (const pending of this.pending.values()) this.post(pending)
    } catch (cause) {
      this.recover(workerError(cause))
    }
  }

  private detachWorker(): void {
    const worker = this.worker
    this.worker = null
    if (!worker) return
    worker.onmessage = null
    worker.onerror = null
    worker.onmessageerror = null
    worker.terminate()
  }

  private stop(error: Error): void {
    this.detachWorker()
    for (const id of this.pending.keys()) this.take(id)?.reject(error)
  }
}

function resolveDeadline(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0)
    return DEFAULT_REQUEST_DEADLINE_MS
  return Math.min(value, 2 ** 31 - 1)
}

function workerError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
