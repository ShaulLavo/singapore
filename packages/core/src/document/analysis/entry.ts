import {
  createAbortError,
  createPortableAbortController,
  type PortableAbortController,
  type PortableAbortSignal,
} from '../../runtime/cancellation'
import type { EditorTextBuffer } from '../model/documentSession'
import type { DocumentTextSnapshot } from '../model/documentTextSnapshot'
import {
  type EditorSyntaxRange,
  createEmptySyntaxResult,
  isTerminalIncompleteSyntaxResult,
  type EditorSyntaxProvider,
  type EditorSyntaxSession,
  type EditorSyntaxSessionOptions,
  type EditorSyntaxResult,
} from '../../syntax/session'
import { completeDocumentCleanup } from './documentCleanup'
import type { DocumentSyncPoint } from '../model/editChain'
import type { DocumentContributionScope, DocumentDelivery, DocumentRead } from './documentDelivery'
import { waitForDocumentWork as interruptible } from './documentWork'
import { EditorEventSource } from '../../runtime/emitter'
import type {
  EditorWorkSchedulerLike,
  EditorWorkTaskClass,
  EditorScheduledWorkHandle,
} from '../../runtime/workScheduler'

import { EditorTokenStore, type EditorTokenInput } from '../../syntax/tokenStore'
import type { EditorHighlighterProvider } from '../../syntax/highlighter'
import type { EditorRetainedHighlighterSession } from './highlighter'
import type { IncrementalInvalidationStep } from '../../editor/language/syntaxRangeProjection'
import {
  DocumentContributionAudience,
  DocumentContributionOwner,
  requestDocumentContribution,
  type DocumentContributionDemand,
  type DocumentContributionTask,
} from './contributionDemand'
import {
  retainDocumentOperation,
  type DocumentOperation,
  type DocumentOperationHost,
  type DocumentOperationOptions,
  type DocumentContributionLease,
  type ContributionEntry,
} from './contributionOperation'
import type { EditorStructuralOperation, EditorHighlighterOperation } from './operations'
import type { StructuralEntry } from './documentAnalysis'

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
    if (read) void this.enqueue(read)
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
    void this.enqueue(read)
  }

  synchronize(): void {
    const read = this.delivery.current()
    if (!read || (read.revision.point === this.queuedPoint && this.isConfigurationCurrent())) return
    this.changed(read)
  }

  refresh(): void {
    const read = this.scheduling === 'pinned' ? this.queuedRead : this.delivery.current()
    if (read) void this.enqueue(read)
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

  /**
   * Queues analysis of `read` and returns its completion. The completion already carries a rejection
   * handler, so callers that only schedule work may drop it.
   */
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

export type EditorAnalysisConfigurationTag = readonly (string | number | boolean | null)[]
export const EditorAnalysisDisplayDemandKind = {
  unmanaged: 'unmanaged',
  unknown: 'unknown',
  frame: 'frame',
  preparation: 'preparation',
} as const
export type EditorAnalysisDisplayDemand =
  | { readonly kind: typeof EditorAnalysisDisplayDemandKind.unmanaged }
  | { readonly kind: typeof EditorAnalysisDisplayDemandKind.unknown }
  | {
      readonly kind:
        | typeof EditorAnalysisDisplayDemandKind.frame
        | typeof EditorAnalysisDisplayDemandKind.preparation
      readonly snapshot: DocumentTextSnapshot
      readonly ranges: readonly EditorSyntaxRange[]
    }
export type EditorAnalysisRangeInterest = {
  readonly signal?: PortableAbortSignal
  readonly bypassCache?: boolean
  readonly replaceQuery?: boolean
}
export type AnalysisLeaseInspection = {
  readonly runtimeSessionId: string
  readonly leaseCount: number
  readonly lastLeaseReleasedAt: number | null
}
export type AnalysisRetentionEntry = AnalysisLeaseInspection & {
  readonly family: 'structural' | 'highlighter'
  readonly revision: number
  readonly status: EditorAnalysisRead<unknown>['kind']
  readonly resultCount: number
  readonly tokenCount: number
  readonly cachedRangeCount: number
  readonly pendingRangeCount: number
  readonly tokenStoreBackingBytes: number
  readonly syntaxRecordBackingBytes: number
  readonly displayDemand: AnalysisDisplayInspection
}
export type AnalysisRetentionInspection = {
  readonly entries: readonly AnalysisRetentionEntry[]
  readonly tokenStoreBackingBytes: number
  readonly syntaxRecordBackingBytes: number
  readonly unmeasuredBytes: readonly (
    | 'javascript-objects'
    | 'provider-sessions'
    | 'worker-heaps'
    | 'wasm'
  )[]
}
export type AnalysisReclamationOptions = {
  readonly reason: 'inactive-budget' | 'speculative-abandoned'
  readonly runtimeSessionIds?: readonly string[]
}
export type AnalysisReclamation = {
  readonly reason: AnalysisReclamationOptions['reason']
  readonly runtimeSessionIds: readonly string[]
  readonly cachedRangeCount: number
  readonly pendingRangeCount: number
}
export type RetentionResult = {
  readonly tokens: EditorTokenInput
  readonly records?: EditorSyntaxResult['records']
}
export type EditorRetainedSyntaxBase = {
  readonly parseId: number
  readonly snapshot: DocumentTextSnapshot
  readonly result: EditorSyntaxResult
}

export type EditorRetainedSyntaxSession = Omit<
  EditorSyntaxSession,
  'queryRange' | 'onDidChangeTheme' | 'colorKey'
> & {
  readonly runtimeSessionId: string
  onDidProduceSyntax(listener: () => void): () => void
  onDidChangeTheme(listener: () => void): () => void
  colorKey(): string | null
  recolor(signal?: PortableAbortSignal): Promise<EditorSyntaxResult>
  setDisplayDemand(demand: EditorAnalysisDisplayDemand): void
  refreshBase(options?: {
    readonly forceRetry?: boolean
    readonly replacePending?: boolean
  }): Promise<EditorRetainedSyntaxBase>
  currentParseId(): number | null
  readBaseResult(): EditorSyntaxResult | null
  clearDegradedOrPartialRanges(): void
  hasDegradedOrFailedBase(): boolean
  invalidationStepsSince(
    fromParseId: number,
  ): readonly IncrementalInvalidationStep<EditorSyntaxResult>[] | null
  queryRange(
    range: EditorSyntaxRange,
    interest?: EditorAnalysisRangeInterest,
  ): Promise<EditorSyntaxResult>
  read(range?: EditorSyntaxRange): EditorAnalysisRead<EditorSyntaxResult>
}
export type EditorAnalysisStructuralRequest = Omit<
  EditorSyntaxSessionOptions,
  'documentId' | 'runtimeSessionId' | 'source' | 'initialRead'
> & {
  readonly provider: EditorSyntaxProvider
  readonly configurationTag?: EditorAnalysisConfigurationTag
  readonly signal?: PortableAbortSignal
}
export type EditorAnalysisHighlighterRequest = {
  readonly filename?: string
  readonly provider: EditorHighlighterProvider
  readonly themeProviders?: readonly EditorHighlighterProvider[]
  readonly languageId: string | null
  readonly configurationTag?: EditorAnalysisConfigurationTag
  readonly signal?: PortableAbortSignal
}

export type EditorStructuralContributionRequest = Omit<
  EditorAnalysisStructuralRequest,
  'provider'
> & {
  readonly structural: EditorStructuralOperation
  readonly range?: EditorSyntaxRange
}
export type EditorHighlighterContributionRequest = Omit<
  EditorAnalysisHighlighterRequest,
  'provider'
> & {
  readonly highlighter: EditorHighlighterOperation
}
export type EditorDocumentContributions = {
  retain<Input, Result, Entry extends ContributionEntry<Result>>(
    operation: DocumentOperation<Input, Result, Entry>,
    input: Input,
    options?: DocumentOperationOptions,
  ): DocumentContributionLease<Result> | null
  createAudience(options?: { readonly signal?: PortableAbortSignal }): DocumentContributionAudience
  pin(options?: { readonly signal?: PortableAbortSignal }): DocumentContributionOwner | null
  request<Input, Result, Entry extends ContributionEntry<Result>>(
    operation: DocumentOperation<Input, Result, Entry>,
    input: Input,
    demand: DocumentContributionDemand<Result>,
  ): DocumentContributionTask<Result>
}

export type EditorDocumentAnalysis = {
  readonly buffer: EditorTextBuffer
  readonly documentId: string
  readonly contributions: EditorDocumentContributions
  borrowStructural(request: EditorAnalysisStructuralRequest): EditorRetainedSyntaxSession | null
  borrowHighlighter(
    request: EditorAnalysisHighlighterRequest,
  ): EditorRetainedHighlighterSession | null
  subscribeRetention(listener: () => void): () => void
  inspectLeases(): readonly AnalysisLeaseInspection[]
  inspectRetention(): AnalysisRetentionInspection
  reclaimInactive(options: AnalysisReclamationOptions): AnalysisReclamation
  dispose(): void
}

export type RetainedRangeContributor = {
  readonly range: EditorSyntaxRange
  readonly result: EditorSyntaxResult
}
export type ReadyRange = RetainedRangeContributor & {
  readonly point: DocumentSyncPoint
  readonly generation: number
  readonly colorKey: string | null
  readonly colorEpoch: number
}
export type PendingRangeQuery = {
  readonly snapshot: DocumentTextSnapshot
  readonly point: DocumentSyncPoint
  readonly range: EditorSyntaxRange
  readonly colorKey: string | null
  readonly colorEpoch: number
  readonly promise: Promise<EditorSyntaxResult>
  /** Aborted when every caller has left and the query is superseded or its handoff time passes. */
  readonly cancellation: PortableAbortController
  /** Callers that can leave; a caller without a signal keeps the query for good. */
  holders: number
  pinned: boolean
  /** The pending cancellation after the last caller left; cancelled when the query settles. */
  release: EditorScheduledWorkHandle | null
  /** Unique per query: two queries for the same offsets, such as across analysis generations, differ. */
  readonly id: number
  bypassCache: boolean
  admission: 'cache' | 'return-only'
  work:
    | { readonly kind: 'queued'; readonly generation: number | null }
    | { readonly kind: 'running'; readonly generation: number }
}

const structuralLeaseOwners = new WeakMap<
  EditorRetainedSyntaxSession,
  { readonly entry: StructuralEntry; readonly signal: PortableAbortSignal }
>()

export function setRetainedSyntaxDisplayDemand(
  session: EditorRetainedSyntaxSession,
  demand: EditorAnalysisDisplayDemand,
  contributors: readonly RetainedRangeContributor[] | null,
  discarded: readonly RetainedRangeContributor[] | null = null,
): void {
  const owner = structuralLeaseOwners.get(session)
  owner?.entry.setContributors(owner.signal, contributors)
  session.setDisplayDemand(demand)
  if (discarded) owner?.entry.retireOptionalContributors(owner.signal, discarded)
}

export function retainedSyntaxCanWarm(session: EditorRetainedSyntaxSession): boolean {
  const owner = structuralLeaseOwners.get(session)
  return owner !== undefined && owner.entry.canWarm(owner.signal)
}

export function contributions(host: DocumentOperationHost): EditorDocumentContributions {
  function retain<Input, Result, Entry extends ContributionEntry<Result>>(
    operation: DocumentOperation<Input, Result, Entry>,
    input: Input,
    options?: DocumentOperationOptions,
  ): DocumentContributionLease<Result> | null {
    return host.retention.mutate(() => retainDocumentOperation(operation, host, input, options))
  }
  return {
    retain,
    createAudience: (options) => DocumentContributionAudience.issue(host, options?.signal),
    pin: (options) => DocumentContributionOwner.issue(host, options?.signal),
    request: (operation, input, demand) =>
      host.retention.mutate(() => requestDocumentContribution(host, operation, input, demand)),
  }
}

export function inspectEntry<T extends RetentionResult>(
  family: AnalysisRetentionEntry['family'],
  entry: AnalysisEntry<T>,
  sharedRecords: Set<ArrayBufferLike>,
  sharedTokenStores: Set<EditorTokenStore>,
): AnalysisRetentionEntry {
  const results = new Set(entry.retainedResults())
  const tokens = new Set<EditorTokenInput>()
  const records = new Set<ArrayBufferLike>()
  const tokenStores = new Set<EditorTokenStore>()
  for (const result of results) {
    tokens.add(result.tokens)
    if (!Array.isArray(result.tokens)) {
      const store = result.tokens as EditorTokenStore
      tokenStores.add(store)
      sharedTokenStores.add(store)
    }
    const backing = result.records?.data.buffer
    if (!backing) continue
    records.add(backing)
    sharedRecords.add(backing)
  }
  const state = entry.read()
  return {
    family,
    runtimeSessionId: entry.runtimeSessionId,
    leaseCount: entry.leaseCount,
    lastLeaseReleasedAt: entry.lastLeaseReleasedAt,
    revision: state.revision,
    status: state.kind,
    resultCount: results.size,
    tokenCount: [...tokens].reduce((count, input) => count + input.length, 0),
    cachedRangeCount: entry.cachedRangeCount,
    pendingRangeCount: entry.pendingRangeCount,
    syntaxRecordBackingBytes: backingBytes(records),
    tokenStoreBackingBytes: EditorTokenStore.inspectRetention(tokenStores).backingBytes,
    displayDemand: entry.inspectDisplayDemand(),
  }
}

export function backingBytes(buffers: ReadonlySet<ArrayBufferLike>): number {
  let total = 0
  for (const buffer of buffers) total += buffer.byteLength
  return total
}

export function structuralLease(
  entry: StructuralEntry,
  signal?: PortableAbortSignal,
  explicitFullMode = false,
): EditorRetainedSyntaxSession {
  const lease = entry.lease(signal)
  entry.registerDisplayDemand(lease.signal)
  let demand: EditorSyntaxRange | undefined
  let frame: readonly EditorSyntaxRange[] | undefined
  const result = () => (demand ? entry.range(demand) : entry.current())
  const current = () => lease.wait(result)
  // The last range asked for is often one warmed off screen, or a prefetch reaching far past the
  // shown rows. Asking for it again after an edit would hold the worker ahead of the visible range
  // the caller asks for next, so only a range within the last shown frame is asked for again.
  const refresh = refreshRetainedAnalysis(entry, () => {
    if (explicitFullMode) return entry.recolorFull()
    if (demand && withinFrame(demand, frame)) return entry.range(demand)
    if (entry.syntaxMode === 'full') return entry.recolorFull()
    return entry.current()
  })
  let failedBaseGeneration: number | null =
    entry.read().kind === 'failed' ? entry.analysisGeneration : null
  let awaitingBase = false
  const recordFailedGeneration = (generation: number, onlyIfFailed: boolean) => {
    if (entry.analysisGeneration !== generation) return
    if (onlyIfFailed && entry.read().kind !== 'failed') return
    failedBaseGeneration = generation
  }
  const refreshBase = async (options?: {
    readonly forceRetry?: boolean
    readonly replacePending?: boolean
  }) => {
    entry.synchronize()
    const currentRead = entry.read()
    const shouldRetryFailed =
      currentRead.kind === 'failed' &&
      (options?.forceRetry === true || failedBaseGeneration === entry.analysisGeneration)
    const shouldForceRetryDegraded =
      options?.forceRetry === true &&
      currentRead.kind === 'ready' &&
      (isTerminalIncompleteSyntaxResult(currentRead.result) || currentRead.result.degraded !== null)
    const shouldReplacePending = options?.replacePending === true && currentRead.kind === 'pending'
    if (options?.forceRetry === true) entry.clearDegradedOrPartialRanges()
    if (shouldRetryFailed || shouldForceRetryDegraded || shouldReplacePending) entry.refresh()
    const generation = entry.analysisGeneration
    awaitingBase = true
    try {
      const base = await entry.currentBase()
      recordFailedGeneration(generation, true)
      return base
    } catch (error) {
      recordFailedGeneration(generation, false)
      throw error
    } finally {
      awaitingBase = false
    }
  }
  const retained: EditorRetainedSyntaxSession = {
    runtimeSessionId: entry.runtimeSessionId,
    onDidProduceSyntax: (listener) =>
      observeRetainedEvent(
        lease.signal,
        (next) =>
          entry.onDidProduceSyntax((source) => {
            if (source === 'base-published' && awaitingBase) return
            next()
          }),
        listener,
      ),
    onDidChangeTheme: (listener) =>
      observeRetainedEvent(lease.signal, (next) => entry.onDidChangeTheme(next), listener),
    colorKey: () => (lease.signal.aborted ? null : entry.syncColorKey()),
    recolor: (recolorSignal) => {
      const waiter = leaseCancellation(lease.signal, entry.retention, recolorSignal)
      return waiter.wait(() => entry.recolorFull(waiter.signal)).finally(waiter.dispose)
    },
    setDisplayDemand: (next) => {
      // An edit briefly makes the demand unknown; the frame shown before it still applies.
      if (next.kind === EditorAnalysisDisplayDemandKind.frame) frame = next.ranges
      entry.setDisplayDemand(lease.signal, next)
    },
    refreshBase: (options) => lease.wait(() => refreshBase(options)),
    currentParseId: () => (lease.signal.aborted ? null : entry.currentParseId()),
    readBaseResult: () => (lease.signal.aborted ? null : entry.readBaseResult()),
    clearDegradedOrPartialRanges: () => {
      if (!lease.signal.aborted) entry.clearDegradedOrPartialRanges()
    },
    hasDegradedOrFailedBase: () => (lease.signal.aborted ? false : entry.hasDegradedOrFailedBase()),
    invalidationStepsSince: (fromParseId) =>
      lease.signal.aborted ? null : entry.invalidationStepsSince(fromParseId),
    get foldingSupport() {
      return entry.structuralSession.foldingSupport
    },
    refresh: () => lease.wait(refresh),
    applyChange: current,
    canQueryRange: () => entry.read().kind === 'ready' && entry.canQueryRange(),
    queryRange(range, interest = {}) {
      demand = range
      const waiter = leaseCancellation(lease.signal, entry.retention, interest.signal)
      return entry
        .waitForRange(
          range,
          waiter.signal,
          interest.bypassCache === true,
          interest.replaceQuery === true,
        )
        .finally(waiter.dispose)
    },
    queryStructuralRange: entry.structuralSession.queryStructuralRange
      ? (range, signal) => {
          const waiter = leaseCancellation(lease.signal, entry.retention, signal)
          return waiter
            .wait(() => entry.queryStructuralRange(range, waiter.signal))
            .finally(waiter.dispose)
        }
      : undefined,
    getResult: () => {
      const state = entry.readRange(demand, explicitFullMode)
      return state.kind === 'ready' ? state.result : createEmptySyntaxResult()
    },
    getTokens: () => {
      const state = entry.readRange(demand, explicitFullMode)
      return state.kind === 'ready' ? state.result.tokens : []
    },
    getSnapshotVersion: () => entry.structuralSession.getSnapshotVersion(),
    read: (range) =>
      lease.signal.aborted
        ? { kind: 'failed', revision: entry.buffer.getRevision(), error: cancelled() }
        : entry.readRange(range ?? demand, explicitFullMode),
    dispose: lease.dispose,
  }
  if (!lease.signal.aborted) {
    structuralLeaseOwners.set(retained, { entry, signal: lease.signal })
    lease.signal.addEventListener('abort', () => structuralLeaseOwners.delete(retained), {
      once: true,
    })
  }
  return retained
}

/**
 * How long a running query every caller has left stays joinable for a caller asking for the same
 * range again, such as a request replaced by one for the same rows a frame later.
 */
export const ORPHANED_QUERY_HANDOFF_MS = 150

export function rangeQueryIsOrphaned(query: PendingRangeQuery): boolean {
  return query.holders === 0 && !query.pinned
}

export function holdRangeQuery(
  query: PendingRangeQuery,
  signal: PortableAbortSignal | undefined,
  orphaned: (query: PendingRangeQuery) => void,
): void {
  if (!signal) {
    query.pinned = true
    return
  }
  if (signal.aborted) return
  query.holders += 1
  const release = () => {
    query.holders -= 1
    if (rangeQueryIsOrphaned(query)) orphaned(query)
  }
  signal.addEventListener('abort', release, { once: true })
  const forget = () => signal.removeEventListener('abort', release)
  void query.promise.then(forget, forget)
}
export function rangeKey(range: EditorSyntaxRange): string {
  return `${range.startIndex}:${range.endIndex}`
}
export function boundedRange(range: EditorSyntaxRange, length: number): EditorSyntaxRange {
  const startIndex = Math.max(0, Math.min(length, range.startIndex))
  return { startIndex, endIndex: Math.max(startIndex, Math.min(length, range.endIndex)) }
}

/** Whether `range` lies within a shown frame, or no frame has been shown yet. */
export function withinFrame(
  range: EditorSyntaxRange,
  frame: readonly EditorSyntaxRange[] | undefined,
): boolean {
  if (!frame) return true
  return frame.some((shown) => rangeContains(shown, range))
}

export function rangesIntersect(left: EditorSyntaxRange, right: EditorSyntaxRange): boolean {
  return left.startIndex < right.endIndex && left.endIndex > right.startIndex
}
export function rangeContains(outer: EditorSyntaxRange, inner: EditorSyntaxRange): boolean {
  return outer.startIndex <= inner.startIndex && outer.endIndex >= inner.endIndex
}

export function foldResultIntersects(
  result: EditorSyntaxResult,
  range: EditorSyntaxRange,
): boolean {
  return result.folds.some((fold) => rangesIntersect(range, fold))
}
