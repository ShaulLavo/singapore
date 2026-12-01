import {
  createAbortError,
  createPortableAbortController,
  type PortableAbortSignal,
} from '../../runtime/cancellation'
import type { EditorTextBuffer } from '../model/documentSession'
import type { DocumentTextSnapshot } from '../model/documentTextSnapshot'
import type { EditorSyntaxRange } from '../../syntax/session'
import { completeDocumentCleanup } from './documentCleanup'
import type { DocumentSyncPoint } from '../model/editChain'
import type { DocumentContributionScope, DocumentDelivery, DocumentRead } from './documentDelivery'
import { waitForDocumentWork as interruptible } from './documentWork'
import { EditorEventSource } from '../../runtime/emitter'
import type { EditorWorkSchedulerLike, EditorWorkTaskClass } from '../../runtime/workScheduler'

export type AnalysisDisplayInspection = {
  readonly unmanagedLeases: number
  readonly unknownLeases: number
  readonly frames: number
  readonly preparationLeases: number
  readonly preparationRanges: readonly EditorSyntaxRange[]
  readonly ranges: readonly EditorSyntaxRange[]
  readonly queryWaiters: number
  readonly queryRanges: readonly EditorSyntaxRange[]
}
export type EditorAnalysisRead<T> =
  | { readonly kind: 'pending'; readonly revision: number }
  | {
      readonly kind: 'ready'
      readonly revision: number
      readonly snapshot: DocumentTextSnapshot
      readonly result: T
      readonly range?: EditorSyntaxRange
    }
  | { readonly kind: 'failed'; readonly revision: number; readonly error: unknown }

export type AnalysisSession<T> = {
  subscribeResults?(listener: (read: DocumentRead, result: T) => void): () => void
  analyze(read: DocumentRead, signal: PortableAbortSignal): Promise<T>
  configurationKey?(): unknown
  dispose(): void
}

export class RetentionChanges {
  private readonly events = new EditorEventSource<void>({
    action: 'editor.analysis.retention_listener_failed',
  })
  private readonly subscriptions = new Set<() => void>()
  private depth = 0
  private pending = false
  private delivering = false
  private disposed = false

  subscribe(listener: () => void): () => void {
    if (this.disposed) return () => undefined
    const subscription = this.events.subscribe(() => {
      if (!this.disposed) listener()
    })
    const release = () => {
      subscription.dispose()
      this.subscriptions.delete(release)
    }
    this.subscriptions.add(release)
    return release
  }

  mutate<T>(run: () => T): T {
    this.depth++
    try {
      return run()
    } finally {
      this.depth--
      this.flush()
    }
  }

  changed(): void {
    this.pending = true
    this.flush()
  }

  dispose(): void {
    this.disposed = true
    this.pending = false
    for (const release of this.subscriptions) release()
  }

  private flush(): void {
    if (this.disposed || this.depth > 0 || this.delivering || !this.pending) return
    this.pending = false
    this.delivering = true
    try {
      this.events.fire()
    } finally {
      // Reentrant mutations belong to this delivery; hosts reconcile after their callback.
      this.pending = false
      this.delivering = false
    }
  }
}

export class AnalysisEntry<T> {
  readonly runtimeSessionId: string
  private readonly cancellation = createPortableAbortController()
  private interests = 0
  private active = false
  private lastRelease: number | null = null
  protected queuedPoint: DocumentSyncPoint | null = null
  protected queuedRead: DocumentRead | null = null
  private queuedConfiguration: unknown
  private requests = 0
  protected generation = 0
  private pendingInterest = createPortableAbortController()
  private running = false
  private pending: {
    readonly read: DocumentRead
    readonly revision: number
    readonly generation: number
    readonly snapshot: DocumentTextSnapshot
    readonly signal: PortableAbortSignal
    readonly configurationKey: unknown
    readonly settle: (result: T) => void
    readonly reject: (error: unknown) => void
  } | null = null
  private completion: Promise<T> | null = null
  private state: EditorAnalysisRead<T>
  private readonly unsubscribeResults: (() => void) | undefined

  constructor(
    readonly buffer: EditorTextBuffer,
    readonly session: AnalysisSession<T>,
    readonly delivery: DocumentDelivery,
    readonly sourceScope: DocumentContributionScope,
    readonly scheduler: EditorWorkSchedulerLike,
    runtimeSessionId: string,
    readonly retention: RetentionChanges,
    private readonly scheduling: 'requested' | 'ordered' | 'pinned' = 'requested',
  ) {
    this.runtimeSessionId = runtimeSessionId
    this.state = { kind: 'pending', revision: buffer.getRevision() }
    const read = delivery.current()
    if (read) this.enqueue(read)
    this.unsubscribeResults = session.subscribeResults?.((read, result) => {
      if (read.revision.point !== this.queuedPoint) return
      const snapshot = delivery.snapshot(read)
      if (!snapshot || this.signal.aborted) return
      this.runtimeResultChanged()
      this.publish(read, this.generation, {
        kind: 'ready',
        revision: this.buffer.getRevision(),
        snapshot,
        result,
      })
      this.runtimeResultPublished()
    })
  }

  protected runtimeResultChanged(): void {}

  protected runtimeResultPublished(): void {}

  protected onPublished(
    _read: DocumentRead,
    _generation: number,
    _state: EditorAnalysisRead<T>,
  ): void {}

  get analysisGeneration(): number {
    return this.generation
  }

  activate(): void {
    this.active = true
    this.retention.changed()
  }

  get signal(): PortableAbortSignal {
    return this.cancellation.signal
  }

  get leaseCount(): number {
    return this.interests
  }

  get lastLeaseReleasedAt(): number | null {
    return this.lastRelease
  }

  get cachedRangeCount(): number {
    return 0
  }

  get pendingRangeCount(): number {
    return 0
  }

  inspectDisplayDemand(): AnalysisDisplayInspection {
    return {
      unmanagedLeases: this.leaseCount,
      unknownLeases: 0,
      frames: 0,
      preparationLeases: 0,
      preparationRanges: [],
      ranges: [],
      queryWaiters: 0,
      queryRanges: [],
    }
  }

  retainedResults(): readonly T[] {
    return this.state.kind === 'ready' ? [this.state.result] : []
  }

  lease(signal?: PortableAbortSignal) {
    const lease = leaseCancellation(this.signal, this.retention, signal)
    if (lease.signal.aborted) return lease
    this.interests++
    lease.signal.addEventListener(
      'abort',
      () => {
        this.interests--
        this.lastRelease = Date.now()
        this.retention.changed()
      },
      { once: true },
    )
    this.retention.changed()
    return lease
  }

  read(): EditorAnalysisRead<T> {
    const revision = this.buffer.getRevision()
    if (this.cancellation.signal.aborted) return { kind: 'failed', revision, error: cancelled() }
    return this.queuedPoint === this.buffer.getDocumentSyncPoint() && this.isConfigurationCurrent()
      ? this.state
      : { kind: 'pending', revision }
  }

  changed(read: DocumentRead): void {
    if (this.scheduling === 'pinned') return
    if (read.revision.point === this.queuedPoint && this.isConfigurationCurrent()) return
    this.enqueue(read)
  }

  synchronize(): void {
    const read = this.delivery.current()
    if (!read || (read.revision.point === this.queuedPoint && this.isConfigurationCurrent())) return
    this.changed(read)
  }

  refresh(): void {
    const read = this.scheduling === 'pinned' ? this.queuedRead : this.delivery.current()
    if (read) this.enqueue(read)
  }

  async current(): Promise<T> {
    return (await this.currentReady()).result
  }

  protected async currentReady(): Promise<{
    readonly parseId: number
    readonly snapshot: DocumentTextSnapshot
    readonly result: T
  }> {
    const point = this.buffer.getDocumentSyncPoint()
    const expectedGeneration = this.queuedPoint === point ? this.generation : null
    // Publication finishes before demand captures the corresponding analysis generation.
    await Promise.resolve()
    this.assertCurrent(point, expectedGeneration ?? this.generation)
    this.synchronize()
    const generation = this.generation
    this.requests++
    this.schedulePending()
    try {
      if (!this.completion) throw cancelled()
      await interruptible(this.completion, this.pendingInterest.signal)
      this.assertCurrent(point, generation)
      if (!this.isConfigurationCurrent()) throw cancelled()
      const state = this.read()
      if (state.kind === 'ready') {
        return { parseId: generation, snapshot: state.snapshot, result: state.result }
      }
      if (state.kind === 'failed') throw state.error
      throw cancelled()
    } finally {
      this.requests--
    }
  }

  async at(read: DocumentRead): Promise<T> {
    if (this.signal.aborted || this.delivery.read(read.revision) !== read) throw cancelled()
    const result =
      this.queuedPoint === read.revision.point &&
      this.isConfigurationCurrent() &&
      this.completion &&
      this.state.kind !== 'failed'
        ? this.completion
        : this.enqueue(read)
    this.requests++
    this.schedulePending()
    const generation = this.generation
    const interest = this.pendingInterest.signal
    try {
      const value = await interruptible(interruptible(result, this.signal), interest)
      if (generation !== this.generation || !this.isConfigurationCurrent()) throw cancelled()
      return value
    } finally {
      this.requests--
    }
  }

  async query(run: (signal: PortableAbortSignal) => Promise<T>): Promise<T> {
    await this.current()
    const point = this.buffer.getDocumentSyncPoint()
    const generation = this.generation
    const interest = this.pendingInterest.signal
    this.assertCurrent(point, generation)
    if (!this.isConfigurationCurrent()) throw cancelled()
    const result = run(interest)
    const value = await interruptible(interruptible(result, this.cancellation.signal), interest)
    this.assertCurrent(point, generation)
    if (!this.isConfigurationCurrent()) throw cancelled()
    return value
  }

  dispose(): void {
    if (!this.stop()) return
    completeDocumentCleanup([() => this.session.dispose(), () => this.finishDispose()])
  }

  protected stop(): boolean {
    if (this.cancellation.signal.aborted) return false
    this.unsubscribeResults?.()
    this.cancellation.abort()
    this.pendingInterest.abort()
    this.scheduler.cancel(this.runtimeSessionId, 'scope-released')
    this.pending?.reject(cancelled())
    this.pending = null
    this.queuedRead = null
    this.state = { kind: 'failed', revision: this.buffer.getRevision(), error: cancelled() }
    return true
  }

  protected finishDispose(): void {
    completeDocumentCleanup([
      () => this.sourceScope.dispose(),
      () => {
        if (this.active) this.retention.changed()
      },
    ])
  }

  private enqueue(read: DocumentRead): Promise<T> {
    this.pendingInterest.abort()
    this.pendingInterest = createPortableAbortController()
    const revision = read.revision.point.revision
    this.queuedPoint = read.revision.point
    this.queuedRead = read
    this.queuedConfiguration = this.session.configurationKey?.()
    const generation = ++this.generation
    this.state = { kind: 'pending', revision }
    this.pending?.reject(cancelled())
    let settle: (result: T) => void = () => {}
    let reject: (error: unknown) => void = () => {}
    const completion = new Promise<T>((resolve, fail) => {
      settle = resolve
      reject = fail
    })
    void completion.catch(() => undefined)
    this.completion = completion
    const snapshot = this.delivery.snapshot(read)
    if (!snapshot) {
      reject(cancelled())
      return completion
    }
    this.pending = {
      read,
      revision,
      generation,
      snapshot,
      signal: this.pendingInterest.signal,
      configurationKey: this.queuedConfiguration,
      settle,
      reject,
    }
    this.schedulePending()
    if (this.active) this.retention.changed()
    return completion
  }

  protected workTaskClass(): EditorWorkTaskClass {
    return 'background-derived'
  }

  private schedulePending(): void {
    if (this.running || !this.pending || this.cancellation.signal.aborted) return
    if (this.scheduling !== 'ordered' && this.requests === 0) return
    this.scheduler.schedule({
      key: this.runtimeSessionId,
      taskClass: this.workTaskClass(),
      defer: true,
      run: () => this.runPending(),
    })
  }

  private async runPending(): Promise<void> {
    const demand = this.pending
    if (!demand || this.cancellation.signal.aborted) return
    this.pending = null
    this.running = true
    const { revision, generation, read, snapshot } = demand
    try {
      const result = await this.session.analyze(read, demand.signal)
      if (demand.configurationKey !== this.session.configurationKey?.()) throw cancelled()
      this.publish(read, generation, { kind: 'ready', revision, snapshot, result })
      if (this.signal.aborted) demand.reject(cancelled())
      else demand.settle(result)
    } catch (error) {
      this.publish(read, generation, { kind: 'failed', revision, error })
      demand.reject(error)
    } finally {
      this.running = false
      if (this.scheduling === 'ordered' && !this.pending) this.synchronize()
      this.schedulePending()
    }
  }

  private publish(read: DocumentRead, generation: number, state: EditorAnalysisRead<T>): void {
    if (
      this.cancellation.signal.aborted ||
      read.revision.point !== this.queuedPoint ||
      generation !== this.generation
    )
      return
    this.state = state
    this.onPublished(read, generation, state)
    this.retention.changed()
  }

  private assertCurrent(point: DocumentSyncPoint, generation = this.generation): void {
    if (
      this.cancellation.signal.aborted ||
      point !== this.buffer.getDocumentSyncPoint() ||
      generation !== this.generation
    )
      throw cancelled()
  }

  isConfigurationCurrent(): boolean {
    return this.queuedConfiguration === this.session.configurationKey?.()
  }
}

export function observeRetainedEvent(
  signal: PortableAbortSignal,
  subscribe: (listener: () => void) => () => void,
  listener: () => void,
): () => void {
  if (signal.aborted) return () => undefined
  const unsubscribe = subscribe(listener)
  const release = () => {
    unsubscribe()
    signal.removeEventListener('abort', release)
  }
  signal.addEventListener('abort', release, { once: true })
  return release
}

export function refreshRetainedAnalysis<Result>(
  entry: Pick<AnalysisEntry<Result>, 'read' | 'refresh' | 'synchronize' | 'analysisGeneration'>,
  run: () => Promise<Result>,
  hasFailed: () => boolean = () => entry.read().kind === 'failed',
): () => Promise<Result> {
  let failedGeneration: number | null = hasFailed() ? entry.analysisGeneration : null
  return async () => {
    entry.synchronize()
    if (hasFailed() && failedGeneration === entry.analysisGeneration) entry.refresh()
    const generation = entry.analysisGeneration
    try {
      const result = await run()
      if (entry.analysisGeneration === generation && hasFailed()) failedGeneration = generation
      return result
    } catch (error) {
      if (entry.analysisGeneration === generation) failedGeneration = generation
      throw error
    }
  }
}

export function leaseCancellation(
  ownerSignal: PortableAbortSignal,
  retention: RetentionChanges,
  signal?: PortableAbortSignal,
) {
  const controller = createPortableAbortController()
  const dispose = () =>
    retention.mutate(() => {
      controller.abort()
      ownerSignal.removeEventListener('abort', dispose)
      signal?.removeEventListener('abort', dispose)
    })
  ownerSignal.addEventListener('abort', dispose, { once: true })
  signal?.addEventListener('abort', dispose, { once: true })
  if (ownerSignal.aborted || signal?.aborted) dispose()
  return {
    signal: controller.signal,
    dispose,
    wait: <T>(run: () => Promise<T>) =>
      controller.signal.aborted
        ? Promise.reject<T>(cancelled())
        : interruptible(run(), controller.signal),
  }
}

export function cancelled(): Error {
  return createAbortError('Document analysis was superseded or released')
}
