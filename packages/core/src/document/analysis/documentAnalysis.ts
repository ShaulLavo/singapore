import {
  createPortableAbortController,
  withAbortSignals,
  type PortableAbortController,
  type PortableAbortSignal,
} from '../../runtime/cancellation'
import { waitForDocumentWork as interruptible } from './documentWork'
import type { EditorTextBuffer } from '../model/documentSession'
import type { DocumentTextSnapshot } from '../model/documentTextSnapshot'
import { EditorEventSource } from '../../runtime/emitter'
import { completeDocumentCleanup } from './documentCleanup'
import { captureThemeCohort } from '../../syntax/providerTheme'
import { EditorTokenStore } from '../../syntax/tokenStore'
import {
  EditorSyntaxAnalysisKind,
  isTerminalIncompleteSyntaxResult,
  syntaxResultCoversRange,
  type EditorSyntaxRuntime,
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
  type EditorWorkScheduler,
  type EditorWorkSchedulerLike,
  type EditorWorkTaskClass,
} from '../../runtime/workScheduler'
import type { DocumentSyncPoint } from '../model/editChain'
import {
  bindDocumentOperation,
  type DocumentOperationHost,
  type ContributionEntry,
} from './contributionOperation'

import {
  AnalysisEntry,
  RetentionChanges,
  ORPHANED_QUERY_HANDOFF_MS,
  backingBytes,
  boundedRange,
  cancelled,
  contributions,
  foldResultIntersects,
  holdRangeQuery,
  inspectEntry,
  rangeContains,
  rangeKey,
  rangeQueryIsOrphaned,
  rangesIntersect,
  structuralLease,
  type AnalysisDisplayInspection,
  type AnalysisReclamation,
  type AnalysisReclamationOptions,
  type EditorAnalysisDisplayDemand,
  type EditorAnalysisHighlighterRequest,
  type EditorAnalysisRead,
  type EditorAnalysisStructuralRequest,
  type EditorDocumentAnalysis,
  type EditorRetainedSyntaxBase,
  type PendingRangeQuery,
  type ReadyRange,
  type RetainedRangeContributor,
  EditorAnalysisDisplayDemandKind,
} from './entry'
import type { HighlighterEntry } from './highlighter'
import { DelegatingDocumentWorkScheduler } from './delegatingScheduler'

export {
  AnalysisEntry,
  RetentionChanges,
  retainedSyntaxCanWarm,
  setRetainedSyntaxDisplayDemand,
  type EditorAnalysisDisplayDemand,
  type EditorAnalysisHighlighterRequest,
  type EditorAnalysisRangeInterest,
  type EditorAnalysisRead,
  type EditorAnalysisStructuralRequest,
  type EditorDocumentAnalysis,
  type EditorDocumentContributions,
  type EditorHighlighterContributionRequest,
  type EditorRetainedSyntaxBase,
  type EditorRetainedSyntaxSession,
  type EditorStructuralContributionRequest,
} from './entry'
export {
  HighlighterEntry,
  readRetainedHighlighterResult,
  type EditorRetainedHighlighterSession,
} from './highlighter'

export class StructuralEntry extends AnalysisEntry<EditorSyntaxResult> {
  readonly family = 'structural'

  borrow(signal?: PortableAbortSignal, full = false) {
    return structuralLease(this, signal, full)
  }

  private readonly produced = new EditorEventSource<'runtime' | 'base-published'>({
    action: 'document.syntax.produced',
  })
  private readonly colorListeners = new EditorEventSource<void>({
    action: 'document.syntax.theme',
  })
  readonly syntaxMode: 'full' | 'range'
  private currentColorKey: string | null
  private colorEpoch = 0
  private readonly unsubscribeTheme: (() => void) | undefined
  private fullColored: {
    readonly point: DocumentSyncPoint
    readonly snapshot: DocumentTextSnapshot
    readonly generation: number
    readonly colorKey: string | null
    readonly colorEpoch: number
    readonly result: EditorSyntaxResult
  } | null = null
  private pendingFullRecolor: {
    readonly point: DocumentSyncPoint
    readonly snapshot: DocumentTextSnapshot
    readonly generation: number
    readonly colorKey: string | null
    readonly colorEpoch: number
    readonly cancellation: PortableAbortController
    readonly promise: Promise<EditorSyntaxResult>
  } | null = null

  onDidProduceSyntax(listener: (source: 'runtime' | 'base-published') => void): () => void {
    const subscription = this.produced.subscribe(listener)
    return () => subscription.dispose()
  }

  onDidChangeTheme(listener: () => void): () => void {
    const subscription = this.colorListeners.subscribe(listener)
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
      readonly colorKey: string | null
      readonly colorEpoch: number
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
    explicitSyntaxMode?: 'full' | 'range',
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
    this.syntaxMode = explicitSyntaxMode ?? 'full'
    this.currentColorKey = structuralSession.colorKey?.() ?? null
    const unsubscribeTheme = structuralSession.onDidChangeTheme?.(() => {
      if (this.signal.aborted) return
      this.invalidateColorCaches(this.structuralSession.colorKey?.() ?? null)
    })
    this.unsubscribeTheme = typeof unsubscribeTheme === 'function' ? unsubscribeTheme : undefined
  }

  syncColorKey(): string | null {
    const nextColorKey = this.structuralSession.colorKey?.() ?? null
    if (nextColorKey !== this.currentColorKey) {
      this.invalidateColorCaches(nextColorKey)
    }
    return this.currentColorKey
  }

  private invalidateColorCaches(nextColorKey: string | null): void {
    this.colorEpoch += 1
    this.currentColorKey = nextColorKey
    this.ranges.clear()
    this.previousRanges = null
    this.incrementalSteps = []
    this.fullColored = null
    this.pendingFullRecolor?.cancellation.abort(cancelled())
    this.pendingFullRecolor = null
    for (const query of this.queries.values()) {
      if (query.colorEpoch === this.colorEpoch) continue
      query.admission = 'return-only'
      if (rangeQueryIsOrphaned(query)) query.cancellation.abort(cancelled())
    }
    if (!this.signal.aborted) this.colorListeners.fire()
    this.retention.changed()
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
      demand.kind === EditorAnalysisDisplayDemandKind.frame ||
      demand.kind === EditorAnalysisDisplayDemandKind.preparation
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
        origin.generation !== this.generation ||
        origin.colorKey !== this.currentColorKey ||
        origin.colorEpoch !== this.colorEpoch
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
        demand.kind === EditorAnalysisDisplayDemandKind.unknown ||
        demand.kind === EditorAnalysisDisplayDemandKind.unmanaged ||
        demand.snapshot !== snapshot
      ) {
        fullyPinned = true
        break
      }
      intervals.push(...demand.ranges)
      const contributors = this.contributors.get(signal)
      if (contributors) this.protectContributors(contributors, protectedSlots)
      if (!contributors || demand.kind === EditorAnalysisDisplayDemandKind.preparation)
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
        query.colorKey === this.currentColorKey &&
        query.colorEpoch === this.colorEpoch &&
        (fullyPinned || intervals.some((range) => rangesIntersect(range, query.range)))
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
    let cached =
      existing?.result === contributor.result &&
      existing.colorKey === this.currentColorKey &&
      existing.colorEpoch === this.colorEpoch
        ? existing
        : undefined
    cached ??= [...this.ranges.values()].find(
      (candidate) =>
        candidate.result === contributor.result &&
        candidate.colorKey === this.currentColorKey &&
        candidate.colorEpoch === this.colorEpoch &&
        rangeContains(candidate.range, contributor.range),
    )
    if (
      !cached &&
      !isTerminalIncompleteSyntaxResult(contributor.result) &&
      origin?.snapshot === snapshot &&
      origin.point === this.buffer.getDocumentSyncPoint() &&
      origin.generation === this.generation &&
      origin.epoch === this.bypassEpoch &&
      origin.colorKey === this.currentColorKey &&
      origin.colorEpoch === this.colorEpoch
    ) {
      if (
        existing &&
        existing.point === origin.point &&
        existing.generation === origin.generation &&
        existing.colorKey === this.currentColorKey &&
        existing.colorEpoch === this.colorEpoch
      ) {
        protectedSlots.add(existing)
        return
      }
      cached = {
        ...contributor,
        point: origin.point,
        generation: origin.generation,
        colorKey: origin.colorKey,
        colorEpoch: origin.colorEpoch,
      }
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
      exact.colorKey === this.currentColorKey &&
      exact.colorEpoch === this.colorEpoch &&
      !isTerminalIncompleteSyntaxResult(exact.result) &&
      exact.result.projection.analysis?.kind !== EditorSyntaxAnalysisKind.partial
    ) {
      return exact
    }
    let best: ReadyRange | undefined
    for (const candidate of this.ranges.values()) {
      if (
        candidate.point !== this.queuedPoint ||
        candidate.generation !== this.generation ||
        candidate.colorKey !== this.currentColorKey ||
        candidate.colorEpoch !== this.colorEpoch
      )
        continue
      if (isTerminalIncompleteSyntaxResult(candidate.result)) continue
      if (!rangeContains(candidate.range, range)) continue
      if (!best) {
        best = candidate
        continue
      }
      const bestPartial = best.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial
      const candidatePartial =
        candidate.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial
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
      if (demand.kind === EditorAnalysisDisplayDemandKind.unmanaged) {
        unmanagedLeases++
        continue
      }
      if (demand.kind === EditorAnalysisDisplayDemandKind.unknown || demand.snapshot !== snapshot) {
        unknownLeases++
        continue
      }
      if (demand.kind === EditorAnalysisDisplayDemandKind.preparation) {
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
    this.syncColorKey()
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
    const fullColored = this.fullColored ? [this.fullColored.result] : []
    return Array.from(
      new Set(
        super.retainedResults().concat(
          fullColored,
          Array.from(this.ranges.values(), (cached) => cached.result),
          previous,
        ),
      ),
    )
  }

  override dispose(): void {
    this.unsubscribeTheme?.()
    this.stoppedWarmGeneration = null
    this.lastBase = null
    this.lastPublished = null
    this.previousRanges = null
    this.incrementalSteps = []
    this.fullColored = null
    this.pendingFullRecolor?.cancellation.abort(cancelled())
    this.pendingFullRecolor = null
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
        cached.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial ||
        cached.result.degraded !== null
      ) {
        this.ranges.delete(key)
        this.resultOrigins.delete(cached.result)
      }
    }
    for (const list of this.contributors.values()) {
      for (const contributor of list) {
        if (
          contributor.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial ||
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

  readCurrentFullState(): EditorAnalysisRead<EditorSyntaxResult> {
    this.syncColorKey()
    const state = this.read()
    if (state.kind !== 'ready') return state
    if (this.syntaxMode !== 'full') return state
    if (
      this.fullColored !== null &&
      this.fullColored.point === this.queuedPoint &&
      this.fullColored.snapshot === state.snapshot &&
      this.fullColored.generation === this.generation &&
      this.fullColored.colorKey === this.currentColorKey &&
      this.fullColored.colorEpoch === this.colorEpoch
    ) {
      return { ...state, result: this.fullColored.result }
    }
    return { kind: 'pending', revision: state.revision }
  }

  readRange(range?: EditorSyntaxRange, preferFull = false): EditorAnalysisRead<EditorSyntaxResult> {
    this.syncColorKey()
    if (preferFull || !range || !this.canQueryRange()) {
      return this.readCurrentFullState()
    }
    const state = this.read()
    if (state.kind !== 'ready') return state
    range = boundedRange(range, state.snapshot.length)
    const best = this.findCachedRange(range)
    if (best) return { ...state, result: best.result, range: best.range }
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

  async recolorFull(signal?: PortableAbortSignal): Promise<EditorSyntaxResult> {
    if (this.signal.aborted || signal?.aborted) throw cancelled()
    this.syncColorKey()
    await (signal ? interruptible(this.current(), signal) : this.current())
    if (this.signal.aborted || signal?.aborted) throw cancelled()
    this.syncColorKey()

    const state = this.read()
    if (state.kind === 'failed') throw state.error
    if (state.kind !== 'ready' || !this.queuedPoint) throw cancelled()

    const point = this.queuedPoint
    const snapshot = state.snapshot
    const generation = this.generation
    const targetColorKey = this.currentColorKey
    const targetColorEpoch = this.colorEpoch
    if (
      this.fullColored !== null &&
      this.fullColored.point === point &&
      this.fullColored.snapshot === snapshot &&
      this.fullColored.generation === generation &&
      this.fullColored.colorKey === targetColorKey &&
      this.fullColored.colorEpoch === targetColorEpoch
    ) {
      return this.fullColored.result
    }

    const pending = this.joinOrStartFullRecolor(
      point,
      snapshot,
      generation,
      targetColorKey,
      targetColorEpoch,
    )
    return signal ? interruptible(pending.promise, signal) : pending.promise
  }

  private joinOrStartFullRecolor(
    point: DocumentSyncPoint,
    snapshot: DocumentTextSnapshot,
    generation: number,
    targetColorKey: string | null,
    targetColorEpoch: number,
  ) {
    const existing = this.pendingFullRecolor
    if (
      existing &&
      !existing.cancellation.signal.aborted &&
      existing.point === point &&
      existing.snapshot === snapshot &&
      existing.generation === generation &&
      existing.colorKey === targetColorKey &&
      existing.colorEpoch === targetColorEpoch
    ) {
      return existing
    }
    existing?.cancellation.abort(cancelled())
    const cancellation = createPortableAbortController()
    const promise = this.runFullRecolor(
      point,
      snapshot,
      generation,
      targetColorKey,
      targetColorEpoch,
      cancellation,
    )
    const pending = {
      point,
      snapshot,
      generation,
      colorKey: targetColorKey,
      colorEpoch: targetColorEpoch,
      cancellation,
      promise,
    }
    this.pendingFullRecolor = pending
    void promise
      .finally(() => {
        if (this.pendingFullRecolor === pending) this.pendingFullRecolor = null
      })
      .catch(() => undefined)
    return pending
  }

  private async runFullRecolor(
    point: DocumentSyncPoint,
    snapshot: DocumentTextSnapshot,
    generation: number,
    targetColorKey: string | null,
    targetColorEpoch: number,
    cancellation: PortableAbortController,
  ): Promise<EditorSyntaxResult> {
    const result = await interruptible(
      this.query((interest) =>
        withAbortSignals([interest, cancellation.signal], (querySignal) =>
          this.dispatchFullRecolor(point, snapshot, querySignal),
        ),
      ),
      cancellation.signal,
    )
    this.syncColorKey()
    const currentState = this.read()
    const normalizedColorKey = result.colorKey ?? null
    if (
      this.signal.aborted ||
      cancellation.signal.aborted ||
      currentState.kind !== 'ready' ||
      this.queuedPoint !== point ||
      currentState.snapshot !== snapshot ||
      this.generation !== generation ||
      this.currentColorKey !== targetColorKey ||
      this.colorEpoch !== targetColorEpoch
    ) {
      throw cancelled()
    }
    if (normalizedColorKey !== targetColorKey) {
      throw new Error('Syntax recolor colorKey mismatch')
    }
    if (
      result.projection.analysis?.kind !== EditorSyntaxAnalysisKind.cancelled &&
      result.degraded?.kind !== 'range-unavailable'
    ) {
      this.fullColored = {
        point,
        snapshot,
        generation,
        colorKey: targetColorKey,
        colorEpoch: targetColorEpoch,
        result,
      }
      this.retention.changed()
    }
    return result
  }

  private dispatchFullRecolor(
    point: DocumentSyncPoint,
    snapshot: DocumentTextSnapshot,
    querySignal: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    if (this.structuralSession.recolorFull) {
      return this.structuralSession.recolorFull(querySignal)
    }
    if (this.structuralSession.queryRange && this.canQueryRange()) {
      return this.structuralSession.queryRange(
        { startIndex: 0, endIndex: snapshot.length },
        querySignal,
      )
    }
    const read =
      this.queuedRead?.revision.point === point ? this.queuedRead : this.delivery.current()
    if (!read || read.revision.point !== point) return Promise.reject(cancelled())
    return this.structuralSession.analyze(read, querySignal)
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
    const colorKey = this.syncColorKey()
    const colorEpoch = this.colorEpoch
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
    const baseKey = `${revision}:${generation ?? 'publication'}:${colorEpoch}:${colorKey ?? ''}:${rangeKey(range)}`
    if (!replaceQuery) {
      const existing = [...this.queries.values()].find((query) =>
        this.compatibleQuery(query, point, range, colorKey, colorEpoch),
      )
      if (existing) {
        if (bypassCache) existing.bypassCache = true
        holdRangeQuery(existing, signal, this.releaseOrphanLater)
        this.trimOptionalRanges()
        return existing.promise
      }
    } else {
      this.abortCompatibleOrphanedQueries(point, range, colorKey, colorEpoch)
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
      colorKey,
      colorEpoch,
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
          this.syncColorKey()
          if (
            cancellation.signal.aborted ||
            rangeQueryIsOrphaned(pending) ||
            pending.colorKey !== this.currentColorKey ||
            pending.colorEpoch !== this.colorEpoch
          )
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
        this.admitPendingRangeResult(key, pending, range, point, result, queried, startEpoch)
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

  private admitPendingRangeResult(
    key: string,
    pending: PendingRangeQuery,
    range: EditorSyntaxRange,
    point: DocumentSyncPoint,
    result: EditorSyntaxResult,
    queried: boolean,
    startEpoch: number,
  ): void {
    this.syncColorKey()
    if (!queried || !syntaxResultCoversRange(result, range)) return
    if (!this.isCurrentPendingRange(key, pending)) return
    if ((result.colorKey ?? null) !== pending.colorKey) return
    if (pending.admission !== 'cache' || isTerminalIncompleteSyntaxResult(result)) return
    if (pending.bypassCache) this.bypassEpoch += 1
    const epoch = pending.bypassCache ? this.bypassEpoch : startEpoch
    if (epoch !== this.bypassEpoch) return
    this.resultOrigins.set(result, {
      snapshot: pending.snapshot,
      point,
      generation: this.generation,
      epoch,
      colorKey: pending.colorKey,
      colorEpoch: pending.colorEpoch,
    })
    this.cacheRangeResult(range, result, point, pending.colorKey, pending.colorEpoch)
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
    colorKey: string | null,
    colorEpoch: number,
  ): boolean {
    return (
      !query.cancellation.signal.aborted &&
      query.point === point &&
      query.snapshot === this.buffer.getTextSnapshot() &&
      query.colorKey === colorKey &&
      query.colorEpoch === colorEpoch &&
      rangeKey(query.range) === rangeKey(range) &&
      (query.work.generation === null || query.work.generation === this.generation)
    )
  }

  private abortCompatibleOrphanedQueries(
    point: DocumentSyncPoint,
    range: EditorSyntaxRange,
    colorKey: string | null,
    colorEpoch: number,
  ): void {
    for (const query of this.queries.values()) {
      if (!this.compatibleQuery(query, point, range, colorKey, colorEpoch)) continue
      if (rangeQueryIsOrphaned(query)) query.cancellation.abort(cancelled())
    }
  }

  private isCurrentPendingRange(key: string, query: PendingRangeQuery): boolean {
    return (
      !this.signal.aborted &&
      this.queries.get(key) === query &&
      query.work.kind === 'running' &&
      query.work.generation === this.generation &&
      query.colorKey === this.currentColorKey &&
      query.colorEpoch === this.colorEpoch &&
      query.point === this.buffer.getDocumentSyncPoint() &&
      query.snapshot === this.buffer.getTextSnapshot()
    )
  }

  override refresh(): void {
    this.ranges.clear()
    this.previousRanges = null
    this.incrementalSteps = []
    this.fullColored = null
    this.pendingFullRecolor?.cancellation.abort(cancelled())
    this.pendingFullRecolor = null
    for (const query of this.queries.values()) query.admission = 'return-only'
    super.refresh()
  }

  protected override runtimeResultChanged(): void {
    this.generation += 1
    this.ranges.clear()
    this.previousRanges = null
    this.incrementalSteps = []
    this.fullColored = null
    this.pendingFullRecolor?.cancellation.abort(cancelled())
    this.pendingFullRecolor = null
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
      this.fullColored = null
      this.pendingFullRecolor?.cancellation.abort(cancelled())
      this.pendingFullRecolor = null
      this.lastPublished = { point: read.revision.point, generation }
      if (samePointReplacement) {
        this.produced.fire('base-published')
      }
      return
    }
    if (state.kind !== 'ready') return
    this.lastPublished = { point: read.revision.point, generation }
    if (
      this.pendingFullRecolor &&
      (this.pendingFullRecolor.point !== read.revision.point ||
        this.pendingFullRecolor.generation !== generation)
    ) {
      this.pendingFullRecolor.cancellation.abort(cancelled())
      this.pendingFullRecolor = null
    }
    if (this.syntaxMode === 'full') {
      this.fullColored = {
        point: read.revision.point,
        snapshot: state.snapshot,
        generation,
        colorKey: state.result.colorKey ?? null,
        colorEpoch: this.colorEpoch,
        result: state.result,
      }
    }

    const invalidation = state.result.projection.invalidation
    const isComplete = (result: EditorSyntaxResult): boolean =>
      result.projection.analysis?.kind !== EditorSyntaxAnalysisKind.partial &&
      !isTerminalIncompleteSyntaxResult(result)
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
      if (cached.colorKey !== this.currentColorKey || cached.colorEpoch !== this.colorEpoch)
        continue
      const promoted = projectResultThroughSteps(cached.range, cached.result, steps)
      if (!promoted) continue
      this.resultOrigins.set(promoted.result, {
        snapshot,
        point,
        generation,
        epoch: this.bypassEpoch,
        colorKey: cached.colorKey,
        colorEpoch: cached.colorEpoch,
      })
      this.ranges.set(rangeKey(promoted.range), {
        point,
        generation,
        colorKey: cached.colorKey,
        colorEpoch: cached.colorEpoch,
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
    colorKey: string | null,
    colorEpoch: number,
  ): void {
    const cacheKey = rangeKey(range)
    const previous = this.ranges.get(cacheKey)
    if (previous && previous.result !== result) {
      this.resultOrigins.delete(previous.result)
    }
    for (const list of this.contributors.values()) {
      this.discardContributorOrigins(list, cacheKey, result)
    }
    this.ranges.set(cacheKey, {
      point,
      generation: this.generation,
      colorKey,
      colorEpoch,
      range,
      result,
    })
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
    this.fullColored = null
    this.pendingFullRecolor?.cancellation.abort(cancelled())
    this.pendingFullRecolor = null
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

// The operation constructs the entry. A constructor check here would pull both
// syntax implementations into every plain text editor that owns a buffer.
function retainsSyntax(
  entry: ContributionEntry<unknown>,
): entry is StructuralEntry | HighlighterEntry {
  return 'family' in entry && (entry.family === 'structural' || entry.family === 'highlighter')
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
    return entry?.borrow(request.signal, request.syntaxMode === 'full') ?? null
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
    return entry?.borrow(request.signal) ?? null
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
        if (!retainsSyntax(entry)) continue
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
        if (!retainsSyntax(entry)) continue
        retained.push(inspectEntry(entry, records, tokenStores))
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
    if (retainsSyntax(entry) && entry.family === 'structural') {
      cachedRangeCount += entry.cachedRangeCount
      pendingRangeCount += entry.pendingRangeCount
    }
    entries.delete(entry)
    cleanups.push(() => entry.dispose())
  }
  completeDocumentCleanup(cleanups)
  return { reason: options.reason, runtimeSessionIds, cachedRangeCount, pendingRangeCount }
}
