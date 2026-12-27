import {
  type DocumentSessionChange,
  type EditorHighlightResult,
  type EditorHighlighterSession,
  type EditorSyntaxLanguageId,
  type EditorTheme,
  editorThemesEqual,
  EditorTokenStore,
  type EditorWorkScheduler,
  editorPerformanceDiagnosticsEnabled,
  recordEditorPerformanceDiagnostic,
  traceEditorPerformanceTask,
} from '@singapore-editor/core'
import {
  readRetainedHighlighterResult,
  type EditorRetainedHighlighterSession,
  nowMs,
} from '@singapore-editor/core/internals'
import {
  CopyTokenOwner,
  EditorInitialHighlightStatus,
  type SettledHighlightStatus,
  type SyntaxPublication,
} from './syntaxPublication'
import { LatestAsyncRequest, SingleFlightAsyncRequest } from '../latestAsyncRequest'
import type {
  EditorPreparedHighlighterBorrow,
  SyntaxHostOptions,
  EditorSyntaxRefreshOptions,
  RequestGuard,
} from './syntaxControllerTypes'
import {
  type EditorSyntaxDebugPayload,
  warnEditorSyntax,
  syntaxLogError,
  syntaxDebugError,
  syntaxErrorMessage,
} from './syntaxDiagnostics'

// Backoff before each retry of a failed highlight refresh. The last rung retries on a new
// highlighter session; the failure after it is terminal.
const HIGHLIGHT_RETRY_DELAYS_MS: readonly number[] = [100, 400]

type HighlighterHost = Pick<
  SyntaxHostOptions,
  | 'getDocumentVersion'
  | 'getSession'
  | 'getLanguageId'
  | 'getFilename'
  | 'notifyThemeChanged'
  | 'notifyChange'
  | 'log'
  | 'pluginHost'
>

type HighlighterLifecycle = {
  isDisposed(): boolean
  beginInitialHighlightReplacement(replacement: 'theme'): number
  settlePlainInitialHighlightIfNeeded(): void
  debugContext(documentVersion: number): EditorSyntaxDebugPayload
  setTokens(tokens: EditorTokenStore, current?: boolean): void
}

export class SyntaxHighlighter {
  #retainedHighlighter: EditorRetainedHighlighterSession | null = null

  #highlighterThemePending = false

  #highlighterSession: EditorHighlighterSession | null = null

  // Refresh failures since the last success or re-entry (document, provider or highlighter theme).
  #failedHighlightRefreshes = 0

  #unsubscribeHighlighterTheme: (() => void) | null = null

  #unsubscribeProducedTokens: (() => void) | null = null

  #preparedHighlighterDisposer: (() => void) | null = null

  #preparedHighlighterContentVersion: number | null = null

  #providerHighlighterTheme: EditorTheme | null = null

  #highlighterTheme: EditorTheme | null = null

  readonly #highlightRequests: SingleFlightAsyncRequest<EditorHighlightResult>

  readonly #highlighterThemeRequests: LatestAsyncRequest<EditorTheme | null | undefined>

  constructor(
    private readonly options: HighlighterHost,
    private readonly lifecycle: HighlighterLifecycle,
    private readonly publication: SyntaxPublication,
    scheduler: EditorWorkScheduler,
    keyPrefix: string,
  ) {
    this.#highlightRequests = new SingleFlightAsyncRequest<EditorHighlightResult>({
      key: `${keyPrefix}editor.syntax.highlight`,
      taskClass: 'viewport-derived',
      scheduler,
    })
    this.#highlighterThemeRequests = new LatestAsyncRequest<EditorTheme | null | undefined>({
      key: `${keyPrefix}editor.syntax.highlighterTheme`,
      taskClass: 'background-derived',
      scheduler,
    })
  }

  get active(): boolean {
    return this.#highlighterSession !== null
  }

  get themePending(): boolean {
    return this.#highlighterThemePending
  }

  startDocument(
    languageId: EditorSyntaxLanguageId | null,
    prepared: EditorPreparedHighlighterBorrow | null | undefined,
  ): void {
    this.#failedHighlightRefreshes = 0
    this.#highlighterSession = prepared?.session ?? this.#createHighlighterSession(languageId)
    if (prepared) this.#retainedHighlighter = prepared.session
    this.#preparedHighlighterDisposer = prepared?.dispose ?? null
    this.#observeHighlighterTheme()
  }

  markPreparedContent(prepared: EditorPreparedHighlighterBorrow | null | undefined): void {
    this.#preparedHighlighterContentVersion = prepared ? this.publication.contentVersion : null
  }

  refreshAfterStart(): void {
    if (this.#retainedHighlighter) this.refreshHighlighterTheme(false)
    this.#observeProducedHighlighterTokens()
  }

  observePrepared(
    highlighter: EditorPreparedHighlighterBorrow | null | undefined,
    guard: RequestGuard,
  ): void {
    if (!highlighter || highlighter.readyResult) return
    void highlighter.result.then(
      (result) =>
        this.#applyPreparedHighlighterResult(
          highlighter,
          result,
          guard.documentVersion,
          guard.configurationGeneration,
          guard.contentVersion,
        ),
      () =>
        this.#recoverPreparedHighlighter(
          highlighter,
          guard.documentVersion,
          guard.configurationGeneration,
        ),
    )
  }

  adoptReadyPrepared(
    highlighter: EditorPreparedHighlighterBorrow | null | undefined,
    guard: RequestGuard,
  ): void {
    if (highlighter?.readyResult) {
      this.#applyHighlightResult(
        highlighter.readyResult,
        guard.documentVersion,
        nowMs(),
        guard.configurationGeneration,
      )
    }
  }

  adoptReadyAnalysis(guard: RequestGuard): void {
    const highlighter = this.#retainedHighlighter?.read()
    if (highlighter?.kind !== 'ready') return
    this.#consumeRetainedProviderTheme()
    this.#applyHighlightResult(
      highlighter.result,
      guard.documentVersion,
      nowMs(),
      guard.configurationGeneration,
    )
  }

  refreshAfterStructure(
    documentVersion: number,
    change: DocumentSessionChange | null,
    options: EditorSyntaxRefreshOptions,
  ): void {
    if (
      this.publication.contentVersion !== this.#preparedHighlighterContentVersion &&
      (!this.#retainedHighlighter || change === null)
    ) {
      this.#refreshHighlightTokens(documentVersion, change, options)
    }
  }

  acceptChange(change: DocumentSessionChange): void {
    if (this.#retainedHighlighter) {
      this.#refreshHighlightTokens(this.options.getDocumentVersion(), change, { delayMs: 0 })
    }
  }

  resetFailures(): void {
    this.#failedHighlightRefreshes = 0
  }

  disposeRequests(): void {
    this.#highlightRequests.dispose()
    this.#highlighterThemeRequests.dispose()
  }

  commit(
    status: SettledHighlightStatus,
    publish: () => void,
    configurationGeneration: number,
  ): void {
    this.publication.commit(status, publish, configurationGeneration, this.#highlighterThemePending)
  }

  #isCurrent(
    session: EditorHighlighterSession,
    documentVersion: number,
    configurationGeneration: number,
  ): boolean {
    return (
      documentVersion === this.options.getDocumentVersion() &&
      configurationGeneration === this.publication.configurationGeneration &&
      this.#highlighterSession === session
    )
  }

  refreshHighlighterTheme(retryFailed = true): void {
    const retained = this.#retainedHighlighter
    if (retained) {
      this.#refreshRetainedTheme(retained, retryFailed)
      return
    }
    const context = this.options.pluginHost.getHighlighterProvider()
    if (!context?.themeProviders.some((provider) => provider.loadTheme !== undefined)) {
      this.#highlighterThemeRequests.cancel()
      this.#completeProviderHighlighterTheme(null)
      return
    }

    this.#highlighterThemePending = true
    this.#highlighterThemeRequests.schedule({
      tags: { configuration: 'highlighterTheme' },
      run: (signal) => this.options.pluginHost.loadHighlighterTheme(signal),
      apply: (theme) => this.#completeProviderHighlighterTheme(theme),
      fail: () => this.#completeProviderHighlighterTheme(null),
    })
  }

  #refreshRetainedTheme(retained: EditorRetainedHighlighterSession, retryFailed: boolean): void {
    this.#highlighterThemeRequests.cancel()
    this.#highlighterThemePending = true
    const read = retained.read()
    if (read.kind === 'ready' && read.providerTheme.kind === 'ready') {
      this.#consumeRetainedProviderTheme()
      return
    }
    const session = this.options.getSession()
    if (!session) return
    const documentVersion = this.options.getDocumentVersion()
    const generation = this.lifecycle.beginInitialHighlightReplacement('theme')
    const retry = retryFailed && read.kind === 'ready' && read.providerTheme.kind === 'failed'
    this.#highlighterThemeRequests.schedule({
      tags: { configuration: 'highlighterTheme' },
      run: async (signal) => {
        if (retry) await retained.refresh(session.getTextSnapshot())
        const outcome = await retained.waitForProviderTheme(signal)
        return outcome.kind === 'ready' ? outcome.theme : null
      },
      apply: (theme) => {
        if (!this.#isCurrent(retained, documentVersion, generation)) return
        this.#completeProviderHighlighterTheme(theme)
        const current = retained.read()
        if (retry && current.kind === 'ready')
          this.#applyHighlightResult(current.result, documentVersion, nowMs(), generation)
      },
      fail: (error) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (!this.#isCurrent(retained, documentVersion, generation)) return
        this.#completeProviderHighlighterTheme(null)
      },
    })
  }

  reloadHighlighterSession(
    options: EditorSyntaxRefreshOptions & { readonly deferInactiveTheme?: boolean } = {},
  ): void {
    if (this.lifecycle.isDisposed()) return

    this.disposeHighlighterSession()

    const session = this.options.getSession()
    if (!session) return

    this.#highlighterSession = this.#createHighlighterSession()
    if (!this.#highlighterSession && options.deferInactiveTheme) return
    this.refreshHighlighterTheme()
    this.#refreshHighlightTokens(this.options.getDocumentVersion(), null, options)
    this.#observeHighlighterTheme()
    this.#observeProducedHighlighterTokens()
  }

  #observeProducedHighlighterTokens(): void {
    this.#unsubscribeProducedTokens?.()
    this.#unsubscribeProducedTokens = null
    const retained = this.#retainedHighlighter
    if (!retained) return
    const apply = () => {
      if (this.#retainedHighlighter !== retained) return
      const result = retained.readProducedTokens()
      if (!result) return
      this.#applyHighlightResult(
        result,
        this.options.getDocumentVersion(),
        nowMs(),
        this.publication.configurationGeneration,
      )
    }
    this.#unsubscribeProducedTokens = retained.onDidProduceTokens(apply)
    apply()
  }

  #observeHighlighterTheme(): void {
    this.#unsubscribeHighlighterTheme?.()
    this.#unsubscribeHighlighterTheme =
      this.#highlighterSession?.onDidChangeTheme?.(() => {
        this.#failedHighlightRefreshes = 0
        if (this.#retainedHighlighter) {
          this.lifecycle.beginInitialHighlightReplacement('theme')
          this.refreshHighlighterTheme()
        }
        this.#refreshHighlightTokens(this.options.getDocumentVersion(), null, { delayMs: 0 })
      }) ?? null
  }

  #applyPreparedHighlighterResult(
    transfer: EditorPreparedHighlighterBorrow,
    result: EditorHighlightResult,
    documentVersion: number,
    configurationGeneration: number,
    contentVersion: number,
  ): void {
    if (!this.#isCurrent(transfer.session, documentVersion, configurationGeneration)) {
      return
    }
    if (contentVersion !== this.publication.contentVersion) return

    this.#applyHighlightResult(result, documentVersion, nowMs(), configurationGeneration)
  }

  #recoverPreparedHighlighter(
    transfer: EditorPreparedHighlighterBorrow,
    documentVersion: number,
    configurationGeneration: number,
  ): void {
    if (!this.#isCurrent(transfer.session, documentVersion, configurationGeneration)) {
      return
    }

    this.disposeHighlighterSession()
    const session = this.options.getSession()
    if (!session) return
    this.#highlighterSession = this.#createHighlighterSession()
    this.#refreshHighlightTokens(documentVersion, null)
    this.#observeHighlighterTheme()
    this.#observeProducedHighlighterTokens()
  }

  #createHighlighterSession(
    languageId = this.options.getLanguageId(),
  ): EditorHighlighterSession | null {
    const provider = this.options.pluginHost.getHighlighterProvider()
    const context = this.publication.document
    this.#retainedHighlighter =
      context?.analysis && provider
        ? context.analysis.borrowHighlighter({
            provider: provider.provider,
            themeProviders: provider.themeProviders,
            languageId,
            filename: this.options.getFilename?.(),
            configurationTag: context.highlighterConfigurationTag ?? [],
          })
        : null
    const session = this.#retainedHighlighter
    if (session) {
      recordEditorPerformanceDiagnostic('editor.syntax.session_created', {
        family: 'highlighter',
      })
    }
    return session
  }

  disposeHighlighterSession(): void {
    this.#unsubscribeProducedTokens?.()
    this.#unsubscribeProducedTokens = null
    this.#unsubscribeHighlighterTheme?.()
    this.#unsubscribeHighlighterTheme = null
    this.#highlightRequests.cancel()
    if (this.#preparedHighlighterDisposer) this.#preparedHighlighterDisposer()
    else this.#highlighterSession?.dispose()
    this.#preparedHighlighterDisposer = null
    this.#preparedHighlighterContentVersion = null
    this.#highlighterSession = null
    this.#retainedHighlighter = null
    this.setHighlighterTheme(null)
  }

  #refreshHighlightTokens(
    documentVersion: number,
    change: DocumentSessionChange | null,
    options: EditorSyntaxRefreshOptions = {},
  ): void {
    const session = this.options.getSession()
    if (!this.#highlighterSession || !session) return

    if (change) this.publication.markHighlightLoading()
    const configurationGeneration = this.publication.configurationGeneration
    const delayMs = options.delayMs ?? 0
    const isEdit = change !== null
    this.#highlightRequests.schedule({
      delayMs,
      defer: isEdit && delayMs === 0,
      replaceInFlight: !isEdit,
      tags: { version: documentVersion, configuration: 'highlight' },
      run: traceEditorPerformanceTask('editor.syntax.highlight.request', () =>
        this.#loadHighlightResult(),
      ),
      apply: traceEditorPerformanceTask('editor.syntax.highlight.apply', (result, startedAt) =>
        this.#applyHighlightResult(result, documentVersion, startedAt, configurationGeneration),
      ),
      fail: traceEditorPerformanceTask('editor.syntax.highlight.fail', (_error, startedAt) =>
        this.#recoverHighlightError(
          documentVersion,
          change,
          _error,
          startedAt,
          configurationGeneration,
        ),
      ),
    })
  }

  #loadHighlightResult(): Promise<EditorHighlightResult> {
    if (!this.#highlighterSession) return Promise.reject(new Error('No highlighter session'))
    const session = this.options.getSession()
    if (!session) return Promise.reject(new Error('No document snapshot'))

    return this.#retainedHighlighter?.read().kind === 'ready'
      ? readRetainedHighlighterResult(this.#retainedHighlighter, session.getTextSnapshot())
      : this.#highlighterSession.refresh(session.getTextSnapshot())
  }

  #applyHighlightResult(
    result: EditorHighlightResult,
    documentVersion: number,
    _startedAt: number,
    configurationGeneration: number,
  ): void {
    const session = this.options.getSession()
    if (!session || documentVersion !== this.options.getDocumentVersion()) return
    if (configurationGeneration !== this.publication.configurationGeneration) return

    if (editorPerformanceDiagnosticsEnabled()) {
      recordEditorPerformanceDiagnostic('editor.syntax.highlight.accepted', () => ({
        documentVersion,
        configurationGeneration,
      }))
    }
    const failedRefreshes = this.#failedHighlightRefreshes
    this.#failedHighlightRefreshes = 0
    this.#consumeRetainedProviderTheme()
    if (result.theme !== undefined) this.setHighlighterTheme(result.theme)
    if (
      this.publication.copyOwner === CopyTokenOwner.highlighter &&
      this.publication.tokens === result.tokens &&
      this.publication.hasCurrentCopyTokens(documentVersion) &&
      this.publication.initialHighlightStatus === EditorInitialHighlightStatus.painted &&
      this.publication.pendingReplacement === null
    )
      return
    this.commit('painted', () => this.lifecycle.setTokens(result.tokens), configurationGeneration)
    this.options.log?.({
      action: 'editor.syntax.highlight_applied',
      level: 'debug',
      syntax: {
        documentVersion,
        tokenCount: result.tokens.length,
      },
    })
    if (failedRefreshes > 0) {
      this.options.log?.({
        action: 'editor.syntax.highlight_recovered',
        level: 'info',
        syntax: { ...this.lifecycle.debugContext(documentVersion), attempts: failedRefreshes + 1 },
      })
    }
    this.options.notifyChange(null)
  }

  #applyHighlightError(
    documentVersion: number,
    error: unknown,
    configurationGeneration: number,
  ): void {
    const session = this.options.getSession()
    if (!session || documentVersion !== this.options.getDocumentVersion()) return
    if (configurationGeneration !== this.publication.configurationGeneration) return

    const attempts = this.#failedHighlightRefreshes
    this.options.log?.({
      action: 'editor.syntax.highlight_retries_exhausted',
      level: 'warn',
      error: syntaxLogError(error),
      syntax: { ...this.lifecycle.debugContext(documentVersion), attempts },
    })
    warnEditorSyntax(
      `plugin highlighting failed ${attempts} times, clearing it: ${syntaxErrorMessage(error)}`,
      this.lifecycle.debugContext(documentVersion),
    )
    this.setHighlighterTheme(null)
    this.commit(
      'error',
      () => this.lifecycle.setTokens(EditorTokenStore.empty()),
      configurationGeneration,
    )
    this.options.notifyChange(null)
  }

  #recoverHighlightError(
    documentVersion: number,
    change: DocumentSessionChange | null,
    error: unknown,
    startedAt: number,
    configurationGeneration: number,
  ): void {
    if (error instanceof DOMException && error.name === 'AbortError') return
    if (documentVersion !== this.options.getDocumentVersion()) return
    if (configurationGeneration !== this.publication.configurationGeneration) return
    if (!change) this.#failedHighlightRefreshes += 1
    this.options.log?.({
      action: 'editor.syntax.highlight_request_failed',
      level: 'warn',
      error: syntaxLogError(error),
      syntax: {
        ...this.lifecycle.debugContext(documentVersion),
        changeKind: change?.kind ?? 'refresh',
        failedRefreshes: this.#failedHighlightRefreshes,
        startedAt,
      },
    })
    warnEditorSyntax(`plugin highlighting request failed: ${syntaxErrorMessage(error)}`, {
      ...this.lifecycle.debugContext(documentVersion),
      changeKind: change?.kind ?? 'refresh',
      error: syntaxDebugError(error),
      startedAt,
    })

    if (!change) {
      this.#retryHighlightRefresh(documentVersion, error, configurationGeneration)
      return
    }

    warnEditorSyntax('reload plugin highlighter after edit failure', {
      ...this.lifecycle.debugContext(documentVersion),
      changeKind: change.kind,
    })
    // The reloaded session's refresh starts a fresh ladder, even after an earlier one ran out.
    this.#failedHighlightRefreshes = 0
    this.reloadHighlighterSession()
  }

  // Each retry lands through applyHighlightResult or recoverHighlightError, which drop it once
  // the document version has moved on.
  #retryHighlightRefresh(
    documentVersion: number,
    error: unknown,
    configurationGeneration: number,
  ): void {
    const rung = this.#failedHighlightRefreshes - 1
    const delayMs = HIGHLIGHT_RETRY_DELAYS_MS[rung]
    if (delayMs === undefined) {
      this.#applyHighlightError(documentVersion, error, configurationGeneration)
      return
    }
    if (rung === HIGHLIGHT_RETRY_DELAYS_MS.length - 1) {
      this.reloadHighlighterSession({ delayMs })
      // A provider that declines the new session leaves nothing to retry.
      if (!this.#highlighterSession) {
        this.#applyHighlightError(documentVersion, error, configurationGeneration)
      }
      return
    }
    this.#refreshHighlightTokens(documentVersion, null, { delayMs })
  }

  setHighlighterTheme(theme: EditorTheme | null | undefined): void {
    const nextTheme = theme ?? null
    if (editorThemesEqual(this.#highlighterTheme, nextTheme)) return

    this.#highlighterTheme = nextTheme
    this.options.log?.({
      action: 'editor.syntax.highlighter_theme_changed',
      level: 'debug',
      syntax: { hasTheme: nextTheme !== null },
    })
    this.options.notifyThemeChanged()
  }

  #setProviderHighlighterTheme(theme: EditorTheme | null | undefined): void {
    const nextTheme = theme ?? null
    if (editorThemesEqual(this.#providerHighlighterTheme, nextTheme)) return

    this.#providerHighlighterTheme = nextTheme
    this.options.log?.({
      action: 'editor.syntax.provider_theme_changed',
      level: 'debug',
      syntax: { hasTheme: nextTheme !== null },
    })
    this.options.notifyThemeChanged()
  }

  #completeProviderHighlighterTheme(theme: EditorTheme | null | undefined): void {
    this.#highlighterThemePending = false
    this.#setProviderHighlighterTheme(theme)

    const terminal = this.publication.takeThemeTerminal()
    if (terminal && terminal.configurationGeneration === this.publication.configurationGeneration) {
      this.commit(
        terminal.status,
        () => this.lifecycle.setTokens(this.publication.tokens, false),
        terminal.configurationGeneration,
      )
      return
    }

    this.lifecycle.settlePlainInitialHighlightIfNeeded()
  }

  #consumeRetainedProviderTheme(): void {
    const read = this.#retainedHighlighter?.read()
    if (read?.kind !== 'ready') return
    this.#completeProviderHighlighterTheme(
      read.providerTheme.kind === 'ready' ? read.providerTheme.theme : null,
    )
  }

  get providerTheme(): EditorTheme | null {
    return this.#providerHighlighterTheme
  }

  get theme(): EditorTheme | null {
    return this.#highlighterTheme
  }
}
