import { droppedTokenSpans, previewRows } from './previewRows'
import { EditorSyntaxLoadSource } from './syntaxRangeKinds'
import {
  type DocumentSessionChange,
  type DocumentTextSnapshot,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  EditorSyntaxAnalysisKind,
  EditorTokenStore,
  toEditorTokenStore,
} from '@singapore-editor/core'
import {
  compactSyntaxRangeTokens,
  intersectSyntaxRanges,
  mergeSyntaxRanges,
  mergeTokensOnStrips,
  projectRangesThroughEdits,
  sameSyntaxRange,
  subtractSyntaxRanges,
  syntaxRangeListsIntersect,
  syntaxRangesIntersect,
} from '@singapore-editor/core/internals'
import {
  EditorInitialHighlightStatus,
  CopyTokenOwner,
  type SettledHighlightStatus,
  type SyntaxPublication,
} from './syntaxPublication'
import { type CachedSyntaxRangeEntry, ViewportCompositionKind } from './syntaxRangeCache'
import type {
  EditorViewportHighlighter,
  EditorViewportHighlightRequest,
} from '../../runtime/extensionInputs'
import type { SyntaxHighlighter } from './syntaxHighlighter'
import type { SyntaxHostOptions } from './syntaxControllerTypes'
import { EditorSyntaxMode } from './syntaxControllerTypes'

export type RangeAdmission = {
  readonly entry: CachedSyntaxRangeEntry
  readonly copyStoreChanged: boolean
  readonly primaryCopyContributor: CachedSyntaxRangeEntry | null
}

export const ReconcileViewportKind = {
  settled: 'settled',
  settledDegraded: 'settled-degraded',
  needsAuthoritativeRecordsQuery: ViewportCompositionKind.needsAuthoritativeRecordsQuery,
  incomplete: 'incomplete',
} as const

export type ReconcileViewportResult =
  | {
      readonly kind: typeof ReconcileViewportKind.settled
      readonly degraded: boolean
      readonly contributors: readonly CachedSyntaxRangeEntry[]
      readonly promoted: boolean
      readonly scopeChanged: boolean
    }
  | { readonly kind: typeof ReconcileViewportKind.settledDegraded }
  | { readonly kind: typeof ReconcileViewportKind.needsAuthoritativeRecordsQuery }
  | { readonly kind: typeof ReconcileViewportKind.incomplete }
function tokenStrips(entries: readonly CachedSyntaxRangeEntry[]): readonly EditorSyntaxRange[] {
  const ranges: EditorSyntaxRange[] = []
  for (const entry of entries) {
    for (const owned of entry.tokenOwnedRanges) ranges.push(owned)
  }
  return ranges
}

export function tokenCoverage(
  entries: readonly CachedSyntaxRangeEntry[],
): readonly EditorSyntaxRange[] {
  return mergeSyntaxRanges(tokenStrips(entries))
}

type RangePaintHost = Pick<SyntaxHostOptions, 'getVisibleSyntaxRange' | 'getSession' | 'pluginHost'>

function compactPalette(store: EditorTokenStore): EditorTokenStore {
  return compactSyntaxRangeTokens(store, [{ startIndex: 0, endIndex: Infinity }])
}

export class SyntaxRangePaint {
  #preparedInitialTokensInstalled = false
  #rangeTokenOwner: {
    readonly store: EditorTokenStore
    readonly snapshot: DocumentTextSnapshot
  } | null = null
  // Range paint can outlive the cache while a replacement parse is in flight.
  #carriedStrips: readonly EditorSyntaxRange[] | null = null
  // A runtime without queryRange may still answer only part of a document.
  // Copy freshness says nothing about the extent of accepted paint.
  #documentCoverage: 'full' | EditorSyntaxRange | null = null
  #previewEdits: { readonly rows: readonly EditorSyntaxRange[]; readonly ranged: boolean } | null =
    null
  #awaitingProjection = false
  #rangeCopyTokens = EditorTokenStore.empty()
  private rangeCopyOwner: {
    readonly store: EditorTokenStore
    readonly contributor: CachedSyntaxRangeEntry
  } | null = null

  constructor(
    private readonly options: RangePaintHost,
    private readonly publication: SyntaxPublication,
    private readonly highlighter: Pick<SyntaxHighlighter, 'active' | 'commit'>,
    private readonly rangeCoverage: () => readonly EditorSyntaxRange[],
  ) {}

  get copyContributor(): CachedSyntaxRangeEntry | null {
    return this.rangeCopyOwner?.store === this.publication.copyTokens
      ? this.rangeCopyOwner.contributor
      : null
  }

  // Retire paint and copy with the provider, even if the viewport plugin
  // was removed first. An explicit host answer belongs to the host.
  releaseRetiredColors(hasStructuralSession: boolean): void {
    if (this.highlighter.active) return
    if (hasStructuralSession && this.publication.copyOwner !== CopyTokenOwner.highlighter) return
    if (this.publication.hostColors) {
      const snapshot = this.options.getSession()?.getTextSnapshot() ?? null
      const base = this.publication.externalTokensFor(snapshot, compactPalette)
      if (this.publication.tokens === base) return
      this.publication.stageTokens(base)
      this.publication.publishTokens()
      return
    }
    this.publication.releaseTokens()
    this.publication.publishTokens()
  }

  readonly highlightViewport = (
    provider: EditorViewportHighlighter,
    request: EditorViewportHighlightRequest,
  ) => {
    const base = this.publication.tokens
    // Coverage includes spans left plain by the worker. Preserve these too.
    const coverage = this.#documentCoverage
    if (
      coverage === 'full' &&
      this.publication.initialHighlightStatus !== EditorInitialHighlightStatus.error
    )
      return null
    const covered = this.#coveredRanges()
    let ranges = subtractSyntaxRanges(request.ranges, covered)
    if (this.#previewEdits) {
      const changed = intersectSyntaxRanges(ranges, this.#previewEdits.rows)
      const missing = this.#previewEdits.ranged
        ? subtractSyntaxRanges(ranges, this.#carriedStrips ?? [])
        : []
      ranges = missing.length ? mergeSyntaxRanges(missing.concat(changed)) : changed
    }
    if (!ranges.length) return null
    const tokens = provider.highlight({ ...request, ranges })
    if (!tokens || (!base.length && !covered.length)) return tokens
    return mergeTokensOnStrips(base, tokens, ranges, base.styles)
  }

  #coveredRanges(): readonly EditorSyntaxRange[] {
    if (this.highlighter.active) return []
    const coverage = this.#documentCoverage
    if (coverage && coverage !== 'full') return [coverage]
    return this.rangeCoverage()
  }

  ownsRange(snapshot: DocumentTextSnapshot | null): boolean {
    return (
      snapshot !== null &&
      this.#rangeTokenOwner?.store === this.publication.tokens &&
      this.#rangeTokenOwner.snapshot === snapshot
    )
  }

  // Replacing each discarded strip separately would split a crossing host token again on
  // every scroll. Start with the intact host store and overlay only the surviving strips.
  #retainPaint(
    strips: readonly EditorSyntaxRange[],
    snapshot: DocumentTextSnapshot | null,
  ): EditorTokenStore {
    const base = this.publication.externalTokensFor(snapshot, compactPalette)
    const current = this.publication.tokens
    if (base === current) return base
    const kept = this.#carriedStrips
      ? mergeSyntaxRanges(strips.concat(this.#carriedStrips))
      : strips
    if (kept.length === 0) return base
    if (base.length === 0) return compactSyntaxRangeTokens(current, kept)
    return mergeTokensOnStrips(base, current, kept, base.styles)
  }

  evict(kept: readonly CachedSyntaxRangeEntry[], snapshot: DocumentTextSnapshot | null): boolean {
    if (this.highlighter.active) return false
    const rangeOwned = this.ownsRange(snapshot)
    const previous = this.publication.tokens
    const tokens = this.#retainPaint(tokenCoverage(kept), snapshot)
    this.publication.stageTokens(tokens)
    if (rangeOwned && snapshot) this.#rangeTokenOwner = { store: tokens, snapshot }
    if (this.publication.copyOwner === 'range') {
      this.compactRangeCopyStore(kept, tokens, rangeOwned)
    }
    return previous !== tokens
  }

  trimCarriedPaint(
    shown: readonly EditorSyntaxRange[],
    snapshot: DocumentTextSnapshot,
    entries: readonly CachedSyntaxRangeEntry[],
  ): void {
    if (!this.#carriedStrips || this.#awaitingProjection || this.highlighter.active) return
    const kept = this.#carriedStrips.filter((strip) =>
      shown.some((range) => syntaxRangesIntersect(strip, range)),
    )
    if (kept.length > 0 && kept.length === this.#carriedStrips.length) return
    this.#carriedStrips = kept.length > 0 ? kept : null
    const tokens = this.#retainPaint(tokenCoverage(entries), snapshot)
    if (this.ownsRange(snapshot)) this.#rangeTokenOwner = { store: tokens, snapshot }
    if (this.publication.copyOwner === 'none') {
      const copy = this.publication.copyTokens
      this.publication.replaceAcceptedCopyTokens(compactSyntaxRangeTokens(copy, kept))
    }
    this.publication.stageTokens(tokens)
  }

  #stripsToCarry(entries: readonly CachedSyntaxRangeEntry[]): readonly EditorSyntaxRange[] {
    const coverage = this.#documentCoverage
    const fresh = coverage && coverage !== 'full' ? [coverage] : tokenStrips(entries)
    return this.#carriedStrips ? fresh.concat(this.#carriedStrips) : fresh
  }

  /** Keep projected colors outside edited rows until a fresh worker answer replaces them. */
  #markPreviewEdit(change: DocumentSessionChange, projected: readonly EditorSyntaxRange[]): void {
    const { textSnapshot, edits } = change
    const ranged = this.#documentCoverage !== 'full' && this.#previewEdits?.ranged !== false
    if (
      !edits.length ||
      (ranged && !projected.length) ||
      this.publication.initialHighlightStatus === EditorInitialHighlightStatus.error
    ) {
      this.#previewEdits = null
      return
    }
    // An answer retires the part of the carried paint it replaced. Missing
    // strips are already eligible for preview, so never keep edits there.
    const pending = this.#previewEdits?.rows ?? []
    const remaining =
      ranged && pending.length ? intersectSyntaxRanges(pending, this.#carriedStrips ?? []) : pending
    const lost = droppedTokenSpans(this.publication.tokens, change)
    const rows = previewRows(
      textSnapshot,
      edits,
      lost.length ? mergeSyntaxRanges(remaining.concat(lost)) : remaining,
    )
    const kept = ranged ? intersectSyntaxRanges(rows, projected) : rows
    this.#previewEdits = { rows: kept, ranged }
  }

  acceptEdit(change: DocumentSessionChange, entries: readonly CachedSyntaxRangeEntry[]): void {
    const host = this.options.pluginHost
    const strips = this.highlighter.active ? [] : this.#stripsToCarry(entries)
    const projected = strips.length
      ? projectRangesThroughEdits(strips, change.edits, change.textSnapshot.length)
      : null
    if (host.getViewportHighlighter?.() && (this.highlighter.active || host.hasSyntaxProviders())) {
      this.#markPreviewEdit(change, projected ?? [])
    } else {
      this.#previewEdits = null
    }
    this.#documentCoverage = null
    this.rangeCopyOwner = null
    this.#rangeCopyTokens = EditorTokenStore.empty()
    this.publication.projectExternalBaseTokens(change)
    if (this.highlighter.active) return
    // An empty projection still needs to restore host paint under the deleted strips.
    this.#carriedStrips = projected
    this.#awaitingProjection = change.edits.length > 0 && this.#carriedStrips !== null
    this.publication.setCopyOwner('none')
  }

  acceptParse(
    previousEntries: readonly CachedSyntaxRangeEntry[],
    promotedEntries: readonly CachedSyntaxRangeEntry[],
    mode: 'full' | 'range',
  ): void {
    this.#awaitingProjection = false
    if (this.highlighter.active || mode !== EditorSyntaxMode.range) return
    // The first answer replaces carried paint in one publication. Clearing it here would
    // repaint the editor without colors in the middle of every edit.
    if (promotedEntries.length === 0 && previousEntries.length === 0) return
    this.#carriedStrips = null
    const snapshot = this.options.getSession()?.getTextSnapshot() ?? null
    if (promotedEntries.length > 0) {
      this.#acceptPromotedRangeTokens(promotedEntries, snapshot)
      return
    }
    this.#clearCopyAfterRangeParse()
    const base = this.publication.externalTokensFor(snapshot, compactPalette)
    this.#rangeTokenOwner = null
    if (base === this.publication.tokens) return
    this.publication.stageTokens(base)
    this.publication.publishTokens()
  }

  clear(disposed: boolean, carry?: readonly CachedSyntaxRangeEntry[]): void {
    if (carry && !this.highlighter.active) {
      if (carry.length > 0) this.#carriedStrips = this.#stripsToCarry(carry)
    } else {
      if (!this.highlighter.active || this.publication.copyOwner !== CopyTokenOwner.highlighter)
        this.#documentCoverage = null
      this.#previewEdits = null
      this.#rangeTokenOwner = null
      this.#carriedStrips = null
      this.#awaitingProjection = false
    }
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
    reconciled: Extract<ReconcileViewportResult, { kind: typeof ReconcileViewportKind.settled }>,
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
    reconciled: Extract<ReconcileViewportResult, { kind: typeof ReconcileViewportKind.settled }>,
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
      this.publication.copyOwner !== CopyTokenOwner.external &&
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
    if (this.publication.copyOwner === CopyTokenOwner.external && needsStatusCommit) {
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

  #beginRangePaint(entry: CachedSyntaxRangeEntry, onlyEntry: boolean): boolean {
    const base = this.publication.externalTokensFor(entry.snapshot, compactPalette)
    if (this.#carriedStrips) {
      // A reply may cover only part of the frame the view has moved to. The
      // remaining colors are display-only until their own answers arrive.
      const remaining = subtractSyntaxRanges(this.#carriedStrips, entry.tokenOwnedRanges)
      this.#carriedStrips = remaining.length > 0 ? remaining : null
      if (this.publication.copyOwner === 'none') this.#clearCopyAfterRangeParse()
      if (this.#carriedStrips) return false
      if (onlyEntry) this.publication.stageTokens(base)
    }
    if (base.length > 0) return false
    return (
      this.#rangeTokenOwner?.store === this.publication.tokens ||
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
  }

  #mergePaint(target: EditorTokenStore, entry: CachedSyntaxRangeEntry): EditorTokenStore {
    const base = this.publication.externalTokensFor(entry.snapshot, compactPalette)
    return mergeTokensOnStrips(target, entry.tokens, entry.tokenOwnedRanges, base.styles)
  }

  #admittedWithoutCopyChange(
    entry: CachedSyntaxRangeEntry,
    primaryCopyContributor = this.rangeCopyOwner?.contributor ?? null,
  ): RangeAdmission {
    return { entry, copyStoreChanged: false, primaryCopyContributor }
  }

  restoreVisible(
    hits: readonly CachedSyntaxRangeEntry[],
    entries: readonly CachedSyntaxRangeEntry[],
  ): void {
    for (const entry of hits) this.admitCompleteVisible(entry, entries)
    const contributor = this.#primaryCopyContributor(entries)
    this.rangeCopyOwner = contributor ? { store: this.#rangeCopyTokens, contributor } : null
    this.publication.replaceAcceptedCopyTokens(this.#rangeCopyTokens)
  }

  admitCompleteVisible(
    entry: CachedSyntaxRangeEntry,
    entries: readonly CachedSyntaxRangeEntry[],
  ): RangeAdmission {
    if (this.highlighter.active) return this.#admittedWithoutCopyChange(entry, null)
    const canOwnRanges = this.#beginRangePaint(entry, entries.length === 1)
    const owned = entry.tokenOwnedRanges
    const previousTokens = this.publication.tokens
    const singleRangeOwned =
      entries.length === 1 && canOwnRanges && entry.range.endIndex > entry.range.startIndex
    const nextTokens = this.#mergePaint(
      singleRangeOwned ? EditorTokenStore.empty() : previousTokens,
      entry,
    )
    this.publication.stageTokens(nextTokens)
    this.#setRangeTokenOwner(nextTokens, entry.snapshot, canOwnRanges)
    if (this.publication.copyOwner === CopyTokenOwner.external)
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
    const canOwnRanges = this.#beginRangePaint(entry, entries.length === 1)
    const previousTokens = this.publication.tokens
    const claimable = entry.tokenOwnedRanges
    const nextTokens = this.#mergePaint(previousTokens, entry)
    this.publication.stageTokens(nextTokens)
    this.#setRangeTokenOwner(nextTokens, entry.snapshot, canOwnRanges)
    if (this.publication.copyOwner === CopyTokenOwner.external)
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
    const canOwnRanges = this.#beginRangePaint(entry, kept.length === 0)
    const baseTokens =
      evicted.length > 0
        ? this.#retainPaint(tokenCoverage(kept), entry.snapshot)
        : this.publication.tokens
    const nextTokens = this.#mergePaint(baseTokens, entry)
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
    const canOwnRanges = this.#beginRangePaint(entry, entries.length === 1)
    const nextTokens = this.#mergePaint(this.publication.tokens, entry)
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
    coverage: 'full' | EditorSyntaxRange | null = null,
  ): void {
    if (current) this.#documentCoverage = owner === CopyTokenOwner.highlighter ? 'full' : coverage
    // A first range answer after a full parse has no carried strips. Its
    // coverage now decides which rows need a preview, including the next edit.
    if (current && (owner !== 'range' || !this.#carriedStrips?.length)) this.#previewEdits = null
    if (current && (owner === CopyTokenOwner.external || owner === CopyTokenOwner.highlighter)) {
      this.#rangeTokenOwner = null
      this.#carriedStrips = null
    } else if (!current && this.#awaitingProjection) {
      const snapshot = this.options.getSession()?.getTextSnapshot()
      if (snapshot && this.#rangeTokenOwner) this.#rangeTokenOwner = { store: tokens, snapshot }
    } else if (this.#rangeTokenOwner?.store !== tokens) {
      this.#rangeTokenOwner = null
    }
    this.#awaitingProjection = false
    if (!current || owner !== 'range' || this.rangeCopyOwner?.store !== copyTokens) {
      this.rangeCopyOwner = null
    }
    const previousTokens = this.publication.tokens
    this.publication.setTokens(tokens, current, copyTokens, owner)
    if (this.#preparedInitialTokensInstalled) {
      this.#preparedInitialTokensInstalled = false
      if (tokens === previousTokens) return
    }
    this.publication.publishTokens()
  }

  paintAfterRangeGaps(
    entries: readonly CachedSyntaxRangeEntry[],
    snapshot: DocumentTextSnapshot | null,
  ): void {
    this.#carriedStrips = null
    const nextTokens = this.#retainPaint(tokenCoverage(entries), snapshot)
    if (nextTokens === this.publication.tokens) return
    if (this.ownsRange(snapshot) && snapshot)
      this.#rangeTokenOwner = { store: nextTokens, snapshot }
    this.publication.stageTokens(nextTokens)
    this.publication.publishTokens()
  }

  #admitPrefetchCopy(
    entry: CachedSyntaxRangeEntry,
    keptEntries: readonly CachedSyntaxRangeEntry[],
    evictedCopyEligible: boolean,
  ): RangeAdmission {
    let nextCopyContributor = this.rangeCopyOwner?.contributor ?? null
    if (this.publication.copyOwner === CopyTokenOwner.external) {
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
    reconciled: Extract<ReconcileViewportResult, { kind: typeof ReconcileViewportKind.settled }>,
    status: SettledHighlightStatus,
    configurationGeneration: number,
  ): void {
    if (this.highlighter.active) return
    const needsStatusCommit =
      this.publication.initialHighlightStatus !== status ||
      this.publication.pendingReplacement !== null
    if (this.publication.copyOwner === CopyTokenOwner.external) {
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
    this.#documentCoverage = null
    this.#previewEdits = null
    this.#preparedInitialTokensInstalled = false
  }

  applyFullTokens(
    result: EditorSyntaxResult,
    status: SettledHighlightStatus,
    configurationGeneration: number,
  ): void {
    const tokens = toEditorTokenStore(result.tokens)
    const analysis = result.projection.analysis
    const coverage =
      analysis?.kind === EditorSyntaxAnalysisKind.partial ? analysis.coveredRange : 'full'
    this.#rangeTokenOwner = null
    this.#carriedStrips = null
    this.#awaitingProjection = false
    this.rangeCopyOwner = null
    if (this.publication.copyOwner === CopyTokenOwner.external) {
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
        () => this.applyTokens(tokens, true, tokens, 'none', coverage),
        configurationGeneration,
      )
    }
  }

  publishPromotedTokens(
    entries: readonly CachedSyntaxRangeEntry[],
    reconciled: Extract<ReconcileViewportResult, { kind: typeof ReconcileViewportKind.settled }>,
    configurationGeneration: number,
  ): void {
    const status: SettledHighlightStatus = reconciled.degraded ? 'degraded' : 'painted'
    if (this.publication.copyOwner !== CopyTokenOwner.external) {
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
    const base = this.publication.externalTokensFor(entry.snapshot, compactPalette)
    const freshTokens = this.#mergePaint(base, entry)
    this.#setRangeTokenOwner(freshTokens, entry.snapshot, base.length === 0)
    this.#carriedStrips = null
    this.#awaitingProjection = false
    if (this.publication.copyOwner === CopyTokenOwner.external) {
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
    const copy = this.#rebuildRangeCopyTokens([entry], freshTokens)
    this.#rangeCopyTokens = copy
    this.publication.setCopyOwner('range')
    this.rangeCopyOwner = { store: copy, contributor: entry }
    this.highlighter.commit(
      status,
      () => this.applyTokens(freshTokens, true, copy, 'range'),
      configurationGeneration,
    )
  }

  settlePartialTokens(status: SettledHighlightStatus, configurationGeneration: number): void {
    const publish =
      this.publication.copyOwner === CopyTokenOwner.external
        ? () => this.publication.publishTokens()
        : () => this.applyTokens(this.publication.tokens, true, this.#rangeCopyTokens, 'range')
    this.highlighter.commit(status, publish, configurationGeneration)
  }

  setTokens(tokens: EditorTokenStore, current = true, copyTokens = tokens): void {
    this.applyTokens(tokens, current, copyTokens, CopyTokenOwner.highlighter)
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
  ): void {
    let nextTokens = this.publication.externalTokensFor(snapshot, compactPalette)
    const canOwnRanges = nextTokens.length === 0
    for (const entry of promotedEntries) {
      nextTokens = this.#mergePaint(nextTokens, entry)
    }
    const previousTokens = this.publication.tokens
    this.publication.stageTokens(nextTokens)
    this.#rangeTokenOwner = canOwnRanges && snapshot ? { store: nextTokens, snapshot } : null
    if (this.publication.copyOwner !== CopyTokenOwner.external) {
      const nextCopyTokens = this.#rebuildRangeCopyTokens(promotedEntries, nextTokens)
      this.#rangeCopyTokens = nextCopyTokens
      this.publication.setCopyOwner('range')
      const primary = this.#primaryCopyContributor(promotedEntries)
      this.rangeCopyOwner = primary ? { store: nextCopyTokens, contributor: primary } : null
      this.publication.replaceAcceptedCopyTokens(nextCopyTokens)
    }
    if (nextTokens !== previousTokens) {
      this.publication.publishTokens()
    }
  }

  #clearCopyAfterRangeParse(): void {
    if (this.publication.copyOwner === CopyTokenOwner.external) return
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
