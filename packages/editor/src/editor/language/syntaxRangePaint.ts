import {
  type DocumentSessionChange,
  type DocumentTextSnapshot,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  EditorTokenStore,
  toEditorTokenStore,
} from '@singapore-editor/core'
import {
  compactSyntaxRangeTokens,
  mergeSyntaxRanges,
  mergeTokensOnStrips,
  projectRangesThroughEdits,
  sameSyntaxRange,
  subtractSyntaxRanges,
  syntaxRangeListsIntersect,
} from '@singapore-editor/core/internals'
import type { CopyTokenOwner, SettledHighlightStatus, SyntaxPublication } from './syntaxPublication'
import type { CachedSyntaxRangeEntry } from './syntaxRangeCache'
import type { SyntaxHighlighter } from './syntaxHighlighter'
import type { SyntaxHostOptions } from './syntaxControllerTypes'
import { EditorSyntaxMode, EditorSyntaxLoadSource } from './syntaxControllerTypes'

export type RangeAdmission = {
  readonly entry: CachedSyntaxRangeEntry
  readonly copyStoreChanged: boolean
  readonly primaryCopyContributor: CachedSyntaxRangeEntry | null
}

export const ReconcileViewportKind = {
  settled: 'settled',
  settledDegraded: 'settled-degraded',
  needsAuthoritativeRecordsQuery: 'needs-authoritative-records-query',
  incomplete: 'incomplete',
} as const

export type ReconcileViewportResult =
  | {
      readonly kind: 'settled'
      readonly degraded: boolean
      readonly contributors: readonly CachedSyntaxRangeEntry[]
      readonly promoted: boolean
      readonly scopeChanged: boolean
    }
  | { readonly kind: 'settled-degraded' }
  | { readonly kind: 'needs-authoritative-records-query' }
  | { readonly kind: 'incomplete' }
export function tokenCoverage(
  entries: readonly CachedSyntaxRangeEntry[],
): readonly EditorSyntaxRange[] {
  const ranges: EditorSyntaxRange[] = []
  for (const entry of entries) {
    for (const owned of entry.tokenOwnedRanges) ranges.push(owned)
  }
  return mergeSyntaxRanges(ranges)
}

type RangePaintHost = Pick<SyntaxHostOptions, 'getVisibleSyntaxRange' | 'getSession'>

export class SyntaxRangePaint {
  #preparedInitialTokensInstalled = false
  #rangeTokenOwner: {
    readonly store: EditorTokenStore
    readonly snapshot: DocumentTextSnapshot
  } | null = null
  #pendingUnownedStrips: readonly EditorSyntaxRange[] = []
  #projectedRangeTokens: EditorTokenStore | null = null
  #awaitingProjectedEditTokens = false
  #rangeCopyTokens = EditorTokenStore.empty()
  private rangeCopyOwner: {
    readonly store: EditorTokenStore
    readonly contributor: CachedSyntaxRangeEntry
  } | null = null

  constructor(
    private readonly options: RangePaintHost,
    private readonly publication: SyntaxPublication,
    private readonly highlighter: Pick<SyntaxHighlighter, 'active' | 'commit'>,
  ) {}

  get copyContributor(): CachedSyntaxRangeEntry | null {
    return this.rangeCopyOwner?.store === this.publication.copyTokens
      ? this.rangeCopyOwner.contributor
      : null
  }

  ownsRange(snapshot: DocumentTextSnapshot | null): boolean {
    return (
      snapshot !== null &&
      this.#rangeTokenOwner?.store === this.publication.tokens &&
      this.#rangeTokenOwner.snapshot === snapshot
    )
  }

  evict(
    kept: readonly CachedSyntaxRangeEntry[],
    previous: readonly CachedSyntaxRangeEntry[],
    retained: ReadonlySet<CachedSyntaxRangeEntry>,
    snapshot: DocumentTextSnapshot | null,
  ): boolean {
    if (this.highlighter.active) return false
    const rangeOwned = snapshot !== null && this.ownsRange(snapshot)
    let replaced = false
    if (rangeOwned) {
      const tokens = compactSyntaxRangeTokens(this.publication.tokens, tokenCoverage(kept))
      this.publication.stageTokens(tokens)
      this.#rangeTokenOwner = { store: tokens, snapshot }
      replaced = true
    } else {
      const strips = tokenCoverage(previous.filter((entry) => !retained.has(entry)))
      if (strips.length > 0) {
        const fallback = this.publication.externalTokensFor(snapshot)
        this.publication.stageTokens(mergeTokensOnStrips(this.publication.tokens, fallback, strips))
        replaced = true
      }
    }
    if (this.publication.copyOwner === 'range') {
      this.compactRangeCopyStore(kept, this.publication.tokens, rangeOwned)
    }
    return replaced
  }

  acceptEdit(change: DocumentSessionChange, entries: readonly CachedSyntaxRangeEntry[]): void {
    const hadRangeOwnedPaint =
      !this.highlighter.active &&
      (this.#rangeTokenOwner?.store === this.publication.tokens ||
        (this.#projectedRangeTokens !== null &&
          this.#projectedRangeTokens === this.publication.tokens))
    if (!this.highlighter.active && !hadRangeOwnedPaint) {
      const priorStrips = mergeSyntaxRanges(
        tokenCoverage(entries).concat(this.#pendingUnownedStrips),
      )
      this.#pendingUnownedStrips =
        priorStrips.length > 0
          ? projectRangesThroughEdits(priorStrips, change.edits, change.textSnapshot.length)
          : []
      this.publication.projectExternalBaseTokens(change)
    } else {
      this.#pendingUnownedStrips = []
      this.publication.clearExternalBaseTokens()
    }
    this.rangeCopyOwner = null
    this.#rangeTokenOwner = null
    this.#projectedRangeTokens = hadRangeOwnedPaint ? this.publication.tokens : null
    this.#awaitingProjectedEditTokens = hadRangeOwnedPaint
    this.#rangeCopyTokens = EditorTokenStore.empty()
    if (!this.highlighter.active) this.publication.setCopyOwner('none')
  }

  acceptParse(
    previousEntries: readonly CachedSyntaxRangeEntry[],
    promotedEntries: readonly CachedSyntaxRangeEntry[],
    mode: 'full' | 'range',
  ): void {
    if (this.highlighter.active || mode !== EditorSyntaxMode.range) return
    const snapshot = this.options.getSession()?.getTextSnapshot() ?? null
    const ownsProjectedPaint =
      this.#projectedRangeTokens !== null && this.#projectedRangeTokens === this.publication.tokens
    const canOwnRanges =
      this.publication.copyOwner !== 'external' &&
      (this.#rangeTokenOwner?.store === this.publication.tokens ||
        ownsProjectedPaint ||
        this.publication.tokens.length === 0)
    const priorUnownedStrips =
      !canOwnRanges && (this.#pendingUnownedStrips.length > 0 || previousEntries.length > 0)
        ? mergeSyntaxRanges(this.#pendingUnownedStrips.concat(tokenCoverage(previousEntries)))
        : []
    if (promotedEntries.length > 0) {
      this.#acceptPromotedRangeTokens(promotedEntries, snapshot, canOwnRanges, priorUnownedStrips)
      return
    }

    if (!canOwnRanges && priorUnownedStrips.length > 0) {
      const fallback = this.publication.externalTokensFor(snapshot)
      this.publication.stageTokens(
        mergeTokensOnStrips(this.publication.tokens, fallback, priorUnownedStrips),
      )
      this.#pendingUnownedStrips = []
      this.#clearCopyAfterRangeParse()
      this.publication.publishTokens()
      return
    }

    this.#pendingUnownedStrips = []
    if (previousEntries.length === 0) return
    this.#clearCopyAfterRangeParse()
    if (!canOwnRanges) return
    this.publication.stageTokens(EditorTokenStore.empty())
    this.#rangeTokenOwner = snapshot ? { store: this.publication.tokens, snapshot } : null
    this.#projectedRangeTokens = null
    this.#awaitingProjectedEditTokens = false
    this.publication.publishTokens()
  }

  clear(disposed: boolean): void {
    this.#rangeTokenOwner = null
    this.#projectedRangeTokens = null
    this.#awaitingProjectedEditTokens = false
    this.rangeCopyOwner = null
    this.#rangeCopyTokens = EditorTokenStore.empty()
    if (!disposed && this.publication.copyOwner === 'range') this.publication.setCopyOwner('none')
  }

  setPreparedOwnership(
    tokens: EditorTokenStore,
    rangeSnapshot: DocumentTextSnapshot | null,
    hasInitialTokens: boolean,
  ): void {
    this.#rangeTokenOwner = rangeSnapshot ? { store: tokens, snapshot: rangeSnapshot } : null
    this.#preparedInitialTokensInstalled = hasInitialTokens
  }

  repaintCachedTokens(
    reconciled: Extract<ReconcileViewportResult, { kind: 'settled' }>,
    entries: readonly CachedSyntaxRangeEntry[],
    configurationGeneration: number,
  ): boolean {
    const notifyUpdate = reconciled.scopeChanged || reconciled.promoted
    if (!this.highlighter.active) {
      return (
        this.#repaintCachedStructuralTokens(reconciled, entries, configurationGeneration) ||
        notifyUpdate
      )
    }
    this.publication.publishTokens()
    if (this.publication.pendingReplacementMatches('syntax', configurationGeneration)) {
      this.highlighter.commit(
        this.publication.lastTerminalStatus ?? 'painted',
        () => this.setTokens(this.publication.tokens, false),
        configurationGeneration,
      )
      return true
    }
    return notifyUpdate
  }

  #repaintCachedStructuralTokens(
    reconciled: Extract<ReconcileViewportResult, { kind: 'settled' }>,
    entries: readonly CachedSyntaxRangeEntry[],
    configurationGeneration: number,
  ): boolean {
    const status: SettledHighlightStatus = reconciled.degraded ? 'degraded' : 'painted'
    const copyCurrent =
      this.publication.copyOwner === 'range' && this.publication.hasCurrentCopyTokens()
    const needsStatusCommit =
      this.publication.initialHighlightStatus !== status ||
      this.publication.pendingReplacement !== null
    const needsCopyOrStatusUpdate =
      this.publication.copyOwner !== 'external' &&
      (reconciled.promoted || !copyCurrent || needsStatusCommit)
    if (needsCopyOrStatusUpdate) {
      const snapshot = this.options.getSession()?.getTextSnapshot() ?? null
      const primary = reconciled.contributors[0] ?? this.#primaryCopyContributor(entries)
      const nextCopyTokens =
        reconciled.promoted || !copyCurrent
          ? this.#rebuildRangeCopyTokens(entries, this.publication.tokens)
          : this.#rangeCopyTokens
      this.#rangeCopyTokens = nextCopyTokens
      this.publication.setCopyOwner('range')
      this.rangeCopyOwner = primary ? { store: nextCopyTokens, contributor: primary } : null
      if (snapshot && this.#rangeTokenOwner?.store === this.publication.tokens) {
        this.#rangeTokenOwner = { store: this.publication.tokens, snapshot }
      }
      if (needsStatusCommit) {
        this.highlighter.commit(
          status,
          () => this.applyTokens(this.publication.tokens, true, nextCopyTokens, 'range'),
          configurationGeneration,
        )
      } else {
        this.applyTokens(this.publication.tokens, true, nextCopyTokens, 'range')
      }
      return true
    }
    if (this.publication.copyOwner === 'external' && needsStatusCommit) {
      this.highlighter.commit(
        status,
        () => this.publication.publishTokens(),
        configurationGeneration,
      )
      return true
    }
    this.publication.publishTokens()
    return false
  }

  #canOwnRange(entry: CachedSyntaxRangeEntry): boolean {
    return (
      this.#rangeTokenOwner?.store === this.publication.tokens ||
      (this.#projectedRangeTokens !== null &&
        this.#projectedRangeTokens === this.publication.tokens) ||
      this.publication.tokens.length === 0 ||
      (entry.range.startIndex === 0 && entry.range.endIndex >= entry.snapshot.length)
    )
  }

  #setRangeTokenOwner(
    store: EditorTokenStore,
    snapshot: DocumentTextSnapshot,
    canOwnRanges: boolean,
  ): void {
    this.#rangeTokenOwner = canOwnRanges ? { store, snapshot } : null
    if (canOwnRanges) {
      this.#projectedRangeTokens = null
      this.#awaitingProjectedEditTokens = false
    }
  }

  #admittedWithoutCopyChange(
    entry: CachedSyntaxRangeEntry,
    primaryCopyContributor = this.rangeCopyOwner?.contributor ?? null,
  ): RangeAdmission {
    return { entry, copyStoreChanged: false, primaryCopyContributor }
  }

  admitCompleteVisible(
    entry: CachedSyntaxRangeEntry,
    entries: readonly CachedSyntaxRangeEntry[],
  ): RangeAdmission {
    if (this.highlighter.active) return this.#admittedWithoutCopyChange(entry, null)
    const canOwnRanges = this.#canOwnRange(entry)
    const owned = entry.tokenOwnedRanges
    const previousTokens = this.publication.tokens
    const singleRangeOwned =
      entries.length === 1 && canOwnRanges && entry.range.endIndex > entry.range.startIndex
    const nextTokens = mergeTokensOnStrips(
      singleRangeOwned ? EditorTokenStore.empty() : previousTokens,
      entry.tokens,
      owned,
    )
    this.publication.stageTokens(nextTokens)
    this.#setRangeTokenOwner(nextTokens, entry.snapshot, canOwnRanges)
    if (this.publication.copyOwner === 'external')
      return this.#admittedWithoutCopyChange(entry, null)

    const baseCopyTokens =
      this.publication.copyOwner === 'range' ? this.#rangeCopyTokens : EditorTokenStore.empty()
    const allCopyEligible = entries.every((item) => item.copyEligible)
    this.#rangeCopyTokens =
      allCopyEligible &&
      canOwnRanges &&
      (singleRangeOwned ||
        (this.publication.copyOwner === 'range' && baseCopyTokens === previousTokens))
        ? nextTokens
        : mergeTokensOnStrips(baseCopyTokens, entry.tokens, owned)
    this.publication.setCopyOwner('range')
    return { entry, copyStoreChanged: true, primaryCopyContributor: entry }
  }

  admitPartialVisible(
    entry: CachedSyntaxRangeEntry,
    entries: readonly CachedSyntaxRangeEntry[],
  ): RangeAdmission {
    if (this.highlighter.active) return this.#admittedWithoutCopyChange(entry, null)
    const canOwnRanges = this.#canOwnRange(entry)
    const previousTokens = this.publication.tokens
    const claimable = entry.tokenOwnedRanges
    const nextTokens = mergeTokensOnStrips(previousTokens, entry.tokens, claimable)
    this.publication.stageTokens(nextTokens)
    this.#setRangeTokenOwner(nextTokens, entry.snapshot, canOwnRanges)
    if (this.publication.copyOwner === 'external')
      return this.#admittedWithoutCopyChange(entry, null)

    const baseCopyTokens =
      this.publication.copyOwner === 'range' ? this.#rangeCopyTokens : EditorTokenStore.empty()
    const allCopyEligible = entries.every((item) => item.copyEligible)
    this.#rangeCopyTokens =
      allCopyEligible &&
      canOwnRanges &&
      ((entries.length === 1 && previousTokens.length === 0 && baseCopyTokens.length === 0) ||
        (this.publication.copyOwner === 'range' && baseCopyTokens === previousTokens))
        ? nextTokens
        : mergeTokensOnStrips(baseCopyTokens, entry.tokens, claimable)
    this.publication.setCopyOwner('range')
    return { entry, copyStoreChanged: true, primaryCopyContributor: entry }
  }

  admitPrefetch(
    entry: CachedSyntaxRangeEntry,
    evicted: readonly CachedSyntaxRangeEntry[],
    kept: readonly CachedSyntaxRangeEntry[],
  ): RangeAdmission {
    if (this.highlighter.active) return this.#admittedWithoutCopyChange(entry)
    const canOwnRanges = this.#canOwnRange(entry)
    const baseTokens = this.#baseTokensAfterEvictions(evicted, kept, canOwnRanges, entry.snapshot)
    const nextTokens = mergeTokensOnStrips(baseTokens, entry.tokens, entry.tokenOwnedRanges)
    this.publication.stageTokens(nextTokens)
    this.#setRangeTokenOwner(nextTokens, entry.snapshot, canOwnRanges)
    return this.#admitPrefetchCopy(
      entry,
      kept,
      evicted.some((existing) => existing.copyEligible),
    )
  }

  admitWarm(
    entry: CachedSyntaxRangeEntry,
    entries: readonly CachedSyntaxRangeEntry[],
    trimmedCopyEligible: boolean,
  ): RangeAdmission {
    if (this.highlighter.active) return this.#admittedWithoutCopyChange(entry)
    const canOwnRanges = this.#canOwnRange(entry)
    const nextTokens = mergeTokensOnStrips(
      this.publication.tokens,
      entry.tokens,
      entry.tokenOwnedRanges,
    )
    this.publication.stageTokens(nextTokens)
    this.#setRangeTokenOwner(nextTokens, entry.snapshot, canOwnRanges)
    if (!trimmedCopyEligible || this.publication.copyOwner !== 'range')
      return this.#admittedWithoutCopyChange(entry)

    const copyEntries = entries.filter((item) => item.copyEligible)
    const nextCopyTokens = compactSyntaxRangeTokens(
      this.#rangeCopyTokens,
      tokenCoverage(copyEntries),
    )
    const currentContributor = this.rangeCopyOwner?.contributor ?? null
    const primaryCopyContributor =
      currentContributor && copyEntries.includes(currentContributor)
        ? currentContributor
        : this.#primaryCopyContributor(copyEntries)
    this.#rangeCopyTokens = nextCopyTokens
    return { entry, copyStoreChanged: true, primaryCopyContributor }
  }

  compactRangeCopyStore(
    entries: readonly CachedSyntaxRangeEntry[],
    currentTokens: EditorTokenStore,
    rangeOwned: boolean,
  ): void {
    const copyEntries = entries.filter((entry) => entry.copyEligible)
    const allCopyEligible = copyEntries.length === entries.length
    const nextCopyTokens =
      allCopyEligible && rangeOwned
        ? currentTokens
        : compactSyntaxRangeTokens(this.#rangeCopyTokens, tokenCoverage(copyEntries))
    this.#rangeCopyTokens = nextCopyTokens
    const currentContributor = this.rangeCopyOwner?.contributor ?? null
    const nextContributor =
      currentContributor && copyEntries.includes(currentContributor)
        ? currentContributor
        : this.#primaryCopyContributor(copyEntries)
    this.rangeCopyOwner = nextContributor
      ? { store: nextCopyTokens, contributor: nextContributor }
      : null
    this.publication.replaceAcceptedCopyTokens(nextCopyTokens)
  }

  applyTokens(
    tokens: EditorTokenStore,
    current: boolean,
    copyTokens: EditorTokenStore,
    owner: CopyTokenOwner,
  ): void {
    if (this.#rangeTokenOwner?.store !== tokens) this.#rangeTokenOwner = null
    if (current) {
      this.#projectedRangeTokens = null
      this.#awaitingProjectedEditTokens = false
    } else if (this.#awaitingProjectedEditTokens) {
      this.#awaitingProjectedEditTokens = false
      this.#projectedRangeTokens = tokens
    } else if (tokens !== this.publication.tokens) {
      this.#projectedRangeTokens = null
    }
    if (!current || owner !== 'range' || this.rangeCopyOwner?.store !== copyTokens) {
      this.rangeCopyOwner = null
    }
    const previousTokens = this.publication.tokens
    this.publication.setTokens(tokens, current, copyTokens, owner)
    if (current) this.#pendingUnownedStrips = []
    if (this.#preparedInitialTokensInstalled) {
      this.#preparedInitialTokensInstalled = false
      if (tokens === previousTokens) return
    }
    this.publication.publishTokens()
  }

  paintAfterRangeGaps(
    entries: readonly CachedSyntaxRangeEntry[],
    snapshot: DocumentTextSnapshot | null,
    gaps: readonly EditorSyntaxRange[],
  ): void {
    const ownsProjectedPaint =
      this.#projectedRangeTokens !== null && this.#projectedRangeTokens === this.publication.tokens
    const rangeOwned =
      snapshot !== null &&
      this.#rangeTokenOwner?.store === this.publication.tokens &&
      this.#rangeTokenOwner.snapshot === snapshot
    const fallback = this.publication.externalTokensFor(snapshot)
    const nextTokens = this.#tokensAfterRangeGaps(
      entries,
      ownsProjectedPaint,
      rangeOwned,
      fallback,
      gaps,
    )
    if (nextTokens === this.publication.tokens) return
    this.publication.stageTokens(nextTokens)
    if (ownsProjectedPaint || this.#rangeTokenOwner !== null) {
      this.#rangeTokenOwner = snapshot ? { store: nextTokens, snapshot } : null
      this.#projectedRangeTokens = null
      this.#awaitingProjectedEditTokens = false
    }
    this.publication.publishTokens()
  }

  #admitPrefetchCopy(
    entry: CachedSyntaxRangeEntry,
    keptEntries: readonly CachedSyntaxRangeEntry[],
    evictedCopyEligible: boolean,
  ): RangeAdmission {
    let nextCopyContributor = this.rangeCopyOwner?.contributor ?? null
    if (this.publication.copyOwner === 'external') {
      return {
        entry,
        copyStoreChanged: false,
        primaryCopyContributor: nextCopyContributor,
      }
    }

    let copyStoreChanged = false
    let nextCopyTokens = this.#rangeCopyTokens
    if (evictedCopyEligible && this.publication.copyOwner === 'range') {
      const keptCopyEntries = keptEntries.filter((item) => item.copyEligible)
      nextCopyTokens = compactSyntaxRangeTokens(nextCopyTokens, tokenCoverage(keptCopyEntries))
      if (nextCopyContributor && !keptCopyEntries.includes(nextCopyContributor)) {
        nextCopyContributor = this.#primaryCopyContributor(keptCopyEntries)
      }
      copyStoreChanged = true
    }

    if (entry.copyEligible) {
      nextCopyTokens = mergeTokensOnStrips(nextCopyTokens, entry.tokens, entry.tokenOwnedRanges)
      this.publication.setCopyOwner('range')
      nextCopyContributor ??= entry
      copyStoreChanged = true
    }

    if (copyStoreChanged) this.#rangeCopyTokens = nextCopyTokens
    return { entry, copyStoreChanged, primaryCopyContributor: nextCopyContributor }
  }

  paintAfterRangeAdmission(
    admitted: RangeAdmission,
    firstRows: boolean,
    partial: boolean,
    terminalPartial: boolean,
    configurationGeneration: number,
  ): void {
    const entry = admitted.entry

    if (!admitted.copyStoreChanged || this.publication.copyOwner !== 'range') {
      this.publication.publishTokens()
      return
    }

    const copyStore = this.#rangeCopyTokens
    this.rangeCopyOwner = admitted.primaryCopyContributor
      ? { store: copyStore, contributor: admitted.primaryCopyContributor }
      : null
    // Record provenance before the first-row paint. The visible result settles readiness.
    if (firstRows) {
      this.#paintAheadOfSettlement(
        () => this.applyTokens(this.publication.tokens, true, copyStore, 'range'),
        configurationGeneration,
      )
      return
    }
    if (
      !partial &&
      !terminalPartial &&
      !this.publication.hasCurrentCopyTokens() &&
      !entry.copyEligible
    ) {
      this.publication.publishTokens()
      return
    }
    this.applyTokens(this.publication.tokens, true, copyStore, 'range')
  }

  settleReconciledHighlight(
    entries: readonly CachedSyntaxRangeEntry[],
    reconciled: Extract<ReconcileViewportResult, { kind: 'settled' }>,
    status: SettledHighlightStatus,
    configurationGeneration: number,
  ): void {
    if (this.highlighter.active) return
    const needsStatusCommit =
      this.publication.initialHighlightStatus !== status ||
      this.publication.pendingReplacement !== null
    if (this.publication.copyOwner === 'external') {
      // Settling structural highlighting must preserve host-installed copyTokens.
      if (needsStatusCommit) {
        this.highlighter.commit(
          status,
          () => this.publication.publishTokens(),
          configurationGeneration,
        )
      }
      return
    }

    if (reconciled.promoted || this.publication.copyOwner !== 'range') {
      const nextCopyTokens = this.#rebuildRangeCopyTokens(entries, this.publication.tokens)
      const primary = reconciled.contributors[0] ?? this.#primaryCopyContributor(entries)
      this.#rangeCopyTokens = nextCopyTokens
      this.publication.setCopyOwner('range')
      this.rangeCopyOwner = primary ? { store: nextCopyTokens, contributor: primary } : null
      this.highlighter.commit(
        status,
        () => this.applyTokens(this.publication.tokens, true, nextCopyTokens, 'range'),
        configurationGeneration,
      )
      return
    }

    if (needsStatusCommit) {
      this.highlighter.commit(
        status,
        () => this.applyTokens(this.publication.tokens, true, this.#rangeCopyTokens, 'range'),
        configurationGeneration,
      )
    }
  }

  beginDocument(): void {
    this.#preparedInitialTokensInstalled = false
  }

  clearPendingStrips(): void {
    this.#pendingUnownedStrips = []
  }

  applyFullTokens(
    result: EditorSyntaxResult,
    status: SettledHighlightStatus,
    configurationGeneration: number,
  ): void {
    const tokens = toEditorTokenStore(result.tokens)
    this.#rangeTokenOwner = null
    this.#projectedRangeTokens = null
    this.#awaitingProjectedEditTokens = false
    this.rangeCopyOwner = null
    if (this.publication.copyOwner === 'external') {
      this.highlighter.commit(
        status,
        () => {
          this.publication.stageTokens(tokens)
          this.publication.publishTokens()
        },
        configurationGeneration,
      )
    } else {
      this.highlighter.commit(
        status,
        () => this.applyTokens(tokens, true, tokens, 'none'),
        configurationGeneration,
      )
    }
  }

  publishPromotedTokens(
    entries: readonly CachedSyntaxRangeEntry[],
    reconciled: Extract<ReconcileViewportResult, { kind: 'settled' }>,
    configurationGeneration: number,
  ): void {
    const status: SettledHighlightStatus = reconciled.degraded ? 'degraded' : 'painted'
    if (this.publication.copyOwner !== 'external') {
      const nextCopyTokens = this.#rebuildRangeCopyTokens(entries, this.publication.tokens)
      const primary = reconciled.contributors[0] ?? this.#primaryCopyContributor(entries)
      this.#rangeCopyTokens = nextCopyTokens
      this.publication.setCopyOwner('range')
      this.rangeCopyOwner = primary ? { store: nextCopyTokens, contributor: primary } : null
      this.highlighter.commit(
        status,
        () => this.applyTokens(this.publication.tokens, true, nextCopyTokens, 'range'),
        configurationGeneration,
      )
    } else {
      this.highlighter.commit(
        status,
        () => this.publication.publishTokens(),
        configurationGeneration,
      )
    }
  }

  commitColorReplacementTokens(
    entry: CachedSyntaxRangeEntry,
    status: SettledHighlightStatus,
    configurationGeneration: number,
  ): void {
    const freshTokens =
      entry.range.endIndex > entry.range.startIndex
        ? mergeTokensOnStrips(EditorTokenStore.empty(), entry.tokens, entry.tokenOwnedRanges)
        : EditorTokenStore.empty()
    this.#rangeTokenOwner = { store: freshTokens, snapshot: entry.snapshot }
    this.#projectedRangeTokens = null
    this.#awaitingProjectedEditTokens = false
    this.#pendingUnownedStrips = []
    if (this.publication.copyOwner === 'external') {
      this.rangeCopyOwner = null
      this.highlighter.commit(
        status,
        () => {
          this.publication.stageTokens(freshTokens)
          this.publication.publishTokens()
        },
        configurationGeneration,
      )
      return
    }
    this.#rangeCopyTokens = freshTokens
    this.publication.setCopyOwner('range')
    this.rangeCopyOwner = { store: freshTokens, contributor: entry }
    this.highlighter.commit(
      status,
      () => this.applyTokens(freshTokens, true, freshTokens, 'range'),
      configurationGeneration,
    )
  }

  settlePartialTokens(status: SettledHighlightStatus, configurationGeneration: number): void {
    const publish =
      this.publication.copyOwner === 'external'
        ? () => this.publication.publishTokens()
        : () => this.applyTokens(this.publication.tokens, true, this.#rangeCopyTokens, 'range')
    this.highlighter.commit(status, publish, configurationGeneration)
  }

  prepareProducedSyntaxReset(entries: readonly CachedSyntaxRangeEntry[]): boolean {
    const hadRangeOwnedPaint =
      !this.highlighter.active &&
      (this.#rangeTokenOwner?.store === this.publication.tokens ||
        (this.#projectedRangeTokens !== null &&
          this.#projectedRangeTokens === this.publication.tokens))
    if (!this.highlighter.active && !hadRangeOwnedPaint) {
      this.#pendingUnownedStrips = mergeSyntaxRanges(
        tokenCoverage(entries).concat(this.#pendingUnownedStrips),
      )
    }
    return hadRangeOwnedPaint
  }

  preserveProducedSyntaxPaint(): void {
    this.#projectedRangeTokens = this.publication.tokens
  }

  setTokens(tokens: EditorTokenStore, current = true, copyTokens = tokens): void {
    this.applyTokens(tokens, current, copyTokens, 'external')
  }

  #tokensAfterRangeGaps(
    entries: readonly CachedSyntaxRangeEntry[],
    ownsProjectedPaint: boolean,
    rangeOwned: boolean,
    fallback: EditorTokenStore,
    gaps: readonly EditorSyntaxRange[],
  ): EditorTokenStore {
    if ((ownsProjectedPaint || rangeOwned) && entries.length === 0) {
      return EditorTokenStore.empty()
    }
    if (rangeOwned) {
      return compactSyntaxRangeTokens(this.publication.tokens, tokenCoverage(entries))
    }
    return mergeTokensOnStrips(this.publication.tokens, fallback, gaps)
  }

  #baseTokensAfterEvictions(
    evictedPrefetches: readonly CachedSyntaxRangeEntry[],
    keptEntries: readonly CachedSyntaxRangeEntry[],
    canOwnRanges: boolean,
    snapshot: DocumentTextSnapshot | null,
  ): EditorTokenStore {
    if (evictedPrefetches.length === 0) return this.publication.tokens
    if (canOwnRanges) {
      return compactSyntaxRangeTokens(this.publication.tokens, tokenCoverage(keptEntries))
    }
    const fallbackBase = this.publication.externalTokensFor(snapshot)
    return mergeTokensOnStrips(
      this.publication.tokens,
      fallbackBase,
      tokenCoverage(evictedPrefetches),
    )
  }

  #primaryCopyContributor(
    entries: readonly CachedSyntaxRangeEntry[],
  ): CachedSyntaxRangeEntry | null {
    const visibleRange = this.options.getVisibleSyntaxRange()
    if (visibleRange) {
      const visibleCovering = entries.find(
        (entry) =>
          entry.copyEligible &&
          entry.source === EditorSyntaxLoadSource.visible &&
          (visibleRange.endIndex <= visibleRange.startIndex
            ? sameSyntaxRange(entry.range, visibleRange)
            : syntaxRangeListsIntersect(entry.tokenOwnedRanges, [visibleRange])),
      )
      if (visibleCovering) return visibleCovering
    }
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]!
      if (entry.copyEligible && entry.source !== EditorSyntaxLoadSource.prefetch) return entry
    }
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]!
      if (entry.copyEligible) return entry
    }
    return null
  }

  #rebuildRangeCopyTokens(
    entries: readonly CachedSyntaxRangeEntry[],
    currentTokens: EditorTokenStore,
  ): EditorTokenStore {
    const copyEntries = entries.filter((entry) => entry.copyEligible)
    if (copyEntries.length === 0) return EditorTokenStore.empty()
    if (copyEntries.length === entries.length && this.#rangeTokenOwner?.store === currentTokens) {
      return currentTokens
    }
    let store = EditorTokenStore.empty()
    for (const entry of copyEntries) {
      store = mergeTokensOnStrips(store, entry.tokens, entry.tokenOwnedRanges)
    }
    return store
  }

  #acceptPromotedRangeTokens(
    promotedEntries: readonly CachedSyntaxRangeEntry[],
    snapshot: DocumentTextSnapshot | null,
    canOwnRanges: boolean,
    priorUnownedStrips: readonly EditorSyntaxRange[],
  ): void {
    let nextTokens = canOwnRanges ? EditorTokenStore.empty() : this.publication.tokens
    const staleStrips =
      !canOwnRanges && priorUnownedStrips.length > 0
        ? subtractSyntaxRanges(priorUnownedStrips, tokenCoverage(promotedEntries))
        : []
    if (staleStrips.length > 0) {
      const fallback = this.publication.externalTokensFor(snapshot)
      nextTokens = mergeTokensOnStrips(nextTokens, fallback, staleStrips)
    }

    this.#pendingUnownedStrips = []
    for (const entry of promotedEntries) {
      nextTokens = mergeTokensOnStrips(nextTokens, entry.tokens, entry.tokenOwnedRanges)
    }
    const previousTokens = this.publication.tokens
    this.publication.stageTokens(nextTokens)
    this.#rangeTokenOwner = canOwnRanges && snapshot ? { store: nextTokens, snapshot } : null
    if (canOwnRanges) {
      this.#projectedRangeTokens = null
      this.#awaitingProjectedEditTokens = false
    }
    if (this.publication.copyOwner !== 'external') {
      const nextCopyTokens = this.#rebuildRangeCopyTokens(promotedEntries, nextTokens)
      this.#rangeCopyTokens = nextCopyTokens
      this.publication.setCopyOwner('range')
      const primary = this.#primaryCopyContributor(promotedEntries)
      this.rangeCopyOwner = primary ? { store: nextCopyTokens, contributor: primary } : null
      this.publication.replaceAcceptedCopyTokens(nextCopyTokens)
    }
    if (staleStrips.length > 0 || nextTokens !== previousTokens) {
      this.publication.publishTokens()
    }
  }

  #clearCopyAfterRangeParse(): void {
    if (this.publication.copyOwner === 'external') return
    this.#rangeCopyTokens = EditorTokenStore.empty()
    this.rangeCopyOwner = null
    this.publication.setCopyOwner('none')
    this.publication.replaceAcceptedCopyTokens(this.#rangeCopyTokens)
  }

  #paintAheadOfSettlement(paint: () => void, configurationGeneration: number): void {
    if (configurationGeneration !== this.publication.configurationGeneration) return
    paint()
  }
}
