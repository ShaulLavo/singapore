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
  private workerBroken = false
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

  whenSettled(): Promise<void> {
    if (!this.isPending) return Promise.resolve()
    return new Promise((resolve) => {
      this.settleResolvers.push(resolve)
    })
  }

  /**
   * Request a diff for `(originalRaw, path)` against `(targetPoint, targetSnapshot)`.
   * Returns a synchronous result immediately for tiny files or when `Worker` is unavailable or fails
   * synchronously; returns `null` when dispatched asynchronously to the Web Worker.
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
      this.workerBaselineInitialized = false
      return this.computeSyncEvent(targetPoint, targetSnapshot)
    }

    if (this.inFlight !== null) {
      this.queued = { targetPoint, targetSnapshot }
      return null
    }

    return this.dispatch(targetPoint, targetSnapshot, true)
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
    if (this.workerBroken) return true
    if (!this.options.createWorker && typeof Worker !== 'function') return true
    const maxLines = this.options.syncMaxLines ?? LIVE_DIFF_SYNC_MAX_LINES
    const maxBytes = this.options.syncMaxBytes ?? LIVE_DIFF_SYNC_MAX_BYTES
    const lines = Math.max(this.originalIndex.normalized.lineCount, snapshot.lineCount)
    const bytes = Math.max(this.originalIndex.normalized.text.length, snapshot.length)
    return lines <= maxLines && bytes <= maxBytes
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker
    if (this.workerBroken || this.disposed) return null
    try {
      const worker =
        this.options.createWorker?.() ??
        new Worker(new URL('./liveDiff.worker.ts', import.meta.url), { type: 'module' })
      worker.addEventListener('message', this.handleMessage)
      worker.addEventListener('error', this.handleError)
      this.worker = worker
      this.workerBaselineInitialized = false
      this.workerAckPoint = null
      return worker
    } catch (error) {
      this.workerBroken = true
      this.options.onError?.(error)
      return null
    }
  }

  private terminateWorker(): void {
    const worker = this.worker
    if (!worker) return
    this.worker = null
    worker.removeEventListener('message', this.handleMessage)
    worker.removeEventListener('error', this.handleError)
    worker.terminate()
  }

  private failWorkerToSync(
    targetPoint: DocumentSyncPoint | null,
    targetSnapshot: TextReadSnapshot,
    inlineReturn: boolean,
    error?: unknown,
  ): LiveDiffSettledEvent | null {
    this.inFlight = null
    this.queued = null
    this.workerBroken = true
    this.workerBaselineInitialized = false
    this.workerAckPoint = null
    this.terminateWorker()
    if (error !== undefined) this.options.onError?.(error)
    const event = this.computeSyncEvent(targetPoint, targetSnapshot)
    if (inlineReturn) return event
    this.options.onResult(event)
    return null
  }

  private dispatch(
    targetPoint: DocumentSyncPoint | null,
    targetSnapshot: TextReadSnapshot,
    inlineReturn: boolean,
  ): LiveDiffSettledEvent | null {
    const worker = this.ensureWorker()
    if (!worker) {
      return this.failWorkerToSync(targetPoint, targetSnapshot, inlineReturn)
    }

    const requestId = this.nextRequestId++
    const baselineGeneration = this.baselineGeneration
    const message = this.buildWorkerRequest(
      requestId,
      baselineGeneration,
      targetPoint,
      targetSnapshot,
    )
    this.inFlight = { requestId, baselineGeneration, targetPoint, targetSnapshot }
    try {
      worker.postMessage(message)
      return null
    } catch (error) {
      return this.failWorkerToSync(targetPoint, targetSnapshot, inlineReturn, error)
    }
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
    const pending =
      this.queued ??
      (this.inFlight
        ? {
            targetPoint: this.inFlight.targetPoint,
            targetSnapshot: this.inFlight.targetSnapshot,
          }
        : null)
    const error = event.error ?? new Error(event.message || 'Live diff worker error')
    if (pending) {
      this.failWorkerToSync(pending.targetPoint, pending.targetSnapshot, false, error)
      return
    }
    this.inFlight = null
    this.queued = null
    this.workerBroken = true
    this.workerBaselineInitialized = false
    this.workerAckPoint = null
    this.terminateWorker()
    this.options.onError?.(error)
    this.resolveSettled()
  }

  private flushQueuedOrSettle(): void {
    const next = this.queued
    if (!next) {
      this.resolveSettled()
      return
    }
    this.queued = null
    this.dispatch(next.targetPoint, next.targetSnapshot, false)
  }

  private resolveSettled(): void {
    if (this.isPending) return
    for (const resolve of this.settleResolvers.splice(0)) resolve()
  }
}
