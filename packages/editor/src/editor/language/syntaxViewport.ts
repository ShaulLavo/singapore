import { SyntaxRangeCoverage, EditorSyntaxLoadSource, HistorySource } from './syntaxRangeKinds'
import {
  type DocumentSessionChange,
  type DocumentTextSnapshot,
  isTerminalIncompleteSyntaxResult,
  type BracketInfo,
  type EditorSyntaxInjection,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  EditorTokenStore,
  toEditorTokenStore,
  EditorSyntaxAnalysisKind,
} from '@singapore-editor/core'
import {
  retainedSyntaxCanWarm,
  setRetainedSyntaxDisplayDemand,
  type EditorAnalysisDisplayDemand,
  appendCachedSyntaxRange,
  firstUncoveredSyntaxRange,
  intersectSyntaxRanges,
  mergeSyntaxRanges,
  sameSyntaxRange,
  sameSyntaxRanges,
  subtractSyntaxRange,
  subtractSyntaxRanges,
  syntaxRangeCoverage,
  syntaxRangeListsIntersect,
  syntaxRangesIntersect,
} from '@singapore-editor/core/internals'
import type {
  EditorSyntaxStatus,
  SyntaxHostOptions,
  PreparedSyntax,
  RequestGuard,
} from './syntaxControllerTypes'
import {
  CopyTokenOwner,
  type SettledHighlightStatus,
  type SyntaxPublication,
} from './syntaxPublication'
import {
  composeViewportScope,
  entriesNeedAuthoritativeRecordsQuery,
  promoteSyntaxRangeEntries,
  type CachedSyntaxRangeEntry,
  ViewportCompositionKind,
} from './syntaxRangeCache'
import type { SyntaxRevision } from './syntaxRevision'
import { RecentSyntaxRanges } from './recentSyntaxRanges'
import type { SyntaxHighlighter } from './syntaxHighlighter'
import {
  SyntaxRangePaint,
  type RangeAdmission,
  type ReconcileViewportResult,
  tokenCoverage,
  ReconcileViewportKind,
} from './syntaxRangePaint'
import { EditorSyntaxMode } from './syntaxControllerTypes'
import { DocumentParseStateKind } from './syntaxRevision'

type PublishedViewportScope =
  | { readonly kind: 'full'; readonly degraded: boolean }
  | {
      readonly kind: 'range'
      readonly range: EditorSyntaxRange
      readonly degraded: boolean
      readonly unavailable: boolean
    }

type CarriedRangeCache = {
  readonly parseId: number | null
  readonly entries: readonly CachedSyntaxRangeEntry[]
}

type MakeRangeEntry = (
  tokenOwnedRanges: readonly EditorSyntaxRange[],
  scopeOwnedRanges: readonly EditorSyntaxRange[],
) => CachedSyntaxRangeEntry

type RangeGaps = {
  readonly gaps: readonly EditorSyntaxRange[]
  readonly emptyGap: boolean
  readonly recordsGap: boolean
}

type AuthoritativeRecordsEntry = {
  readonly contentVersion: number
  readonly parseGeneration: number
  readonly range: EditorSyntaxRange
  readonly result: EditorSyntaxResult
  active: boolean
}

type SyntaxViewportHost = Pick<
  SyntaxHostOptions,
  | 'getSession'
  | 'getVisibleSyntaxRange'
  | 'setSyntaxFolds'
  | 'setSyntaxCaptures'
  | 'clearSyntaxFolds'
  | 'notifyChange'
  | 'notifyViewUpdate'
  | 'needsSyntaxCaptures'
  | 'pluginHost'
>

type WarmSyntax = {
  hasPendingWarm(): boolean
  stopOptionalWarm(snapshot: DocumentTextSnapshot): void
  cancelOptionalWarm(): void
}

export class SyntaxViewport {
  readonly paint: SyntaxRangePaint
  #publishedScope: PublishedViewportScope | null = null

  #applyingRenderData = false

  #rangeEntries: readonly CachedSyntaxRangeEntry[] = []
  readonly #recent = new RecentSyntaxRanges()

  #carriedEntries: CarriedRangeCache | null = null

  #unavailableRanges: readonly EditorSyntaxRange[] = []

  #unavailableClearsScopeRanges: readonly EditorSyntaxRange[] = []

  #unavailableEmptyRange: EditorSyntaxRange | null = null

  #unavailableEmptyClearsScope = false

  #unavailableRecordsRange: EditorSyntaxRange | null = null

  #unavailableRecordsClearsScope = false

  #authoritativeRecords: AuthoritativeRecordsEntry | null = null

  #rangeScopeOwners: readonly CachedSyntaxRangeEntry[] = []

  #lastFrameDemand: {
    readonly kind: 'frame'
    readonly snapshot: DocumentTextSnapshot
    readonly ranges: readonly EditorSyntaxRange[]
  } | null = null

  #lastRangeTrim: {
    readonly snapshot: DocumentTextSnapshot
    readonly ranges: readonly EditorSyntaxRange[]
    readonly mounted: readonly EditorSyntaxRange[]
    readonly cache: readonly CachedSyntaxRangeEntry[]
    readonly store: EditorTokenStore
  } | null = null

  #currentBrackets: readonly BracketInfo[] = []

  #currentInjections: readonly EditorSyntaxInjection[] = []

  constructor(
    private readonly options: SyntaxViewportHost,
    private readonly publication: SyntaxPublication,
    private readonly revision: SyntaxRevision,
    private readonly highlighter: Pick<
      SyntaxHighlighter,
      'active' | 'setHighlighterTheme' | 'commit'
    >,
    private readonly warm: WarmSyntax,
    private readonly isDisposed: () => boolean,
  ) {
    this.paint = new SyntaxRangePaint(options, publication, highlighter, () => this.tokenCoverage())
  }

  updateDisplayDemand(demand: EditorAnalysisDisplayDemand): EditorTokenStore | null {
    if (demand.kind === 'frame') {
      this.#lastFrameDemand = {
        kind: 'frame',
        snapshot: demand.snapshot,
        ranges: demand.ranges,
      }
    } else if (demand.kind === 'unknown') {
      this.#lastFrameDemand = null
    }
    const tokens = this.publication.tokens
    const discarded = this.#trimRangeCache(demand)
    if (this.revision.retained) {
      setRetainedSyntaxDisplayDemand(
        this.revision.retained,
        demand,
        this.#rangeContributors(demand),
        discarded,
      )
      if (this.warm.hasPendingWarm() && !retainedSyntaxCanWarm(this.revision.retained))
        this.warm.cancelOptionalWarm()
    }
    return tokens === this.publication.tokens ? null : this.publication.tokens
  }

  #rangeContributors(
    demand: EditorAnalysisDisplayDemand,
  ): readonly CachedSyntaxRangeEntry[] | null {
    if (demand.kind !== 'frame' || demand.snapshot !== this.options.getSession()?.getTextSnapshot())
      return null
    const seen = new Set<CachedSyntaxRangeEntry>()
    const contributors: CachedSyntaxRangeEntry[] = []
    const add = (entry: CachedSyntaxRangeEntry): void => {
      if (entry.snapshot !== demand.snapshot || seen.has(entry)) return
      seen.add(entry)
      contributors.push(entry)
    }
    for (const entry of this.#rangeEntries) add(entry)
    const copyContributor = this.paint.copyContributor
    if (copyContributor) add(copyContributor)
    for (const owner of this.#rangeScopeOwners) add(owner)
    return contributors
  }

  #trimRangeCache(demand: EditorAnalysisDisplayDemand): readonly CachedSyntaxRangeEntry[] | null {
    if (demand.kind !== 'frame') return null
    if (demand.snapshot !== this.options.getSession()?.getTextSnapshot()) return null
    if (this.#applyingRenderData) return null
    const visible = this.options.getVisibleSyntaxRange()
    const shown = visible ? appendCachedSyntaxRange(demand.ranges, visible) : demand.ranges
    const previous = this.#lastRangeTrim
    const samePaint =
      previous?.snapshot === demand.snapshot && previous.store === this.publication.tokens
    if (
      samePaint &&
      previous.cache === this.#rangeEntries &&
      sameSyntaxRanges(previous.mounted, demand.ranges) &&
      sameSyntaxRanges(previous.ranges, shown)
    )
      return null

    const oldCache = this.#rangeEntries
    const retained = new Set<CachedSyntaxRangeEntry>()

    // 1. Authoritative token owners (and fold/scope owners, since scopeOwnedRanges ⊆ tokenOwnedRanges)
    //    for shown text.
    for (const entry of oldCache) {
      if (
        syntaxRangeListsIntersect(entry.tokenOwnedRanges, shown) ||
        (entry.range.endIndex <= entry.range.startIndex &&
          visible !== null &&
          sameSyntaxRange(entry.range, visible))
      ) {
        retained.add(entry)
      }
    }

    // 2. Active viewport scope owners.
    for (const owner of this.#rangeScopeOwners) {
      if (owner.snapshot === demand.snapshot && oldCache.includes(owner)) retained.add(owner)
    }

    // Most recent prefetch intersecting shown.
    for (let index = oldCache.length - 1; index >= 0; index -= 1) {
      const entry = oldCache[index]!
      if (
        entry.source === EditorSyntaxLoadSource.prefetch &&
        syntaxRangeListsIntersect([entry.range], shown)
      ) {
        retained.add(entry)
        break
      }
    }

    // Active range copy owner for the current snapshot.
    const copyContributor = this.paint.copyContributor
    for (const entry of oldCache) {
      if (!copyContributor || copyContributor.snapshot !== demand.snapshot) break
      if (
        entry === copyContributor ||
        (entry.result === copyContributor.result &&
          sameSyntaxRange(entry.range, copyContributor.range))
      ) {
        retained.add(entry)
      }
    }

    const nextCache = oldCache.filter((entry) => retained.has(entry))
    const discarded = oldCache.filter((entry) => !retained.has(entry))
    const discardedOffDemand = discarded.filter(
      (entry) => !syntaxRangeListsIntersect([entry.range], shown),
    )

    // Prune unavailable markers outside shown demand.
    this.#unavailableRanges = this.#unavailableRanges.filter((range) =>
      syntaxRangeListsIntersect([range], shown),
    )
    this.#unavailableClearsScopeRanges = this.#unavailableClearsScopeRanges.filter((range) =>
      syntaxRangeListsIntersect([range], shown),
    )
    if (
      this.#unavailableEmptyRange &&
      (!visible || !sameSyntaxRange(this.#unavailableEmptyRange, visible))
    ) {
      this.#unavailableEmptyRange = null
      this.#unavailableEmptyClearsScope = false
    }
    if (
      this.#unavailableRecordsRange &&
      !syntaxRangeListsIntersect([this.#unavailableRecordsRange], shown) &&
      (!visible || !sameSyntaxRange(this.#unavailableRecordsRange, visible))
    ) {
      this.#unavailableRecordsRange = null
      this.#unavailableRecordsClearsScope = false
    }

    const removed = nextCache.length !== oldCache.length
    this.#rangeEntries = nextCache
    if (removed) this.paint.evict(nextCache, demand.snapshot)
    this.paint.trimCarriedPaint(shown, demand.snapshot, nextCache)
    this.#exchangeRecentRanges(demand.snapshot, shown, discarded)
    // A restored answer can display rows that were outside its original viewport.
    if (!this.highlighter.active && this.paint.ownsRange(demand.snapshot)) {
      const mounted =
        samePaint && previous.store === this.publication.tokens
          ? subtractSyntaxRanges(demand.ranges, previous.mounted)
          : demand.ranges
      this.#recent.rememberDisplayed(demand.snapshot, mounted, this.#rangeEntries)
    }
    if (discardedOffDemand.length > 0 && !this.revision.retained)
      this.warm.stopOptionalWarm(demand.snapshot)
    this.#lastRangeTrim = {
      snapshot: demand.snapshot,
      ranges: shown,
      mounted: demand.ranges,
      cache: this.#rangeEntries,
      store: this.publication.tokens,
    }
    return discardedOffDemand
  }

  #exchangeRecentRanges(
    snapshot: DocumentTextSnapshot,
    shown: readonly EditorSyntaxRange[],
    discarded: readonly CachedSyntaxRangeEntry[],
  ): void {
    if (this.highlighter.active || this.publication.copyOwner !== CopyTokenOwner.range) return
    if (!this.revision.canQueryCurrentSyntaxRange()) return
    const available = subtractSyntaxRanges(shown, this.#unavailableRanges)
    const hits = this.#recent.take(snapshot, available, this.#rangeEntries)
    for (const entry of discarded) this.#recent.rememberComplete(entry)
    if (hits.length === 0) return
    this.#rangeEntries = this.#rangeEntries.concat(hits)
    this.paint.restoreVisible(hits, this.#rangeEntries)
  }

  structuralBaseStatus(): EditorSyntaxStatus {
    const state = this.revision.state
    if (state.kind === DocumentParseStateKind.plain) return 'plain'
    if (state.kind === DocumentParseStateKind.error) return 'error'
    if (state.kind === DocumentParseStateKind.loading) return 'loading'
    const scope = this.#publishedScope
    if (!scope) return 'loading'
    if (scope.kind === EditorSyntaxMode.full) {
      if (state.parseKind === EditorSyntaxAnalysisKind.partial && !scope.degraded) return 'loading'
      return scope.degraded ? 'degraded' : 'ready'
    }
    return scope.degraded ? 'degraded' : 'ready'
  }

  get status(): EditorSyntaxStatus {
    const state = this.revision.state
    if (state.kind === DocumentParseStateKind.plain) return 'plain'
    if (state.kind === DocumentParseStateKind.error) return 'error'
    if (state.kind === DocumentParseStateKind.loading) return 'loading'
    const scope = this.#publishedScope
    if (!scope) return 'loading'
    if (scope.kind === EditorSyntaxMode.full) {
      if (state.parseKind === EditorSyntaxAnalysisKind.partial && !scope.degraded) return 'loading'
      return scope.degraded ? 'degraded' : 'ready'
    }
    const visible = this.options.getVisibleSyntaxRange()
    if (visible === null) return 'loading'
    if (visible.endIndex <= visible.startIndex) {
      if (!sameSyntaxRange(visible, scope.range)) return 'loading'
      return scope.degraded ? 'degraded' : 'ready'
    }
    if (syntaxRangeCoverage(visible, [scope.range]) !== SyntaxRangeCoverage.full) return 'loading'
    return scope.degraded ? 'degraded' : 'ready'
  }

  publishedScopeCoversViewport(): boolean {
    const scope = this.#publishedScope
    if (!scope) return false
    if (scope.kind === EditorSyntaxMode.full) {
      return (
        this.revision.state.kind === DocumentParseStateKind.parsed &&
        (this.revision.state.parseKind !== EditorSyntaxAnalysisKind.partial || scope.degraded)
      )
    }
    const visible = this.options.getVisibleSyntaxRange()
    if (!visible) return false
    if (visible.endIndex <= visible.startIndex) return sameSyntaxRange(visible, scope.range)
    return syntaxRangeCoverage(visible, [scope.range]) === SyntaxRangeCoverage.full
  }

  /**
   * Bracket positions from the last structural parse, sorted by offset. Empty while a windowed
   * parse is in flight, because a partial list would pair brackets across a hole it cannot see.
   */
  get brackets(): readonly BracketInfo[] {
    return this.#currentBrackets
  }

  /**
   * The stretches the last structural parse handed to another grammar, so that anything acting on a
   * position can ask which language actually owns it instead of assuming the file's own.
   */
  get injections(): readonly EditorSyntaxInjection[] {
    return this.#currentInjections
  }

  stagePreparedReadyTokens(prepared: PreparedSyntax | null): EditorTokenStore {
    const highlighterResult = prepared?.highlighter?.readyResult
    const canRange = Boolean(
      this.revision.session?.queryRange && this.revision.canProviderQuerySyntaxRange(),
    )
    const readyStructural =
      prepared?.structural && this.revision.session === prepared.structural.session
        ? prepared.structural.readyResult
        : undefined
    const structuralResult =
      readyStructural && !canRange
        ? (this.revision.retained?.readBaseResult() ?? readyStructural)
        : readyStructural
    const currentColorKey =
      this.revision.retained?.colorKey() ?? this.revision.session?.colorKey?.() ?? null
    const provider = this.options.pluginHost.getSyntaxProvider()
    const isThemedStructural =
      currentColorKey !== null ||
      (structuralResult?.colorKey ?? null) !== null ||
      structuralResult?.theme !== undefined ||
      provider?.loadTheme !== undefined ||
      provider?.onDidChangeTheme !== undefined
    const structuralColorMatches =
      !structuralResult || (structuralResult.colorKey ?? null) === currentColorKey
    const stageStructuralTokens =
      !prepared?.highlighter && !isThemedStructural && structuralColorMatches
    const structuralTokens = stageStructuralTokens ? structuralResult?.tokens : undefined
    const tokens = highlighterResult?.tokens ?? toEditorTokenStore(structuralTokens ?? [])

    this.publication.stageTokens(tokens)
    const structural = prepared?.structural
    const read = canRange ? structural?.session.read(structural.range) : undefined
    const rangeSnapshot =
      stageStructuralTokens &&
      canRange &&
      read?.kind === 'ready' &&
      read.result === structuralResult
        ? read.snapshot
        : null
    this.paint.setPreparedOwnership(
      tokens,
      rangeSnapshot,
      Boolean(highlighterResult) || Boolean(structuralTokens),
    )
    if (highlighterResult?.theme !== undefined)
      this.highlighter.setHighlighterTheme(highlighterResult.theme)
    return tokens
  }

  repaintCachedVisibleSyntaxRange(
    range: EditorSyntaxRange,
    configurationGeneration: number,
    cancelVisibleRange: () => void,
  ): boolean {
    if (!this.#rangeCoveredByComplete(range)) {
      if (this.#rangeIntersectsTokens(range)) this.publication.publishTokens()
      return false
    }

    const reconciled = this.reconcileViewportScope(range, {
      configurationGeneration,
    })
    if (reconciled.kind === ReconcileViewportKind.needsAuthoritativeRecordsQuery) {
      this.publication.publishTokens()
      return false
    }
    if (reconciled.kind === ReconcileViewportKind.settledDegraded) {
      cancelVisibleRange()
      this.options.notifyChange(null)
      return true
    }
    if (reconciled.kind !== ReconcileViewportKind.settled) return false

    cancelVisibleRange()
    const notifyUpdate = this.paint.repaintCachedTokens(
      reconciled,
      this.#rangeEntries,
      configurationGeneration,
    )
    if (notifyUpdate) this.options.notifyViewUpdate()
    return true
  }

  computePromotedEntries(
    currentSnapshot: DocumentTextSnapshot | null,
  ): readonly CachedSyntaxRangeEntry[] {
    const carried = this.#carriedEntries
    if (!carried || carried.parseId === null || !this.revision.retained) return []
    const steps = this.revision.retained.invalidationStepsSince(carried.parseId)
    if (steps === null) return []
    return promoteSyntaxRangeEntries(carried.entries, steps, currentSnapshot)
  }

  stillRequiredGaps(
    range: EditorSyntaxRange,
    pendingVisible: EditorSyntaxRange | null = null,
  ): RangeGaps {
    const visible = this.options.getVisibleSyntaxRange()
    if (!visible) return { gaps: [], emptyGap: false, recordsGap: false }
    const recordsCoveredByPending =
      pendingVisible !== null &&
      (visible.endIndex <= visible.startIndex
        ? sameSyntaxRange(pendingVisible, visible)
        : syntaxRangeCoverage(visible, [pendingVisible]) === SyntaxRangeCoverage.full)
    const recordsGap =
      !recordsCoveredByPending &&
      this.needsAuthoritativeRecordsQuery(visible) &&
      (visible.endIndex <= visible.startIndex
        ? sameSyntaxRange(range, visible)
        : syntaxRangeCoverage(visible, [range]) === SyntaxRangeCoverage.full)
    if (visible.endIndex <= visible.startIndex) {
      return {
        gaps: [],
        emptyGap:
          sameSyntaxRange(range, visible) &&
          !this.#hasCompleteEmptyEntry(visible) &&
          !(pendingVisible !== null && sameSyntaxRange(pendingVisible, visible)),
        recordsGap,
      }
    }
    const required = intersectSyntaxRanges([range], [visible])
    if (required.length === 0) {
      return { gaps: [], emptyGap: false, recordsGap }
    }
    const excluded = pendingVisible
      ? appendCachedSyntaxRange(this.completeScopeCoverage(), pendingVisible)
      : this.completeScopeCoverage()
    return {
      gaps: subtractSyntaxRanges(required, excluded),
      emptyGap: false,
      recordsGap,
    }
  }

  tryRetireOffScreenWarm(
    range: EditorSyntaxRange,
    result: EditorSyntaxResult,
    snapshot: DocumentTextSnapshot,
  ): boolean {
    const demand = this.#lastFrameDemand
    if (!demand || demand.snapshot !== snapshot) return false
    const visible = this.options.getVisibleSyntaxRange()
    const shown = visible ? appendCachedSyntaxRange(demand.ranges, visible) : demand.ranges
    if (syntaxRangeListsIntersect([range], shown)) return false

    const discarded: CachedSyntaxRangeEntry = {
      range,
      result,
      snapshot,
      tokensOnly: result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial,
      firstRows: false,
      source: 'warm',
      copyEligible: false,
      tokenOwnedRanges: [],
      scopeOwnedRanges: [],
      folds: result.folds,
      brackets: result.brackets,
      injections: result.injections,
      captures: result.captures,
      tokens: EditorTokenStore.empty(),
    }
    if (this.revision.retained) {
      setRetainedSyntaxDisplayDemand(
        this.revision.retained,
        demand,
        this.#rangeContributors(demand),
        [discarded],
      )
      if (!retainedSyntaxCanWarm(this.revision.retained)) this.warm.cancelOptionalWarm()
    } else {
      this.warm.stopOptionalWarm(snapshot)
    }
    return true
  }

  #clearUnavailableEmptyRange(range: EditorSyntaxRange): void {
    if (!this.#unavailableEmptyRange || !sameSyntaxRange(this.#unavailableEmptyRange, range)) return
    this.#unavailableEmptyRange = null
    this.#unavailableEmptyClearsScope = false
  }

  hasRevealColors(snapshot: DocumentTextSnapshot, range: EditorSyntaxRange): boolean {
    return (
      syntaxRangeCoverage(range, this.tokenCoverage()) === SyntaxRangeCoverage.full ||
      this.#recent.covers(snapshot, range)
    )
  }

  prepareReveal(
    snapshot: DocumentTextSnapshot,
    range: EditorSyntaxRange,
    result: EditorSyntaxResult,
  ): boolean {
    const stored = this.#recent.rememberComplete(this.#visibleEntry(range, result, snapshot))
    // Even an unchanged mounted window can now restore a newly prepared strip.
    if (stored) this.#lastRangeTrim = null
    return stored
  }

  #visibleEntry(
    range: EditorSyntaxRange,
    result: EditorSyntaxResult,
    snapshot: DocumentTextSnapshot,
  ): CachedSyntaxRangeEntry {
    const partial = result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial
    const isEmptyRange = range.endIndex <= range.startIndex
    const owned = isEmptyRange ? [] : [range]
    return {
      range,
      result,
      snapshot,
      tokensOnly: partial,
      firstRows: false,
      source: 'visible',
      copyEligible: true,
      tokenOwnedRanges: owned,
      scopeOwnedRanges: partial ? [] : owned,
      folds: result.folds,
      brackets: result.brackets,
      injections: result.injections,
      captures: result.captures,
      tokens: toEditorTokenStore(result.tokens),
    }
  }

  commitColorReplacementRangeEntry(
    range: EditorSyntaxRange,
    result: EditorSyntaxResult,
    snapshot: DocumentTextSnapshot,
  ): CachedSyntaxRangeEntry {
    const entry = this.#visibleEntry(range, result, snapshot)
    this.#recent.clear()
    this.#rangeEntries = [entry]
    this.#carriedEntries = null
    this.#lastRangeTrim = null
    if (!entry.tokensOnly) {
      this.#clearUnavailableForCompleteRange(range, range.endIndex <= range.startIndex, result)
    }
    return entry
  }

  #clearUnavailableForCompleteRange(
    range: EditorSyntaxRange,
    isEmptyRange: boolean,
    result: EditorSyntaxResult,
  ): void {
    if (isEmptyRange) {
      this.#clearUnavailableEmptyRange(range)
    } else {
      this.#unavailableRanges = subtractSyntaxRange(this.#unavailableRanges, range)
      this.#unavailableClearsScopeRanges = subtractSyntaxRange(
        this.#unavailableClearsScopeRanges,
        range,
      )
    }
    if (
      this.#unavailableRecordsRange &&
      result.records !== undefined &&
      (isEmptyRange
        ? sameSyntaxRange(range, this.#unavailableRecordsRange)
        : syntaxRangeCoverage(this.#unavailableRecordsRange, [range]) === SyntaxRangeCoverage.full)
    ) {
      this.#unavailableRecordsRange = null
      this.#unavailableRecordsClearsScope = false
    }
  }

  admitRangeEntry(
    range: EditorSyntaxRange,
    result: EditorSyntaxResult,
    source: 'visible' | 'prefetch' | 'warm',
    firstRows: boolean,
    snapshot: DocumentTextSnapshot,
  ): RangeAdmission | null {
    const partial = result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial
    const tokensOnly = partial || firstRows
    const incomingTokens = toEditorTokenStore(result.tokens)
    const isEmptyRange = range.endIndex <= range.startIndex
    const visibleRange = this.options.getVisibleSyntaxRange()
    const intersectsVisible =
      visibleRange !== null &&
      (isEmptyRange
        ? sameSyntaxRange(range, visibleRange)
        : syntaxRangesIntersect(range, visibleRange))
    const copyEligible =
      source === EditorSyntaxLoadSource.visible ||
      (source === EditorSyntaxLoadSource.prefetch && intersectsVisible)
    const makeEntry = (
      tokenOwnedRanges: readonly EditorSyntaxRange[],
      scopeOwnedRanges: readonly EditorSyntaxRange[],
    ): CachedSyntaxRangeEntry => ({
      range,
      result,
      snapshot,
      tokensOnly,
      firstRows,
      source,
      copyEligible,
      tokenOwnedRanges,
      scopeOwnedRanges,
      folds: result.folds,
      brackets: result.brackets,
      injections: result.injections,
      captures: result.captures,
      tokens: incomingTokens,
    })

    if (source === EditorSyntaxLoadSource.visible) {
      return tokensOnly
        ? this.#admitProvisionalVisible(range, isEmptyRange, makeEntry)
        : this.#admitCompleteVisible(range, isEmptyRange, result, makeEntry)
    }
    if (source === EditorSyntaxLoadSource.prefetch)
      return this.#admitPrefetch(range, isEmptyRange, tokensOnly, makeEntry)
    if (!tokensOnly) return this.#admitCompleteWarm(range, isEmptyRange, makeEntry)
    return this.#admitProvisionalWarm(range, isEmptyRange, makeEntry)
  }

  // A complete visible answer supersedes old claims on its range.
  #admitCompleteVisible(
    range: EditorSyntaxRange,
    isEmptyRange: boolean,
    result: EditorSyntaxResult,
    makeEntry: MakeRangeEntry,
  ): RangeAdmission | null {
    const nextEntries: CachedSyntaxRangeEntry[] = []
    for (const existing of this.#rangeEntries) {
      if (isEmptyRange && sameSyntaxRange(existing.range, range)) continue
      if (isEmptyRange) {
        nextEntries.push(existing)
        continue
      }
      const nextTokenOwned = subtractSyntaxRange(existing.tokenOwnedRanges, range)
      if (nextTokenOwned.length === 0 && existing.range.endIndex > existing.range.startIndex) {
        continue
      }
      const nextScopeOwned = existing.tokensOnly
        ? []
        : subtractSyntaxRange(existing.scopeOwnedRanges, range)
      nextEntries.push({
        ...existing,
        tokenOwnedRanges: nextTokenOwned,
        scopeOwnedRanges: nextScopeOwned,
      })
    }
    const owned = isEmptyRange ? [] : [range]
    const entry = makeEntry(owned, owned)
    nextEntries.push(entry)
    this.#rangeEntries = nextEntries

    // Clear any unavailable markers covered by this complete answer.
    if (isEmptyRange) {
      this.#clearUnavailableEmptyRange(range)
    } else {
      this.#unavailableRanges = subtractSyntaxRange(this.#unavailableRanges, range)
      this.#unavailableClearsScopeRanges = subtractSyntaxRange(
        this.#unavailableClearsScopeRanges,
        range,
      )
    }
    if (
      this.#unavailableRecordsRange &&
      result.records !== undefined &&
      (isEmptyRange
        ? sameSyntaxRange(range, this.#unavailableRecordsRange)
        : syntaxRangeCoverage(this.#unavailableRecordsRange, [range]) === SyntaxRangeCoverage.full)
    ) {
      this.#unavailableRecordsRange = null
      this.#unavailableRecordsClearsScope = false
    }

    return this.paint.admitCompleteVisible(entry, nextEntries)
  }

  // Provisional visible paint only claims strips without authoritative scope.
  #admitProvisionalVisible(
    range: EditorSyntaxRange,
    isEmptyRange: boolean,
    makeEntry: MakeRangeEntry,
  ): RangeAdmission | null {
    const completeCoverage = this.completeScopeCoverage()
    const claimable = isEmptyRange ? [] : subtractSyntaxRanges([range], completeCoverage)
    if (!isEmptyRange && claimable.length === 0) {
      return null
    }
    const nextEntries: CachedSyntaxRangeEntry[] = []
    for (const existing of this.#rangeEntries) {
      if (!existing.tokensOnly) {
        nextEntries.push(existing)
        continue
      }
      if (isEmptyRange && sameSyntaxRange(existing.range, range)) continue
      if (isEmptyRange) {
        nextEntries.push(existing)
        continue
      }
      const nextTokenOwned = subtractSyntaxRanges(existing.tokenOwnedRanges, claimable)
      if (nextTokenOwned.length === 0 && existing.range.endIndex > existing.range.startIndex) {
        continue
      }
      nextEntries.push({ ...existing, tokenOwnedRanges: nextTokenOwned })
    }
    const entry = makeEntry(claimable, [])
    nextEntries.push(entry)
    this.#rangeEntries = nextEntries
    return this.paint.admitPartialVisible(entry, nextEntries)
  }

  // The latest look-ahead can replace saved paint with complete syntax.
  #admitPrefetch(
    range: EditorSyntaxRange,
    isEmptyRange: boolean,
    tokensOnly: boolean,
    makeEntry: MakeRangeEntry,
  ): RangeAdmission | null {
    const keptEntries: CachedSyntaxRangeEntry[] = []
    const evicted: CachedSyntaxRangeEntry[] = []
    for (const existing of this.#rangeEntries) {
      if (existing.source === EditorSyntaxLoadSource.prefetch) {
        evicted.push(existing)
        continue
      }
      if (
        tokensOnly ||
        existing.source !== HistorySource ||
        !syntaxRangeListsIntersect(existing.tokenOwnedRanges, [range])
      ) {
        keptEntries.push(existing)
        continue
      }
      evicted.push(existing)
      const owned = subtractSyntaxRange(existing.tokenOwnedRanges, range)
      if (owned.length > 0) keptEntries.push({ ...existing, tokenOwnedRanges: owned })
    }
    const protectedRanges = tokenCoverage(keptEntries)
    const claimable = isEmptyRange ? [] : subtractSyntaxRanges([range], protectedRanges)
    const emptyAlreadyOwned =
      isEmptyRange && keptEntries.some((existing) => sameSyntaxRange(existing.range, range))
    if (isEmptyRange ? emptyAlreadyOwned : claimable.length === 0) {
      // Pure no-op: do not evict anything, do not touch tokens or copy store.
      return null
    }

    const entry = makeEntry(claimable, tokensOnly ? [] : claimable)
    const nextEntries = keptEntries.concat(entry)
    this.#rangeEntries = nextEntries
    if (!tokensOnly) {
      if (isEmptyRange) {
        this.#clearUnavailableEmptyRange(range)
      } else {
        this.#unavailableRanges = subtractSyntaxRanges(this.#unavailableRanges, claimable)
        this.#unavailableClearsScopeRanges = subtractSyntaxRanges(
          this.#unavailableClearsScopeRanges,
          claimable,
        )
      }
    }

    return this.paint.admitPrefetch(entry, evicted, keptEntries)
  }

  // Warming never overwrites authoritative scope or contributes copy tokens by itself.
  #admitCompleteWarm(
    range: EditorSyntaxRange,
    isEmptyRange: boolean,
    makeEntry: MakeRangeEntry,
  ): RangeAdmission | null {
    const completeCoverage = this.completeScopeCoverage()
    const claimable = isEmptyRange ? [] : subtractSyntaxRanges([range], completeCoverage)
    if (claimable.length === 0) {
      return null
    }
    const nextEntries: CachedSyntaxRangeEntry[] = []
    let trimmedCopyEligible = false
    for (const existing of this.#rangeEntries) {
      if (!existing.tokensOnly) {
        nextEntries.push(existing)
        continue
      }
      const nextTokenOwned = subtractSyntaxRanges(existing.tokenOwnedRanges, claimable)
      const changed =
        nextTokenOwned.length !== existing.tokenOwnedRanges.length ||
        nextTokenOwned.some(
          (item, index) => !sameSyntaxRange(item, existing.tokenOwnedRanges[index]!),
        )
      if (changed && existing.copyEligible) trimmedCopyEligible = true
      if (nextTokenOwned.length === 0 && existing.range.endIndex > existing.range.startIndex) {
        continue
      }
      nextEntries.push(changed ? { ...existing, tokenOwnedRanges: nextTokenOwned } : existing)
    }
    const entry = makeEntry(claimable, claimable)
    nextEntries.push(entry)
    this.#rangeEntries = nextEntries
    this.#unavailableRanges = subtractSyntaxRanges(this.#unavailableRanges, claimable)
    this.#unavailableClearsScopeRanges = subtractSyntaxRanges(
      this.#unavailableClearsScopeRanges,
      claimable,
    )

    return this.paint.admitWarm(entry, nextEntries, trimmedCopyEligible)
  }

  #admitProvisionalWarm(
    range: EditorSyntaxRange,
    isEmptyRange: boolean,
    makeEntry: MakeRangeEntry,
  ): RangeAdmission | null {
    const covered = this.tokenCoverage()
    const claimable = isEmptyRange ? [] : subtractSyntaxRanges([range], covered)
    if (claimable.length === 0) {
      return null
    }
    const entry = makeEntry(claimable, [])
    this.#rangeEntries = this.#rangeEntries.concat(entry)
    return this.paint.admitWarm(entry, this.#rangeEntries, false)
  }

  #publishUnavailableRecords(range: EditorSyntaxRange, configurationGeneration: number): void {
    this.#deactivateAuthoritativeRecords()
    this.#rangeScopeOwners = []
    this.#currentBrackets = []
    this.#currentInjections = []
    this.#publishedScope = { kind: 'range', range, degraded: true, unavailable: true }
    if (this.#unavailableRecordsClearsScope) {
      this.options.clearSyntaxFolds()
      this.options.setSyntaxCaptures?.([], undefined, { reason: 'structural', degraded: true })
    }
    this.#settleDegradedHighlight(configurationGeneration)
  }

  reconcileViewportScope(
    visibleRange: EditorSyntaxRange,
    options: {
      readonly configurationGeneration: number
    },
  ): ReconcileViewportResult {
    if (
      this.revision.state.kind !== DocumentParseStateKind.parsed ||
      this.revision.state.mode !== EditorSyntaxMode.range
    ) {
      return { kind: ReconcileViewportKind.incomplete }
    }

    if (this.#rangeCoveredByComplete(visibleRange)) {
      return this.#reconcileCompleteViewport(visibleRange, options.configurationGeneration)
    }

    // Terminal degradation settles the viewport only when complete and unavailable strips cover it.
    if (this.rangeCoveredBySettled(visibleRange)) {
      const clearsScope =
        visibleRange.endIndex <= visibleRange.startIndex
          ? this.#unavailableEmptyClearsScope &&
            this.#unavailableEmptyRange !== null &&
            sameSyntaxRange(this.#unavailableEmptyRange, visibleRange)
          : syntaxRangeListsIntersect(this.#unavailableClearsScopeRanges, [visibleRange])
      this.#deactivateAuthoritativeRecords()
      this.#rangeScopeOwners = []
      this.#currentBrackets = []
      this.#currentInjections = []
      this.#publishedScope = {
        kind: 'range',
        range: visibleRange,
        degraded: true,
        unavailable: true,
      }
      if (clearsScope) {
        this.options.clearSyntaxFolds()
        this.options.setSyntaxCaptures?.([], undefined, { reason: 'structural', degraded: true })
      }
      this.#settleDegradedHighlight(options.configurationGeneration)
      return { kind: ReconcileViewportKind.settledDegraded }
    }

    return { kind: ReconcileViewportKind.incomplete }
  }

  #reconcileCompleteViewport(
    visibleRange: EditorSyntaxRange,
    configurationGeneration: number,
  ): ReconcileViewportResult {
    const composed = composeViewportScope(this.#rangeEntries, visibleRange, {
      consumesRecords: this.#consumesSyntaxRecords(),
      needsSyntaxCaptures: () => this.options.needsSyntaxCaptures?.() ?? false,
    })
    if (composed.kind === ViewportCompositionKind.needsAuthoritativeRecordsQuery) {
      if (this.hasAuthoritativeRecordsFor(visibleRange)) {
        const authoritative = this.#authoritativeRecords!
        const republished = !authoritative.active
        if (republished) this.#applyAuthoritativeRecords(authoritative)
        const degraded = authoritative.result.degraded !== null
        this.#publishedScope = {
          kind: 'range',
          range: visibleRange,
          degraded,
          unavailable: false,
        }
        return {
          kind: ReconcileViewportKind.settled,
          degraded,
          contributors: this.#rangeEntries.filter((entry) => !entry.tokensOnly),
          promoted: false,
          scopeChanged: republished,
        }
      }
      if (!this.#isRecordsUnavailableFor(visibleRange)) return composed
      this.#publishUnavailableRecords(visibleRange, configurationGeneration)
      return { kind: ReconcileViewportKind.settledDegraded }
    }

    // Viewport-settled promotion: any prefetch/warm contributor that settled the viewport is
    // promoted to `visible` (for prefetches) and `copyEligible = true`.
    const promotedMap = new Map<CachedSyntaxRangeEntry, CachedSyntaxRangeEntry>()
    let entriesChanged = false
    const nextEntries = this.#rangeEntries.map((entry) => {
      if (!composed.contributors.includes(entry)) return entry
      const nextSource = entry.source === EditorSyntaxLoadSource.prefetch ? 'visible' : entry.source
      if (nextSource === entry.source && entry.copyEligible) return entry
      entriesChanged = true
      const promoted: CachedSyntaxRangeEntry = {
        ...entry,
        source: nextSource,
        copyEligible: true,
      }
      promotedMap.set(entry, promoted)
      return promoted
    })
    if (entriesChanged) this.#rangeEntries = nextEntries
    const finalContributors = composed.contributors.map((entry) => promotedMap.get(entry) ?? entry)

    if (this.hasAuthoritativeRecordsFor(visibleRange)) {
      return this.#reconcileWithAuthoritativeRecords(
        visibleRange,
        finalContributors,
        composed.degraded,
        entriesChanged,
      )
    }

    const sole = finalContributors[0]
    const unsupersededSole =
      finalContributors.length === 1 &&
      sole !== undefined &&
      (visibleRange.endIndex <= visibleRange.startIndex ||
        sameSyntaxRanges(sole.scopeOwnedRanges, [sole.range]))
    const sameSingleOwner =
      !entriesChanged &&
      unsupersededSole &&
      this.#rangeScopeOwners.length === 1 &&
      this.#rangeScopeOwners[0] === sole &&
      this.#publishedScope?.kind === EditorSyntaxMode.range &&
      !this.#publishedScope.unavailable &&
      this.#publishedScope.degraded === composed.degraded

    this.#publishedScope = {
      kind: 'range',
      range: visibleRange,
      degraded: composed.degraded,
      unavailable: false,
    }
    if (!sameSingleOwner) {
      this.#deactivateAuthoritativeRecords()
      this.#rangeScopeOwners = finalContributors
      const retainedRange =
        unsupersededSole && sole
          ? { start: sole.range.startIndex, end: sole.range.endIndex }
          : { start: visibleRange.startIndex, end: visibleRange.endIndex }
      this.#currentBrackets = composed.brackets
      this.#currentInjections = composed.injections
      this.options.setSyntaxFolds(composed.folds)
      this.options.setSyntaxCaptures?.(composed.captures, composed.records, {
        reason: 'structural',
        retainedRange,
        degraded: composed.degraded,
      })
    }
    return {
      kind: ReconcileViewportKind.settled,
      degraded: composed.degraded,
      contributors: finalContributors,
      promoted: entriesChanged,
      scopeChanged: !sameSingleOwner,
    }
  }

  #reconcileWithAuthoritativeRecords(
    visibleRange: EditorSyntaxRange,
    contributors: readonly CachedSyntaxRangeEntry[],
    composedDegraded: boolean,
    promoted: boolean,
  ): ReconcileViewportResult {
    const authoritative = this.#authoritativeRecords!
    const degraded = composedDegraded || authoritative.result.degraded !== null
    const republished = !authoritative.active
    if (republished) this.#applyAuthoritativeRecords(authoritative)
    this.#publishedScope = {
      kind: 'range',
      range: visibleRange,
      degraded,
      unavailable: false,
    }
    return {
      kind: ReconcileViewportKind.settled,
      degraded,
      contributors,
      promoted,
      scopeChanged: republished,
    }
  }

  #settleDegradedHighlight(configurationGeneration: number): void {
    if (!this.highlighter.active) {
      this.highlighter.commit(
        'degraded',
        () => this.options.notifyViewUpdate(),
        configurationGeneration,
      )
      return
    }
    if (this.publication.pendingReplacementMatches('syntax', configurationGeneration)) {
      this.highlighter.commit(
        this.publication.lastTerminalStatus ?? 'painted',
        () => this.paint.setTokens(this.publication.tokens, false),
        configurationGeneration,
      )
    }
  }

  #isRecordsUnavailableFor(range: EditorSyntaxRange): boolean {
    const marker = this.#unavailableRecordsRange
    if (!marker) return false
    if (range.endIndex <= range.startIndex) return sameSyntaxRange(marker, range)
    return syntaxRangeCoverage(range, [marker]) === SyntaxRangeCoverage.full
  }

  #consumesSyntaxRecords(): boolean {
    return this.options.setSyntaxCaptures !== undefined
  }

  hasAuthoritativeRecordsFor(range: EditorSyntaxRange): boolean {
    const published = this.#authoritativeRecords
    if (!published) return false
    if (published.contentVersion !== this.publication.contentVersion) return false
    if (published.parseGeneration !== this.revision.generation) return false
    if (range.endIndex <= range.startIndex) return sameSyntaxRange(published.range, range)
    return syntaxRangeCoverage(range, [published.range]) === SyntaxRangeCoverage.full
  }

  #deactivateAuthoritativeRecords(): void {
    if (this.#authoritativeRecords) this.#authoritativeRecords.active = false
  }

  #applyAuthoritativeRecords(record: AuthoritativeRecordsEntry): void {
    record.active = true
    this.#rangeScopeOwners = []
    this.#currentBrackets = record.result.brackets
    this.#currentInjections = record.result.injections
    this.options.setSyntaxFolds(record.result.folds)
    this.options.setSyntaxCaptures?.(record.result.captures, record.result.records, {
      reason: 'structural',
      retainedRange: { start: record.range.startIndex, end: record.range.endIndex },
      degraded: record.result.degraded !== null,
    })
  }

  publishStructuralRecords(range: EditorSyntaxRange, result: EditorSyntaxResult): void {
    const record = {
      contentVersion: this.publication.contentVersion,
      parseGeneration: this.revision.generation,
      range,
      result,
      active: true,
    }
    this.#authoritativeRecords = record
    this.#unavailableRecordsRange = null
    this.#unavailableRecordsClearsScope = false
    this.#applyAuthoritativeRecords(record)
  }

  needsAuthoritativeRecordsQuery(visibleRange: EditorSyntaxRange): boolean {
    if (!this.#consumesSyntaxRecords()) return false
    if (this.hasAuthoritativeRecordsFor(visibleRange)) return false
    if (this.#isRecordsUnavailableFor(visibleRange)) return false
    if (this.revision.state.kind === DocumentParseStateKind.error) return false
    return entriesNeedAuthoritativeRecordsQuery(visibleRange, this.#rangeEntries)
  }

  entriesNeedAuthoritativeRecordsQuery(
    visibleRange: EditorSyntaxRange,
    entries: readonly CachedSyntaxRangeEntry[] = this.#rangeEntries,
  ): boolean {
    return (
      this.#consumesSyntaxRecords() && entriesNeedAuthoritativeRecordsQuery(visibleRange, entries)
    )
  }

  nextRequiredVisibleRange(range: EditorSyntaxRange): EditorSyntaxRange | null {
    if (this.needsAuthoritativeRecordsQuery(range)) return range

    const isEmpty = range.endIndex <= range.startIndex
    if (isEmpty) {
      if (this.#hasCompleteEmptyEntry(range)) return null
      if (this.#unavailableEmptyRange && sameSyntaxRange(this.#unavailableEmptyRange, range)) {
        return null
      }
      if (
        this.#rangeEntries.some(
          (entry) =>
            entry.tokensOnly &&
            !entry.firstRows &&
            entry.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial &&
            !isTerminalIncompleteSyntaxResult(entry.result) &&
            sameSyntaxRange(entry.range, range),
        )
      ) {
        return null
      }
      return range
    }

    const covered = mergeSyntaxRanges(
      this.#settledCoverage().concat(this.#provisionalPartialCoverage()),
    )
    return firstUncoveredSyntaxRange(range, covered)
  }

  #provisionalPartialCoverage(): readonly EditorSyntaxRange[] {
    const ranges: EditorSyntaxRange[] = []
    for (const entry of this.#rangeEntries) {
      if (!entry.tokensOnly || entry.firstRows) continue
      if (entry.result.projection.analysis?.kind !== EditorSyntaxAnalysisKind.partial) continue
      if (isTerminalIncompleteSyntaxResult(entry.result)) continue
      for (const owned of entry.tokenOwnedRanges) ranges.push(owned)
    }
    return mergeSyntaxRanges(ranges)
  }

  completeScopeCoverage(
    entries: readonly CachedSyntaxRangeEntry[] = this.#rangeEntries,
  ): readonly EditorSyntaxRange[] {
    const ranges: EditorSyntaxRange[] = []
    for (const entry of entries) {
      if (entry.tokensOnly) continue
      for (const owned of entry.scopeOwnedRanges) ranges.push(owned)
    }
    return mergeSyntaxRanges(ranges)
  }

  tokenCoverage(): readonly EditorSyntaxRange[] {
    return tokenCoverage(this.#rangeEntries)
  }

  #settledCoverage(): readonly EditorSyntaxRange[] {
    return mergeSyntaxRanges(this.completeScopeCoverage().concat(this.#unavailableRanges))
  }

  #hasCompleteEmptyEntry(range: EditorSyntaxRange): boolean {
    return this.#rangeEntries.some(
      (entry) => !entry.tokensOnly && sameSyntaxRange(entry.range, range),
    )
  }

  #hasAnyEmptyEntry(range: EditorSyntaxRange): boolean {
    return this.#rangeEntries.some((entry) => sameSyntaxRange(entry.range, range))
  }

  #rangeCoveredByComplete(range: EditorSyntaxRange): boolean {
    if (range.endIndex <= range.startIndex) return this.#hasCompleteEmptyEntry(range)
    return syntaxRangeCoverage(range, this.completeScopeCoverage()) === SyntaxRangeCoverage.full
  }

  rangeCoveredBySettled(range: EditorSyntaxRange): boolean {
    if (range.endIndex <= range.startIndex) {
      return (
        this.#hasCompleteEmptyEntry(range) ||
        (this.#unavailableEmptyRange !== null &&
          sameSyntaxRange(this.#unavailableEmptyRange, range))
      )
    }
    return syntaxRangeCoverage(range, this.#settledCoverage()) === SyntaxRangeCoverage.full
  }

  rangeCoveredByTokens(range: EditorSyntaxRange): boolean {
    if (range.endIndex <= range.startIndex) return this.#hasAnyEmptyEntry(range)
    // Saved colors must never suppress the worker request for missing structural facts.
    if (
      this.#rangeEntries.some(
        (entry) =>
          entry.source === HistorySource &&
          syntaxRangeListsIntersect(entry.tokenOwnedRanges, [range]),
      )
    )
      return false
    return syntaxRangeCoverage(range, this.tokenCoverage()) === SyntaxRangeCoverage.full
  }

  #rangeIntersectsTokens(range: EditorSyntaxRange): boolean {
    if (range.endIndex <= range.startIndex) return this.#hasAnyEmptyEntry(range)
    return syntaxRangeCoverage(range, this.tokenCoverage()) !== SyntaxRangeCoverage.none
  }

  acceptSyntaxDocument(
    guard: RequestGuard,
    parseId: number | null,
    mode: 'full' | 'range',
    parseKind: 'full' | 'partial',
    fullResult: EditorSyntaxResult | null,
    promotedEntries: readonly CachedSyntaxRangeEntry[],
  ): void {
    this.#carriedEntries = null
    if (!this.revision.acceptParse(guard, parseId, mode, parseKind, fullResult)) return

    this.#recent.clear()
    const previousEntries = this.#rangeEntries
    this.#publishedScope = null
    this.clearUnavailable()
    this.#rangeScopeOwners = []
    this.#rangeEntries = promotedEntries

    this.paint.acceptParse(previousEntries, promotedEntries, mode)
  }

  pruneDegradedAndPartialRangeEntries(): void {
    const previousEntries = this.#rangeEntries
    const kept = previousEntries.filter(
      (entry) => entry.result.degraded === null && !entry.tokensOnly,
    )
    if (kept.length === previousEntries.length) return
    const keptSet = new Set(kept)
    this.#rangeEntries = kept
    this.#lastRangeTrim = null
    if (this.#rangeScopeOwners.some((owner) => !keptSet.has(owner))) {
      this.#rangeScopeOwners = this.#rangeScopeOwners.filter((owner) => keptSet.has(owner))
      this.#publishedScope = null
    } else if (this.#publishedScope?.degraded) {
      this.#publishedScope = null
    }
    const snapshot = this.options.getSession()?.getTextSnapshot() ?? null
    if (this.paint.evict(kept, snapshot)) {
      this.publication.publishTokens()
    }
  }

  clearRangeCacheForThemeReplacement(): void {
    this.#recent.clear()
    this.#lastRangeTrim = null
    this.#rangeScopeOwners = []
    this.#rangeEntries = []
    this.#carriedEntries = null
    this.clearUnavailable()
  }

  clearSyntaxRangeCache(carryPaint = false): void {
    this.#recent.clear()
    this.#lastRangeTrim = null
    this.revision.forgetAcceptedParse()
    this.paint.clear(this.isDisposed(), carryPaint ? this.#rangeEntries : undefined)
    this.#rangeScopeOwners = []
    this.#publishedScope = null
    this.#authoritativeRecords = null
    this.#rangeEntries = []
    this.#carriedEntries = null
    this.clearUnavailable()
  }

  invalidateFrameDemand(): void {
    this.#lastFrameDemand = null
    this.#lastRangeTrim = null
  }

  acceptEdit(change: DocumentSessionChange): void {
    this.#recent.clear()
    this.#publishedScope = null
    this.#authoritativeRecords = null
    this.clearUnavailable()
    // Immediately clear stale pre-edit brackets and injections while reanalysis is in flight.
    this.#currentBrackets = []
    this.#currentInjections = []

    // Preserve the earliest accepted parse's complete entries across rapid edits so incremental
    // promotion replays every intervening parse step once parsing catches up.
    if (
      this.#carriedEntries === null &&
      this.revision.state.kind === DocumentParseStateKind.parsed &&
      this.revision.state.mode === EditorSyntaxMode.range
    ) {
      const complete = this.#rangeEntries.filter((entry) => !entry.tokensOnly)
      if (complete.length > 0) {
        this.#carriedEntries = {
          parseId: this.revision.state.parseId,
          entries: complete,
        }
      }
    }

    this.paint.acceptEdit(change, this.#rangeEntries)
    this.#rangeEntries = []
    this.#rangeScopeOwners = []
  }

  resetFrameDemand(): void {
    this.#recent.clear()
    this.#lastFrameDemand = null
  }

  clearBracketAndInjectionFacts(): void {
    this.#deactivateAuthoritativeRecords()
    this.#rangeScopeOwners = []
    this.#currentBrackets = []
    this.#currentInjections = []
  }

  clearUnavailable(): void {
    this.#unavailableRanges = []
    this.#unavailableClearsScopeRanges = []
    this.#unavailableEmptyRange = null
    this.#unavailableEmptyClearsScope = false
    this.#unavailableRecordsRange = null
    this.#unavailableRecordsClearsScope = false
  }

  forgetCarriedRanges(): void {
    this.#carriedEntries = null
  }

  markUnavailableRecords(range: EditorSyntaxRange, clearsScope: boolean): void {
    this.#unavailableRecordsRange = range
    this.#unavailableRecordsClearsScope = clearsScope
  }

  applyRequiredRangeFailure(
    requestRange: EditorSyntaxRange,
    { gaps, emptyGap, recordsGap }: RangeGaps,
    preserveProvisionalPaint: boolean,
  ): EditorSyntaxRange | null {
    for (const gap of gaps) {
      this.#unavailableRanges = appendCachedSyntaxRange(this.#unavailableRanges, gap)
      if (!preserveProvisionalPaint) {
        this.#unavailableClearsScopeRanges = appendCachedSyntaxRange(
          this.#unavailableClearsScopeRanges,
          gap,
        )
      }
    }
    if (emptyGap) {
      this.#unavailableEmptyRange = requestRange
      if (!preserveProvisionalPaint) this.#unavailableEmptyClearsScope = true
    }
    if (!preserveProvisionalPaint && (gaps.length > 0 || emptyGap)) {
      this.#removeProvisionalCoverage(requestRange, gaps, emptyGap)
    }
    const visibleRange = this.options.getVisibleSyntaxRange()
    if (recordsGap && visibleRange) {
      this.#unavailableRecordsRange = visibleRange
      this.#unavailableRecordsClearsScope = !preserveProvisionalPaint
    }

    return visibleRange
  }

  #removeProvisionalCoverage(
    requestRange: EditorSyntaxRange,
    gaps: readonly EditorSyntaxRange[],
    emptyGap: boolean,
  ): void {
    const nextEntries: CachedSyntaxRangeEntry[] = []
    let entriesChanged = false
    for (const existing of this.#rangeEntries) {
      if (!existing.tokensOnly) {
        nextEntries.push(existing)
        continue
      }
      if (
        emptyGap &&
        existing.range.endIndex <= existing.range.startIndex &&
        sameSyntaxRange(existing.range, requestRange)
      ) {
        entriesChanged = true
        continue
      }
      if (gaps.length === 0) {
        nextEntries.push(existing)
        continue
      }
      const nextTokenOwned = subtractSyntaxRanges(existing.tokenOwnedRanges, gaps)
      if (
        nextTokenOwned.length === existing.tokenOwnedRanges.length &&
        nextTokenOwned.every((item, index) =>
          sameSyntaxRange(item, existing.tokenOwnedRanges[index]!),
        )
      ) {
        nextEntries.push(existing)
        continue
      }
      entriesChanged = true
      if (nextTokenOwned.length === 0 && existing.range.endIndex > existing.range.startIndex) {
        continue
      }
      nextEntries.push({ ...existing, tokenOwnedRanges: nextTokenOwned })
    }
    if (entriesChanged) {
      this.#rangeEntries = nextEntries
      this.#lastRangeTrim = null
    }

    if (!this.highlighter.active) {
      const snapshot = this.options.getSession()?.getTextSnapshot() ?? null
      if (gaps.length > 0) this.paint.paintAfterRangeGaps(this.#rangeEntries, snapshot)
      if (
        this.publication.copyOwner !== CopyTokenOwner.external &&
        (gaps.length > 0 || entriesChanged)
      ) {
        this.paint.compactRangeCopyStore(
          this.#rangeEntries,
          this.publication.tokens,
          this.paint.ownsRange(snapshot),
        )
      }
    }
  }

  publishFullScope(result: EditorSyntaxResult, partial: boolean, degraded: boolean): void {
    if (!partial) {
      this.#deactivateAuthoritativeRecords()
      this.#rangeEntries = []
      this.#rangeScopeOwners = []
      this.#currentBrackets = result.brackets
      this.#currentInjections = result.injections
      this.#publishedScope = { kind: 'full', degraded }
      this.options.setSyntaxFolds(result.folds)
      const length = this.options.getSession()?.getSnapshot().length
      this.options.setSyntaxCaptures?.(result.captures, result.records, {
        reason: 'structural',
        retainedRange: !degraded && length !== undefined ? { start: 0, end: length } : undefined,
        degraded,
      })
    } else if (degraded) {
      this.#publishedScope = { kind: 'full', degraded: true }
    }
  }

  markFullScopeDegraded(): void {
    this.#publishedScope = { kind: 'full', degraded: true }
    this.clearBracketAndInjectionFacts()
  }

  clearScope(): void {
    this.#deactivateAuthoritativeRecords()
    this.#publishedScope = null
    this.#rangeScopeOwners = []
    this.clearBracketAndInjectionFacts()
  }

  settleReconciledHighlight(
    reconciled: Extract<ReconcileViewportResult, { kind: typeof ReconcileViewportKind.settled }>,
    status: SettledHighlightStatus,
    configurationGeneration: number,
  ): void {
    this.paint.settleReconciledHighlight(
      this.#rangeEntries,
      reconciled,
      status,
      configurationGeneration,
    )
  }

  publishPromotedTokens(
    reconciled: Extract<ReconcileViewportResult, { kind: typeof ReconcileViewportKind.settled }>,
    configurationGeneration: number,
  ): void {
    this.paint.publishPromotedTokens(this.#rangeEntries, reconciled, configurationGeneration)
  }

  duringPublication(publish: () => boolean): boolean {
    this.#applyingRenderData = true
    try {
      return publish()
    } finally {
      this.#applyingRenderData = false
      this.options.notifyViewUpdate()
    }
  }

  get applyingRenderData(): boolean {
    return this.#applyingRenderData
  }

  get degraded(): boolean {
    return this.#publishedScope?.degraded === true
  }

  get unavailable(): boolean {
    return this.#publishedScope?.kind === EditorSyntaxMode.range && this.#publishedScope.unavailable
  }
}
