import type {
  DocumentChangesSinceSyncPoint,
  DocumentSyncPoint,
  TextEdit,
  TextReadSnapshot,
} from '@singapore-editor/core'
import {
  computeLiveDiffHunks,
  readLiveDiffFullText,
  type LiveDiffHunksResult,
  type LiveDiffWorkerReply,
  type LiveDiffWorkerRequest,
} from './liveDiffProtocol'
import { createOriginalTextIndex, type OriginalTextIndex } from './liveCompact'

export const LIVE_DIFF_SYNC_MAX_LINES = 256
export const LIVE_DIFF_SYNC_MAX_BYTES = 16 * 1024
// Delays before each fresh worker after consecutive failures.
const RETRY_DELAYS_MS: readonly number[] = [100, 1_000, 5_000]
// After the retries run out, the next request may start a worker once this much time passes.
const COOLDOWN_MS = 30_000

export type LiveDiffSyncBridge = {
  getSyncPoint(): DocumentSyncPoint | null
  getTextSnapshot(): TextReadSnapshot | null
  changesBetween(
    base: DocumentSyncPoint,
    target: DocumentSyncPoint,
  ): DocumentChangesSinceSyncPoint | null
}

export type LiveDiffSettledEvent = {
  readonly baselineGeneration: number
  readonly originalIndex: OriginalTextIndex
  readonly targetPoint: DocumentSyncPoint | null
  readonly targetSnapshot: TextReadSnapshot
  readonly result: LiveDiffHunksResult
}

type LiveDiffInFlight = {
  readonly requestId: number
  readonly baselineGeneration: number
  readonly targetPoint: DocumentSyncPoint | null
  readonly targetSnapshot: TextReadSnapshot
}

type LiveDiffQueued = {
  readonly targetPoint: DocumentSyncPoint | null
  readonly targetSnapshot: TextReadSnapshot
}

export type LiveDiffWorkerClientOptions = {
  readonly createWorker?: () => Worker
  readonly syncMaxLines?: number
  readonly syncMaxBytes?: number
  readonly onResult: (event: LiveDiffSettledEvent) => void
  readonly onError?: (error: unknown) => void
}

export class LiveDiffWorkerClient {
  private worker: Worker | null = null
  // A first constructor that throws (such as a CSP SecurityError) means this page cannot run
  // workers. Once one worker has started, a throwing replacement is an ordinary failure.
  private workersUnsupported = false
  private workerStarted = false
  // Consecutive worker failures since the last reply; a reply resets recovery.
  private workerFailures = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryAt = 0
  private disposed = false
  private nextRequestId = 1
  private baselineGeneration = 0
  private originalRaw: string | null = null
  private path = ''
  private originalIndex: OriginalTextIndex = createOriginalTextIndex('')
  private workerBaselineInitialized = false
  private workerAckPoint: DocumentSyncPoint | null = null
  private publishedPoint: DocumentSyncPoint | null = null
  private inFlight: LiveDiffInFlight | null = null
  private queued: LiveDiffQueued | null = null
  private syncBridge: LiveDiffSyncBridge | null = null
  private settleResolvers: (() => void)[] = []

  constructor(private readonly options: LiveDiffWorkerClientOptions) {}

  get currentOriginalIndex(): OriginalTextIndex {
    return this.originalIndex
  }

  get currentPublishedPoint(): DocumentSyncPoint | null {
    return this.publishedPoint
  }

  get currentWorkerAckPoint(): DocumentSyncPoint | null {
    return this.workerAckPoint
  }

  get isPending(): boolean {
    return this.inFlight !== null || this.queued !== null
  }

  private get workerUnavailable(): boolean {
    return this.workerFailures > RETRY_DELAYS_MS.length
  }

  whenSettled(): Promise<void> {
    if (!this.isPending) return Promise.resolve()
    return new Promise((resolve) => {
      this.settleResolvers.push(resolve)
    })
  }

  /**
   * Request a diff for `(originalRaw, path)` against `(targetPoint, targetSnapshot)`.
   * Returns a synchronous result immediately for tiny files or when the page cannot construct a
   * `Worker`; returns `null` when the diff belongs to the Web Worker. A worker that fails after
   * starting is replaced after a bounded backoff, and its larger files never move to the
   * calling thread.
   */
  request(
    originalRaw: string,
    path: string,
    targetPoint: DocumentSyncPoint | null,
    targetSnapshot: TextReadSnapshot,
    syncBridge: LiveDiffSyncBridge,
  ): LiveDiffSettledEvent | null {
    if (this.disposed) return null
    this.syncBridge = syncBridge

    if (this.originalRaw !== originalRaw || this.path !== path) {
      this.originalRaw = originalRaw
      this.path = path
      this.originalIndex = createOriginalTextIndex(originalRaw)
      this.baselineGeneration += 1
      this.workerBaselineInitialized = false
      this.workerAckPoint = null
      this.publishedPoint = null
      this.inFlight = null
      this.queued = null
    }

    if (this.shouldRunSynchronously(targetSnapshot)) {
      this.inFlight = null
      this.queued = null
      this.cancelRetry()
      this.workerBaselineInitialized = false
      return this.computeSyncEvent(targetPoint, targetSnapshot)
    }

    if (this.inFlight !== null || this.retryTimer !== null) {
      this.queued = { targetPoint, targetSnapshot }
      return null
    }
    // Retries ran out: skip the diff until the cooldown passes, then try one fresh worker.
    if (this.workerUnavailable && Date.now() < this.retryAt) return null

    return this.dispatch(targetPoint, targetSnapshot)
  }

  markPublished(point: DocumentSyncPoint | null): void {
    this.publishedPoint = point
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.inFlight = null
    this.queued = null
    this.workerAckPoint = null
    this.publishedPoint = null
    this.cancelRetry()
    this.terminateWorker()
    this.resolveSettled()
  }

  private computeSyncEvent(
    targetPoint: DocumentSyncPoint | null,
    targetSnapshot: TextReadSnapshot,
  ): LiveDiffSettledEvent {
    const modifiedText = readLiveDiffFullText(targetSnapshot)
    const result = computeLiveDiffHunks(this.originalIndex.normalized, modifiedText, this.path)
    this.workerAckPoint = targetPoint
    this.publishedPoint = targetPoint
    this.resolveSettled()
    return {
      baselineGeneration: this.baselineGeneration,
      originalIndex: this.originalIndex,
      targetPoint,
      targetSnapshot,
      result,
    }
  }

  private shouldRunSynchronously(snapshot: TextReadSnapshot): boolean {
    if (this.workersUnsupported) return true
    if (!this.options.createWorker && typeof Worker !== 'function') return true
    const maxLines = this.options.syncMaxLines ?? LIVE_DIFF_SYNC_MAX_LINES
    const maxBytes = this.options.syncMaxBytes ?? LIVE_DIFF_SYNC_MAX_BYTES
    const lines = Math.max(this.originalIndex.normalized.lineCount, snapshot.lineCount)
    const bytes = Math.max(this.originalIndex.normalized.text.length, snapshot.length)
    return lines <= maxLines && bytes <= maxBytes
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker
    let worker: Worker
    try {
      worker =
        this.options.createWorker?.() ??
        new Worker(new URL('./liveDiff.worker.ts', import.meta.url), { type: 'module' })
    } catch (error) {
      if (this.workerStarted) throw error
      this.workersUnsupported = true
      this.options.onError?.(error)
      return null
    }
    this.workerStarted = true
    worker.addEventListener('message', this.handleMessage)
    worker.addEventListener('error', this.handleError)
    this.worker = worker
    this.workerBaselineInitialized = false
    this.workerAckPoint = null
    return worker
  }

  private terminateWorker(): void {
    const worker = this.worker
    if (!worker) return
    this.worker = null
    worker.removeEventListener('message', this.handleMessage)
    worker.removeEventListener('error', this.handleError)
    worker.terminate()
  }

  /**
   * Drops the failed worker and keeps the newest target for a fresh one. Consecutive failures
   * back off, and once the retry delays run out the client stops until the cooldown passes.
   */
  private failWorker(target: LiveDiffQueued | null, error: unknown): void {
    this.inFlight = null
    this.queued = null
    this.workerBaselineInitialized = false
    this.workerAckPoint = null
    this.terminateWorker()
    this.workerFailures += 1
    this.scheduleRecovery(target)
    // Report last: a reentrant edit from the error handler replaces the queued target, and a
    // reentrant dispose cancels the retry.
    this.options.onError?.(error)
  }

  private scheduleRecovery(target: LiveDiffQueued | null): void {
    const delay = RETRY_DELAYS_MS[this.workerFailures - 1]
    if (delay === undefined) this.retryAt = Date.now() + COOLDOWN_MS
    if (delay === undefined || target === null) {
      this.resolveSettled()
      return
    }
    this.queued = target
    // @justification A crashed Worker sends no recovery signal; this bounded backoff restarts it
    // for the queued diff, and a sync fallback or dispose cancels the pending retry.
    this.retryTimer = setTimeout(this.retry, delay)
  }

  private readonly retry = (): void => {
    this.retryTimer = null
    const next = this.queued
    this.queued = null
    if (this.disposed || !next) {
      this.resolveSettled()
      return
    }
    this.dispatchLater(next)
  }

  private cancelRetry(): void {
    if (this.retryTimer === null) return
    clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  /** Posts the target to the worker, or computes it here when the page cannot run workers. */
  private dispatch(
    targetPoint: DocumentSyncPoint | null,
    targetSnapshot: TextReadSnapshot,
  ): LiveDiffSettledEvent | null {
    try {
      const worker = this.ensureWorker()
      if (!worker) return this.computeSyncEvent(targetPoint, targetSnapshot)
      const requestId = this.nextRequestId++
      const baselineGeneration = this.baselineGeneration
      const message = this.buildWorkerRequest(
        requestId,
        baselineGeneration,
        targetPoint,
        targetSnapshot,
      )
      this.inFlight = { requestId, baselineGeneration, targetPoint, targetSnapshot }
      worker.postMessage(message)
    } catch (error) {
      this.failWorker({ targetPoint, targetSnapshot }, error)
    }
    return null
  }

  private dispatchLater(target: LiveDiffQueued): void {
    const event = this.dispatch(target.targetPoint, target.targetSnapshot)
    if (event) this.options.onResult(event)
  }

  private buildWorkerRequest(
    requestId: number,
    baselineGeneration: number,
    targetPoint: DocumentSyncPoint | null,
    targetSnapshot: TextReadSnapshot,
  ): LiveDiffWorkerRequest {
    if (!this.workerBaselineInitialized) {
      this.workerBaselineInitialized = true
      return {
        kind: 'init',
        requestId,
        baselineGeneration,
        originalText: this.originalRaw ?? '',
        modifiedText: readLiveDiffFullText(targetSnapshot),
        path: this.path,
      }
    }

    const edits = this.incrementalEdits(targetPoint)
    if (edits !== null) {
      return {
        kind: 'edit',
        requestId,
        baselineGeneration,
        edits,
      }
    }

    return {
      kind: 'resync',
      requestId,
      baselineGeneration,
      modifiedText: readLiveDiffFullText(targetSnapshot),
    }
  }

  private incrementalEdits(targetPoint: DocumentSyncPoint | null): readonly TextEdit[] | null {
    if (this.workerAckPoint === null || targetPoint === null || !this.syncBridge) return null
    const delta = this.syncBridge.changesBetween(this.workerAckPoint, targetPoint)
    if (delta === null || delta.edits === null) return null
    return delta.edits
  }

  private readonly handleMessage = (event: MessageEvent<LiveDiffWorkerReply>): void => {
    if (this.disposed) return
    const reply = event.data
    const matched = this.inFlight
    if (!matched || reply.requestId !== matched.requestId) return
    this.inFlight = null
    this.workerFailures = 0

    if (reply.baselineGeneration !== this.baselineGeneration) {
      this.flushQueuedOrSettle()
      return
    }

    this.workerAckPoint = matched.targetPoint
    const currentSnapshot = this.syncBridge?.getTextSnapshot() ?? matched.targetSnapshot
    const isCurrentText = this.queued === null && matched.targetSnapshot === currentSnapshot

    if (isCurrentText) {
      this.publishedPoint = matched.targetPoint
      this.options.onResult({
        baselineGeneration: reply.baselineGeneration,
        originalIndex: this.originalIndex,
        targetPoint: matched.targetPoint,
        targetSnapshot: matched.targetSnapshot,
        result: reply,
      })
      this.resolveSettled()
      return
    }

    this.flushQueuedOrSettle()
  }

  private readonly handleError = (event: ErrorEvent): void => {
    if (this.disposed) return
    // The client owns recovery and reports through onError, so the page sees no uncaught error.
    event.preventDefault()
    const inFlight = this.inFlight
    const pending =
      this.queued ??
      (inFlight
        ? { targetPoint: inFlight.targetPoint, targetSnapshot: inFlight.targetSnapshot }
        : null)
    this.failWorker(pending, event.error ?? new Error(event.message || 'Live diff worker error'))
  }

  private flushQueuedOrSettle(): void {
    const next = this.queued
    if (!next) {
      this.resolveSettled()
      return
    }
    this.queued = null
    this.dispatchLater(next)
  }

  private resolveSettled(): void {
    if (this.isPending) return
    for (const resolve of this.settleResolvers.splice(0)) resolve()
  }
}
