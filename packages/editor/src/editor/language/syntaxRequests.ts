import { SyntaxRangeCoverage, EditorSyntaxLoadSource } from './syntaxRangeKinds'
import type { SyntaxViewport } from './syntaxViewport'
import {
  type PortableAbortSignal,
  type DocumentSessionChange,
  type DocumentTextSnapshot,
  createEmptySyntaxResult,
  isTerminalIncompleteSyntaxResult,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorWorkScheduler,
  traceEditorPerformanceTask,
  EditorSyntaxAnalysisKind,
} from '@singapore-editor/core'
import {
  appendCachedSyntaxRange,
  retainedSyntaxCanWarm,
  syntaxResultCoversRange,
  firstUncoveredSyntaxRange,
  sameSyntaxRange,
  syntaxRangeCoverage,
  syntaxRangesIntersect,
  nowMs,
} from '@singapore-editor/core/internals'
import { scheduleFrame, type ScheduledFrame } from '../../runtime/scheduleFrame'
import type { SyntaxPublication } from './syntaxPublication'
import { LatestAsyncRequest, SingleFlightAsyncRequest } from '../latestAsyncRequest'
import { nextUncachedSyntaxWarmRange, type CachedSyntaxRangeEntry } from './syntaxRangeCache'
import type { SyntaxRevision } from './syntaxRevision'
import type {
  SyntaxHostOptions,
  EditorSyntaxRefreshOptions,
  RequestGuard,
  EditorSyntaxLoadResult,
} from './syntaxControllerTypes'
import { type EditorSyntaxDebugPayload, syntaxLogError } from './syntaxDiagnostics'
import { EditorSyntaxMode } from './syntaxControllerTypes'
import { DocumentParseStateKind } from './syntaxRevision'
import { DocumentVisibility } from '../../runtime/documentStates'

/**
 * A document with no colors yet is asked for the rows on screen before the full visible range,
 * when that leaves at least this much text for the second request. A smaller difference is not
 * worth a second answer.
 */
const FIRST_ROWS_MIN_SAVED_CHARS = 4_096

const DEFAULT_RANGE_DELAY_MS = 50

type PendingSyntaxPrefetch = {
  readonly contentVersion: number
  readonly documentVersion: number
  readonly parseGeneration: number
  readonly replacementEpoch: number
  readonly options: EditorSyntaxRefreshOptions
  readonly range: EditorSyntaxRange
}

type PendingSyntaxWarm = {
  readonly configurationGeneration: number
  readonly contentVersion: number
  readonly parseGeneration: number
  readonly replacementEpoch: number
  readonly delayMs: number
  readonly documentVersion: number
  readonly generation: number
  readonly seedRange: EditorSyntaxRange
}

// Cap consecutive recoveries from external retained-layer AbortErrors (e.g. logical-only
// synchronize) per (contentVersion, parseGeneration) so a permanently aborting runtime cannot spin.
const MAX_EXTERNAL_ABORT_RECOVERIES = 4

const syntaxWorkTags = (
  documentVersion: number,
  contentVersion: number,
  source: EditorSyntaxLoadSource,
  range?: EditorSyntaxRange,
) => ({
  version: documentVersion,
  snapshotVersion: contentVersion,
  configuration: source,
  viewport: range ? `${range.startIndex}:${range.endIndex}` : null,
})

type SyntaxRequestHost = Pick<
  SyntaxHostOptions,
  | 'getDocumentVersion'
  | 'getSession'
  | 'getLanguageId'
  | 'getVisibleSyntaxRange'
  | 'getMountedSyntaxRange'
  | 'needsSyntaxCaptures'
  | 'notifyChange'
  | 'log'
>

type SyntaxRequestOutcomes = {
  applySyntaxResult(result: EditorSyntaxLoadResult, guard: RequestGuard, startedAt: number): boolean
  recoverSyntaxError(
    change: DocumentSessionChange | null,
    error: unknown,
    startedAt: number,
    guard: RequestGuard,
  ): void
  handleVisibleRangeRejection(
    range: EditorSyntaxRange,
    error: unknown,
    startedAt: number,
    guard: RequestGuard,
  ): void
  handleRequiredRangeFailure(
    range: EditorSyntaxRange,
    guard: RequestGuard,
    options: { readonly preserveProvisionalPaint: boolean },
  ): void
  settleCancelledOrTerminalPartialBase(guard: RequestGuard, parseId: number | null): void
  resetForProducedStructuralSyntax(version: number): void
  isFirstRowsEligible(): boolean
  isThemedStructuralProvider(): boolean
  needsFullViewportColorReplacement(): boolean
  debugContext(documentVersion: number): EditorSyntaxDebugPayload
}

export class SyntaxRequests {
  #externalAbortRecoveryCount = 0

  #externalAbortRecoveryStateKey: string | null = null

  #structuralPublishToken = 0

  #pendingEditApplies: Array<{
    readonly token: number
    readonly guard: RequestGuard
    readonly parseId: number | null
    readonly run: () => void
  }> = []

  #pendingKeystrokeFrame: { cancel(): void } | null = null

  readonly #syntaxRequests: SingleFlightAsyncRequest<EditorSyntaxLoadResult>

  private readonly rangeRequests: LatestAsyncRequest<EditorSyntaxLoadResult>

  readonly #prefetchRangeRequests: LatestAsyncRequest<EditorSyntaxLoadResult>

  readonly #warmRangeRequests: LatestAsyncRequest<EditorSyntaxLoadResult>

  readonly #structuralRecordsRequests: LatestAsyncRequest<EditorSyntaxResult>

  #pendingStructuralRecords: {
    readonly retained: SyntaxRevision['retained']
    readonly contentVersion: number
    readonly parseGeneration: number
    readonly range: EditorSyntaxRange
  } | null = null

  private stoppedWarm: {
    readonly snapshot: DocumentTextSnapshot
    readonly configurationGeneration: number
  } | null = null

  #visibleRangeSequence = 0

  #pendingVisibleRange: {
    readonly documentVersion: number
    readonly contentVersion: number
    readonly parseGeneration: number
    readonly range: EditorSyntaxRange
    readonly bypassCache: boolean
  } | null = null

  #pendingPrefetch: PendingSyntaxPrefetch | null = null

  #scheduledPrefetchRange: EditorSyntaxRange | null = null

  private pendingWarm: PendingSyntaxWarm | null = null

  #warmGeneration = 0

  constructor(
    private readonly options: SyntaxRequestHost,
    private readonly outcomes: SyntaxRequestOutcomes,
    private readonly publication: SyntaxPublication,
    private readonly revision: SyntaxRevision,
    private readonly viewport: Pick<
      SyntaxViewport,
      | 'hasRevealColors'
      | 'prepareReveal'
      | 'stillRequiredGaps'
      | 'repaintCachedVisibleSyntaxRange'
      | 'computePromotedEntries'
      | 'publishedScopeCoversViewport'
      | 'reconcileViewportScope'
      | 'needsAuthoritativeRecordsQuery'
      | 'rangeCoveredBySettled'
      | 'nextRequiredVisibleRange'
      | 'rangeCoveredByTokens'
      | 'tokenCoverage'
      | 'unavailable'
      | 'completeScopeCoverage'
      | 'entriesNeedAuthoritativeRecordsQuery'
      | 'hasAuthoritativeRecordsFor'
      | 'publishStructuralRecords'
    >,
    private readonly hasHighlighter: () => boolean,
    scheduler: EditorWorkScheduler,
    keyPrefix: string,
  ) {
    this.#syntaxRequests = new SingleFlightAsyncRequest<EditorSyntaxLoadResult>({
      key: `${keyPrefix}editor.syntax.document`,
      taskClass: 'viewport-derived',
      scheduler,
    })
    this.rangeRequests = new LatestAsyncRequest<EditorSyntaxLoadResult>({
      key: `${keyPrefix}editor.syntax.visibleRange`,
      taskClass: 'viewport-derived',
      scheduler,
    })
    this.#prefetchRangeRequests = new LatestAsyncRequest<EditorSyntaxLoadResult>({
      key: `${keyPrefix}editor.syntax.prefetchRange`,
      taskClass: 'idle-cache',
      scheduler,
    })
    this.#warmRangeRequests = new LatestAsyncRequest<EditorSyntaxLoadResult>({
      key: `${keyPrefix}editor.syntax.warmRange`,
      taskClass: 'idle-cache',
      scheduler,
    })
    this.#structuralRecordsRequests = new LatestAsyncRequest<EditorSyntaxResult>({
      key: `${keyPrefix}editor.syntax.structuralRecords`,
      taskClass: 'viewport-derived',
      scheduler,
    })
  }

  get visibleSequence(): number {
    return this.#visibleRangeSequence
  }

  get hasPendingWarm(): boolean {
    return this.pendingWarm !== null
  }

  clearWarmStop(): void {
    this.stoppedWarm = null
  }

  clearObsoleteWarmStop(): void {
    if (this.stoppedWarm?.configurationGeneration !== this.publication.configurationGeneration) {
      this.stoppedWarm = null
    }
  }

  resetAbortRecovery(): void {
    this.#externalAbortRecoveryCount = 0
    this.#externalAbortRecoveryStateKey = null
  }

  cancelRanges(): void {
    this.rangeRequests.cancel()
    this.#prefetchRangeRequests.cancel()
    this.#warmRangeRequests.cancel()
    this.#pendingVisibleRange = null
    this.#pendingPrefetch = null
    this.pendingWarm = null
  }

  cancelVisibleRange(): void {
    this.rangeRequests.cancel()
  }

  cancelDocument(): void {
    this.#syntaxRequests.cancel()
    this.cancelStructuralRecords()
  }

  cancelStructuralRecords(): void {
    this.#pendingStructuralRecords = null
    this.#structuralRecordsRequests.cancel()
  }

  dispose(): void {
    this.#pendingStructuralRecords = null
    this.#syntaxRequests.dispose()
    this.rangeRequests.dispose()
    this.#prefetchRangeRequests.dispose()
    this.#warmRangeRequests.dispose()
    this.#structuralRecordsRequests.dispose()
  }

  stopOptionalWarm(snapshot: DocumentTextSnapshot): void {
    this.stoppedWarm = {
      snapshot,
      configurationGeneration: this.publication.configurationGeneration,
    }
    this.cancelOptionalWarm()
  }

  cancelOptionalWarm(): void {
    this.#nextWarmGeneration()
    this.pendingWarm = null
    this.#warmRangeRequests.cancel()
  }

  refreshStructuralRecords(
    documentVersion: number,
    range?: EditorSyntaxRange,
    options: EditorSyntaxRefreshOptions = {},
  ): boolean {
    const retained = this.revision.retained
    if (!retained?.queryStructuralRange) return false
    if (!this.options.getSession()) return false
    const targetRange = range ?? this.options.getVisibleSyntaxRange()
    if (!targetRange) return false

    const guard = this.revision.captureRequestGuard(documentVersion)
    const pending = this.#pendingStructuralRecords
    if (
      this.#structuralRecordsRequests.isActiveBy(options.delayMs ?? 0) &&
      pending?.retained === retained &&
      pending.contentVersion === guard.contentVersion &&
      pending.parseGeneration === guard.parseGeneration &&
      sameSyntaxRange(pending.range, targetRange)
    ) {
      return true
    }
    this.#pendingStructuralRecords = {
      retained,
      contentVersion: guard.contentVersion,
      parseGeneration: guard.parseGeneration,
      range: targetRange,
    }
    this.#structuralRecordsRequests.schedule({
      delayMs: options.delayMs ?? 0,
      tags: syntaxWorkTags(documentVersion, guard.contentVersion, 'visible', targetRange),
      run: (signal) => retained.queryStructuralRange!(targetRange, signal),
      apply: (result) => {
        this.#pendingStructuralRecords = null
        if (this.revision.retained !== retained) return
        if (!this.revision.isRequestCurrent(guard)) return
        const currentVisible = this.options.getVisibleSyntaxRange()
        if (!currentVisible || !sameSyntaxRange(currentVisible, targetRange)) return
        if (
          result.degraded?.kind === 'range-unavailable' ||
          result.projection.analysis?.kind === EditorSyntaxAnalysisKind.cancelled ||
          result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial ||
          !syntaxResultCoversRange(result, targetRange)
        ) {
          return
        }
        this.viewport.publishStructuralRecords(targetRange, result)
        if (this.viewport.rangeCoveredByTokens(targetRange)) {
          this.viewport.reconcileViewportScope(targetRange, {
            configurationGeneration: guard.configurationGeneration,
          })
        }
        this.options.notifyChange(null)
      },
      fail: (error) => {
        this.#pendingStructuralRecords = null
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (this.revision.retained !== retained) return
        if (!this.revision.isRequestCurrent(guard)) return
        this.#logOptionalSyntaxFailure(documentVersion, error, nowMs())
      },
    })
    return true
  }

  prepareReveal(
    range: EditorSyntaxRange,
    signal: PortableAbortSignal,
  ): Promise<boolean> | undefined {
    const retained = this.revision.retained
    const snapshot = this.options.getSession()?.getTextSnapshot()
    if (!retained || !snapshot || signal.aborted || !this.revision.canQueryCurrentSyntaxRange())
      return
    if (!this.outcomes.isFirstRowsEligible()) return
    if (this.viewport.hasRevealColors(snapshot, range)) return Promise.resolve(true)
    const guard = this.revision.captureRequestGuard()
    return retained.queryRange(range, { signal }).then((result) => {
      if (
        signal.aborted ||
        !this.revision.isRequestCurrent(guard) ||
        !this.revision.isParseIdCurrent()
      )
        return false
      if (
        guard.replacementEpoch !== this.publication.colorReplacementEpoch ||
        (result.colorKey ?? null) !== retained.colorKey()
      )
        return false
      if (!syntaxResultCoversRange(result, range)) return false
      return this.viewport.prepareReveal(snapshot, range, result)
    })
  }

  refreshVisibleRange(documentVersion: number, options: EditorSyntaxRefreshOptions = {}): void {
    if (!this.revision.session?.queryRange) return
    if (!this.options.getSession()) return
    const range = options.range ?? this.options.getVisibleSyntaxRange()
    if (!range) return

    const hasStructuralHook = this.revision.retained?.queryStructuralRange !== undefined
    const wantsStructuralRecords =
      hasStructuralHook &&
      (this.viewport.needsAuthoritativeRecordsQuery(range) ||
        ((this.options.needsSyntaxCaptures?.() ?? false) &&
          this.outcomes.isThemedStructuralProvider() &&
          !this.viewport.hasAuthoritativeRecordsFor(range)))
    if (wantsStructuralRecords && this.revision.retained?.canQueryRange?.()) {
      this.refreshStructuralRecords(documentVersion, range, { delayMs: options.delayMs ?? 0 })
    }

    if (!this.#ensureRangeMode(documentVersion, options.delayMs ?? 0)) return
    const configurationGeneration = this.publication.configurationGeneration
    const needsFullReplacement = this.outcomes.needsFullViewportColorReplacement()

    // Cache hit check (promotes copy eligibility for warmed/prefetched ranges when scrolled onto,
    // and honors terminal authoritative records failure when multi-strip coverage is unavailable).
    if (
      !needsFullReplacement &&
      this.viewport.repaintCachedVisibleSyntaxRange(range, configurationGeneration, () =>
        this.cancelVisibleRange(),
      )
    ) {
      this.#visibleRangeSequence += 1
      return
    }

    // When tokens are already completely covered and records are handled via queryStructuralRange,
    // avoid issuing a redundant color-bearing range query.
    if (
      !needsFullReplacement &&
      hasStructuralHook &&
      this.viewport.rangeCoveredByTokens(range) &&
      wantsStructuralRecords
    ) {
      return
    }

    // If all missing parts of `range` are already terminally unavailable, reconcile & settle.
    if (
      !needsFullReplacement &&
      !this.viewport.needsAuthoritativeRecordsQuery(range) &&
      this.viewport.rangeCoveredBySettled(range)
    ) {
      this.viewport.reconcileViewportScope(range, { configurationGeneration })
      return
    }

    const bypassCache = !hasStructuralHook && this.viewport.needsAuthoritativeRecordsQuery(range)
    const queryRange = needsFullReplacement ? range : this.viewport.nextRequiredVisibleRange(range)
    if (!queryRange) return

    if (
      !options.replacePending &&
      this.rangeRequests.isActiveBy(options.delayMs ?? DEFAULT_RANGE_DELAY_MS) &&
      this.#pendingVisibleCovers(documentVersion, queryRange, bypassCache, needsFullReplacement)
    )
      return

    // A nearby look-ahead can still paint first. Release a distant one before
    // document analysis checks for orphaned work at visible query dispatch.
    if (
      this.#prefetchRangeRequests.isActive() &&
      this.#scheduledPrefetchRange &&
      !syntaxRangesIntersect(queryRange, this.#scheduledPrefetchRange)
    ) {
      this.#prefetchRangeRequests.cancel()
    }
    this.#visibleRangeSequence += 1
    this.#pendingVisibleRange = {
      documentVersion,
      contentVersion: this.publication.contentVersion,
      parseGeneration: this.revision.generation,
      range: queryRange,
      bypassCache,
    }

    this.#scheduleSyntaxRangeRequest(
      this.rangeRequests,
      documentVersion,
      queryRange,
      options,
      'visible',
      bypassCache,
    )
  }

  #pendingVisibleCovers(
    documentVersion: number,
    range: EditorSyntaxRange,
    bypassCache: boolean,
    needsFullReplacement: boolean,
  ): boolean {
    const pending = this.#pendingVisibleRange
    if (
      pending?.documentVersion !== documentVersion ||
      pending.contentVersion !== this.publication.contentVersion ||
      pending.parseGeneration !== this.revision.generation
    )
      return false

    if (bypassCache) return pending.bypassCache && sameSyntaxRange(range, pending.range)
    if (range.endIndex <= range.startIndex) return sameSyntaxRange(range, pending.range)
    if (syntaxRangeCoverage(range, [pending.range]) === SyntaxRangeCoverage.full) return true
    if (needsFullReplacement || pending.bypassCache || !syntaxRangesIntersect(range, pending.range))
      return false

    // A moving overscan edge can otherwise cancel every answer before it paints.
    // After this reply the normal refresh asks for just the remaining gaps.
    const mounted = this.options.getMountedSyntaxRange?.()
    if (!mounted || mounted.endIndex <= mounted.startIndex) return false
    const coverage = appendCachedSyntaxRange(this.viewport.completeScopeCoverage(), pending.range)
    return syntaxRangeCoverage(mounted, coverage) === SyntaxRangeCoverage.full
  }

  #ensureRangeMode(documentVersion: number, delayMs: number): boolean {
    if (this.revision.canQueryCurrentSyntaxRange()) return true
    if (!this.revision.isParseIdCurrent()) {
      this.outcomes.resetForProducedStructuralSyntax(documentVersion)
      return false
    }
    if (this.revision.restoreRangeMode()) return true
    // A disabled range capability can leave the old viewport painted until demand changes.
    if (!this.viewport.publishedScopeCoversViewport() || this.viewport.unavailable) {
      this.#transitionRangeToFullOnCapabilityLoss(documentVersion, delayMs)
    }
    return false
  }

  prefetchVisibleRange(
    documentVersion: number,
    range: EditorSyntaxRange | null,
    options: EditorSyntaxRefreshOptions = {},
  ): boolean {
    if (!this.revision.session?.queryRange) return false
    if (!this.options.getSession()) return false
    if (!this.revision.canQueryCurrentSyntaxRange()) return false
    this.#pendingPrefetch = null
    if (!range) return false
    if (this.viewport.rangeCoveredByTokens(range)) return false
    if (this.rangeRequests.isActive()) {
      this.#pendingPrefetch = {
        contentVersion: this.publication.contentVersion,
        documentVersion,
        parseGeneration: this.revision.generation,
        replacementEpoch: this.publication.colorReplacementEpoch,
        options,
        range,
      }
      return true
    }

    this.#scheduledPrefetchRange = range
    this.#scheduleSyntaxRangeRequest(
      this.#prefetchRangeRequests,
      documentVersion,
      range,
      options,
      'prefetch',
    )
    return true
  }

  warmSyntaxAroundRange(
    documentVersion: number,
    seedRange: EditorSyntaxRange | null,
    options: EditorSyntaxRefreshOptions = {},
  ): void {
    if (!this.revision.session?.queryRange) return
    if (!this.options.getSession()) return
    if (!this.revision.canQueryCurrentSyntaxRange()) return
    if (!seedRange) return
    if (!this.canWarmSyntax()) return
    const snapshot = this.options.getSession()?.getTextSnapshot()
    if (
      this.stoppedWarm &&
      this.stoppedWarm.snapshot === snapshot &&
      this.stoppedWarm.configurationGeneration === this.publication.configurationGeneration
    )
      return

    const pendingWarm: PendingSyntaxWarm = {
      configurationGeneration: this.publication.configurationGeneration,
      contentVersion: this.publication.contentVersion,
      parseGeneration: this.revision.generation,
      replacementEpoch: this.publication.colorReplacementEpoch,
      delayMs: options.delayMs ?? 120,
      documentVersion,
      generation: this.#nextWarmGeneration(),
      seedRange,
    }
    this.pendingWarm = pendingWarm
    this.#warmRangeRequests.cancel()
    this.#scheduleNextWarmRange(pendingWarm)
  }

  #scheduleSyntaxRangeRequest(
    request: LatestAsyncRequest<EditorSyntaxLoadResult>,
    documentVersion: number,
    range: EditorSyntaxRange,
    options: EditorSyntaxRefreshOptions,
    kind: 'visible' | 'prefetch',
    bypassCache = false,
  ): void {
    const guard = this.revision.captureRequestGuard(documentVersion)
    let requestSignal: PortableAbortSignal | null = null
    request.schedule({
      delayMs: options.delayMs ?? DEFAULT_RANGE_DELAY_MS,
      tags: syntaxWorkTags(documentVersion, guard.contentVersion, kind, range),
      run: traceEditorPerformanceTask(
        'editor.syntax.range.request',
        (signal: PortableAbortSignal) => {
          requestSignal = signal
          return this.loadSyntaxRangeResult(range, kind, {
            contentVersion: guard.contentVersion,
            parseGeneration: guard.parseGeneration,
            signal,
            bypassCache,
          })
        },
      ),
      apply: traceEditorPerformanceTask('editor.syntax.range.apply', (result, startedAt) => {
        if (!this.revision.isRequestCurrent(guard)) return
        if (
          kind === EditorSyntaxLoadSource.visible &&
          !this.revision.canProviderQuerySyntaxRange() &&
          (result.skipApply ||
            result.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial ||
            result.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.cancelled ||
            result.result.degraded?.kind === 'range-unavailable' ||
            !syntaxResultCoversRange(result.result, result.range)) &&
          this.#transitionRangeToFullOnCapabilityLoss(documentVersion, 0)
        ) {
          return
        }
        const applied = this.outcomes.applySyntaxResult(result, guard, startedAt)
        if (!applied) return
        if (
          kind === EditorSyntaxLoadSource.prefetch ||
          (this.viewport.publishedScopeCoversViewport() && !this.#flushPendingPrefetch())
        ) {
          this.#flushPendingWarm()
        }
      }),
      fail: traceEditorPerformanceTask('editor.syntax.range.fail', (error, startedAt) => {
        if (!this.revision.isRequestCurrent(guard)) return
        if (kind === EditorSyntaxLoadSource.prefetch) {
          this.#logOptionalSyntaxFailure(documentVersion, error, startedAt)
          return
        }
        if (
          error instanceof DOMException &&
          error.name === 'AbortError' &&
          !requestSignal?.aborted
        ) {
          this.#recoverVisibleRangeAbort(range, guard)
          return
        }
        if (
          !(error instanceof DOMException && error.name === 'AbortError') &&
          !this.revision.canProviderQuerySyntaxRange() &&
          this.#transitionRangeToFullOnCapabilityLoss(documentVersion, 0)
        ) {
          return
        }
        this.outcomes.handleVisibleRangeRejection(range, error, startedAt, guard)
      }),
    })
  }

  #recoverVisibleRangeAbort(range: EditorSyntaxRange, guard: RequestGuard): void {
    if (this.viewport.publishedScopeCoversViewport()) return
    if (!this.#canRecoverExternalAbort(guard)) {
      this.outcomes.handleRequiredRangeFailure(range, guard, { preserveProvisionalPaint: true })
      return
    }
    if (!this.revision.isParseIdCurrent()) {
      this.outcomes.resetForProducedStructuralSyntax(guard.documentVersion)
      return
    }
    this.refreshVisibleRange(guard.documentVersion, { delayMs: 0 })
  }

  #transitionRangeToFullOnCapabilityLoss(documentVersion: number, delayMs: number): boolean {
    if (
      this.revision.canProviderQuerySyntaxRange() ||
      this.revision.state.kind !== DocumentParseStateKind.parsed ||
      this.revision.state.mode !== EditorSyntaxMode.range ||
      this.revision.state.contentVersion !== this.publication.contentVersion ||
      this.revision.state.parseGeneration !== this.revision.generation ||
      this.#syntaxRequests.isActive()
    ) {
      return false
    }
    this.cancelRanges()
    this.refreshStructuralSyntax(documentVersion, null, { delayMs }, false)
    return true
  }

  /**
   * A look-ahead or background answer that fails leaves the viewport's state alone: the rows on
   * screen have their own request, and that one reports its failure.
   */
  #logOptionalSyntaxFailure(documentVersion: number, error: unknown, startedAt: number): void {
    if (error instanceof DOMException && error.name === 'AbortError') return
    this.options.log?.({
      action: 'editor.syntax.optional_request_failed',
      level: 'warn',
      error: syntaxLogError(error),
      syntax: { ...this.outcomes.debugContext(documentVersion), startedAt },
    })
  }

  refreshStructuralSyntax(
    documentVersion: number,
    change: DocumentSessionChange | null,
    options: EditorSyntaxRefreshOptions = {},
    forceRetry = false,
  ): void {
    const session = this.options.getSession()
    if (!this.revision.session || !session || !this.options.getLanguageId()) return

    const guard = this.revision.captureRequestGuard(documentVersion)
    this.revision.markLoading(guard.contentVersion, guard.parseGeneration)

    const delayMs = options.delayMs ?? 0
    const isEdit = change !== null
    const replacePending =
      options.replacePending ?? (forceRetry && this.#syntaxRequests.isInFlight())
    const replaceFirstRows = options.replacePending === true
    const publishToken = this.#advanceStructuralPublishToken()
    this.#syntaxRequests.schedule({
      delayMs,
      defer: isEdit && delayMs === 0,
      replaceInFlight: !isEdit,
      tags: syntaxWorkTags(documentVersion, guard.contentVersion, 'full'),
      run: traceEditorPerformanceTask(
        'editor.syntax.structural.request',
        (signal: PortableAbortSignal) =>
          this.#loadSyntaxResult(
            guard,
            change,
            forceRetry,
            replacePending,
            replaceFirstRows,
            publishToken,
            signal,
          ),
      ),
      apply: traceEditorPerformanceTask('editor.syntax.structural.apply', (result, startedAt) => {
        if (!this.revision.isRequestCurrent(guard)) return
        const parseId = result.updatesDocument ? (result.parseId ?? null) : null
        this.#deliverStructuralOutcome(publishToken, guard, parseId, () => {
          this.outcomes.applySyntaxResult(result, guard, startedAt)
        })
      }),
      fail: traceEditorPerformanceTask('editor.syntax.structural.fail', (error, startedAt) => {
        if (!this.revision.isRequestCurrent(guard)) return
        if (error instanceof DOMException && error.name === 'AbortError') {
          this.#recoverDocumentAbort(guard)
          return
        }
        this.#deliverStructuralOutcome(publishToken, guard, null, () => {
          this.outcomes.recoverSyntaxError(change, error, startedAt, guard)
        })
      }),
    })
  }

  #advanceStructuralPublishToken(): number {
    this.#structuralPublishToken += 1
    this.#pendingEditApplies = []
    return this.#structuralPublishToken
  }

  invalidatePendingEditApply(): void {
    this.#structuralPublishToken += 1
    this.#pendingEditApplies = []
  }

  armKeystrokePaintGate(): void {
    if (
      typeof globalThis.requestAnimationFrame !== 'function' ||
      typeof globalThis.MessageChannel !== 'function' ||
      globalThis.document?.visibilityState === DocumentVisibility.hidden
    ) {
      this.clearKeystrokePaintGate()
      return
    }
    this.clearKeystrokePaintGate()
    let cancelled = false
    let scheduledFrame: ScheduledFrame | null = null
    let port1: MessagePort | null = null
    const doc = globalThis.document
    const cleanup = () => {
      scheduledFrame?.cancel()
      scheduledFrame = null
      if (port1) {
        port1.onmessage = null
        port1.close()
        port1 = null
      }
      doc?.removeEventListener('visibilitychange', onVisibilityChange)
    }
    const finish = () => {
      if (cancelled) return
      cancelled = true
      cleanup()
      this.#pendingKeystrokeFrame = null
      this.#drainPendingEditApply()
    }
    const onVisibilityChange = () => {
      if (doc?.visibilityState === DocumentVisibility.hidden) finish()
    }
    doc?.addEventListener('visibilitychange', onVisibilityChange)
    scheduledFrame = scheduleFrame(() => {
      scheduledFrame = null
      if (cancelled) return
      const channel = new globalThis.MessageChannel()
      port1 = channel.port1
      channel.port1.onmessage = () => finish()
      channel.port2.postMessage(0)
    })
    this.#pendingKeystrokeFrame = {
      cancel: () => {
        if (cancelled) return
        cancelled = true
        cleanup()
      },
    }
  }

  clearKeystrokePaintGate(): void {
    this.#pendingKeystrokeFrame?.cancel()
    this.#pendingKeystrokeFrame = null
  }

  #deliverStructuralOutcome(
    token: number,
    guard: RequestGuard,
    parseId: number | null,
    run: () => void,
  ): void {
    if (token !== this.#structuralPublishToken || !this.revision.isRequestCurrent(guard)) return
    if (!this.#acceptDeliveryParse(guard, parseId)) return
    if (
      !this.#pendingKeystrokeFrame ||
      globalThis.document?.visibilityState === DocumentVisibility.hidden
    ) {
      run()
      return
    }
    if (this.#pendingEditApplies.length > 0 && this.#pendingEditApplies[0]!.token !== token) {
      this.#pendingEditApplies = []
    }
    this.#pendingEditApplies.push({ token, guard, parseId, run })
  }

  #drainPendingEditApply(): void {
    const pendingList = this.#pendingEditApplies
    this.#pendingEditApplies = []
    for (const pending of pendingList) {
      if (pending.token !== this.#structuralPublishToken) return
      if (!this.revision.isRequestCurrent(pending.guard)) return
      if (!this.#acceptDeliveryParse(pending.guard, pending.parseId)) return
      pending.run()
    }
  }

  #acceptDeliveryParse(guard: RequestGuard, parseId: number | null): boolean {
    if (parseId === null || !this.revision.retained) return true
    if (this.revision.retained.currentParseId() === parseId) return true
    this.#recoverDocumentAbort(guard)
    return false
  }

  #recoverDocumentAbort(guard: RequestGuard): void {
    if (this.#canRecoverExternalAbort(guard)) {
      this.refreshStructuralSyntax(guard.documentVersion, null, { delayMs: 0 }, false)
      return
    }
    this.outcomes.settleCancelledOrTerminalPartialBase(
      guard,
      this.revision.retained?.currentParseId() ?? null,
    )
  }

  #canRecoverExternalAbort(guard: RequestGuard): boolean {
    if (!this.revision.isRequestCurrent(guard)) return false
    if (!this.revision.retained) return false
    const retainedState = this.revision.retained.read()
    if (retainedState.kind === 'failed') return false
    const stateKey = `${retainedState.revision}:${this.revision.retained.currentParseId() ?? 'pending'}`
    if (stateKey !== this.#externalAbortRecoveryStateKey) {
      this.#externalAbortRecoveryStateKey = stateKey
      this.#externalAbortRecoveryCount = 0
    }
    if (this.#externalAbortRecoveryCount >= MAX_EXTERNAL_ABORT_RECOVERIES) return false
    this.#externalAbortRecoveryCount += 1
    return true
  }

  async #loadSyntaxResult(
    guard: RequestGuard,
    change: DocumentSessionChange | null,
    forceRetry: boolean,
    replacePending: boolean,
    replaceFirstRows: boolean,
    publishToken: number,
    signal: PortableAbortSignal,
  ): Promise<EditorSyntaxLoadResult> {
    if (!this.revision.session) throw new Error('No syntax session')
    const base = this.revision.retained
      ? await this.revision.retained.refreshBase({ forceRetry, replacePending })
      : {
          parseId: null,
          snapshot: this.options.getSession()?.getTextSnapshot() ?? null,
          result: await this.#loadSyntaxBaseResult(),
        }
    if (signal.aborted || !this.revision.isRequestCurrent(guard)) {
      throw new DOMException('Syntax request was superseded', 'AbortError')
    }

    // Cancelled or terminal partial base parse settles directly without issuing a range query.
    if (isTerminalIncompleteSyntaxResult(base.result)) {
      return {
        contentVersion: guard.contentVersion,
        parseGeneration: guard.parseGeneration,
        parseId: base.parseId,
        baseResult: base.result,
        range: null,
        result: base.result,
        source: 'full',
        updatesDocument: true,
      }
    }

    if (this.revision.session?.queryRange && this.revision.canProviderQuerySyntaxRange()) {
      const promotedEntries = this.viewport.computePromotedEntries(base.snapshot)
      const visibleRange = this.options.getVisibleSyntaxRange()
      if (!visibleRange) {
        return {
          contentVersion: guard.contentVersion,
          parseGeneration: guard.parseGeneration,
          parseId: base.parseId,
          baseResult: base.result,
          range: null,
          result: base.result,
          source: 'full',
          updatesDocument: true,
          promotedEntries,
        }
      }

      const promotedCompleteCoverage = this.viewport.completeScopeCoverage(promotedEntries)
      const promotedCoversVisible =
        visibleRange.endIndex <= visibleRange.startIndex
          ? promotedEntries.some(
              (entry) => !entry.tokensOnly && sameSyntaxRange(entry.range, visibleRange),
            )
          : syntaxRangeCoverage(visibleRange, promotedCompleteCoverage) === SyntaxRangeCoverage.full
      const needsAuthoritativeRecords = this.viewport.entriesNeedAuthoritativeRecordsQuery(
        visibleRange,
        promotedEntries,
      )
      const hasStructuralHook = this.revision.retained?.queryStructuralRange !== undefined
      if (
        hasStructuralHook &&
        (needsAuthoritativeRecords ||
          ((this.options.needsSyntaxCaptures?.() ?? false) &&
            this.outcomes.isThemedStructuralProvider() &&
            !this.viewport.hasAuthoritativeRecordsFor(visibleRange)))
      ) {
        this.refreshStructuralRecords(guard.documentVersion, visibleRange, { delayMs: 0 })
      }
      const needsColorForRecords = needsAuthoritativeRecords && !hasStructuralHook

      // Skip `queryRange` IPC completely when promoted surviving ranges already cover the viewport.
      if (promotedCoversVisible && !needsColorForRecords) {
        return {
          contentVersion: guard.contentVersion,
          parseGeneration: guard.parseGeneration,
          parseId: base.parseId,
          baseResult: base.result,
          range: visibleRange,
          result: base.result,
          source: 'visible',
          updatesDocument: true,
          promotedEntries,
          promotedOnly: true,
        }
      }

      // Partially covered by promoted entries (non-records): query only the first uncovered strip.
      if (
        promotedEntries.length > 0 &&
        visibleRange.endIndex > visibleRange.startIndex &&
        !needsColorForRecords
      ) {
        const uncovered =
          firstUncoveredSyntaxRange(visibleRange, promotedCompleteCoverage) ?? visibleRange
        return this.#loadUncoveredVisibleRange(
          uncovered,
          base,
          promotedEntries,
          guard,
          signal,
          replacePending,
          change,
        )
      }

      // Default refresh(docVersion, null) joins an in-flight first-rows query (see
      // firstRowsHighlight.test.ts); pass `{ replacePending: true }` to replace a stuck one.
      await this.#paintFirstRows(
        guard,
        base.parseId,
        base.result,
        publishToken,
        signal,
        replaceFirstRows,
      )
      // A newer request took this one's place while the rows were on their way, or a logical-only
      // synchronize replaced the retained base. The range around them is that request's to ask for.
      if (
        signal.aborted ||
        !this.revision.isRequestCurrent(guard) ||
        (base.parseId !== null &&
          this.revision.retained &&
          this.revision.retained.currentParseId() !== base.parseId)
      ) {
        throw new DOMException('Syntax request was superseded', 'AbortError')
      }
      const queryTarget = this.options.getVisibleSyntaxRange()
      if (
        !queryTarget ||
        !this.revision.session?.queryRange ||
        !this.revision.canProviderQuerySyntaxRange()
      ) {
        return {
          contentVersion: guard.contentVersion,
          parseGeneration: guard.parseGeneration,
          parseId: base.parseId,
          baseResult: base.result,
          range: null,
          result: base.result,
          source: 'full',
          updatesDocument: true,
          promotedEntries,
        }
      }
      return this.#loadUncoveredVisibleRange(
        queryTarget,
        base,
        promotedEntries,
        guard,
        signal,
        replacePending,
        change,
        true,
      )
    }

    if (
      !this.hasHighlighter() &&
      this.revision.retained &&
      (base.result.colorKey ?? null) !== this.revision.retained.colorKey()
    ) {
      const recolored = await this.revision.retained.recolor(signal)
      if (signal.aborted || !this.revision.isRequestCurrent(guard)) {
        throw new DOMException('Syntax request was superseded', 'AbortError')
      }
      return {
        contentVersion: guard.contentVersion,
        parseGeneration: guard.parseGeneration,
        parseId: base.parseId,
        baseResult: base.result,
        range: null,
        result: recolored,
        source: 'full',
        updatesDocument: true,
      }
    }

    return {
      contentVersion: guard.contentVersion,
      parseGeneration: guard.parseGeneration,
      parseId: base.parseId,
      baseResult: base.result,
      range: null,
      result: base.result,
      source: 'full',
      updatesDocument: true,
    }
  }

  /**
   * The first colors of a document: asks for only the rows on screen and paints their tokens. The
   * visible range, which also covers the text around those rows and carries folds and brackets,
   * is asked for right after, as it always was, and it is that answer which settles the
   * document's highlight. A failure here is left to that request to report.
   */
  async #paintFirstRows(
    guard: RequestGuard,
    parseId: number | null,
    baseResult: EditorSyntaxResult,
    publishToken: number,
    signal: PortableAbortSignal,
    replaceQuery = false,
  ): Promise<void> {
    const range = this.#firstRowsRange()
    if (!range || signal.aborted || !this.revision.isRequestCurrent(guard)) return

    const firstRows = await this.loadSyntaxRangeResult(range, 'visible', {
      contentVersion: guard.contentVersion,
      parseGeneration: guard.parseGeneration,
      updatesDocument: true,
      signal,
      replaceQuery,
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      return null
    })
    if (!firstRows || signal.aborted || !this.revision.isRequestCurrent(guard)) return

    this.#deliverStructuralOutcome(publishToken, guard, parseId, () => {
      this.outcomes.applySyntaxResult(
        { ...firstRows, parseId, baseResult, firstRows: true, suppressWarm: true },
        guard,
        nowMs(),
      )
    })
  }

  #firstRowsRange(): EditorSyntaxRange | null {
    if (!(this.publication.lastTerminalStatus === null) || this.hasHighlighter()) return null
    if (!this.outcomes.isFirstRowsEligible()) return null

    const rows = this.options.getMountedSyntaxRange?.()
    const visible = this.options.getVisibleSyntaxRange()
    if (!rows || !visible) return null

    const saved = visible.endIndex - visible.startIndex - (rows.endIndex - rows.startIndex)
    return saved >= FIRST_ROWS_MIN_SAVED_CHARS ? rows : null
  }

  async #loadUncoveredVisibleRange(
    uncovered: EditorSyntaxRange,
    base: { readonly parseId: number | null; readonly result: EditorSyntaxResult },
    promotedEntries: readonly CachedSyntaxRangeEntry[],
    guard: RequestGuard,
    signal: PortableAbortSignal,
    replacePending: boolean,
    change: DocumentSessionChange | null,
    checkRecords = false,
  ): Promise<EditorSyntaxLoadResult> {
    const visibleSequence = this.#visibleRangeSequence
    try {
      const hasStructuralHook = this.revision.retained?.queryStructuralRange !== undefined
      const bypassCache =
        checkRecords &&
        !hasStructuralHook &&
        (this.viewport.entriesNeedAuthoritativeRecordsQuery(uncovered, promotedEntries) ||
          this.viewport.entriesNeedAuthoritativeRecordsQuery(uncovered))
      const loaded = await this.loadSyntaxRangeResult(uncovered, 'visible', {
        contentVersion: guard.contentVersion,
        parseGeneration: guard.parseGeneration,
        updatesDocument: true,
        signal,
        bypassCache: checkRecords ? bypassCache : undefined,
        replaceQuery: replacePending,
      })
      if (!this.revision.canProviderQuerySyntaxRange()) {
        return {
          contentVersion: guard.contentVersion,
          parseGeneration: guard.parseGeneration,
          parseId: base.parseId,
          baseResult: base.result,
          range: null,
          result: base.result,
          source: 'full',
          updatesDocument: true,
          promotedEntries,
        }
      }
      return {
        ...loaded,
        parseId: base.parseId,
        baseResult: base.result,
        promotedEntries,
        visibleSequence,
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      return {
        contentVersion: guard.contentVersion,
        parseGeneration: guard.parseGeneration,
        parseId: base.parseId,
        baseResult: base.result,
        range: uncovered,
        result: base.result,
        source: 'visible',
        updatesDocument: true,
        promotedEntries,
        visibleSequence,
        rangeFailure: { range: uncovered, error, change },
      }
    }
  }

  #loadSyntaxBaseResult(): Promise<EditorSyntaxResult> {
    if (!this.revision.session) return Promise.reject(new Error('No syntax session'))
    const session = this.options.getSession()
    if (!session) return Promise.reject(new Error('No document snapshot'))

    return this.revision.session.refresh(session.getTextSnapshot())
  }

  private loadSyntaxRangeResult(
    range: EditorSyntaxRange,
    source: EditorSyntaxLoadSource,
    options: {
      readonly contentVersion?: number
      readonly parseGeneration?: number
      readonly updatesDocument?: boolean
      readonly signal?: PortableAbortSignal
      readonly bypassCache?: boolean
      readonly replaceQuery?: boolean
    } = {},
  ): Promise<EditorSyntaxLoadResult> {
    const contentVersion = options.contentVersion ?? this.publication.contentVersion
    const parseGeneration = options.parseGeneration ?? this.revision.generation
    if (!this.revision.session?.queryRange) {
      return Promise.resolve({
        contentVersion,
        parseGeneration,
        range: null,
        result: this.revision.session?.getResult() ?? createEmptySyntaxResult(),
        source: 'full',
        updatesDocument: options.updatesDocument,
      })
    }
    if (
      !this.revision.canQuerySyntaxRangeForRequest(options.updatesDocument === true) ||
      (source === EditorSyntaxLoadSource.warm && !this.canWarmSyntax())
    ) {
      return Promise.resolve({
        contentVersion,
        parseGeneration,
        range: null,
        result: createEmptySyntaxResult(),
        source,
        skipApply: true,
        updatesDocument: options.updatesDocument,
      })
    }

    const result = this.revision.retained
      ? this.revision.retained.queryRange(range, {
          signal: options.signal,
          bypassCache: options.bypassCache,
          replaceQuery: options.replaceQuery,
        })
      : this.revision.session.queryRange(range)
    return result.then((answer) => ({
      contentVersion,
      parseGeneration,
      range,
      result: answer,
      source,
      updatesDocument: options.updatesDocument,
    }))
  }

  /**
   * The gaps a failed range leaves in the viewport, or null when nothing is left to recover: the
   * document already parsed whole, or other answers covered the range (asking again for the
   * viewport when its published scope still falls short).
   */
  remainingGapsAfterFailure(
    range: EditorSyntaxRange,
    guard: RequestGuard,
  ): ReturnType<SyntaxViewport['stillRequiredGaps']> | null {
    if (
      this.revision.state.kind === DocumentParseStateKind.parsed &&
      this.revision.state.mode === EditorSyntaxMode.full
    )
      return null
    const required = this.viewport.stillRequiredGaps(range, this.activePendingVisibleRange(guard))
    if (required.gaps.length > 0 || required.emptyGap || required.recordsGap) return required
    if (!this.viewport.publishedScopeCoversViewport() && !this.activePendingVisibleRange(guard)) {
      this.refreshVisibleRange(guard.documentVersion, { delayMs: 0 })
    }
    return null
  }

  activePendingVisibleRange(guard: RequestGuard): EditorSyntaxRange | null {
    if (!this.rangeRequests.isActive()) return null
    const pending = this.#pendingVisibleRange
    if (!pending) return null
    if (
      pending.documentVersion !== guard.documentVersion ||
      pending.contentVersion !== guard.contentVersion ||
      pending.parseGeneration !== guard.parseGeneration
    ) {
      return null
    }
    return pending.range
  }

  #flushPendingPrefetch(): boolean {
    const pending = this.#pendingPrefetch
    this.#pendingPrefetch = null
    if (!pending) return false
    if (pending.documentVersion !== this.options.getDocumentVersion()) return false
    if (pending.contentVersion !== this.publication.contentVersion) return false
    if (pending.parseGeneration !== this.revision.generation) return false
    if (pending.replacementEpoch !== this.publication.colorReplacementEpoch) return false

    const scheduled = this.prefetchVisibleRange(
      pending.documentVersion,
      pending.range,
      pending.options,
    )
    if (!scheduled) this.#flushPendingWarm()
    return scheduled
  }

  #flushPendingWarm(): void {
    const pending = this.pendingWarm
    if (!pending) return
    if (pending.documentVersion !== this.options.getDocumentVersion()) return
    if (pending.contentVersion !== this.publication.contentVersion) return
    if (pending.parseGeneration !== this.revision.generation) return
    if (pending.configurationGeneration !== this.publication.configurationGeneration) return
    if (pending.replacementEpoch !== this.publication.colorReplacementEpoch) return

    this.#scheduleNextWarmRange(pending)
  }

  #scheduleNextWarmRange(pending: PendingSyntaxWarm): void {
    if (pending.generation !== this.#warmGeneration) return
    if (!this.#canRunWarmRangeRequest()) return

    const range = this.#nextWarmRange(pending.seedRange)
    if (!range) {
      this.pendingWarm = null
      return
    }

    const guard: RequestGuard = {
      documentVersion: pending.documentVersion,
      contentVersion: pending.contentVersion,
      configurationGeneration: pending.configurationGeneration,
      parseGeneration: pending.parseGeneration,
      replacementEpoch: pending.replacementEpoch,
    }
    this.#warmRangeRequests.schedule({
      delayMs: pending.delayMs,
      tags: syntaxWorkTags(pending.documentVersion, pending.contentVersion, 'warm', range),
      run: traceEditorPerformanceTask('editor.syntax.warm.request', (signal: PortableAbortSignal) =>
        this.loadSyntaxRangeResult(range, 'warm', {
          contentVersion: pending.contentVersion,
          parseGeneration: pending.parseGeneration,
          signal,
        }),
      ),
      apply: traceEditorPerformanceTask('editor.syntax.warm.apply', (result, startedAt) => {
        if (pending.generation !== this.#warmGeneration) return
        if (!this.revision.isRequestCurrent(guard)) return
        const applied = this.outcomes.applySyntaxResult(result, guard, startedAt)
        if (applied) this.#scheduleNextWarmRange(pending)
      }),
      fail: traceEditorPerformanceTask('editor.syntax.warm.fail', (error, startedAt) => {
        if (!this.revision.isRequestCurrent(guard)) return
        this.#logOptionalSyntaxFailure(pending.documentVersion, error, startedAt)
      }),
    })
  }

  #canRunWarmRangeRequest(): boolean {
    if (!this.revision.session?.queryRange) return false
    if (!this.options.getSession()) return false
    if (!this.revision.canQueryCurrentSyntaxRange()) return false
    if (!this.canWarmSyntax()) return false
    if (this.rangeRequests.isActive()) return false
    return !this.#prefetchRangeRequests.isActive()
  }

  canWarmSyntax(): boolean {
    return !this.revision.retained || retainedSyntaxCanWarm(this.revision.retained)
  }

  #nextWarmRange(seedRange: EditorSyntaxRange): EditorSyntaxRange | null {
    const session = this.options.getSession()
    const documentLength = session?.getSnapshot().length ?? 0
    return nextUncachedSyntaxWarmRange(documentLength, seedRange, this.viewport.tokenCoverage())
  }

  #nextWarmGeneration(): number {
    this.#warmGeneration += 1
    return this.#warmGeneration
  }
}
