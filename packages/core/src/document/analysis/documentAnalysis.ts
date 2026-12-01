import {
  createPortableAbortController,
  withAbortSignals,
  type PortableAbortController,
  type PortableAbortSignal,
} from '../../runtime/cancellation'
import { waitForDocumentWork as interruptible } from './documentWork'
import {
  DocumentContributionAudience,
  DocumentContributionOwner,
  requestDocumentContribution,
  type DocumentContributionDemand,
  type DocumentContributionTask,
} from './contributionDemand'
import type { EditorTextBuffer } from '../model/documentSession'
import type { DocumentTextSnapshot } from '../model/documentTextSnapshot'
import { EditorEventSource } from '../../runtime/emitter'
import { completeDocumentCleanup } from './documentCleanup'
import type { EditorHighlighterProvider } from '../../syntax/highlighter'
import { captureThemeCohort } from '../../syntax/providerTheme'
import { EditorTokenStore, type EditorTokenInput } from '../../syntax/tokenStore'
import {
  createEmptySyntaxResult,
  isTerminalIncompleteSyntaxResult,
  syntaxResultCoversRange,
  type EditorSyntaxProvider,
  type EditorSyntaxSession,
  type EditorSyntaxRuntime,
  type EditorSyntaxSessionOptions,
  type EditorSyntaxResult,
  type EditorSyntaxRange,
} from '../../syntax/session'
import {
  projectResultThroughSteps,
  type IncrementalInvalidationStep,
} from '../../editor/language/syntaxRangeProjection'
import {
  DocumentDelivery,
  type DocumentRead,
  type DocumentContributionScope,
} from './documentDelivery'
import {
  EditorWorkScheduler,
  type EditorScheduledWorkHandle,
  type EditorWorkSchedulerLike,
  type EditorWorkTaskClass,
} from '../../runtime/workScheduler'
import type { DocumentSyncPoint } from '../model/editChain'
import {
  bindDocumentOperation,
  retainDocumentOperation,
  type DocumentOperation,
  type DocumentOperationHost,
  type DocumentOperationOptions,
  type DocumentContributionLease,
  type ContributionEntry,
} from './contributionOperation'
import type { EditorStructuralOperation, EditorHighlighterOperation } from './operations'

import {
  AnalysisEntry,
  RetentionChanges,
  cancelled,
  leaseCancellation,
  observeRetainedEvent,
  refreshRetainedAnalysis,
  type AnalysisDisplayInspection,
  type EditorAnalysisRead,
} from './entry'
import {
  HighlighterEntry,
  highlighterLease,
  type EditorRetainedHighlighterSession,
} from './highlighter'
import { DelegatingDocumentWorkScheduler } from './delegatingScheduler'

export { AnalysisEntry, RetentionChanges, type EditorAnalysisRead } from './entry'
export {
  HighlighterEntry,
  readRetainedHighlighterResult,
  type EditorRetainedHighlighterSession,
} from './highlighter'

type EditorAnalysisConfigurationTag = readonly (string | number | boolean | null)[]
export type EditorAnalysisDisplayDemand =
  | { readonly kind: 'unmanaged' }
  | { readonly kind: 'unknown' }
  | {
      readonly kind: 'frame' | 'preparation'
      readonly snapshot: DocumentTextSnapshot
      readonly ranges: readonly EditorSyntaxRange[]
    }
export type EditorAnalysisRangeInterest = {
  readonly signal?: PortableAbortSignal
  readonly bypassCache?: boolean
  readonly replaceQuery?: boolean
}
type AnalysisLeaseInspection = {
  readonly runtimeSessionId: string
  readonly leaseCount: number
  readonly lastLeaseReleasedAt: number | null
}
type AnalysisRetentionEntry = AnalysisLeaseInspection & {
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
type AnalysisRetentionInspection = {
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
type AnalysisReclamationOptions = {
  readonly reason: 'inactive-budget' | 'speculative-abandoned'
  readonly runtimeSessionIds?: readonly string[]
}
type AnalysisReclamation = {
  readonly reason: AnalysisReclamationOptions['reason']
  readonly runtimeSessionIds: readonly string[]
  readonly cachedRangeCount: number
  readonly pendingRangeCount: number
}
type RetentionResult = {
  readonly tokens: EditorTokenInput
  readonly records?: EditorSyntaxResult['records']
}
export type EditorRetainedSyntaxBase = {
  readonly parseId: number
  readonly snapshot: DocumentTextSnapshot
  readonly result: EditorSyntaxResult
}

export type EditorRetainedSyntaxSession = Omit<EditorSyntaxSession, 'queryRange'> & {
  readonly runtimeSessionId: string
  onDidProduceSyntax(listener: () => void): () => void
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

type RetainedRangeContributor = {
  readonly range: EditorSyntaxRange
  readonly result: EditorSyntaxResult
}
type ReadyRange = RetainedRangeContributor & {
  readonly point: DocumentSyncPoint
  readonly generation: number
}
type PendingRangeQuery = {
  readonly snapshot: DocumentTextSnapshot
  readonly point: DocumentSyncPoint
  readonly range: EditorSyntaxRange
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

export class StructuralEntry extends AnalysisEntry<EditorSyntaxResult> {
  private readonly produced = new EditorEventSource<'runtime' | 'base-published'>({
    action: 'document.syntax.produced',
  })

  onDidProduceSyntax(listener: (source: 'runtime' | 'base-published') => void): () => void {
    const subscription = this.produced.subscribe(listener)
    return () => subscription.dispose()
  }

  protected override runtimeResultPublished(): void {
    this.produced.fire('runtime')
  }
  private readonly displayed = new Map<PortableAbortSignal, EditorAnalysisDisplayDemand>()
  private readonly queryWaiters = new Map<
    PortableAbortSignal,
    { snapshot: DocumentTextSnapshot; range: EditorSyntaxRange }
  >()
  private readonly contributors = new Map<
    PortableAbortSignal,
    readonly RetainedRangeContributor[]
  >()
  private readonly resultOrigins = new WeakMap<
    EditorSyntaxResult,
    {
      readonly snapshot: DocumentTextSnapshot
      readonly point: DocumentSyncPoint
      readonly generation: number
      readonly epoch: number
    }
  >()
  private ranges = new Map<string, ReadyRange>()
  private queries = new Map<string, PendingRangeQuery>()
  /** Identifies each range query, so its release timer belongs to it alone. */
  private nextQueryId = 0
  /** Monotonic counter bumped on bypassCache replacements to prevent older evicted results from re-entering `ranges`. */
  private bypassEpoch = 0
  private rangePoint: DocumentSyncPoint | null = null
  private stoppedWarmGeneration: number | null = null
  private static readonly MAX_INCREMENTAL_STEPS = 16
  private lastBase: {
    readonly parseId: number
    readonly snapshotVersion: number
    readonly read: DocumentRead
    readonly snapshot: DocumentTextSnapshot
    readonly result: EditorSyntaxResult
  } | null = null
  private lastPublished: {
    readonly point: DocumentSyncPoint
    readonly generation: number
  } | null = null
  private previousRanges: {
    readonly parseId: number
    readonly read: DocumentRead
    readonly snapshot: DocumentTextSnapshot
    readonly entries: Map<string, ReadyRange>
  } | null = null
  private incrementalSteps: IncrementalInvalidationStep<EditorSyntaxResult>[] = []

  constructor(
    buffer: EditorTextBuffer,
    readonly structuralSession: EditorSyntaxRuntime,
    delivery: DocumentDelivery,
    sourceScope: DocumentContributionScope,
    scheduler: EditorWorkSchedulerLike,
    runtimeSessionId: string,
    retention: RetentionChanges,
    scheduling: 'requested' | 'ordered' | 'pinned' = 'ordered',
  ) {
    super(
      buffer,
      structuralSession,
      delivery,
      sourceScope,
      scheduler,
      runtimeSessionId,
      retention,
      scheduling,
    )
  }

  protected override workTaskClass(): EditorWorkTaskClass {
    return 'viewport-derived'
  }

  canQueryRange(): boolean {
    return (
      this.structuralSession.queryRange !== undefined &&
      (this.structuralSession.canQueryRange?.() ?? true)
    )
  }

  registerDisplayDemand(signal: PortableAbortSignal): void {
    if (signal.aborted) return
    this.displayed.set(signal, { kind: 'unmanaged' })
    signal.addEventListener(
      'abort',
      () => {
        this.displayed.delete(signal)
        this.contributors.delete(signal)
        this.trimOptionalRanges()
        this.retention.changed()
      },
      { once: true },
    )
  }

  setDisplayDemand(signal: PortableAbortSignal, demand: EditorAnalysisDisplayDemand): void {
    if (signal.aborted) return
    const stored =
      demand.kind === 'frame' || demand.kind === 'preparation'
        ? {
            ...demand,
            ranges: demand.ranges.map((range) => boundedRange(range, demand.snapshot.length)),
          }
        : demand
    this.displayed.set(signal, stored)
    this.trimOptionalRanges()
    this.retention.changed()
  }

  setContributors(
    signal: PortableAbortSignal,
    contributors: readonly RetainedRangeContributor[] | null,
  ): void {
    if (signal.aborted) return
    if (contributors) this.contributors.set(signal, contributors)
    else this.contributors.delete(signal)
  }

  canWarm(signal: PortableAbortSignal): boolean {
    if (signal.aborted || this.signal.aborted) return false
    return this.stoppedWarmGeneration !== this.generation
  }

  retireOptionalContributors(
    signal: PortableAbortSignal,
    discarded: readonly RetainedRangeContributor[],
  ): void {
    if (signal.aborted || this.signal.aborted) return
    const protection = this.rangeProtection()
    if (protection.fullyPinned) return
    const snapshot = this.buffer.getTextSnapshot()
    const point = this.buffer.getDocumentSyncPoint()
    const retired = discarded.some((contributor) => {
      const origin = this.resultOrigins.get(contributor.result)
      if (
        origin?.snapshot !== snapshot ||
        origin.point !== point ||
        origin.generation !== this.generation
      )
        return false
      if (protection.intervals.some((range) => rangesIntersect(range, contributor.range)))
        return false
      return ![...protection.protectedSlots].some(
        (cached) =>
          cached.result === contributor.result && rangeContains(cached.range, contributor.range),
      )
    })
    if (retired) this.stoppedWarmGeneration = this.generation
  }

  private rangeProtection() {
    const snapshot = this.buffer.getTextSnapshot()
    const intervals: EditorSyntaxRange[] = []
    const protectedSlots = new Set<ReadyRange>()
    let fullyPinned = false
    for (const [signal, demand] of this.displayed) {
      if (
        demand.kind === 'unknown' ||
        demand.kind === 'unmanaged' ||
        demand.snapshot !== snapshot
      ) {
        fullyPinned = true
        break
      }
      intervals.push(...demand.ranges)
      const contributors = this.contributors.get(signal)
      if (contributors) this.protectContributors(contributors, protectedSlots)
      if (!contributors || demand.kind === 'preparation')
        this.protectIntersecting(demand.ranges, protectedSlots)
      this.protectLookup(demand.ranges, protectedSlots)
    }
    for (const waiter of this.queryWaiters.values()) {
      if (waiter.snapshot !== snapshot) continue
      intervals.push(waiter.range)
      this.protectLookup([waiter.range], protectedSlots)
    }
    return { intervals, protectedSlots, fullyPinned }
  }

  private trimOptionalRanges(): void {
    const { intervals, protectedSlots, fullyPinned } = this.rangeProtection()
    for (const query of this.queries.values()) {
      query.admission =
        fullyPinned || intervals.some((range) => rangesIntersect(range, query.range))
          ? 'cache'
          : 'return-only'
    }
    if (fullyPinned || this.displayed.size === 0) return
    for (const [key, cached] of this.ranges) {
      if (!protectedSlots.has(cached)) this.ranges.delete(key)
    }
  }

  private protectContributors(
    contributors: readonly RetainedRangeContributor[],
    protectedSlots: Set<ReadyRange>,
  ): void {
    for (const contributor of contributors) this.protectContributor(contributor, protectedSlots)
  }

  private protectContributor(
    contributor: RetainedRangeContributor,
    protectedSlots: Set<ReadyRange>,
  ): void {
    const snapshot = this.buffer.getTextSnapshot()
    const origin = this.resultOrigins.get(contributor.result)
    const key = rangeKey(contributor.range)
    const existing = this.ranges.get(key)
    let cached = existing?.result === contributor.result ? existing : undefined
    cached ??= [...this.ranges.values()].find(
      (candidate) =>
        candidate.result === contributor.result &&
        rangeContains(candidate.range, contributor.range),
    )
    if (
      !cached &&
      !isTerminalIncompleteSyntaxResult(contributor.result) &&
      origin?.snapshot === snapshot &&
      origin.point === this.buffer.getDocumentSyncPoint() &&
      origin.generation === this.generation &&
      origin.epoch === this.bypassEpoch
    ) {
      if (
        existing &&
        existing.point === origin.point &&
        existing.generation === origin.generation
      ) {
        protectedSlots.add(existing)
        return
      }
      cached = { ...contributor, point: origin.point, generation: origin.generation }
      this.ranges.set(key, cached)
    }
    if (cached) protectedSlots.add(cached)
  }

  private protectIntersecting(
    ranges: readonly EditorSyntaxRange[],
    protectedSlots: Set<ReadyRange>,
  ): void {
    for (const cached of this.ranges.values()) {
      if (
        ranges.some(
          (range) =>
            rangesIntersect(range, cached.range) || foldResultIntersects(cached.result, range),
        )
      )
        protectedSlots.add(cached)
    }
  }

  private protectLookup(
    ranges: readonly EditorSyntaxRange[],
    protectedSlots: Set<ReadyRange>,
  ): void {
    for (const range of ranges) {
      if ([...protectedSlots].some((cached) => rangeContains(cached.range, range))) continue
      const cached = this.findCachedRange(range)
      if (cached) protectedSlots.add(cached)
    }
  }

  private findCachedRange(range: EditorSyntaxRange): ReadyRange | undefined {
    const exact = this.ranges.get(rangeKey(range))
    if (
      exact &&
      exact.point === this.queuedPoint &&
      exact.generation === this.generation &&
      !isTerminalIncompleteSyntaxResult(exact.result) &&
      exact.result.projection.analysis?.kind !== 'partial'
    ) {
      return exact
    }
    let best: ReadyRange | undefined
    for (const candidate of this.ranges.values()) {
      if (candidate.point !== this.queuedPoint || candidate.generation !== this.generation) continue
      if (isTerminalIncompleteSyntaxResult(candidate.result)) continue
      if (!rangeContains(candidate.range, range)) continue
      if (!best) {
        best = candidate
        continue
      }
      const bestPartial = best.result.projection.analysis?.kind === 'partial'
      const candidatePartial = candidate.result.projection.analysis?.kind === 'partial'
      if (bestPartial && !candidatePartial) {
        best = candidate
        continue
      }
      if (bestPartial !== candidatePartial) continue
      if (exact && candidate === exact) {
        best = candidate
        continue
      }
      if (exact && best === exact) continue
      const bestSpan = best.range.endIndex - best.range.startIndex
      const candidateSpan = candidate.range.endIndex - candidate.range.startIndex
      if (candidateSpan < bestSpan) best = candidate
    }
    return best
  }

  override inspectDisplayDemand(): AnalysisDisplayInspection {
    let unmanagedLeases = 0
    let unknownLeases = 0
    let frames = 0
    let preparationLeases = 0
    const ranges: EditorSyntaxRange[] = []
    const preparationRanges: EditorSyntaxRange[] = []
    const snapshot = this.buffer.getTextSnapshot()
    for (const demand of this.displayed.values()) {
      if (demand.kind === 'unmanaged') {
        unmanagedLeases++
        continue
      }
      if (demand.kind === 'unknown' || demand.snapshot !== snapshot) {
        unknownLeases++
        continue
      }
      if (demand.kind === 'preparation') {
        preparationLeases++
        preparationRanges.push(...demand.ranges)
        continue
      }
      frames++
      ranges.push(...demand.ranges)
    }
    const queryRanges = [...this.queryWaiters.values()]
      .filter((waiter) => waiter.snapshot === snapshot)
      .map((waiter) => waiter.range)
    return {
      unmanagedLeases,
      unknownLeases,
      frames,
      preparationLeases,
      preparationRanges,
      ranges,
      queryWaiters: this.queryWaiters.size,
      queryRanges,
    }
  }

  waitForRange(
    range: EditorSyntaxRange,
    signal: PortableAbortSignal,
    bypassCache = false,
    replaceQuery = false,
  ): Promise<EditorSyntaxResult> {
    if (signal.aborted) return Promise.reject(cancelled())
    this.queryWaiters.set(signal, {
      snapshot: this.buffer.getTextSnapshot(),
      range: boundedRange(range, this.buffer.getTextSnapshot().length),
    })
    const release = () => {
      if (!this.queryWaiters.delete(signal)) return
      this.trimOptionalRanges()
      this.retention.changed()
    }
    signal.addEventListener('abort', release, { once: true })
    const pending = interruptible(this.range(range, signal, bypassCache, replaceQuery), signal)
    this.retention.changed()
    return pending.finally(() => {
      release()
      signal.removeEventListener('abort', release)
    })
  }

  override get cachedRangeCount(): number {
    return this.ranges.size
  }

  override get pendingRangeCount(): number {
    return this.queries.size
  }

  override retainedResults(): readonly EditorSyntaxResult[] {
    const previous = this.previousRanges
      ? Array.from(this.previousRanges.entries.values(), (cached) => cached.result)
      : []
    return Array.from(
      new Set(
        super.retainedResults().concat(
          Array.from(this.ranges.values(), (cached) => cached.result),
          previous,
        ),
      ),
    )
  }

  override dispose(): void {
    this.stoppedWarmGeneration = null
    this.lastBase = null
    this.lastPublished = null
    this.previousRanges = null
    this.incrementalSteps = []
    this.displayed.clear()
    this.contributors.clear()
    this.queryWaiters.clear()
    this.ranges.clear()
    for (const query of this.queries.values()) query.release?.cancel()
    this.queries.clear()
    super.dispose()
  }

  currentBase(): Promise<EditorRetainedSyntaxBase> {
    return this.currentReady()
  }

  currentParseId(): number | null {
    const state = this.read()
    if (state.kind !== 'ready' || !this.lastBase) return null
    return this.lastBase.snapshot === this.buffer.getTextSnapshot() ? this.lastBase.parseId : null
  }

  readBaseResult(): EditorSyntaxResult | null {
    const state = this.read()
    return state.kind === 'ready' ? state.result : null
  }

  hasDegradedOrFailedBase(): boolean {
    const state = this.read()
    return (
      state.kind === 'failed' ||
      (state.kind === 'ready' &&
        (isTerminalIncompleteSyntaxResult(state.result) || state.result.degraded !== null))
    )
  }

  clearDegradedOrPartialRanges(): void {
    for (const [key, cached] of this.ranges) {
      if (
        cached.result.projection.analysis?.kind === 'partial' ||
        cached.result.degraded !== null
      ) {
        this.ranges.delete(key)
        this.resultOrigins.delete(cached.result)
      }
    }
    for (const list of this.contributors.values()) {
      for (const contributor of list) {
        if (
          contributor.result.projection.analysis?.kind === 'partial' ||
          contributor.result.degraded !== null
        ) {
          this.resultOrigins.delete(contributor.result)
        }
      }
    }
  }

  invalidationStepsSince(
    fromParseId: number,
  ): readonly IncrementalInvalidationStep<EditorSyntaxResult>[] | null {
    if (this.lastBase === null) return null
    if (fromParseId === this.lastBase.parseId) return []
    const startIndex = this.incrementalSteps.findIndex((step) => step.fromParseId === fromParseId)
    if (startIndex === -1) return null
    const slice = this.incrementalSteps.slice(startIndex)
    let expected = fromParseId
    for (const step of slice) {
      if (step.fromParseId !== expected) return null
      expected = step.toParseId
    }
    return expected === this.lastBase.parseId ? slice : null
  }

  readRange(range?: EditorSyntaxRange): EditorAnalysisRead<EditorSyntaxResult> {
    const state = this.read()
    if (!range || state.kind !== 'ready') return state
    range = boundedRange(range, state.snapshot.length)
    const best = this.findCachedRange(range)
    if (best) return { ...state, result: best.result, range: best.range }
    if (!this.canQueryRange()) return state
    return { kind: 'pending', revision: state.revision }
  }

  async queryStructuralRange(
    range: EditorSyntaxRange,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    const point = this.buffer.getDocumentSyncPoint()
    const snapshot = this.buffer.getTextSnapshot()
    const bounded = boundedRange(range, snapshot.length)
    const read = this.structuralSession.queryStructuralRange?.bind(this.structuralSession)
    if (!read) return this.current()
    const stillCurrent = () =>
      !signal?.aborted &&
      this.buffer.getDocumentSyncPoint() === point &&
      this.buffer.getTextSnapshot() === snapshot
    return this.query(async (interest) => {
      if (!stillCurrent()) throw cancelled()
      const generation = this.generation
      const result = await withAbortSignals(signal ? [interest, signal] : [interest], (combined) =>
        read(bounded, combined),
      )
      if (!stillCurrent() || this.generation !== generation) throw cancelled()
      return result
    })
  }

  /**
   * One shared query per range: a caller asking for a range already on its way joins it. A caller
   * that passes `signal` holds the query only until the signal aborts. A query every caller has
   * left is never sent to the runtime; a running one stays joinable briefly for a caller asking
   * for the same range again, and is cancelled when that time passes or a query for another range
   * starts. That stops the runtime's work where it can stop, and keeps a superseded query from
   * being sent again once a complete analysis lands.
   */
  range(
    range: EditorSyntaxRange,
    signal?: PortableAbortSignal,
    bypassCache = false,
    replaceQuery = false,
  ): Promise<EditorSyntaxResult> {
    range = boundedRange(range, this.buffer.getTextSnapshot().length)
    if (!this.structuralSession.queryRange) return this.current()
    const skipCache = bypassCache || replaceQuery
    if (!skipCache) {
      const state = this.readRange(range)
      if (state.kind === 'ready') return Promise.resolve(state.result)
    }
    const point = this.buffer.getDocumentSyncPoint()
    const revision = point.revision
    const generation =
      this.queuedPoint === this.buffer.getDocumentSyncPoint() ? this.generation : null
    const baseKey = `${revision}:${generation ?? 'publication'}:${rangeKey(range)}`
    if (!replaceQuery) {
      const existing = [...this.queries.values()].find((query) =>
        this.compatibleQuery(query, point, range),
      )
      if (existing) {
        if (bypassCache) existing.bypassCache = true
        holdRangeQuery(existing, signal, this.releaseOrphanLater)
        this.trimOptionalRanges()
        return existing.promise
      }
    } else {
      for (const query of this.queries.values()) {
        if (this.compatibleQuery(query, point, range) && rangeQueryIsOrphaned(query)) {
          query.cancellation.abort(cancelled())
        }
      }
    }
    this.cancelOrphanedQueries()
    let queried = false
    const startEpoch = this.bypassEpoch
    const cancellation = createPortableAbortController()
    const id = this.nextQueryId++
    const key = replaceQuery ? `${baseKey}:replace:${id}` : baseKey
    const pending: PendingRangeQuery = {
      snapshot: this.buffer.getTextSnapshot(),
      point,
      range,
      cancellation,
      holders: 0,
      pinned: false,
      release: null,
      id,
      bypassCache: skipCache,
      admission: 'cache',
      work: { kind: 'queued', generation },
      promise: interruptible(
        this.query((interest) => {
          if (cancellation.signal.aborted || rangeQueryIsOrphaned(pending))
            return Promise.reject(cancelled())
          pending.work = { kind: 'running', generation: this.generation }
          if (!pending.bypassCache) {
            const current = this.readRange(range)
            if (current.kind === 'ready') return Promise.resolve(current.result)
          }
          queried = true
          return withAbortSignals(
            [interest, cancellation.signal],
            (querySignal) =>
              this.structuralSession.queryRange?.(range, querySignal) ?? this.current(),
          )
        }),
        cancellation.signal,
      ).then((result) => {
        if (
          queried &&
          syntaxResultCoversRange(result, range) &&
          this.isCurrentPendingRange(key, pending)
        ) {
          if (pending.bypassCache) this.bypassEpoch += 1
          const epoch = pending.bypassCache ? this.bypassEpoch : startEpoch
          this.resultOrigins.set(result, {
            snapshot: pending.snapshot,
            point,
            generation: this.generation,
            epoch,
          })
          if (
            pending.admission === 'cache' &&
            !isTerminalIncompleteSyntaxResult(result) &&
            epoch === this.bypassEpoch
          ) {
            this.cacheRangeResult(range, result, point)
          }
        }
        this.retention.changed()
        return result
      }),
    }
    this.queries.set(key, pending)
    holdRangeQuery(pending, signal, this.releaseOrphanLater)
    this.trimOptionalRanges()
    this.retention.changed()
    void pending.promise
      .finally(() => {
        pending.release?.cancel()
        if (this.queries.get(key) !== pending) return
        this.queries.delete(key)
        this.retention.changed()
      })
      .catch(() => undefined)
    return pending.promise
  }

  private cancelOrphanedQueries(): void {
    for (const query of this.queries.values()) {
      if (rangeQueryIsOrphaned(query)) query.cancellation.abort(cancelled())
    }
  }

  /** Cancels an orphan once its handoff time has passed, unless a caller has joined it since. */
  private readonly releaseOrphanLater = (query: PendingRangeQuery): void => {
    if (this.signal.aborted) return
    query.release?.cancel()
    query.release = this.scheduler.schedule({
      key: `${this.runtimeSessionId}:orphaned-range:${query.id}`,
      taskClass: 'background-derived',
      delayMs: ORPHANED_QUERY_HANDOFF_MS,
      run: () => {
        if (rangeQueryIsOrphaned(query)) query.cancellation.abort(cancelled())
      },
    })
  }

  private compatibleQuery(
    query: PendingRangeQuery,
    point: DocumentSyncPoint,
    range: EditorSyntaxRange,
  ): boolean {
    return (
      !query.cancellation.signal.aborted &&
      query.point === point &&
      query.snapshot === this.buffer.getTextSnapshot() &&
      rangeKey(query.range) === rangeKey(range) &&
      (query.work.generation === null || query.work.generation === this.generation)
    )
  }

  private isCurrentPendingRange(key: string, query: PendingRangeQuery): boolean {
    return (
      !this.signal.aborted &&
      this.queries.get(key) === query &&
      query.work.kind === 'running' &&
      query.work.generation === this.generation &&
      query.point === this.buffer.getDocumentSyncPoint() &&
      query.snapshot === this.buffer.getTextSnapshot()
    )
  }

  override refresh(): void {
    this.ranges.clear()
    this.previousRanges = null
    this.incrementalSteps = []
    for (const query of this.queries.values()) query.admission = 'return-only'
    super.refresh()
  }

  protected override runtimeResultChanged(): void {
    this.generation += 1
    this.ranges.clear()
    this.previousRanges = null
    this.incrementalSteps = []
    for (const query of this.queries.values()) query.admission = 'return-only'
  }

  protected override onPublished(
    read: DocumentRead,
    generation: number,
    state: EditorAnalysisRead<EditorSyntaxResult>,
  ): void {
    const previous = this.lastBase
    const previousPublished = this.lastPublished
    const samePointReplacement =
      previousPublished !== null &&
      previousPublished.point === read.revision.point &&
      previousPublished.generation !== generation
    if (state.kind === 'failed') {
      this.previousRanges = null
      this.incrementalSteps = []
      this.lastBase = null
      this.lastPublished = { point: read.revision.point, generation }
      if (samePointReplacement) {
        this.produced.fire('base-published')
      }
      return
    }
    if (state.kind !== 'ready') return
    this.lastPublished = { point: read.revision.point, generation }

    const invalidation = state.result.projection.invalidation
    const isComplete = (result: EditorSyntaxResult): boolean =>
      result.projection.analysis?.kind !== 'partial' && !isTerminalIncompleteSyntaxResult(result)
    const canChain =
      previous !== null &&
      isComplete(previous.result) &&
      isComplete(state.result) &&
      invalidation !== undefined &&
      invalidation.baseSnapshotVersion === previous.snapshotVersion &&
      invalidation.snapshotVersion === state.result.projection.snapshot.version
    const changes = canChain
      ? this.delivery.changesBetween(previous.read.revision, read.revision)
      : null

    if (canChain && changes?.edits) {
      this.incrementalSteps.push({
        fromParseId: previous.parseId,
        toParseId: generation,
        beforeSnapshot: previous.snapshot,
        afterSnapshot: state.snapshot,
        edits: changes.edits,
        invalidatedRanges: invalidation.ranges,
        baseResult: state.result,
      })
      if (this.incrementalSteps.length > StructuralEntry.MAX_INCREMENTAL_STEPS) {
        this.incrementalSteps.shift()
      }
      this.lastBase = {
        parseId: generation,
        snapshotVersion: state.result.projection.snapshot.version,
        read,
        snapshot: state.snapshot,
        result: state.result,
      }
      this.promotePreviousRanges(state.snapshot, read.revision.point, generation)
    } else {
      this.incrementalSteps = []
      this.lastBase = {
        parseId: generation,
        snapshotVersion: state.result.projection.snapshot.version,
        read,
        snapshot: state.snapshot,
        result: state.result,
      }
    }
    this.previousRanges = null
    if (samePointReplacement) this.produced.fire('base-published')
  }

  private promotePreviousRanges(
    snapshot: DocumentTextSnapshot,
    point: DocumentSyncPoint,
    generation: number,
  ): void {
    if (this.previousRanges === null) return
    const steps = this.invalidationStepsSince(this.previousRanges.parseId)
    if (steps === null) return
    for (const cached of this.previousRanges.entries.values()) {
      const promoted = projectResultThroughSteps(cached.range, cached.result, steps)
      if (!promoted) continue
      this.resultOrigins.set(promoted.result, {
        snapshot,
        point,
        generation,
        epoch: this.bypassEpoch,
      })
      this.ranges.set(rangeKey(promoted.range), {
        point,
        generation,
        range: promoted.range,
        result: promoted.result,
      })
    }
    this.trimOptionalRanges()
  }

  private cacheRangeResult(
    range: EditorSyntaxRange,
    result: EditorSyntaxResult,
    point: DocumentSyncPoint,
  ): void {
    const cacheKey = rangeKey(range)
    const previous = this.ranges.get(cacheKey)
    if (previous && previous.result !== result) {
      this.resultOrigins.delete(previous.result)
    }
    for (const list of this.contributors.values()) {
      this.discardContributorOrigins(list, cacheKey, result)
    }
    this.ranges.set(cacheKey, { point, generation: this.generation, range, result })
  }

  private discardContributorOrigins(
    contributors: readonly RetainedRangeContributor[],
    cacheKey: string,
    result: EditorSyntaxResult,
  ): void {
    for (const contributor of contributors) {
      if (contributor.result === result || rangeKey(contributor.range) !== cacheKey) continue
      this.resultOrigins.delete(contributor.result)
    }
  }

  override changed(read: DocumentRead): void {
    if (read.revision.point === this.rangePoint) return
    this.rangePoint = read.revision.point
    if (this.previousRanges === null && this.lastBase !== null && this.ranges.size > 0) {
      this.previousRanges = {
        parseId: this.lastBase.parseId,
        read: this.lastBase.read,
        snapshot: this.lastBase.snapshot,
        entries: this.ranges,
      }
    }
    this.ranges = new Map()
    super.changed(read)
  }
}

type AnalysisOwner = {
  readonly analysis: EditorDocumentAnalysis
  readonly scheduler: DelegatingDocumentWorkScheduler
  explicit: boolean
  views: number
}
const analysisOwners = new WeakMap<EditorTextBuffer, AnalysisOwner>()

export function createEditorDocumentAnalysis(options: {
  readonly buffer: EditorTextBuffer
  readonly documentId: string
  readonly workScheduler?: EditorWorkScheduler
}): EditorDocumentAnalysis {
  const existing = analysisOwners.get(options.buffer)
  if (existing) {
    existing.explicit = true
    if (options.workScheduler) existing.scheduler.addScheduler(options.workScheduler)
    return existing.analysis
  }
  const scheduler = new DelegatingDocumentWorkScheduler()
  if (options.workScheduler) scheduler.addScheduler(options.workScheduler)
  const analysis = createAnalysis(options, scheduler)
  analysisOwners.set(options.buffer, { analysis, scheduler, explicit: true, views: 0 })
  return analysis
}

export function acquireEditorDocumentAnalysis(options: {
  readonly buffer: EditorTextBuffer
  readonly documentId: string
  readonly workScheduler?: EditorWorkScheduler
}): { readonly analysis: EditorDocumentAnalysis; dispose(): void } {
  let owner = analysisOwners.get(options.buffer)
  if (!owner) {
    const scheduler = new DelegatingDocumentWorkScheduler()
    owner = { analysis: createAnalysis(options, scheduler), scheduler, explicit: false, views: 0 }
    analysisOwners.set(options.buffer, owner)
  }
  const attachedScheduler = options.workScheduler
  if (attachedScheduler) owner.scheduler.addScheduler(attachedScheduler)
  owner.views++
  const retained = owner
  let disposed = false
  return {
    analysis: retained.analysis,
    dispose() {
      if (disposed) return
      disposed = true
      retained.views--
      if (!retained.explicit && retained.views === 0) {
        retained.analysis.dispose()
      } else if (attachedScheduler) {
        retained.scheduler.removeScheduler(attachedScheduler)
      }
    },
  }
}

function createAnalysis(
  options: {
    readonly buffer: EditorTextBuffer
    readonly documentId: string
  },
  scheduler: DelegatingDocumentWorkScheduler,
): EditorDocumentAnalysis {
  const { buffer, documentId } = options
  const delivery = new DocumentDelivery(buffer, documentId)
  const retention = new RetentionChanges()
  const lifecycle = createPortableAbortController()
  const entries = new Set<ContributionEntry<unknown>>()
  let unsubscribe: (() => void) | undefined
  const releaseSubscription = () => {
    if (entries.size > 0) return
    unsubscribe?.()
    unsubscribe = undefined
  }
  const host: DocumentOperationHost = {
    buffer,
    documentId,
    delivery,
    scheduler,
    retention,
    signal: lifecycle.signal,
    subscribe() {
      unsubscribe ??= buffer.subscribe((event) =>
        retention.mutate(() => {
          const read = delivery.accept(event)
          if (!read) return
          for (const entry of entries) entry.changed(read)
        }),
      )
    },
    releaseIdleSubscription: releaseSubscription,
    adopt(entry) {
      if (lifecycle.signal.aborted) {
        entry.dispose()
        return
      }
      entries.add(entry)
      entry.signal.addEventListener(
        'abort',
        () => {
          entries.delete(entry)
          retention.changed()
          releaseSubscription()
        },
        { once: true },
      )
      entry.activate()
    },
  }
  function borrowStructural(request: EditorAnalysisStructuralRequest) {
    if (lifecycle.signal.aborted || request.signal?.aborted) return null
    const input = {
      languageId: request.languageId,
      filename: request.filename,
      includeCaptures: request.includeCaptures,
      includeHighlights: request.includeHighlights,
      syntaxMode: request.syntaxMode,
    }
    let entry = bindDocumentOperation(request.provider.operation, host, input, request)
    if (entry?.read().kind === 'failed' && entry.leaseCount === 0) {
      entry.dispose()
      entry = bindDocumentOperation(request.provider.operation, host, input, request)
    }
    return entry ? structuralLease(entry, request.signal) : null
  }
  function borrowHighlighter(request: EditorAnalysisHighlighterRequest) {
    if (lifecycle.signal.aborted || request.signal?.aborted) return null
    const input = {
      languageId: request.languageId,
      filename: request.filename,
      themeCohort: captureThemeCohort(request.themeProviders ?? [request.provider]),
    }
    let entry = bindDocumentOperation(request.provider.operation, host, input, request)
    if (entry?.read().kind === 'failed' && entry.leaseCount === 0) {
      entry.dispose()
      entry = bindDocumentOperation(request.provider.operation, host, input, request)
    }
    return entry ? highlighterLease(entry, entry.highlighterSession, request.signal) : null
  }
  const analysis: EditorDocumentAnalysis = {
    buffer,
    documentId,
    contributions: contributions(host),
    borrowStructural: (request) => retention.mutate(() => borrowStructural(request)),
    borrowHighlighter: (request) => retention.mutate(() => borrowHighlighter(request)),
    subscribeRetention: (listener) => retention.subscribe(listener),
    inspectLeases() {
      const leases = []
      for (const entry of entries) {
        if (!(entry instanceof StructuralEntry || entry instanceof HighlighterEntry)) continue
        leases.push({
          runtimeSessionId: entry.runtimeSessionId,
          leaseCount: entry.leaseCount,
          lastLeaseReleasedAt: entry.lastLeaseReleasedAt,
        })
      }
      return leases
    },
    inspectRetention() {
      const records = new Set<ArrayBufferLike>()
      const tokenStores = new Set<EditorTokenStore>()
      const retained = []
      for (const entry of entries) {
        if (entry instanceof StructuralEntry)
          retained.push(inspectEntry('structural', entry, records, tokenStores))
        if (entry instanceof HighlighterEntry)
          retained.push(inspectEntry('highlighter', entry, records, tokenStores))
      }
      return {
        entries: retained,
        syntaxRecordBackingBytes: backingBytes(records),
        tokenStoreBackingBytes: EditorTokenStore.inspectRetention(tokenStores).backingBytes,
        unmeasuredBytes: ['javascript-objects', 'provider-sessions', 'worker-heaps', 'wasm'],
      }
    },
    reclaimInactive(options) {
      return retention.mutate(() => {
        try {
          return reclaimEntries(entries, options)
        } finally {
          releaseSubscription()
        }
      })
    },
    dispose() {
      if (lifecycle.signal.aborted) return
      retention.dispose()
      lifecycle.abort()
      if (analysisOwners.get(buffer)?.analysis === analysis) analysisOwners.delete(buffer)
      const owned = Array.from(entries)
      entries.clear()
      const releaseBuffer = unsubscribe
      unsubscribe = undefined
      completeDocumentCleanup(
        [() => releaseBuffer?.()].concat(
          owned.map((entry) => () => entry.dispose()),
          [() => scheduler.dispose(), () => delivery.dispose()],
        ),
      )
    },
  }
  return analysis
}

function reclaimEntries(
  entries: Set<ContributionEntry<unknown>>,
  options: AnalysisReclamationOptions,
): AnalysisReclamation {
  const requested = options.runtimeSessionIds ? new Set(options.runtimeSessionIds) : null
  const runtimeSessionIds: string[] = []
  let cachedRangeCount = 0
  let pendingRangeCount = 0
  const cleanups: (() => void)[] = []
  for (const entry of Array.from(entries)) {
    if (entry.leaseCount > 0 || (requested && !requested.has(entry.runtimeSessionId))) continue
    runtimeSessionIds.push(entry.runtimeSessionId)
    if (entry instanceof StructuralEntry) {
      cachedRangeCount += entry.cachedRangeCount
      pendingRangeCount += entry.pendingRangeCount
    }
    entries.delete(entry)
    cleanups.push(() => entry.dispose())
  }
  completeDocumentCleanup(cleanups)
  return { reason: options.reason, runtimeSessionIds, cachedRangeCount, pendingRangeCount }
}

function contributions(host: DocumentOperationHost): EditorDocumentContributions {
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

function inspectEntry<T extends RetentionResult>(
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

function backingBytes(buffers: ReadonlySet<ArrayBufferLike>): number {
  let total = 0
  for (const buffer of buffers) total += buffer.byteLength
  return total
}

function structuralLease(
  entry: StructuralEntry,
  signal?: PortableAbortSignal,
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
  const refresh = refreshRetainedAnalysis(entry, () =>
    demand && withinFrame(demand, frame) ? entry.range(demand) : entry.current(),
  )
  let failedBaseGeneration: number | null =
    entry.read().kind === 'failed' ? entry.analysisGeneration : null
  let awaitingBase = false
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
      if (entry.analysisGeneration === generation && entry.read().kind === 'failed') {
        failedBaseGeneration = generation
      }
      return base
    } catch (error) {
      if (entry.analysisGeneration === generation) failedBaseGeneration = generation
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
    setDisplayDemand: (next) => {
      // An edit briefly makes the demand unknown; the frame shown before it still applies.
      if (next.kind === 'frame') frame = next.ranges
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
      const state = entry.readRange(demand)
      return state.kind === 'ready' ? state.result : createEmptySyntaxResult()
    },
    getTokens: () => {
      const state = entry.readRange(demand)
      return state.kind === 'ready' ? state.result.tokens : []
    },
    getSnapshotVersion: () => entry.structuralSession.getSnapshotVersion(),
    read: (range) =>
      lease.signal.aborted
        ? { kind: 'failed', revision: entry.buffer.getRevision(), error: cancelled() }
        : entry.readRange(range ?? demand),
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
const ORPHANED_QUERY_HANDOFF_MS = 150

function rangeQueryIsOrphaned(query: PendingRangeQuery): boolean {
  return query.holders === 0 && !query.pinned
}

function holdRangeQuery(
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
function rangeKey(range: EditorSyntaxRange): string {
  return `${range.startIndex}:${range.endIndex}`
}
function boundedRange(range: EditorSyntaxRange, length: number): EditorSyntaxRange {
  const startIndex = Math.max(0, Math.min(length, range.startIndex))
  return { startIndex, endIndex: Math.max(startIndex, Math.min(length, range.endIndex)) }
}

/** Whether `range` lies within a shown frame, or no frame has been shown yet. */
function withinFrame(
  range: EditorSyntaxRange,
  frame: readonly EditorSyntaxRange[] | undefined,
): boolean {
  if (!frame) return true
  return frame.some((shown) => rangeContains(shown, range))
}

function rangesIntersect(left: EditorSyntaxRange, right: EditorSyntaxRange): boolean {
  return left.startIndex < right.endIndex && left.endIndex > right.startIndex
}
function rangeContains(outer: EditorSyntaxRange, inner: EditorSyntaxRange): boolean {
  return outer.startIndex <= inner.startIndex && outer.endIndex >= inner.endIndex
}

function foldResultIntersects(result: EditorSyntaxResult, range: EditorSyntaxRange): boolean {
  return result.folds.some((fold) => rangesIntersect(range, fold))
}
