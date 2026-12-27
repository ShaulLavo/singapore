import { SyntaxRangeCoverage, EditorSyntaxLoadSource } from './syntaxRangeKinds'
import {
  type PortableAbortSignal,
  type EditorTokenStore,
  type DocumentSessionChange,
  isTerminalIncompleteSyntaxResult,
  type BracketInfo,
  type EditorSyntaxInjection,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorSyntaxSession,
  type EditorSyntaxLanguageId,
  type EditorTheme,
  EditorWorkScheduler,
  editorPerformanceDiagnosticsEnabled,
  recordEditorPerformanceDiagnostic,
  DocumentSessionChangeKind,
  EditorSyntaxAnalysisKind,
} from '@singapore-editor/core'
import {
  type EditorAnalysisDisplayDemand,
  syntaxResultCoversRange,
  nextWorkSchedulerScopeId,
  intersectSyntaxRanges,
  sameSyntaxRange,
  syntaxRangeCoverage,
  nowMs,
} from '@singapore-editor/core/internals'
import type { EditorLogInput } from '../../plugins'
import type {
  SyntaxHostOptions,
  EditorPreparedDocumentBorrowOptions,
  EditorSyntaxDocumentStartOptions,
  EditorSyntaxRefreshOptions,
  PreparedSyntax,
  RequestGuard,
  EditorSyntaxLoadResult,
} from './syntaxControllerTypes'
import { LatestAsyncRequest } from '../latestAsyncRequest'
import {
  EditorSyntaxPublication,
  EditorInitialHighlightStatus,
  type InitialHighlightReplacement,
  type SettledHighlightStatus,
  type SyntaxPublication,
} from './syntaxPublication'
import type {
  EditorPreparedDocumentMatch,
  EditorPreparedStructuralConfiguration,
  EditorPreparedStructuralBorrow,
} from '../preparedDocument'
import { SyntaxViewport } from './syntaxViewport'
import { SyntaxRequests } from './syntaxRequests'
import { SyntaxRevision, DocumentParseStateKind } from './syntaxRevision'
import { SyntaxHighlighter } from './syntaxHighlighter'
import {
  type EditorFallbackFoldReason,
  type EditorSyntaxDebugPayload,
  fallbackFoldReason,
  warnEditorSyntax,
  syntaxLogError,
  syntaxDebugError,
  syntaxErrorMessage,
} from './syntaxDiagnostics'
import {
  applyCommittedStructuralTheme,
  createStructuralColorState,
  currentTargetColorKey,
  disposeStructuralColorState,
  handleStructuralThemeFailure,
  handleUnderCoveredRangeColorReplacement,
  isFirstRowsColorEligible,
  isThemedStructuralProvider,
  matchesTargetStructuralColor,
  needsColorReplacement,
  needsFullViewportColorReplacement,
  observeStructuralProviderTheme,
  observeStructuralTheme,
  recolorPreparedMismatch,
  refreshStructuralProviderTheme,
  resetStructuralColorState,
  setStructuralTheme,
  shouldHandleAsThemeFailure,
  shouldHandleDocumentErrorAsThemeFailure,
  tryCommitFullColorReplacement,
  tryCommitRangeColorReplacement,
  type StructuralColorContext,
} from './syntaxColorReplacement'
import { EditorSyntaxStatus, EditorSyntaxMode } from './syntaxControllerTypes'
import { ReconcileViewportKind } from './syntaxRangePaint'

export type {
  EditorPreparedDocumentBorrowOptions,
  EditorSyntaxDocumentStartOptions,
  EditorSyntaxRefreshOptions,
  EditorThemeCommitEvent,
} from './syntaxControllerTypes'

export type EditorSyntaxControllerOptions = Omit<SyntaxHostOptions, 'log'> & {
  log?(event: EditorLogInput): void
}

export type EditorSyntaxControllerFactory = (
  options: EditorSyntaxControllerOptions,
) => Pick<EditorSyntaxController, keyof EditorSyntaxController>

export { fallbackFoldReason, type EditorFallbackFoldReason }

export class EditorSyntaxController {
  readonly #publication: SyntaxPublication
  private readonly viewport: SyntaxViewport
  private readonly revision: SyntaxRevision
  private readonly requests: SyntaxRequests
  readonly #highlighter: SyntaxHighlighter
  readonly #color: StructuralColorContext
  private disposed = false
  #observingPreparedStructural = false
  readonly #workScheduler: EditorWorkScheduler
  readonly #ownsWorkScheduler: boolean

  constructor(private readonly options: EditorSyntaxControllerOptions) {
    this.#publication = options.publication ?? new EditorSyntaxPublication(options)
    const scheduler = options.workScheduler ?? new EditorWorkScheduler()
    const keyPrefix = options.workScheduler
      ? `syntax.${nextWorkSchedulerScopeId(options.workScheduler)}:`
      : ''
    this.#workScheduler = scheduler
    this.#ownsWorkScheduler = !options.workScheduler
    const structuralThemeRequests = new LatestAsyncRequest<EditorTheme | null | undefined>({
      key: `${keyPrefix}editor.syntax.structuralTheme`,
      taskClass: 'background-derived',
      scheduler,
    })
    const structuralRecolorRequests = new LatestAsyncRequest<EditorSyntaxResult>({
      key: `${keyPrefix}editor.syntax.structuralRecolor`,
      taskClass: 'viewport-derived',
      scheduler,
    })
    this.revision = new SyntaxRevision(
      options,
      this.#publication,
      () => this.#highlighter.active,
      () => this.disposed,
      (version) => this.#resetForProducedStructuralSyntax(version),
    )
    this.#highlighter = new SyntaxHighlighter(
      options,
      {
        isDisposed: () => this.disposed,
        setTokens: (tokens, current) => this.viewport.paint.setTokens(tokens, current),
        beginInitialHighlightReplacement: (kind) => this.#beginInitialHighlightReplacement(kind),
        settlePlainInitialHighlightIfNeeded: () => this.#settlePlainInitialHighlightIfNeeded(),
        debugContext: (version) => this.#debugContext(version),
      },
      this.#publication,
      scheduler,
      keyPrefix,
    )
    this.viewport = new SyntaxViewport(
      options,
      this.#publication,
      this.revision,
      this.#highlighter,
      {
        hasPendingWarm: () => this.requests.hasPendingWarm,
        stopOptionalWarm: (snapshot) => this.requests.stopOptionalWarm(snapshot),
        cancelOptionalWarm: () => this.requests.cancelOptionalWarm(),
      },
      () => this.disposed,
    )
    this.requests = new SyntaxRequests(
      options,
      {
        applySyntaxResult: (...args) => this.#applySyntaxResult(...args),
        recoverSyntaxError: (...args) => this.#recoverSyntaxError(...args),
        handleVisibleRangeRejection: (...args) => this.#handleVisibleRangeRejection(...args),
        handleRequiredRangeFailure: (...args) => this.#handleRequiredRangeFailure(...args),
        settleCancelledOrTerminalPartialBase: (...args) =>
          this.#settleCancelledOrTerminalPartialBase(...args),
        resetForProducedStructuralSyntax: (...args) =>
          this.#resetForProducedStructuralSyntax(...args),
        isFirstRowsEligible: () => isFirstRowsColorEligible(this.#color),
        isThemedStructuralProvider: () => isThemedStructuralProvider(this.#color),
        needsFullViewportColorReplacement: () => needsFullViewportColorReplacement(this.#color),
        debugContext: (...args) => this.#debugContext(...args),
      },
      this.#publication,
      this.revision,
      this.viewport,
      () => this.#highlighter.active,
      scheduler,
      keyPrefix,
    )
    this.#color = {
      state: createStructuralColorState(),
      options,
      publication: this.#publication,
      viewport: this.viewport,
      revision: this.revision,
      requests: this.requests,
      themeRequests: structuralThemeRequests,
      recolorRequests: structuralRecolorRequests,
      isDisposed: () => this.disposed,
      isHighlighterActive: () => this.#highlighter.active,
      beginInitialHighlightReplacement: (replacement) =>
        this.#beginInitialHighlightReplacement(replacement),
      settlePlainInitialHighlightIfNeeded: () => this.#settlePlainInitialHighlightIfNeeded(),
      commitInitialHighlightStatus: (status, commit, generation) =>
        this.#commitInitialHighlightStatus(status, commit, generation),
      publishFullDocumentResult: (result, guard) => this.#publishFullDocumentResult(result, guard),
      handleRequiredRangeFailure: (range, guard, opts) =>
        this.#handleRequiredRangeFailure(range, guard, {
          preserveProvisionalPaint: opts?.preserveProvisionalPaint ?? false,
        }),
      refreshVisibleRange: (documentVersion, opts) =>
        this.refreshVisibleRange(documentVersion, opts),
      refreshStructuralRecords: (documentVersion, range) =>
        this.requests.refreshStructuralRecords(documentVersion, range),
      warmSyntaxAroundRange: (documentVersion, range) =>
        this.warmSyntaxAroundRange(documentVersion, range),
      logThemeFailure: (guard, error, hasPriorPaint) =>
        this.options.log?.({
          action: 'editor.syntax.theme_request_failed',
          level: 'warn',
          error,
          syntax: {
            ...this.#debugContext(guard.documentVersion),
            replacementEpoch: guard.replacementEpoch,
            hasPriorPaint,
          },
        }),
    }
    observeStructuralProviderTheme(this.#color)
  }

  get usesFallbackFolds(): boolean {
    return this.fallbackFoldReason !== null
  }

  get fallbackFoldReason(): EditorFallbackFoldReason | null {
    return fallbackFoldReason({
      languageId: this.options.getLanguageId(),
      session: this.revision.session,
      status: this.viewport.structuralBaseStatus(),
    })
  }

  get fallbackFoldSelection() {
    return {
      reason: this.fallbackFoldReason,
      provider: this.#structuralProviderKind(),
      foldingSupport: this.revision.session?.foldingSupport ?? null,
      structuralStatus: this.viewport.structuralBaseStatus(),
      structuralSession: this.revision.session !== null,
      structuralSuppression: this.fallbackFoldReason === null,
      configurationGeneration: this.#publication.configurationGeneration,
    }
  }

  #structuralProviderKind(): 'plugin' | null {
    if (this.options.pluginHost.hasSyntaxProviders()) return 'plugin'
    return null
  }

  get renderDataReady(): boolean {
    return (
      !this.viewport.applyingRenderData &&
      this.#publication.initialHighlightStatus !== EditorInitialHighlightStatus.loading &&
      this.status !== EditorSyntaxStatus.loading
    )
  }

  get initialHighlightStatus(): EditorInitialHighlightStatus {
    return this.#publication.initialHighlightStatus
  }

  /**
   * The document has a syntax or highlighter session and none of its results has landed yet, so no
   * colors are on screen for an edit to leave stale.
   */
  get awaitingFirstHighlight(): boolean {
    return this.#publication.lastTerminalStatus === null
  }

  get copyTokens(): EditorTokenStore {
    return this.#publication.copyTokens
  }

  get tokens(): EditorTokenStore {
    return this.#publication.viewport?.tokens ?? this.#publication.tokens
  }

  get highlightViewport() {
    return this.viewport.paint.highlightViewport
  }

  setDisplayDemand(
    demand: EditorAnalysisDisplayDemand,
    stage?: (tokens: EditorTokenStore) => void,
  ): void {
    const changed = this.viewport.updateDisplayDemand(demand)
    if (!changed) return
    if (stage) return stage(changed)
    this.#publication.publishTokens()
  }

  get status(): EditorSyntaxStatus {
    return this.viewport.status
  }

  get brackets(): readonly BracketInfo[] {
    return this.viewport.brackets
  }

  get injections(): readonly EditorSyntaxInjection[] {
    return this.viewport.injections
  }

  stagePreparedReadyTokens(prepared: PreparedSyntax | null): EditorTokenStore {
    return this.viewport.stagePreparedReadyTokens(prepared)
  }

  get providerTheme(): EditorTheme | null {
    if (this.#highlighter.active || this.options.pluginHost.getHighlighterProvider() !== null) {
      return this.#highlighter.providerTheme
    }
    return this.#color.state.structuralProviderTheme
  }

  get theme(): EditorTheme | null {
    return this.#highlighter.active ? this.#highlighter.theme : this.#color.state.structuralTheme
  }

  refreshHighlighterTheme(retryFailed = true): void {
    this.#highlighter.refreshHighlighterTheme(retryFailed)
    if (
      !this.#highlighter.active &&
      this.options.pluginHost.getHighlighterProvider() === null &&
      !this.revision.session
    ) {
      refreshStructuralProviderTheme(this.#color, false)
    }
  }

  setTokens(tokens: EditorTokenStore, current = true, copyTokens = tokens): void {
    this.viewport.paint.applyTokens(tokens, current, copyTokens, 'external')
  }

  setExternalTokens(tokens: EditorTokenStore): void {
    if (!this.#highlighter.active) {
      this.setTokens(tokens)
      return
    }
    this.#commitInitialHighlightStatus(
      'painted',
      () => this.setTokens(tokens),
      this.#publication.configurationGeneration,
    )
  }

  preparedDocumentMatch(
    document: EditorSyntaxDocumentStartOptions,
    tags: EditorPreparedDocumentBorrowOptions,
  ): EditorPreparedDocumentMatch {
    const highlighter = this.options.pluginHost.getHighlighterProvider()
    const structuralProvider = this.options.pluginHost.getSyntaxProvider()
    const useEmptyProviderTheme =
      document.snapshot.length === 0 &&
      highlighter === null &&
      structuralProvider?.loadTheme !== undefined
    const structuralConfiguration = useEmptyProviderTheme
      ? null
      : this.#preparedStructuralConfiguration(
          document.languageId,
          structuralProvider !== null,
          highlighter !== null,
        )
    return {
      configuredTabSize: tags.configuredTabSize,
      tabSizePolicy: tags.tabSizePolicy,
      documentId: document.documentId,
      languageId: document.languageId,
      filename: this.options.getFilename?.(),
      snapshot: document.snapshot,
      documentConfigurationTag: tags.documentConfigurationTag,
      structuralProvider,
      highlighterProvider: highlighter?.provider ?? null,
      highlighterThemeProviders: highlighter?.themeProviders ?? [],
      structuralConfiguration,
      structuralConfigurationTag: tags.structuralConfigurationTag,
      highlighterConfigurationTag: tags.highlighterConfigurationTag,
    }
  }

  startDocument(
    document: EditorSyntaxDocumentStartOptions,
    prepared: PreparedSyntax | null = null,
  ): void {
    if (this.disposed) return

    this.#advanceInitialHighlightConfigurationGeneration()
    resetStructuralColorState(this.#color)
    this.#disposeSyntaxSession()
    this.#highlighter.disposeHighlighterSession()
    this.viewport.clearSyntaxRangeCache()
    this.revision.advance()
    this.viewport.resetFrameDemand()
    this.viewport.clearBracketAndInjectionFacts()
    this.#publication.resetDocument(document)
    this.#highlighter.startDocument(document.languageId, prepared?.highlighter)
    this.revision.start(document, prepared?.structural)
    this.#highlighter.markPreparedContent(prepared?.highlighter)
    this.revision.trackSession()
    this.viewport.paint.beginDocument()
    const hasStructuralProviderTheme =
      !this.#highlighter.active &&
      this.options.pluginHost.getHighlighterProvider() === null &&
      !this.revision.session &&
      this.options.pluginHost.getSyntaxProvider()?.loadTheme !== undefined
    this.#publication.resetPaint(
      this.#highlighter.active ||
        this.revision.session ||
        this.#highlighter.themePending ||
        hasStructuralProviderTheme
        ? 'loading'
        : 'plain',
    )
    this.requests.resetAbortRecovery()
    this.#highlighter.refreshAfterStart()
    this.revision.observeProducedStructuralSyntax()
    observeStructuralTheme(this.#color)
    observeStructuralProviderTheme(this.#color)
    if (hasStructuralProviderTheme) refreshStructuralProviderTheme(this.#color, false)
    this.#observePreparedResults(prepared)
    this.#logSyntaxStatus('editor.syntax.document_started')
  }

  adoptPreparedReadyResults(
    prepared: PreparedSyntax | null,
    prefetchRange?: EditorSyntaxRange | null,
  ): void {
    if (!prepared) return

    const guard = this.revision.captureRequestGuard()
    const structural =
      prepared.structural && this.revision.session === prepared.structural.session
        ? prepared.structural
        : null
    if (!structural) {
      this.#adoptReadyStructuralAnalysis(prefetchRange, guard)
    } else if (structural.readyResult) {
      const targetColorKey = currentTargetColorKey(this.#color)
      if (
        !this.#highlighter.active &&
        (structural.readyResult.colorKey ?? null) !== targetColorKey
      ) {
        recolorPreparedMismatch(this.#color, guard)
      } else {
        this.#applyPreparedStructuralResult(structural, structural.readyResult, guard)
        this.#adoptReadyPrefetch(prefetchRange, guard)
      }
    } else if (!this.#observingPreparedStructural) {
      this.#observePreparedStructural(structural, guard)
    }
    this.#highlighter.adoptReadyPrepared(prepared.highlighter, guard)
  }

  adoptReadyAnalysis(prefetchRange?: EditorSyntaxRange | null): void {
    const guard = this.revision.captureRequestGuard()
    this.#adoptReadyStructuralAnalysis(prefetchRange, guard)
    this.#highlighter.adoptReadyAnalysis(guard)
  }

  #adoptReadyStructuralAnalysis(
    prefetchRange: EditorSyntaxRange | null | undefined,
    guard: RequestGuard,
  ): void {
    const canRange = Boolean(
      this.revision.session?.queryRange && this.revision.canProviderQuerySyntaxRange(),
    )
    const visible = canRange ? this.options.getVisibleSyntaxRange() : null
    const structural = this.revision.retained?.read(visible ?? undefined)
    if (structural?.kind !== 'ready') return
    const cachedRange = structural.range ?? structural.result.projection.requestedRanges[0]
    const adoptedRange =
      canRange &&
      visible &&
      cachedRange &&
      cachedRange.startIndex <= visible.startIndex &&
      cachedRange.endIndex >= visible.endIndex
        ? cachedRange
        : visible
    const range = canRange ? adoptedRange : null
    const baseResult = this.revision.retained?.readBaseResult() ?? structural.result
    const adoptedResult = range ? structural.result : baseResult
    if (!matchesTargetStructuralColor(this.#color, adoptedResult)) return
    this.#applySyntaxResult(
      {
        contentVersion: guard.contentVersion,
        parseGeneration: guard.parseGeneration,
        parseId: this.revision.retained?.currentParseId() ?? null,
        baseResult,
        range,
        result: adoptedResult,
        source: range ? 'visible' : 'full',
        suppressWarm: true,
        updatesDocument: true,
      },
      guard,
      nowMs(),
    )
    if (canRange && this.revision.isRequestCurrent(guard)) {
      this.#adoptReadyPrefetch(prefetchRange, guard)
    }
  }

  #adoptReadyPrefetch(
    prefetchRange: EditorSyntaxRange | null | undefined,
    guard: RequestGuard,
  ): void {
    if (!prefetchRange || !this.revision.retained || !this.revision.canQueryCurrentSyntaxRange())
      return
    if (this.viewport.rangeCoveredByTokens(prefetchRange)) return
    const ready = this.revision.retained.read(prefetchRange)
    if (
      ready.kind !== 'ready' ||
      ready.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial
    )
      return
    const cachedRange = ready.range ?? prefetchRange
    if (syntaxRangeCoverage(prefetchRange, [cachedRange]) !== SyntaxRangeCoverage.full) return
    this.#applySyntaxResult(
      {
        contentVersion: guard.contentVersion,
        parseGeneration: guard.parseGeneration,
        parseId: this.revision.retained.currentParseId(),
        baseResult: ready.result,
        range: cachedRange,
        result: ready.result,
        source: 'prefetch',
        suppressWarm: true,
        updatesDocument: false,
      },
      guard,
      nowMs(),
    )
  }

  notifyBaseTextPainted(): void {
    this.#publication.notifyBaseTextPainted()
  }

  clearDocument(): void {
    this.#advanceInitialHighlightConfigurationGeneration()
    resetStructuralColorState(this.#color)
    this.revision.advance()
    this.requests.resetAbortRecovery()
    this.revision.markPlain()
    this.viewport.resetFrameDemand()
    this.#publication.resetPaint('idle')
    this.#highlighter.resetFailures()
    this.viewport.paint.beginDocument()
    this.viewport.clearBracketAndInjectionFacts()
    this.viewport.clearSyntaxRangeCache()
    this.#publication.resetDocument(null)
    this.#disposeSyntaxSession()
    this.#highlighter.disposeHighlighterSession()
    setStructuralTheme(this.#color, null)
    observeStructuralProviderTheme(this.#color)
    this.#highlighter.refreshHighlighterTheme()
    if (!this.#highlighter.active && this.options.pluginHost.getHighlighterProvider() === null) {
      refreshStructuralProviderTheme(this.#color, false)
    }
    this.#logSyntaxStatus('editor.syntax.document_cleared')
  }

  dispose(): void {
    this.disposed = true
    disposeStructuralColorState(this.#color)
    this.revision.advance()
    this.requests.resetAbortRecovery()
    this.revision.markPlain()
    this.viewport.resetFrameDemand()
    if (!this.options.publication) this.#publication.dispose()
    this.requests.dispose()
    this.#highlighter.disposeRequests()
    this.#disposeSyntaxSession()
    this.#highlighter.disposeHighlighterSession()
    if (this.#ownsWorkScheduler) this.#workScheduler.dispose()
  }

  /**
   * Reparses when the capture requirement flips. A provider that registers after the document
   * started — plugin activation is async — would otherwise wait for the next edit to see captures,
   * and the first one it ever gets is the one it needs to paint the file it was opened on.
   */
  syncCaptureRequirement(): void {
    if (this.disposed) return
    if ((this.options.needsSyntaxCaptures?.() ?? false) === this.revision.includesCaptures) return

    this.reloadSyntaxSession()
  }

  reloadHighlighterAndSyntax(): void {
    this.#beginInitialHighlightReplacement('all')
    if (this.disposed) return

    this.#highlighter.resetFailures()
    // Completing a missing provider's theme can settle the replacement
    // synchronously. First hand its colors back to the remaining providers.
    const removed = this.options.pluginHost.getHighlighterProvider() === null
    if (removed) this.#highlighter.disposeHighlighterSession()
    else this.#highlighter.reloadHighlighterSession()
    this.reloadSyntaxSession(false)
    if (removed || !this.options.getSession()) this.#highlighter.refreshHighlighterTheme()
    this.#settlePlainInitialHighlightIfNeeded()
  }

  reloadSyntaxSession(resetInitialHighlight = true): void {
    // Plugin activation resolves async; a provider-changed callback can land
    // after dispose (StrictMode tears the editor down before tree-sitter
    // registers). Recreating a session then leaks an undisposed worker parse.
    if (this.disposed) return

    if (resetInitialHighlight) this.#beginInitialHighlightReplacement('syntax')
    if (this.disposed) return

    resetStructuralColorState(this.#color)
    this.revision.advance()
    this.requests.resetAbortRecovery()
    this.#disposeSyntaxSession()
    this.viewport.clearSyntaxRangeCache()
    this.viewport.clearBracketAndInjectionFacts()

    const session = this.options.getSession()
    if (!session) {
      this.revision.markPlain()
      observeStructuralProviderTheme(this.#color)
      if (!this.#highlighter.active && this.options.pluginHost.getHighlighterProvider() === null) {
        refreshStructuralProviderTheme(this.#color, false)
      }
      this.#settlePlainInitialHighlightIfNeeded()
      return
    }

    this.revision.reopen({
      documentId: this.options.getCurrentSessionDocumentId(),
      languageId: this.options.getLanguageId(),
      textSnapshot: session.getTextSnapshot(),
      snapshot: session.getSnapshot(),
    })
    this.viewport.paint.releaseRetiredColors(this.revision.session !== null)
    observeStructuralTheme(this.#color)
    observeStructuralProviderTheme(this.#color)
    this.options.clearSyntaxFolds()
    this.#logSyntaxStatus('editor.syntax.reloaded')
    const configurationGeneration = this.#publication.configurationGeneration
    if (
      !this.revision.session &&
      this.#highlighter.active &&
      this.#publication.pendingReplacementMatches('syntax', configurationGeneration)
    ) {
      const terminalStatus = this.#publication.lastTerminalStatus ?? 'painted'
      this.#commitInitialHighlightStatus(
        terminalStatus,
        () => this.setTokens(this.#publication.tokens, false),
        configurationGeneration,
      )
    }
    const documentVersion = this.options.getDocumentVersion()
    if (this.revision.retained) {
      const guard = this.revision.captureRequestGuard(documentVersion)
      this.#adoptReadyStructuralAnalysis(undefined, guard)
      if (!this.revision.isRequestCurrent(guard)) return
    }
    if (resetInitialHighlight) this.refresh(documentVersion, null)
    else this.requests.refreshStructuralSyntax(documentVersion, null)
    this.options.notifyChange(null)
    if (!this.#highlighter.active && !this.revision.session) {
      refreshStructuralProviderTheme(this.#color, false)
    } else {
      this.#settlePlainInitialHighlightIfNeeded()
    }
  }

  beginThemeReplacement(): number {
    return this.#beginInitialHighlightReplacement('theme')
  }

  completeThemeReplacement(configurationGeneration: number): boolean {
    if (!this.options.getSession()) return false
    if (this.#color.state.pendingColorReplacement !== null) return false
    if (!this.#publication.pendingReplacementMatches('theme', configurationGeneration)) return false

    const status = this.#publication.lastTerminalStatus ?? this.#currentApplicableTerminalStatus()
    if (status === null) return false
    this.#commitInitialHighlightStatus(
      status,
      () => this.setTokens(this.#publication.tokens, false),
      configurationGeneration,
    )
    return true
  }

  refresh(
    documentVersion: number,
    change: DocumentSessionChange | null,
    options: EditorSyntaxRefreshOptions = {},
  ): void {
    if (!this.options.getSession()) return
    if (
      change &&
      (change.kind === DocumentSessionChangeKind.none ||
        change.kind === DocumentSessionChangeKind.selection ||
        change.kind === DocumentSessionChangeKind.synchronize)
    ) {
      return
    }

    const explicitRetry = change === null
    const retryDegradedPrepared =
      explicitRetry &&
      (this.revision.state.kind === DocumentParseStateKind.error ||
        this.viewport.degraded ||
        this.revision.retained?.hasDegradedOrFailedBase() === true)
    if (explicitRetry) {
      this.viewport.clearUnavailable()
      this.viewport.pruneDegradedAndPartialRangeEntries()
      this.revision.retained?.clearDegradedOrPartialRanges()
    }

    this.options.log?.({
      action: 'editor.syntax.refresh_scheduled',
      level: 'debug',
      syntax: {
        ...this.fallbackFoldSelection,
        changeKind: change?.kind ?? null,
        documentVersion,
        range: options.range ?? null,
      },
    })
    const skipPreparedStructural = this.revision.preparedForCurrentContent && !retryDegradedPrepared
    if (!skipPreparedStructural) {
      this.revision.forgetPreparedContent()
      this.requests.refreshStructuralSyntax(documentVersion, change, options, explicitRetry)
    }
    this.#highlighter.refreshAfterStructure(documentVersion, change, options)
  }

  acceptChange(change: DocumentSessionChange): void {
    if (
      change.kind === DocumentSessionChangeKind.none ||
      change.kind === DocumentSessionChangeKind.selection ||
      change.kind === DocumentSessionChangeKind.synchronize
    ) {
      return
    }
    this.#color.state.pendingColorReplacement = null
    this.#color.recolorRequests.cancel()
    this.requests.cancelStructuralRecords()
    this.requests.clearWarmStop()
    this.#publication.advanceContentVersion()
    this.revision.advance()
    this.requests.resetAbortRecovery()
    this.requests.invalidatePendingEditApply()
    this.requests.armKeystrokePaintGate()
    this.viewport.invalidateFrameDemand()
    this.requests.cancelRanges()
    this.viewport.acceptEdit(change)
    if (!this.revision.session && this.options.getLanguageId() !== null) {
      const session = this.options.getSession()
      if (session && session.getSnapshot().length > 0) {
        this.#color.themeRequests.cancel()
        this.revision.reopen({
          documentId: this.options.getCurrentSessionDocumentId(),
          languageId: this.options.getLanguageId(),
          textSnapshot: session.getTextSnapshot(),
          snapshot: session.getSnapshot(),
        })
        observeStructuralTheme(this.#color)
      }
    }
    if (this.revision.session) this.revision.markLoading()
    this.#highlighter.acceptChange(change)
  }

  prepareReveal?(range: EditorSyntaxRange, signal: PortableAbortSignal) {
    return this.requests.prepareReveal(range, signal)
  }

  refreshVisibleRange(documentVersion: number, options?: EditorSyntaxRefreshOptions): void {
    this.requests.refreshVisibleRange(documentVersion, options)
  }

  prefetchVisibleRange(
    documentVersion: number,
    range: EditorSyntaxRange | null,
    options?: EditorSyntaxRefreshOptions,
  ): boolean {
    return this.requests.prefetchVisibleRange(documentVersion, range, options)
  }

  warmSyntaxAroundRange(
    documentVersion: number,
    range: EditorSyntaxRange | null,
    options?: EditorSyntaxRefreshOptions,
  ): void {
    this.requests.warmSyntaxAroundRange(documentVersion, range, options)
  }

  #resetForProducedStructuralSyntax(documentVersion: number): void {
    this.revision.advance()
    this.requests.invalidatePendingEditApply()
    this.requests.cancelRanges()
    this.requests.cancelStructuralRecords()
    this.viewport.clearSyntaxRangeCache(true)
    this.revision.markLoading()
    this.requests.refreshStructuralSyntax(documentVersion, null, { delayMs: 0 }, false)
  }

  #preparedStructuralConfiguration(
    languageId: EditorSyntaxLanguageId | null,
    hasStructuralProvider: boolean,
    hasHighlighterProvider: boolean,
  ): EditorPreparedStructuralConfiguration | null {
    if (!languageId || !hasStructuralProvider) return null

    return {
      includeCaptures: this.options.needsSyntaxCaptures?.() ?? false,
      includeHighlights: !hasHighlighterProvider,
      syntaxMode: 'range',
    }
  }

  #observePreparedStructural(
    structural: EditorPreparedStructuralBorrow,
    guard: RequestGuard,
  ): void {
    this.#observingPreparedStructural = true
    void structural.result.then(
      (result) => this.#applyPreparedStructuralResult(structural, result, guard),
      (error: unknown) => this.#recoverPreparedStructural(structural, guard, error),
    )
  }

  #observePreparedResults(prepared: PreparedSyntax | null): void {
    if (!prepared) return

    const guard = this.revision.captureRequestGuard()
    const structural =
      prepared.structural && this.revision.session === prepared.structural.session
        ? prepared.structural
        : null
    if (structural && !structural.readyResult) {
      this.#observePreparedStructural(structural, guard)
    }
    this.#highlighter.observePrepared(prepared.highlighter, guard)
  }

  #applyPreparedStructuralResult(
    transfer: EditorPreparedStructuralBorrow,
    result: EditorSyntaxResult,
    guard: RequestGuard,
  ): void {
    if (this.revision.session !== transfer.session) return
    if (!this.revision.isRequestCurrent(guard)) return
    if (guard.replacementEpoch !== this.#publication.colorReplacementEpoch) return
    if (
      !this.#highlighter.active &&
      (result.colorKey ?? null) !== currentTargetColorKey(this.#color)
    ) {
      recolorPreparedMismatch(this.#color, guard)
      return
    }

    const canRange = Boolean(
      this.revision.session?.queryRange && this.revision.canProviderQuerySyntaxRange(),
    )
    const range = canRange ? transfer.range : null
    const baseResult = this.revision.retained?.readBaseResult() ?? result
    this.#applySyntaxResult(
      {
        contentVersion: guard.contentVersion,
        parseGeneration: guard.parseGeneration,
        parseId: this.revision.retained?.currentParseId() ?? null,
        baseResult,
        range,
        result: range ? result : baseResult,
        source: range ? 'visible' : 'full',
        suppressWarm: true,
        updatesDocument: true,
      },
      guard,
      nowMs(),
    )
  }

  #recoverPreparedStructural(
    transfer: EditorPreparedStructuralBorrow,
    guard: RequestGuard,
    error: unknown,
  ): void {
    if (
      !this.#preparedResultStillCurrent(
        transfer.session,
        guard.documentVersion,
        guard.configurationGeneration,
      )
    ) {
      return
    }
    if (guard.parseGeneration !== this.revision.generation) return
    if (guard.replacementEpoch !== this.#publication.colorReplacementEpoch) return
    if (!this.#highlighter.active && shouldHandleDocumentErrorAsThemeFailure(this.#color, guard)) {
      handleStructuralThemeFailure(this.#color, guard, error)
      return
    }

    this.revision.advance()
    this.requests.resetAbortRecovery()
    this.#disposeSyntaxSession()
    const session = this.options.getSession()
    if (!session) return
    this.revision.reopen({
      documentId: this.options.getCurrentSessionDocumentId(),
      languageId: this.options.getLanguageId(),
      textSnapshot: session.getTextSnapshot(),
      snapshot: session.getSnapshot(),
    })
    observeStructuralTheme(this.#color)
    this.requests.refreshStructuralSyntax(guard.documentVersion, null)
  }

  #preparedResultStillCurrent(
    session: EditorSyntaxSession,
    documentVersion: number,
    configurationGeneration: number,
  ): boolean {
    if (documentVersion !== this.options.getDocumentVersion()) return false
    if (configurationGeneration !== this.#publication.configurationGeneration) return false
    return this.revision.session === session
  }

  #disposeSyntaxSession(): void {
    this.#color.state.unsubscribeStructuralTheme?.()
    this.#color.state.unsubscribeStructuralTheme = null
    this.#color.recolorRequests.cancel()
    this.requests.invalidatePendingEditApply()
    this.requests.clearKeystrokePaintGate()
    this.revision.stopObserving()
    this.requests.clearWarmStop()
    this.requests.cancelDocument()
    this.requests.cancelRanges()
    this.viewport.clearSyntaxRangeCache()
    this.revision.release()
    this.#observingPreparedStructural = false
  }

  #handleVisibleRangeRejection(
    range: EditorSyntaxRange,
    error: unknown,
    startedAt: number,
    guard: RequestGuard,
    change: DocumentSessionChange | null = null,
  ): void {
    if (error instanceof DOMException && error.name === 'AbortError') return
    if (!this.revision.isRequestCurrent(guard)) return
    if (!this.#highlighter.active && shouldHandleAsThemeFailure(this.#color, guard)) {
      handleStructuralThemeFailure(this.#color, guard, error)
      return
    }
    const required = this.requests.remainingGapsAfterFailure(range, guard)
    if (!required) return
    if (required.recordsGap) {
      const visible = this.options.getVisibleSyntaxRange()
      if (visible) {
        this.viewport.markUnavailableRecords(visible, true)
      }
    }
    this.#recoverSyntaxError(change, error, startedAt, guard)
  }

  #applySyntaxResult(
    loadResult: EditorSyntaxLoadResult,
    guard: RequestGuard,
    startedAt: number,
  ): boolean {
    if (loadResult.skipApply) return false
    if (!this.revision.isRequestCurrent(guard)) return false
    if (loadResult.contentVersion !== this.#publication.contentVersion) return false
    if (loadResult.parseGeneration !== this.revision.generation) return false
    if (
      !loadResult.updatesDocument &&
      loadResult.range !== null &&
      !this.revision.isParseIdCurrent()
    ) {
      return false
    }
    if (
      loadResult.updatesDocument &&
      loadResult.parseId !== undefined &&
      loadResult.parseId !== null &&
      this.revision.retained &&
      this.revision.retained.currentParseId() !== loadResult.parseId
    ) {
      return false
    }

    this.requests.resetAbortRecovery()
    return this.viewport.duringPublication(() =>
      this.#publishSyntaxResult(loadResult, guard, startedAt),
    )
  }

  #publishSyntaxResult(
    loadResult: EditorSyntaxLoadResult,
    guard: RequestGuard,
    startedAt: number,
  ): boolean {
    const result = loadResult.result
    const analysis = result.projection.analysis
    const isOptional =
      loadResult.source === EditorSyntaxLoadSource.prefetch ||
      loadResult.source === EditorSyntaxLoadSource.warm
    const isFirstRows = loadResult.firstRows === true

    // Optional requests (prefetch / warm) that returned cancelled, terminal partial, or
    // range-unavailable are silent no-ops.
    // The visible request also reports failures from the first-rows shortcut.
    if (
      (isOptional || isFirstRows) &&
      (isTerminalIncompleteSyntaxResult(result) ||
        !syntaxResultCoversRange(result, loadResult.range))
    ) {
      return false
    }

    // Block first-rows provisional paint whenever a color replacement commit is required.
    if (isFirstRows && needsColorReplacement(this.#color, result)) {
      return false
    }

    // Ignore superseded document-refresh range replies BEFORE accepting parse state so an older
    // reply cannot overwrite a newer error/full state and strand the editor in `loading`.
    if (
      loadResult.updatesDocument &&
      loadResult.range !== null &&
      !isFirstRows &&
      loadResult.visibleSequence !== undefined &&
      loadResult.visibleSequence !== this.requests.visibleSequence
    ) {
      return false
    }

    // Accept the base before admitting range answers from its parse.
    if (loadResult.updatesDocument) {
      const published = this.#acceptBaseResult(loadResult, guard)
      if (published !== null) return published
    }

    // Never apply late range-scoped replies or failures once the accepted parse is in full-document mode.
    if (
      loadResult.range !== null &&
      this.revision.state.kind === DocumentParseStateKind.parsed &&
      this.revision.state.mode === EditorSyntaxMode.full
    ) {
      return false
    }

    // Route range-phase rejections from document refreshes through the gap gate so a late
    // rejection cannot downgrade a viewport already settled by prefetch or another range answer.
    if (loadResult.rangeFailure) {
      this.#handleVisibleRangeRejection(
        loadResult.rangeFailure.range,
        loadResult.rangeFailure.error,
        startedAt,
        guard,
        loadResult.rangeFailure.change,
      )
      return true
    }

    // Handle required `cancelled` outcome on a visible range query.
    if (analysis?.kind === EditorSyntaxAnalysisKind.cancelled) {
      if (analysis.reason === 'superseded') return false
      if (!this.#highlighter.active && shouldHandleAsThemeFailure(this.#color, guard)) {
        handleStructuralThemeFailure(
          this.#color,
          guard,
          new Error('Syntax theme range request cancelled'),
        )
        return true
      }
      if (loadResult.range) {
        this.#handleRequiredRangeFailure(loadResult.range, guard, {
          preserveProvisionalPaint: true,
        })
      }
      return true
    }

    // Handle required `range-unavailable` outcome on a visible range query.
    if (result.degraded?.kind === 'range-unavailable') {
      if (!this.#highlighter.active && shouldHandleAsThemeFailure(this.#color, guard)) {
        handleStructuralThemeFailure(this.#color, guard, new Error(result.degraded.message))
        return true
      }
      if (loadResult.range) {
        this.#handleRequiredRangeFailure(loadResult.range, guard, {
          preserveProvisionalPaint: false,
        })
      }
      return true
    }

    // Never allow a late degraded range reply to overwrite already-settled complete coverage.
    if (loadResult.range !== null && !isOptional && !isFirstRows && result.degraded !== null) {
      const { gaps, emptyGap, recordsGap } = this.viewport.stillRequiredGaps(
        loadResult.range,
        this.requests.activePendingVisibleRange(guard),
      )
      if (gaps.length === 0 && !emptyGap && !recordsGap) {
        return false
      }
    }

    const partial = analysis?.kind === EditorSyntaxAnalysisKind.partial
    const terminalPartial = isTerminalIncompleteSyntaxResult(result)
    let coveredPartialRange: EditorSyntaxRange | null = null
    if (partial && loadResult.range !== null) {
      if (loadResult.range.endIndex <= loadResult.range.startIndex) {
        coveredPartialRange = sameSyntaxRange(analysis.coveredRange, loadResult.range)
          ? loadResult.range
          : null
      } else {
        coveredPartialRange =
          intersectSyntaxRanges([loadResult.range], [analysis.coveredRange])[0] ?? null
      }
    }

    if (!loadResult.promotedOnly && !syntaxResultCoversRange(result, loadResult.range)) {
      const requiredRange = !isOptional && !isFirstRows ? loadResult.range : null
      if (!requiredRange) return false
      if (!this.#highlighter.active && needsColorReplacement(this.#color, result)) {
        const handled = handleUnderCoveredRangeColorReplacement(
          this.#color,
          loadResult,
          guard,
          partial,
          coveredPartialRange,
        )
        if (handled !== null) return handled
      } else if (!terminalPartial || !partial || !coveredPartialRange) {
        const preserveProvisionalPaint = terminalPartial && partial
        this.#handleRequiredRangeFailure(requiredRange, guard, {
          preserveProvisionalPaint,
        })
        return preserveProvisionalPaint
      }
    }

    if (editorPerformanceDiagnosticsEnabled()) {
      recordEditorPerformanceDiagnostic('editor.syntax.structural.accepted', () => ({
        documentVersion: guard.documentVersion,
        contentVersion: loadResult.contentVersion,
        source: loadResult.source,
      }))
    }

    // Full-document mode (strictly determined by the result's own scope, never by mid-flight
    // capability changes on a range-scoped reply). In range mode with no visible viewport yet,
    // accept the base parse without publishing full-document coverage so the editor stays loading
    // until an actual viewport range settles.
    if (loadResult.range === null) {
      return this.#publishUnscopedResult(result, guard)
    }

    // Promoted-only fast path (incremental edit where surviving cached entries cover the viewport).
    if (loadResult.promotedOnly) {
      return this.#publishPromotedViewport(loadResult.range, guard)
    }

    // Range mode: check off-screen warm direct retirement before mutating tokens or copyTokens.
    const snapshot = this.options.getSession()?.getTextSnapshot()
    if (!snapshot) return false
    if (
      loadResult.source === EditorSyntaxLoadSource.warm &&
      this.viewport.tryRetireOffScreenWarm(loadResult.range, result, snapshot)
    ) {
      return false
    }

    const admitRange =
      partial &&
      coveredPartialRange &&
      (terminalPartial || needsColorReplacement(this.#color, result))
        ? coveredPartialRange
        : loadResult.range

    // Explicit replacement commit gate runs BEFORE provisional/prefetch/warm admission whenever
    // a theme replacement is pending or the reply's colorKey differs from the displayed store.
    if (needsColorReplacement(this.#color, result)) {
      return tryCommitRangeColorReplacement(this.#color, admitRange, loadResult, guard, snapshot)
    }

    // Admit range entry according to strict disjoint ownership & copy-eligibility rules.
    const admitted = this.viewport.admitRangeEntry(
      admitRange,
      result,
      loadResult.source === EditorSyntaxLoadSource.full ? 'visible' : loadResult.source,
      isFirstRows,
      snapshot,
    )
    if (!admitted) {
      // Even when a terminal partial claims no uncovered token strips (e.g. an authoritative
      // Markdown records query over already-covered strips), still record its failure outcome so
      // the viewport settles instead of staying in `loading`.
      if (terminalPartial && !isOptional && !isFirstRows) {
        this.#handleRequiredRangeFailure(loadResult.range, guard, {
          preserveProvisionalPaint: true,
        })
        return true
      }
      return false
    }

    const visibleRange = this.options.getVisibleSyntaxRange()

    // Paint tokens & copy store (updating `rangeCopyOwner` BEFORE painting for `firstRows` provenance).
    if (!this.#highlighter.active) {
      if (!isOptional && !isFirstRows && result.theme !== undefined) {
        applyCommittedStructuralTheme(this.#color, result.theme)
      }
      this.viewport.paint.paintAfterRangeAdmission(
        admitted,
        isFirstRows,
        partial,
        terminalPartial,
        guard.configurationGeneration,
      )
    }

    // Handle terminal partial on a required visible query (e.g. background complete parse cancelled/failed).
    if (terminalPartial && !isOptional && !isFirstRows) {
      this.#handleRequiredRangeFailure(loadResult.range, guard, {
        preserveProvisionalPaint: true,
      })
      return true
    }

    // Reconcile viewport scope (F1 hole-free composition, prefetch promotion, Markdown records).
    let scopeFactsApplied = false
    if (!partial && !isFirstRows && visibleRange) {
      scopeFactsApplied = this.#reconcilePublishedRange(visibleRange, guard, isOptional)
      if (!this.#highlighter.active && scopeFactsApplied) {
        this.#color.state.hasCommittedStructuralPaint = true
      }
    } else if (
      !this.#highlighter.active &&
      !isFirstRows &&
      !isOptional &&
      partial &&
      !terminalPartial
    ) {
      // Provisional tokens have painted. Settle while preserving external copy ownership.
      this.#color.state.hasCommittedStructuralPaint = true
      this.viewport.paint.settlePartialTokens(
        result.degraded ? 'degraded' : 'painted',
        guard.configurationGeneration,
      )
    }

    // Settle pending structural replacement when an external highlighter owns colors.
    if (
      this.#highlighter.active &&
      !isFirstRows &&
      !partial &&
      this.viewport.publishedScopeCoversViewport() &&
      this.#publication.pendingReplacementMatches('syntax', guard.configurationGeneration)
    ) {
      this.#commitInitialHighlightStatus(
        this.#publication.lastTerminalStatus ?? 'painted',
        () => this.setTokens(this.#publication.tokens, false),
        guard.configurationGeneration,
      )
    }

    // Start background warming after visible/full range settles.
    if (
      !this.#highlighter.active &&
      loadResult.source === EditorSyntaxLoadSource.visible &&
      !isFirstRows &&
      !loadResult.suppressWarm &&
      !this.requests.hasPendingWarm
    ) {
      this.warmSyntaxAroundRange(guard.documentVersion, loadResult.range)
    }

    this.options.log?.({
      action: 'editor.syntax.structural_applied',
      level: 'debug',
      syntax: {
        ...this.fallbackFoldSelection,
        documentVersion: guard.documentVersion,
        contentVersion: loadResult.contentVersion,
        source: loadResult.source,
        foldingSupport: this.revision.session?.foldingSupport ?? 'unsupported',
        foldCount: result.folds.length,
        viewportCovered: this.viewport.publishedScopeCoversViewport(),
        scopeFactsApplied,
        status: this.status,
      },
    })

    // After firstRows, the full visible range request is already under way.
    // For partial answers, avoid re-querying a viewport already covered by provisional tokens.
    if (
      !isFirstRows &&
      !isOptional &&
      !this.viewport.publishedScopeCoversViewport() &&
      !(partial && visibleRange && this.viewport.rangeCoveredByTokens(visibleRange))
    ) {
      this.refreshVisibleRange(guard.documentVersion, { delayMs: 0 })
    }
    this.options.notifyChange(null)
    return true
  }

  #reconcilePublishedRange(
    range: EditorSyntaxRange,
    guard: RequestGuard,
    optional: boolean,
  ): boolean {
    const reconciled = this.viewport.reconcileViewportScope(range, {
      configurationGeneration: guard.configurationGeneration,
    })
    if (reconciled.kind === ReconcileViewportKind.settled) {
      this.viewport.settleReconciledHighlight(
        reconciled,
        reconciled.degraded ? 'degraded' : 'painted',
        guard.configurationGeneration,
      )
      return true
    }
    if (reconciled.kind === ReconcileViewportKind.needsAuthoritativeRecordsQuery) {
      if (!this.requests.refreshStructuralRecords(guard.documentVersion, range)) {
        this.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range })
      }
      return false
    }
    if (!optional && reconciled.kind === ReconcileViewportKind.incomplete) {
      this.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range })
    }
    return false
  }

  /** Returns null when the accepted base still needs its range outcome. */
  #acceptBaseResult(loadResult: EditorSyntaxLoadResult, guard: RequestGuard): boolean | null {
    const baseResult = loadResult.baseResult ?? loadResult.result
    const baseAnalysis = baseResult.projection.analysis
    if (baseAnalysis?.kind === EditorSyntaxAnalysisKind.cancelled) {
      if (baseAnalysis.reason === 'superseded') return false
      this.#settleCancelledOrTerminalPartialBase(guard, loadResult.parseId ?? null)
      return true
    }
    const canRange = Boolean(
      this.revision.session?.queryRange && this.revision.canProviderQuerySyntaxRange(),
    )
    if (isTerminalIncompleteSyntaxResult(baseResult) && (loadResult.range === null || !canRange)) {
      this.#settleCancelledOrTerminalPartialBase(guard, loadResult.parseId ?? null)
      return true
    }

    const mode: 'full' | 'range' = canRange ? 'range' : 'full'
    const parseKind: 'full' | 'partial' =
      baseAnalysis?.kind === EditorSyntaxAnalysisKind.partial ||
      (canRange && loadResult.result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial)
        ? 'partial'
        : 'full'
    this.viewport.acceptSyntaxDocument(
      guard,
      loadResult.parseId ?? null,
      mode,
      parseKind,
      mode === EditorSyntaxMode.full ? baseResult : null,
      loadResult.promotedEntries ?? [],
    )
    if (!canRange) {
      return this.#publishFullDocumentResult(loadResult.result, guard)
    }
    return null
  }

  #publishUnscopedResult(result: EditorSyntaxResult, guard: RequestGuard): boolean {
    if (
      this.revision.state.kind !== DocumentParseStateKind.parsed ||
      this.revision.state.mode !== EditorSyntaxMode.range
    ) {
      return this.#publishFullDocumentResult(result, guard)
    }
    const visibleRange = this.options.getVisibleSyntaxRange()
    if (visibleRange) return this.#publishPromotedViewport(visibleRange, guard)
    this.options.notifyChange(null)
    return true
  }

  #publishFullDocumentResult(result: EditorSyntaxResult, guard: RequestGuard): boolean {
    if (needsColorReplacement(this.#color, result)) {
      return tryCommitFullColorReplacement(this.#color, result, guard)
    }
    const partial = result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial
    const degraded = result.degraded !== null
    this.requests.cancelRanges()
    this.viewport.publishFullScope(result, partial, degraded)

    if (!this.#highlighter.active) {
      this.#color.state.hasCommittedStructuralPaint = true
      if (result.theme !== undefined) applyCommittedStructuralTheme(this.#color, result.theme)
      this.viewport.paint.applyFullTokens(
        result,
        degraded ? 'degraded' : 'painted',
        guard.configurationGeneration,
      )
    } else if (
      this.#publication.pendingReplacementMatches('syntax', guard.configurationGeneration)
    ) {
      this.#commitInitialHighlightStatus(
        this.#publication.lastTerminalStatus ?? 'painted',
        () => this.setTokens(this.#publication.tokens, false),
        guard.configurationGeneration,
      )
    }
    this.options.notifyChange(null)
    return true
  }

  #publishPromotedViewport(sampledRange: EditorSyntaxRange, guard: RequestGuard): boolean {
    const visibleRange = this.options.getVisibleSyntaxRange() ?? sampledRange
    const reconciled = this.viewport.reconcileViewportScope(visibleRange, {
      configurationGeneration: guard.configurationGeneration,
    })
    if (reconciled.kind === ReconcileViewportKind.settled) {
      if (!this.#highlighter.active) {
        this.viewport.publishPromotedTokens(reconciled, guard.configurationGeneration)
      } else if (
        this.#publication.pendingReplacementMatches('syntax', guard.configurationGeneration)
      ) {
        this.#commitInitialHighlightStatus(
          this.#publication.lastTerminalStatus ?? 'painted',
          () => this.setTokens(this.#publication.tokens, false),
          guard.configurationGeneration,
        )
      }
      if (!this.#highlighter.active && !this.requests.hasPendingWarm) {
        this.warmSyntaxAroundRange(guard.documentVersion, visibleRange)
      }
    } else if (reconciled.kind === ReconcileViewportKind.needsAuthoritativeRecordsQuery) {
      if (!this.requests.refreshStructuralRecords(guard.documentVersion, visibleRange)) {
        this.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: visibleRange })
      }
    } else if (reconciled.kind === ReconcileViewportKind.incomplete) {
      this.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: visibleRange })
    }
    this.options.notifyChange(null)
    return true
  }

  #settleCancelledOrTerminalPartialBase(guard: RequestGuard, parseId: number | null): void {
    this.viewport.forgetCarriedRanges()
    this.revision.markTerminalPartial(guard, parseId)
    this.viewport.markFullScopeDegraded()
    if (!this.#highlighter.active) {
      this.#commitInitialHighlightStatus(
        'degraded',
        () => this.options.notifyViewUpdate(),
        guard.configurationGeneration,
      )
    } else if (
      this.#publication.pendingReplacementMatches('syntax', guard.configurationGeneration)
    ) {
      this.#commitInitialHighlightStatus(
        this.#publication.lastTerminalStatus ?? 'painted',
        () => this.setTokens(this.#publication.tokens, false),
        guard.configurationGeneration,
      )
    }
    this.options.notifyChange(null)
  }

  #handleRequiredRangeFailure(
    requestRange: EditorSyntaxRange,
    guard: RequestGuard,
    options: { readonly preserveProvisionalPaint: boolean },
  ): void {
    const required = this.requests.remainingGapsAfterFailure(requestRange, guard)
    if (!required) return
    const visibleRange = this.viewport.applyRequiredRangeFailure(
      requestRange,
      required,
      options.preserveProvisionalPaint,
    )

    if (!visibleRange) {
      this.options.notifyChange(null)
      return
    }

    const reconciled = this.viewport.reconcileViewportScope(visibleRange, {
      configurationGeneration: guard.configurationGeneration,
    })
    if (reconciled.kind === ReconcileViewportKind.incomplete) {
      this.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: visibleRange })
    }
    this.options.notifyChange(null)
  }

  #applySyntaxError(guard: RequestGuard): void {
    if (!this.revision.isRequestCurrent(guard)) return

    this.viewport.forgetCarriedRanges()
    this.revision.markError(guard)
    this.viewport.clearScope()
    this.options.clearSyntaxFolds()
    this.options.setSyntaxCaptures?.([], undefined, { reason: 'structural', degraded: true })
    this.options.notifyViewUpdate()
    if (!this.#highlighter.active) this.#commitInitialHighlightError(guard.configurationGeneration)
    if (
      this.#highlighter.active &&
      this.#publication.pendingReplacementMatches('syntax', guard.configurationGeneration)
    ) {
      const terminalStatus = this.#publication.lastTerminalStatus ?? 'painted'
      this.#commitInitialHighlightStatus(
        terminalStatus,
        () => this.setTokens(this.#publication.tokens, false),
        guard.configurationGeneration,
      )
    }
    warnEditorSyntax('mark structural syntax error', this.#debugContext(guard.documentVersion))
    this.options.notifyChange(null)
  }

  #recoverSyntaxError(
    change: DocumentSessionChange | null,
    error: unknown,
    startedAt: number,
    guard: RequestGuard,
  ): void {
    if (error instanceof DOMException && error.name === 'AbortError') return
    if (!this.revision.isRequestCurrent(guard)) return
    if (
      !change &&
      !this.#highlighter.active &&
      shouldHandleDocumentErrorAsThemeFailure(this.#color, guard)
    ) {
      handleStructuralThemeFailure(this.#color, guard, error)
      return
    }
    const changeKind = change?.kind ?? 'refresh'

    if (!change) this.#applySyntaxError(guard)
    if (change) {
      this.viewport.forgetCarriedRanges()
      warnEditorSyntax('reload structural syntax after edit failure', {
        ...this.#debugContext(guard.documentVersion),
        changeKind,
      })
      this.reloadSyntaxSession(false)
    }

    this.options.log?.({
      action: 'editor.syntax.structural_request_failed',
      level: 'error',
      error: syntaxLogError(error),
      syntax: {
        ...this.#debugContext(guard.documentVersion),
        changeKind,
        startedAt,
      },
    })
    warnEditorSyntax(`structural syntax request failed: ${syntaxErrorMessage(error)}`, {
      ...this.#debugContext(guard.documentVersion),
      changeKind,
      error: syntaxDebugError(error),
      startedAt,
    })
  }

  #debugContext(documentVersion: number): EditorSyntaxDebugPayload {
    const session = this.options.getSession()
    return {
      currentDocumentVersion: this.options.getDocumentVersion(),
      documentId: this.options.getCurrentSessionDocumentId(),
      documentLength: session?.getSnapshot().length ?? null,
      documentVersion,
      hasHighlighterSession: Boolean(this.#highlighter.active),
      hasSyntaxSession: Boolean(this.revision.session),
      languageId: this.options.getLanguageId(),
      syntaxStatus: this.viewport.structuralBaseStatus(),
      ...this.fallbackFoldSelection,
    }
  }

  #beginInitialHighlightReplacement(replacement: InitialHighlightReplacement): number {
    const generation = this.#publication.beginReplacement(replacement)
    this.requests.clearObsoleteWarmStop()
    return generation
  }

  #settlePlainInitialHighlightIfNeeded(): void {
    if (!this.options.getSession()) return
    if (this.#highlighter.active || this.revision.session) return
    if (this.#color.state.pendingColorReplacement !== null) return

    this.#commitInitialHighlightStatus(
      'plain',
      () => this.options.notifyViewUpdate(),
      this.#publication.configurationGeneration,
    )
  }

  #currentApplicableTerminalStatus(): SettledHighlightStatus | null {
    if (this.#highlighter.active) {
      if (this.#publication.initialHighlightStatus === EditorInitialHighlightStatus.error)
        return 'error'
      if (this.#publication.initialHighlightStatus === EditorInitialHighlightStatus.loading)
        return null
      return 'painted'
    }
    if (this.revision.session) {
      const status = this.status
      if (status === EditorSyntaxStatus.loading) return null
      if (status === EditorSyntaxStatus.degraded) return 'degraded'
      if (status === EditorSyntaxStatus.error) return 'error'
      return 'painted'
    }
    return 'plain'
  }

  #commitInitialHighlightError(configurationGeneration: number): void {
    this.#commitInitialHighlightStatus(
      'error',
      () => this.options.notifyViewUpdate(),
      configurationGeneration,
    )
  }

  #commitInitialHighlightStatus(
    status: SettledHighlightStatus,
    publish: () => void,
    configurationGeneration: number,
  ): void {
    this.#highlighter.commit(status, publish, configurationGeneration)
  }

  #advanceInitialHighlightConfigurationGeneration(): void {
    this.requests.clearWarmStop()
    this.#publication.advanceConfiguration()
  }

  #logSyntaxStatus(action: string, level: 'debug' | 'info' | 'warn' | 'error' = 'info'): void {
    recordEditorPerformanceDiagnostic(action, () =>
      this.#debugContext(this.options.getDocumentVersion()),
    )
    this.options.log?.({
      action,
      level,
      syntax: this.#debugContext(this.options.getDocumentVersion()),
    })
  }
}

export const createEditorSyntaxController: EditorSyntaxControllerFactory = (options) =>
  new EditorSyntaxController(options)
