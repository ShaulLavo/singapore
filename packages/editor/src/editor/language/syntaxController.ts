import {
  type DocumentSessionChange,
  editorThemesEqual,
  isTerminalIncompleteSyntaxResult,
  type BracketInfo,
  type EditorSyntaxInjection,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorSyntaxSession,
  type EditorSyntaxLanguageId,
  type EditorTheme,
  EditorTokenStore,
  EditorWorkScheduler,
} from '@singapore-editor/core'
import {
  type EditorAnalysisDisplayDemand,
  syntaxResultCoversRange,
  nextWorkSchedulerScopeId,
  intersectSyntaxRanges,
  sameSyntaxRange,
  syntaxRangeCoverage,
  nowMs,
  editorPerformanceDiagnosticsEnabled,
  recordEditorPerformanceDiagnostic,
} from '@singapore-editor/core/internals'
import type { EditorLogInput } from '../../plugins'
import type {
  EditorSyntaxStatus,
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
  type EditorInitialHighlightStatus,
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
import { SyntaxRevision } from './syntaxRevision'
import { SyntaxHighlighter } from './syntaxHighlighter'
import {
  type EditorSyntaxDebugPayload,
  warnEditorSyntax,
  syntaxLogError,
  syntaxDebugError,
  syntaxErrorMessage,
} from './syntaxDiagnostics'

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

export type SyntaxControllerInstaller = {
  isInstalled(): boolean
  install(create: EditorSyntaxControllerFactory, isActive: () => boolean): boolean
}

export type EditorFallbackFoldReason =
  | 'no-language'
  | 'no-session'
  | 'unsupported'
  | 'structural-error'

export function fallbackFoldReason(options: {
  readonly languageId: EditorSyntaxLanguageId | null
  readonly session: Pick<EditorSyntaxSession, 'foldingSupport'> | null
  readonly status: EditorSyntaxStatus
}): EditorFallbackFoldReason | null {
  if (!options.session) return options.languageId ? 'no-session' : 'no-language'
  if (options.status === 'error') return 'structural-error'
  if (options.session.foldingSupport === 'unsupported') return 'unsupported'
  return null
}

export class EditorSyntaxController {
  readonly #publication: SyntaxPublication
  private readonly viewport: SyntaxViewport
  private readonly revision: SyntaxRevision
  private readonly requests: SyntaxRequests
  readonly #highlighter: SyntaxHighlighter
  readonly #structuralThemeRequests: LatestAsyncRequest<EditorTheme | null | undefined>
  readonly #structuralRecolorRequests: LatestAsyncRequest<EditorSyntaxResult>
  private disposed = false
  #observingPreparedStructural = false
  #committedColorKey: string | null = null
  #hasCommittedStructuralPaint = false
  #pendingColorReplacement: {
    readonly epoch: number
    readonly targetColorKey: string | null
  } | null = null
  #structuralTheme: EditorTheme | null = null
  #structuralProviderTheme: EditorTheme | null = null
  #unsubscribeStructuralTheme: (() => void) | null = null
  #unsubscribeProviderTheme: (() => void) | null = null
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
    this.#structuralThemeRequests = new LatestAsyncRequest<EditorTheme | null | undefined>({
      key: `${keyPrefix}editor.syntax.structuralTheme`,
      taskClass: 'background-derived',
      scheduler,
    })
    this.#structuralRecolorRequests = new LatestAsyncRequest<EditorSyntaxResult>({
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
        setTokens: (tokens, current) => this.setTokens(tokens, current),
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
        debugContext: (...args) => this.#debugContext(...args),
      },
      this.#publication,
      this.revision,
      this.viewport,
      () => this.#highlighter.active,
      scheduler,
      keyPrefix,
    )
    this.#observeStructuralProviderTheme()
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
      this.#publication.initialHighlightStatus !== 'loading' &&
      this.status !== 'loading'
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
    return this.#publication.tokens
  }

  setDisplayDemand(demand: EditorAnalysisDisplayDemand): void {
    this.viewport.setDisplayDemand(demand)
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
    return this.#structuralProviderTheme
  }

  get theme(): EditorTheme | null {
    return this.#highlighter.active ? this.#highlighter.theme : this.#structuralTheme
  }

  refreshHighlighterTheme(retryFailed = true): void {
    this.#highlighter.refreshHighlighterTheme(retryFailed)
    if (
      !this.#highlighter.active &&
      this.options.pluginHost.getHighlighterProvider() === null &&
      !this.revision.session
    ) {
      this.#refreshStructuralProviderTheme(false)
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
    const structuralConfiguration = this.#preparedStructuralConfiguration(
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
    this.#resetStructuralColorState()
    this.#disposeSyntaxSession()
    this.#highlighter.disposeHighlighterSession()
    this.viewport.paint.clearPendingStrips()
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
    this.#observeStructuralTheme()
    this.#observeStructuralProviderTheme()
    if (hasStructuralProviderTheme) this.#refreshStructuralProviderTheme(false)
    this.#observePreparedResults(prepared)
    this.#logSyntaxStatus('editor.syntax.document_started')
  }

  adoptPreparedReadyResults(
    prepared: PreparedSyntax | null,
    prefetchRange?: EditorSyntaxRange | null,
  ): void {
    if (!prepared) return

    const guard = this.revision.captureRequestGuard()
    const structural = prepared.structural
    if (!structural) {
      this.#adoptReadyStructuralAnalysis(prefetchRange, guard)
    } else if (structural.readyResult) {
      const targetColorKey = this.#currentTargetColorKey()
      if (
        !this.#highlighter.active &&
        (structural.readyResult.colorKey ?? null) !== targetColorKey
      ) {
        this.#recolorPreparedMismatch(guard)
      } else {
        this.#applyPreparedStructuralResult(structural, structural.readyResult, guard)
        this.#adoptReadyPrefetch(prefetchRange, guard)
      }
    } else {
      if (!this.#observingPreparedStructural) this.#observePreparedStructural(structural, guard)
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
    this.#applySyntaxResult(
      {
        contentVersion: guard.contentVersion,
        parseGeneration: guard.parseGeneration,
        parseId: this.revision.retained?.currentParseId() ?? null,
        baseResult,
        range,
        result: range ? structural.result : baseResult,
        source: range ? 'visible' : 'full',
        suppressWarm: true,
        updatesDocument: true,
      },
      guard,
      nowMs(),
    )
    if (canRange) this.#adoptReadyPrefetch(prefetchRange, guard)
  }

  #adoptReadyPrefetch(
    prefetchRange: EditorSyntaxRange | null | undefined,
    guard: RequestGuard,
  ): void {
    if (!prefetchRange || !this.revision.retained || !this.revision.canQueryCurrentSyntaxRange())
      return
    if (this.viewport.rangeCoveredByTokens(prefetchRange)) return
    const ready = this.revision.retained.read(prefetchRange)
    if (ready.kind !== 'ready' || ready.result.projection.analysis?.kind === 'partial') return
    const cachedRange = ready.range ?? prefetchRange
    if (syntaxRangeCoverage(prefetchRange, [cachedRange]) !== 'full') return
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
    this.#resetStructuralColorState()
    this.revision.advance()
    this.requests.resetAbortRecovery()
    this.revision.markPlain()
    this.viewport.resetFrameDemand()
    this.#publication.resetPaint('idle')
    this.#highlighter.resetFailures()
    this.viewport.paint.beginDocument()
    this.viewport.clearBracketAndInjectionFacts()
    this.viewport.paint.clearPendingStrips()
    this.viewport.clearSyntaxRangeCache()
    this.#publication.resetDocument(null)
    this.#disposeSyntaxSession()
    this.#highlighter.disposeHighlighterSession()
    this.#setStructuralTheme(null)
    this.#observeStructuralProviderTheme()
    this.#highlighter.refreshHighlighterTheme()
    if (!this.#highlighter.active && this.options.pluginHost.getHighlighterProvider() === null) {
      this.#refreshStructuralProviderTheme(false)
    }
    this.#logSyntaxStatus('editor.syntax.document_cleared')
  }

  dispose(): void {
    this.disposed = true
    this.#unsubscribeStructuralTheme?.()
    this.#unsubscribeStructuralTheme = null
    this.#unsubscribeProviderTheme?.()
    this.#unsubscribeProviderTheme = null
    this.#structuralThemeRequests.dispose()
    this.#structuralRecolorRequests.dispose()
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
    this.#highlighter.reloadHighlighterSession()
    this.reloadSyntaxSession(false)
    if (!this.options.getSession()) this.#highlighter.refreshHighlighterTheme()
    this.#settlePlainInitialHighlightIfNeeded()
  }

  reloadSyntaxSession(resetInitialHighlight = true): void {
    // Plugin activation resolves async; a provider-changed callback can land
    // after dispose (StrictMode tears the editor down before tree-sitter
    // registers). Recreating a session then leaks an undisposed worker parse.
    if (this.disposed) return

    if (resetInitialHighlight) this.#beginInitialHighlightReplacement('syntax')
    if (this.disposed) return

    this.#resetStructuralColorState()
    this.revision.advance()
    this.requests.resetAbortRecovery()
    this.#disposeSyntaxSession()
    this.viewport.clearSyntaxRangeCache()
    this.viewport.clearBracketAndInjectionFacts()

    const session = this.options.getSession()
    if (!session) {
      this.revision.markPlain()
      this.#observeStructuralProviderTheme()
      if (!this.#highlighter.active && this.options.pluginHost.getHighlighterProvider() === null) {
        this.#refreshStructuralProviderTheme(false)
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
    this.#observeStructuralTheme()
    this.#observeStructuralProviderTheme()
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
    if (resetInitialHighlight) this.refresh(documentVersion, null)
    else this.requests.refreshStructuralSyntax(documentVersion, null)
    this.options.notifyChange(null)
    if (!this.#highlighter.active && !this.revision.session) {
      this.#refreshStructuralProviderTheme(false)
    } else {
      this.#settlePlainInitialHighlightIfNeeded()
    }
  }

  beginThemeReplacement(): number {
    return this.#beginInitialHighlightReplacement('theme')
  }

  completeThemeReplacement(configurationGeneration: number): boolean {
    if (!this.options.getSession()) return false
    if (this.#pendingColorReplacement !== null) return false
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
      (change.kind === 'none' || change.kind === 'selection' || change.kind === 'synchronize')
    ) {
      return
    }

    const explicitRetry = change === null
    const retryDegradedPrepared =
      explicitRetry &&
      (this.revision.state.kind === 'error' ||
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
    if (change.kind === 'none' || change.kind === 'selection' || change.kind === 'synchronize') {
      return
    }
    this.#pendingColorReplacement = null
    this.#structuralRecolorRequests.cancel()
    this.requests.clearWarmStop()
    this.#publication.advanceContentVersion()
    this.revision.advance()
    this.requests.resetAbortRecovery()
    this.requests.invalidatePendingEditApply()
    this.requests.armKeystrokePaintGate()
    this.viewport.invalidateFrameDemand()
    this.requests.cancelRanges()
    this.viewport.acceptEdit(change)
    if (this.revision.session) this.revision.markLoading()
    this.#highlighter.acceptChange(change)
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
    const hadRangeOwnedPaint = this.viewport.prepareProducedSyntaxReset()
    this.revision.advance()
    this.requests.invalidatePendingEditApply()
    this.requests.cancelRanges()
    this.viewport.clearSyntaxRangeCache()
    if (hadRangeOwnedPaint) this.viewport.paint.preserveProducedSyntaxPaint()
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
      () => this.#recoverPreparedStructural(structural, guard),
    )
  }

  #observePreparedResults(prepared: PreparedSyntax | null): void {
    if (!prepared) return

    const guard = this.revision.captureRequestGuard()
    const structural = prepared.structural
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
    if (!this.#highlighter.active && (result.colorKey ?? null) !== this.#currentTargetColorKey()) {
      this.#recolorPreparedMismatch(guard)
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

  #recoverPreparedStructural(transfer: EditorPreparedStructuralBorrow, guard: RequestGuard): void {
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
    this.#unsubscribeStructuralTheme?.()
    this.#unsubscribeStructuralTheme = null
    this.#structuralRecolorRequests.cancel()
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
    if (!this.#highlighter.active && this.#shouldHandleAsThemeFailure(guard)) {
      this.#handleStructuralThemeFailure(guard, error)
      return
    }
    if (this.revision.state.kind === 'parsed' && this.revision.state.mode === 'full') return
    const { gaps, emptyGap, recordsGap } = this.viewport.stillRequiredGaps(
      range,
      this.requests.activePendingVisibleRange(guard),
    )
    if (gaps.length === 0 && !emptyGap && !recordsGap) {
      if (
        !this.viewport.publishedScopeCoversViewport() &&
        !this.requests.activePendingVisibleRange(guard)
      ) {
        this.refreshVisibleRange(guard.documentVersion, { delayMs: 0 })
      }
      return
    }
    if (recordsGap) {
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
    const isOptional = loadResult.source === 'prefetch' || loadResult.source === 'warm'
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
    if (isFirstRows && this.#needsColorReplacement(result)) {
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
      this.revision.state.kind === 'parsed' &&
      this.revision.state.mode === 'full'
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
    if (analysis?.kind === 'cancelled') {
      if (analysis.reason === 'superseded') return false
      if (loadResult.range) {
        this.#handleRequiredRangeFailure(loadResult.range, guard, {
          preserveProvisionalPaint: true,
        })
      }
      return true
    }

    // Handle required `range-unavailable` outcome on a visible range query.
    if (result.degraded?.kind === 'range-unavailable') {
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

    const partial = analysis?.kind === 'partial'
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
      const preserveProvisionalPaint = terminalPartial && partial
      if (!preserveProvisionalPaint || !coveredPartialRange) {
        this.#handleRequiredRangeFailure(requiredRange, guard, { preserveProvisionalPaint })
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
      loadResult.source === 'warm' &&
      this.viewport.tryRetireOffScreenWarm(loadResult.range, result, snapshot)
    ) {
      return false
    }

    const admitRange =
      terminalPartial && partial && coveredPartialRange ? coveredPartialRange : loadResult.range

    // Explicit replacement commit gate runs BEFORE provisional/prefetch/warm admission whenever
    // a theme replacement is pending or the reply's colorKey differs from the displayed store.
    if (this.#needsColorReplacement(result)) {
      return this.#tryCommitRangeColorReplacement(admitRange, loadResult, guard, snapshot)
    }

    // Admit range entry according to strict disjoint ownership & copy-eligibility rules.
    const admitted = this.viewport.admitRangeEntry(
      admitRange,
      result,
      loadResult.source === 'full' ? 'visible' : loadResult.source,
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
        this.#applyCommittedStructuralTheme(result.theme)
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
        this.#hasCommittedStructuralPaint = true
      }
    } else if (
      !this.#highlighter.active &&
      !isFirstRows &&
      !isOptional &&
      partial &&
      !terminalPartial
    ) {
      // Provisional tokens have painted. Settle while preserving external copy ownership.
      this.#hasCommittedStructuralPaint = true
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
      loadResult.source === 'visible' &&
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
    if (reconciled.kind === 'settled') {
      this.viewport.settleReconciledHighlight(
        reconciled,
        reconciled.degraded ? 'degraded' : 'painted',
        guard.configurationGeneration,
      )
      return true
    }
    if (
      reconciled.kind === 'needs-authoritative-records-query' ||
      (!optional && reconciled.kind === 'incomplete')
    ) {
      this.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range })
    }
    return false
  }

  /** Returns null when the accepted base still needs its range outcome. */
  #acceptBaseResult(loadResult: EditorSyntaxLoadResult, guard: RequestGuard): boolean | null {
    const baseResult = loadResult.baseResult ?? loadResult.result
    const baseAnalysis = baseResult.projection.analysis
    if (baseAnalysis?.kind === 'cancelled') {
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
      baseAnalysis?.kind === 'partial' ||
      (canRange && loadResult.result.projection.analysis?.kind === 'partial')
        ? 'partial'
        : 'full'
    this.viewport.acceptSyntaxDocument(
      guard,
      loadResult.parseId ?? null,
      mode,
      parseKind,
      mode === 'full' ? baseResult : null,
      loadResult.promotedEntries ?? [],
    )
    if (!canRange) {
      return this.#publishFullDocumentResult(baseResult, guard)
    }
    return null
  }

  #publishUnscopedResult(result: EditorSyntaxResult, guard: RequestGuard): boolean {
    if (this.revision.state.kind !== 'parsed' || this.revision.state.mode !== 'range') {
      return this.#publishFullDocumentResult(result, guard)
    }
    const visibleRange = this.options.getVisibleSyntaxRange()
    if (visibleRange) return this.#publishPromotedViewport(visibleRange, guard)
    this.options.notifyChange(null)
    return true
  }

  #publishFullDocumentResult(result: EditorSyntaxResult, guard: RequestGuard): boolean {
    if (this.#needsColorReplacement(result)) {
      return this.#tryCommitFullColorReplacement(result, guard)
    }
    const partial = result.projection.analysis?.kind === 'partial'
    const degraded = result.degraded !== null
    this.requests.cancelRanges()
    this.viewport.publishFullScope(result, partial, degraded)

    if (!this.#highlighter.active) {
      this.#hasCommittedStructuralPaint = true
      if (result.theme !== undefined) this.#applyCommittedStructuralTheme(result.theme)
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
    if (reconciled.kind === 'settled') {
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
    } else if (
      reconciled.kind === 'incomplete' ||
      reconciled.kind === 'needs-authoritative-records-query'
    ) {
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
    if (this.revision.state.kind === 'parsed' && this.revision.state.mode === 'full') return
    const { gaps, emptyGap, recordsGap } = this.viewport.stillRequiredGaps(
      requestRange,
      this.requests.activePendingVisibleRange(guard),
    )
    if (gaps.length === 0 && !emptyGap && !recordsGap) {
      if (
        !this.viewport.publishedScopeCoversViewport() &&
        !this.requests.activePendingVisibleRange(guard)
      ) {
        this.refreshVisibleRange(guard.documentVersion, { delayMs: 0 })
      }
      return
    }

    const visibleRange = this.viewport.applyRequiredRangeFailure(
      requestRange,
      { gaps, emptyGap, recordsGap },
      options.preserveProvisionalPaint,
    )

    if (!visibleRange) {
      this.options.notifyChange(null)
      return
    }

    const reconciled = this.viewport.reconcileViewportScope(visibleRange, {
      configurationGeneration: guard.configurationGeneration,
    })
    if (reconciled.kind === 'incomplete') {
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
    this.options.setSyntaxCaptures?.([], undefined)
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
      this.#shouldHandleDocumentErrorAsThemeFailure(guard)
    ) {
      this.#handleStructuralThemeFailure(guard, error)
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
    if (this.#pendingColorReplacement !== null) return

    this.#commitInitialHighlightStatus(
      'plain',
      () => this.options.notifyViewUpdate(),
      this.#publication.configurationGeneration,
    )
  }

  #currentApplicableTerminalStatus(): SettledHighlightStatus | null {
    if (this.#highlighter.active) {
      if (this.#publication.initialHighlightStatus === 'error') return 'error'
      if (this.#publication.initialHighlightStatus === 'loading') return null
      return 'painted'
    }
    if (this.revision.session) {
      const status = this.status
      if (status === 'loading') return null
      if (status === 'degraded') return 'degraded'
      if (status === 'error') return 'error'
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

  #resetStructuralColorState(): void {
    this.#committedColorKey = null
    this.#hasCommittedStructuralPaint = false
    this.#pendingColorReplacement = null
    this.#structuralThemeRequests.cancel()
    this.#structuralRecolorRequests.cancel()
  }

  #currentTargetColorKey(): string | null {
    if (this.revision.retained) return this.revision.retained.colorKey()
    if (this.revision.session) return this.revision.session.colorKey?.() ?? null
    return this.options.pluginHost.getSyntaxProvider()?.colorKey?.() ?? null
  }

  #isThemedStructuralProvider(): boolean {
    if (this.#pendingColorReplacement !== null) return true
    if (this.#currentTargetColorKey() !== null) return true
    const provider = this.options.pluginHost.getSyntaxProvider()
    return provider?.loadTheme !== undefined || provider?.onDidChangeTheme !== undefined
  }

  #needsColorReplacement(result: EditorSyntaxResult): boolean {
    if (this.#highlighter.active) return false
    return (
      this.#pendingColorReplacement !== null ||
      (result.colorKey ?? null) !== this.#committedColorKey
    )
  }

  #shouldHandleAsThemeFailure(guard: RequestGuard): boolean {
    if (this.#pendingColorReplacement !== null) return true
    return (
      this.#isThemedStructuralProvider() &&
      !this.#hasCommittedStructuralPaint &&
      guard.replacementEpoch === this.#publication.colorReplacementEpoch
    )
  }

  #shouldHandleDocumentErrorAsThemeFailure(guard: RequestGuard): boolean {
    if (this.#pendingColorReplacement !== null) return true
    return (
      this.#isThemedStructuralProvider() &&
      !this.#hasCommittedStructuralPaint &&
      this.revision.retained?.readBaseResult() !== null &&
      guard.replacementEpoch === this.#publication.colorReplacementEpoch
    )
  }

  #beginStructuralColorReplacement(): number {
    const epoch = this.#publication.advanceColorReplacementEpoch()
    this.#beginInitialHighlightReplacement('theme')
    this.#pendingColorReplacement = {
      epoch,
      targetColorKey: this.#currentTargetColorKey(),
    }
    return epoch
  }

  #observeStructuralTheme(): void {
    this.#unsubscribeStructuralTheme?.()
    this.#unsubscribeStructuralTheme = null
    const retained = this.revision.retained
    if (retained) {
      this.#unsubscribeStructuralTheme = retained.onDidChangeTheme(() => {
        if (this.revision.retained !== retained) return
        this.#handleStructuralThemeChange()
      })
      return
    }
    const session = this.revision.session
    const unsubscribe = session?.onDidChangeTheme?.(() => {
      if (this.revision.session !== session) return
      this.#handleStructuralThemeChange()
    })
    this.#unsubscribeStructuralTheme = typeof unsubscribe === 'function' ? unsubscribe : null
  }

  #observeStructuralProviderTheme(): void {
    this.#unsubscribeProviderTheme?.()
    this.#unsubscribeProviderTheme = null
    const provider = this.options.pluginHost?.getSyntaxProvider?.()
    if (!provider?.onDidChangeTheme) return
    const disposable = provider.onDidChangeTheme(() => {
      if (this.options.pluginHost?.getSyntaxProvider?.() !== provider) return
      this.#handleProviderThemeChange()
    })
    this.#unsubscribeProviderTheme = () => disposable.dispose()
  }

  #handleProviderThemeChange(): void {
    if (this.disposed || this.#highlighter.active) return
    if (this.revision.retained) {
      // Syncing colorKey triggers retained.onDidChangeTheme once if the key drifted, without
      // duplicating notifications when the session also fires onDidChangeTheme.
      this.revision.retained.colorKey()
      return
    }
    if (this.revision.session) {
      this.#handleStructuralThemeChange()
      return
    }
    this.#refreshStructuralProviderTheme(true)
  }

  #handleStructuralThemeChange(): void {
    if (this.disposed || this.#highlighter.active) return
    const epoch = this.#beginStructuralColorReplacement()
    this.requests.cancelRanges()
    this.#structuralRecolorRequests.cancel()
    this.#structuralThemeRequests.cancel()
    this.viewport.clearRangeCacheForThemeReplacement()

    const documentSession = this.options.getSession()
    if (!documentSession || !this.revision.session) {
      this.#refreshStructuralProviderTheme(false, epoch)
      return
    }
    const documentVersion = this.options.getDocumentVersion()
    if (this.revision.state.kind === 'loading') {
      // Keep the in-flight structural parse alive and join it under the new replacement epoch.
      this.requests.refreshStructuralSyntax(documentVersion, null, { delayMs: 0 }, false)
      return
    }
    if (this.revision.session.queryRange && this.revision.canQueryCurrentSyntaxRange()) {
      const visibleRange = this.options.getVisibleSyntaxRange()
      if (visibleRange) {
        this.requests.refreshVisibleRange(documentVersion, { delayMs: 0, range: visibleRange })
      }
      return
    }
    this.#recolorStructuralFull(this.revision.captureRequestGuard(documentVersion))
  }

  #recolorStructuralFull(guard: RequestGuard): void {
    const session = this.revision.session
    const retained = this.revision.retained
    const documentSession = this.options.getSession()
    if (!session || !documentSession) return
    this.#structuralRecolorRequests.schedule({
      delayMs: 0,
      tags: { version: guard.documentVersion, configuration: 'structuralRecolor' },
      run: (signal) => {
        if (retained) return retained.recolor(signal)
        if (session.recolorFull) return session.recolorFull(signal)
        return session.refresh(documentSession.getTextSnapshot())
      },
      apply: (result) => {
        if (!this.revision.isRequestCurrent(guard)) return
        if (guard.replacementEpoch !== this.#publication.colorReplacementEpoch) return
        this.viewport.duringPublication(() => this.#publishFullDocumentResult(result, guard))
      },
      fail: (error) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (!this.revision.isRequestCurrent(guard)) return
        if (guard.replacementEpoch !== this.#publication.colorReplacementEpoch) return
        this.#handleStructuralThemeFailure(guard, error)
      },
    })
  }

  #refreshStructuralProviderTheme(advanceEpoch: boolean, explicitEpoch?: number): void {
    if (
      this.disposed ||
      this.#highlighter.active ||
      this.options.pluginHost.getHighlighterProvider() !== null ||
      this.revision.session
    ) {
      return
    }
    const provider = this.options.pluginHost.getSyntaxProvider()
    if (!provider?.loadTheme) {
      this.#structuralThemeRequests.cancel()
      this.#pendingColorReplacement = null
      this.#committedColorKey = null
      this.#applyCommittedStructuralTheme(null)
      this.#settlePlainInitialHighlightIfNeeded()
      return
    }

    const epoch =
      explicitEpoch ??
      (advanceEpoch
        ? this.#beginStructuralColorReplacement()
        : this.#publication.colorReplacementEpoch)
    const targetColorKey = provider.colorKey?.() ?? null
    const targetThemeId = provider.themeId?.() ?? null
    this.#pendingColorReplacement = { epoch, targetColorKey }
    const documentVersion = this.options.getDocumentVersion()
    const configurationGeneration = this.#publication.configurationGeneration
    const guard: RequestGuard = {
      documentVersion,
      contentVersion: this.#publication.contentVersion,
      configurationGeneration,
      parseGeneration: this.revision.generation,
      replacementEpoch: epoch,
    }
    this.#structuralThemeRequests.schedule({
      tags: { configuration: 'structuralTheme' },
      run: (signal) => provider.loadTheme!(signal),
      apply: (theme) => {
        if (this.disposed || this.#highlighter.active || this.revision.session) return
        if (documentVersion !== this.options.getDocumentVersion()) return
        if (configurationGeneration !== this.#publication.configurationGeneration) return
        if (epoch !== this.#publication.colorReplacementEpoch) return
        this.#pendingColorReplacement = null
        if (theme === undefined) {
          this.#settlePlainInitialHighlightIfNeeded()
          return
        }
        this.#committedColorKey = targetColorKey
        this.#hasCommittedStructuralPaint = true
        this.#setStructuralTheme(null)
        this.#setStructuralProviderTheme(theme)
        if (this.options.getSession()) {
          this.#commitInitialHighlightStatus(
            'plain',
            () => this.options.notifyViewUpdate(),
            configurationGeneration,
          )
        }
        this.#emitThemeCommitted(targetColorKey, targetThemeId)
      },
      fail: (error) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (this.disposed || this.#highlighter.active || this.revision.session) return
        if (documentVersion !== this.options.getDocumentVersion()) return
        if (configurationGeneration !== this.#publication.configurationGeneration) return
        if (epoch !== this.#publication.colorReplacementEpoch) return
        this.#handleStructuralThemeFailure(guard, error)
      },
    })
  }

  #tryCommitRangeColorReplacement(
    admitRange: EditorSyntaxRange,
    loadResult: EditorSyntaxLoadResult,
    guard: RequestGuard,
    snapshot: NonNullable<
      ReturnType<NonNullable<ReturnType<SyntaxHostOptions['getSession']>>['getTextSnapshot']>
    >,
  ): boolean {
    if (guard.replacementEpoch !== this.#publication.colorReplacementEpoch) return false
    const result = loadResult.result
    const incomingColorKey = result.colorKey ?? null
    const targetColorKey = this.#currentTargetColorKey()
    const isOptional = loadResult.source === 'prefetch' || loadResult.source === 'warm'
    const isFirstRows = loadResult.firstRows === true
    if (incomingColorKey !== targetColorKey) {
      if (
        !isOptional &&
        !isFirstRows &&
        (this.#pendingColorReplacement?.epoch === guard.replacementEpoch ||
          !this.#hasCommittedStructuralPaint)
      ) {
        this.#handleStructuralThemeFailure(guard, new Error('Syntax result colorKey mismatch'))
      }
      return false
    }
    if (loadResult.contentVersion !== this.#publication.contentVersion) return false
    const isVisibleOrFull = loadResult.source === 'visible' || loadResult.source === 'full'
    const displayedVisible = this.options.getVisibleSyntaxRange()
    if (
      !isVisibleOrFull ||
      isFirstRows ||
      !displayedVisible ||
      !this.#rangeCoversDisplayedViewport(admitRange, displayedVisible)
    ) {
      if (
        !isOptional &&
        !isFirstRows &&
        displayedVisible &&
        this.#pendingColorReplacement?.epoch === guard.replacementEpoch
      ) {
        this.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: displayedVisible })
      }
      return false
    }

    return this.#commitRangeColorReplacement(
      admitRange,
      loadResult,
      displayedVisible,
      guard,
      snapshot,
    )
  }

  #commitRangeColorReplacement(
    admitRange: EditorSyntaxRange,
    loadResult: EditorSyntaxLoadResult,
    displayedVisible: EditorSyntaxRange,
    guard: RequestGuard,
    snapshot: NonNullable<
      ReturnType<NonNullable<ReturnType<SyntaxHostOptions['getSession']>>['getTextSnapshot']>
    >,
  ): boolean {
    const result = loadResult.result
    const partial = result.projection.analysis?.kind === 'partial'
    const terminalPartial = isTerminalIncompleteSyntaxResult(result)
    const incomingColorKey = result.colorKey ?? null
    const entry = this.viewport.commitColorReplacementRangeEntry(admitRange, result, snapshot)

    this.#committedColorKey = incomingColorKey
    this.#hasCommittedStructuralPaint = true
    this.#pendingColorReplacement = null
    if (result.theme !== undefined) this.#applyCommittedStructuralTheme(result.theme)

    if (terminalPartial) {
      this.viewport.paint.commitColorReplacementTokens(
        entry,
        'degraded',
        guard.configurationGeneration,
      )
      this.#emitThemeCommitted(incomingColorKey, result.themeId ?? null)
      this.#handleRequiredRangeFailure(loadResult.range!, guard, {
        preserveProvisionalPaint: true,
      })
      return true
    }

    if (partial) {
      this.viewport.paint.commitColorReplacementTokens(
        entry,
        result.degraded ? 'degraded' : 'painted',
        guard.configurationGeneration,
      )
      this.#emitThemeCommitted(incomingColorKey, result.themeId ?? null)
    } else {
      const reconciled = this.viewport.reconcileViewportScope(displayedVisible, {
        configurationGeneration: guard.configurationGeneration,
      })
      const degraded =
        (reconciled.kind === 'settled' && reconciled.degraded) || result.degraded !== null
      this.viewport.paint.commitColorReplacementTokens(
        entry,
        degraded ? 'degraded' : 'painted',
        guard.configurationGeneration,
      )
      this.#emitThemeCommitted(incomingColorKey, result.themeId ?? null)
      if (reconciled.kind === 'needs-authoritative-records-query') {
        this.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: displayedVisible })
      }
    }

    if (!loadResult.suppressWarm && !this.requests.hasPendingWarm) {
      this.warmSyntaxAroundRange(guard.documentVersion, admitRange)
    }
    this.options.notifyChange(null)
    return true
  }

  #tryCommitFullColorReplacement(result: EditorSyntaxResult, guard: RequestGuard): boolean {
    if (guard.replacementEpoch !== this.#publication.colorReplacementEpoch) return false
    const incomingColorKey = result.colorKey ?? null
    if (incomingColorKey !== this.#currentTargetColorKey()) {
      this.#handleStructuralThemeFailure(guard, new Error('Syntax result colorKey mismatch'))
      return false
    }
    if (guard.contentVersion !== this.#publication.contentVersion) return false

    const partial = result.projection.analysis?.kind === 'partial'
    const degraded = result.degraded !== null
    this.requests.cancelRanges()
    this.viewport.publishFullScope(result, partial, degraded)
    this.#committedColorKey = incomingColorKey
    this.#hasCommittedStructuralPaint = true
    this.#pendingColorReplacement = null
    if (result.theme !== undefined) this.#applyCommittedStructuralTheme(result.theme)
    this.viewport.paint.applyFullTokens(
      result,
      degraded ? 'degraded' : 'painted',
      guard.configurationGeneration,
    )
    this.#emitThemeCommitted(incomingColorKey, result.themeId ?? null)
    this.options.notifyChange(null)
    return true
  }

  #handleStructuralThemeFailure(guard: RequestGuard, error: unknown): void {
    if (this.disposed || this.#highlighter.active) return
    if (guard.replacementEpoch !== this.#publication.colorReplacementEpoch) return

    this.#pendingColorReplacement = null
    this.options.log?.({
      action: 'editor.syntax.theme_request_failed',
      level: 'warn',
      error: syntaxLogError(error),
      syntax: {
        ...this.#debugContext(guard.documentVersion),
        replacementEpoch: guard.replacementEpoch,
        hasPriorPaint: this.#hasCommittedStructuralPaint,
      },
    })

    if (this.#hasCommittedStructuralPaint) {
      const restoredStatus: SettledHighlightStatus = this.revision.session
        ? (this.#publication.lastTerminalStatus ?? 'painted')
        : 'plain'
      if (this.options.getSession()) {
        this.#commitInitialHighlightStatus(
          restoredStatus,
          () => this.options.notifyViewUpdate(),
          guard.configurationGeneration,
        )
      }
      this.options.notifyChange(null)
      return
    }

    this.#committedColorKey = null
    this.#applyCommittedStructuralTheme(null)
    if (this.options.getSession()) {
      this.#commitInitialHighlightStatus(
        'plain',
        () =>
          this.viewport.paint.applyTokens(
            EditorTokenStore.empty(),
            true,
            EditorTokenStore.empty(),
            'none',
          ),
        guard.configurationGeneration,
      )
    }
    this.#emitThemeCommitted(null, null)
    this.options.notifyChange(null)
  }

  #recolorPreparedMismatch(guard: RequestGuard): void {
    this.revision.forgetPreparedContent()
    this.#beginStructuralColorReplacement()
    this.viewport.clearRangeCacheForThemeReplacement()
    const canRange = Boolean(
      this.revision.session?.queryRange && this.revision.canProviderQuerySyntaxRange(),
    )
    if (!canRange) {
      this.#recolorStructuralFull(this.revision.captureRequestGuard(guard.documentVersion))
      return
    }
    this.requests.refreshStructuralSyntax(guard.documentVersion, null, { delayMs: 0 }, false)
  }

  #rangeCoversDisplayedViewport(
    admitRange: EditorSyntaxRange,
    displayedVisible: EditorSyntaxRange,
  ): boolean {
    if (displayedVisible.endIndex <= displayedVisible.startIndex) {
      return sameSyntaxRange(displayedVisible, admitRange)
    }
    return syntaxRangeCoverage(displayedVisible, [admitRange]) === 'full'
  }

  #applyCommittedStructuralTheme(theme: EditorTheme | null): void {
    const providerChanged = theme === null && this.#structuralProviderTheme !== null
    if (providerChanged) this.#structuralProviderTheme = null
    const themeChanged = !editorThemesEqual(this.#structuralTheme, theme)
    this.#structuralTheme = theme
    if (providerChanged || themeChanged) this.options.notifyThemeChanged()
  }

  #setStructuralTheme(theme: EditorTheme | null): void {
    if (editorThemesEqual(this.#structuralTheme, theme)) return
    this.#structuralTheme = theme
    this.options.notifyThemeChanged()
  }

  #setStructuralProviderTheme(theme: EditorTheme | null): void {
    if (editorThemesEqual(this.#structuralProviderTheme, theme)) return
    this.#structuralProviderTheme = theme
    this.options.notifyThemeChanged()
  }

  #emitThemeCommitted(colorKey: string | null, themeId: string | null): void {
    this.options.onDidCommitTheme?.({
      theme: this.#structuralTheme ?? this.#structuralProviderTheme,
      colorKey,
      themeId,
    })
  }
}

export const createEditorSyntaxController: EditorSyntaxControllerFactory = (options) =>
  new EditorSyntaxController(options)
