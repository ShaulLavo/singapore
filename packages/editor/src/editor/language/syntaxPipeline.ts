import {
  type DocumentSessionChange,
  type EditorSyntaxInjection,
  type BracketInfo,
  EditorTokenStore,
  type EditorSyntaxRange,
  type TextReadSnapshot,
  recordEditorPerformanceDiagnostic,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'

import type {
  EditorPreparedDocumentMatch,
  EditorPreparedDocumentPayload,
} from '../preparedDocument'
import type { EditorDocumentConfiguration } from '../types'
import type {
  EditorViewportHighlighter,
  EditorViewportHighlightRequest,
} from '../../runtime/extensionInputs'

import type {
  EditorFallbackFoldReason,
  EditorSyntaxController,
  EditorSyntaxControllerFactory,
  EditorSyntaxControllerOptions,
  EditorSyntaxDocumentStartOptions,
  EditorSyntaxRefreshOptions,
} from './syntaxController'

import {
  EditorSyntaxPublication,
  type SyntaxPublication,
  EditorInitialHighlightStatus,
} from './syntaxPublication'

export type EditorSyntaxPipeline = Pick<EditorSyntaxController, keyof EditorSyntaxController>

type SyntaxOptionsWithPublication = EditorSyntaxControllerOptions & {
  readonly publication: SyntaxPublication
}

export class EditorSyntaxInstallation {
  readonly #options: SyntaxOptionsWithPublication
  #pipeline: EditorSyntaxPipeline
  #disposed = false

  constructor(options: EditorSyntaxControllerOptions) {
    this.#options = { ...options, publication: new EditorSyntaxPublication(options) }
    this.#pipeline = new EditorPlainSyntax(this.#options)
  }

  get pipeline(): EditorSyntaxPipeline {
    return this.#pipeline
  }

  get baseTokens(): EditorTokenStore {
    return this.#options.publication.tokens
  }

  get viewportHighlighter(): EditorViewportHighlighter | null {
    return this.#options.pluginHost.getViewportHighlighter?.() ?? null
  }

  get hasViewportTokens(): boolean {
    return this.#options.publication.viewport !== null
  }

  refreshViewportHighlighter(): void {
    if (this.#disposed || !this.#options.getSession()) return
    const { publication, pluginHost } = this.#options
    // A retired worker must not reappear when a preview declines this
    // language, is removed, or leaves rich copy to the base store.
    if (this.installed && !publication.hostColors && !hasAnalysisProviders(pluginHost))
      this.#releaseBase()
    publication.viewport = null
    publication.publishTokens()
  }

  #releaseBase(): void {
    const { publication } = this.#options
    publication.clearTokenOwnership()
    publication.stageTokens(EditorTokenStore.empty())
  }

  releaseHostTokens(): void {
    const { publication, pluginHost } = this.#options
    if (this.#disposed || !publication.hostColors) return
    this.#releaseBase()
    if (hasAnalysisProviders(pluginHost)) this.#pipeline.reloadHighlighterAndSyntax()
    publication.publishTokens()
  }

  paintViewport(
    provider: EditorViewportHighlighter,
    textSnapshot: TextReadSnapshot,
    ranges: readonly EditorSyntaxRange[],
  ): EditorTokenStore {
    const { publication, pluginHost } = this.#options
    publication.viewport = null
    if (publication.hostColors || !publication.document) return publication.tokens
    const hasBackend = hasAnalysisProviders(pluginHost)
    const standalone = provider.mode === 'standalone' && !hasBackend
    if (
      hasBackend &&
      publication.hasCurrentCopyTokens() &&
      publication.copyOwner !== 'range' &&
      publication.initialHighlightStatus !== EditorInitialHighlightStatus.error
    )
      return publication.tokens
    const version = this.#options.getTextVersion()
    const id = this.#options.getDocumentId()
    try {
      const request: EditorViewportHighlightRequest = {
        textSnapshot,
        languageId: this.#options.getLanguageId(),
        filename: this.#options.getFilename?.() ?? (id?.includes('.') ? id : undefined),
        ranges,
      }
      // The controller can outlive a removed backend. Its projected tokens
      // no longer own any part of a standalone viewport.
      const tokens = hasBackend
        ? this.#pipeline.highlightViewport(provider, request)
        : provider.highlight(request)
      if (
        tokens &&
        version === this.#options.getTextVersion() &&
        provider === this.viewportHighlighter
      ) {
        publication.viewport = { tokens, standalone }
      }
    } catch (error) {
      this.#options.log?.({
        action: 'editor.syntax.viewport_highlight_failed',
        level: 'warn',
        error: { message: String(error) },
      })
    }
    return publication.viewport?.tokens ?? publication.tokens
  }

  get installed(): boolean {
    return !(this.#pipeline instanceof EditorPlainSyntax)
  }

  prepareLanguage(languageId: string | null, filename?: string): void {
    if (this.#disposed || !languageId) return
    const provider = this.#options.pluginHost.getSyntaxProvider()
    if (!provider?.prepareLanguage) return
    // The versioned operation remains the only owner of results and failures.
    // A failed speculative load must not prevent attaching the text.
    try {
      void provider.prepareLanguage(languageId, filename).catch(() => undefined)
    } catch {
      return
    }
  }

  install(create: EditorSyntaxControllerFactory, isActive: () => boolean = () => true): boolean {
    const plain = this.#pipeline
    if (!(plain instanceof EditorPlainSyntax) || this.#disposed || !isActive()) return false

    const controller = create(this.#options)
    if (this.#disposed || this.#pipeline !== plain || !isActive()) {
      controller.dispose()
      return false
    }

    this.#pipeline = controller
    plain.dispose()
    return true
  }

  borrowPreparedDocument(
    source: EditorSyntaxDocumentStartOptions,
    options: EditorDocumentConfiguration,
    tabSize: Pick<EditorPreparedDocumentMatch, 'configuredTabSize' | 'tabSizePolicy'>,
  ): EditorPreparedDocumentPayload | null {
    const { preparedDocument } = options
    if (!preparedDocument || this.#disposed) return null

    this.install(preparedDocument.createSyntaxController)
    if (!this.installed) return null
    return preparedDocument.borrow(
      this.#pipeline.preparedDocumentMatch(source, {
        ...tabSize,
        documentConfigurationTag: options.documentConfigurationTag ?? [],
        highlighterConfigurationTag: options.highlighterConfigurationTag ?? [],
        structuralConfigurationTag: options.structuralConfigurationTag ?? [],
      }),
    )
  }

  dispose(): void {
    this.#disposed = true
    this.#options.publication.dispose()
    this.#pipeline.dispose()
  }
}

function hasAnalysisProviders(pluginHost: EditorSyntaxControllerOptions['pluginHost']): boolean {
  return pluginHost.hasSyntaxProviders() || pluginHost.getHighlighterProvider() !== null
}

const NO_BRACKETS: readonly BracketInfo[] = []
const NO_INJECTIONS: readonly EditorSyntaxInjection[] = []

const ignoresChange = (change: DocumentSessionChange): boolean =>
  change.kind === DocumentSessionChangeKind.none ||
  change.kind === DocumentSessionChangeKind.selection ||
  change.kind === DocumentSessionChangeKind.synchronize

/**
 * The syntax controller of an editor with no syntax or highlighter provider. It does exactly what
 * the full controller does when it has none, without carrying the code for sessions, ranges and
 * results: the document is plain, tokens come only from the host, and the initial-paint events and
 * statuses settle the same way.
 */
export class EditorPlainSyntax implements EditorSyntaxPipeline {
  #active = true
  #includesCaptures = false
  readonly #publication: SyntaxPublication

  constructor(private readonly options: SyntaxOptionsWithPublication) {
    this.#publication = options.publication
  }

  setDisplayDemand(): void {}

  get status(): EditorSyntaxController['status'] {
    return 'plain'
  }

  get usesFallbackFolds(): boolean {
    return true
  }

  get fallbackFoldReason(): EditorFallbackFoldReason {
    return this.options.getLanguageId() ? 'no-session' : 'no-language'
  }

  get fallbackFoldSelection(): EditorSyntaxController['fallbackFoldSelection'] {
    return {
      reason: this.fallbackFoldReason,
      provider: this.options.pluginHost.hasSyntaxProviders() ? 'plugin' : null,
      foldingSupport: null,
      structuralStatus: 'plain',
      structuralSession: false,
      structuralSuppression: false,
      configurationGeneration: this.#publication.configurationGeneration,
    }
  }

  get renderDataReady(): boolean {
    return this.#publication.initialHighlightStatus !== EditorInitialHighlightStatus.loading
  }

  get initialHighlightStatus(): EditorInitialHighlightStatus {
    return this.#publication.initialHighlightStatus
  }

  get awaitingFirstHighlight(): boolean {
    return false
  }

  get copyTokens(): EditorTokenStore {
    return this.#publication.copyTokens
  }

  get tokens(): EditorTokenStore {
    return this.#publication.viewport?.tokens ?? this.#publication.tokens
  }

  highlightViewport(provider: EditorViewportHighlighter, request: EditorViewportHighlightRequest) {
    return provider.highlight(request)
  }

  get brackets(): readonly BracketInfo[] {
    return NO_BRACKETS
  }

  get injections(): readonly EditorSyntaxInjection[] {
    return NO_INJECTIONS
  }

  get providerTheme(): null {
    return null
  }

  get theme(): null {
    return null
  }

  setTokens(tokens: EditorTokenStore, current = true, copyTokens = tokens): void {
    // The plain renderer projects only host tokens. A provider may attach after this edit.
    if (current) this.#publication.hostColors = true
    if (!current) this.#publication.setExternalBaseTokens(tokens)
    this.#publication.setTokens(tokens, current, copyTokens, 'external')
    this.#publication.publishTokens()
  }

  setExternalTokens(tokens: EditorTokenStore): void {
    this.setTokens(tokens)
  }

  stagePreparedReadyTokens(): never {
    throw new Error('Prepared documents are opened by the full syntax controller')
  }

  preparedDocumentMatch(): never {
    throw new Error('Prepared documents are opened by the full syntax controller')
  }

  startDocument(document: EditorSyntaxDocumentStartOptions): void {
    if (!this.#active) return

    this.#publication.advanceConfiguration()
    this.#publication.resetDocument(document)
    this.#includesCaptures = document.languageId ? this.#needsCaptures() : false
    this.#publication.resetPaint(
      hasAnalysisProviders(this.options.pluginHost) ? 'loading' : 'plain',
    )
    this.#logStatus('editor.syntax.document_started')
  }

  adoptPreparedReadyResults(): void {}

  adoptReadyAnalysis(): void {}

  notifyBaseTextPainted(): void {
    this.#publication.notifyBaseTextPainted()
  }

  clearDocument(): void {
    this.#publication.advanceConfiguration()
    this.#publication.resetDocument(null)
    this.#publication.resetPaint('idle')
    this.#includesCaptures = false
    this.#settlePlainInitialHighlight()
    if (!this.#active) return
    this.#logStatus('editor.syntax.document_cleared')
  }

  dispose(): void {
    this.#active = false
  }

  syncCaptureRequirement(): void {
    if (!this.#active) return
    if (this.#needsCaptures() === this.#includesCaptures) return

    this.reloadSyntaxSession()
  }

  reloadHighlighterAndSyntax(): void {
    if (!this.#active) return
    this.#publication.beginReplacement('all')
    if (!this.#active) return
    this.#settlePlainInitialHighlight()
    if (!this.#active) return
    this.reloadSyntaxSession(false)
    if (!this.#active) return
    this.#settlePlainInitialHighlight()
  }

  reloadSyntaxSession(resetInitialHighlight = true): void {
    if (!this.#active) return

    if (resetInitialHighlight) this.#publication.beginReplacement('syntax')
    if (!this.#active) return
    this.#includesCaptures = false
    if (!this.options.getSession()) {
      this.#settlePlainInitialHighlight()
      return
    }

    if (this.options.getLanguageId()) this.#includesCaptures = this.#needsCaptures()
    this.options.clearSyntaxFolds()
    if (!this.#active) return
    this.#logStatus('editor.syntax.reloaded')
    if (!this.#active) return
    if (resetInitialHighlight) this.refresh(this.options.getDocumentVersion(), null)
    if (!this.#active) return
    this.options.notifyChange(null)
    if (!this.#active) return
    this.#settlePlainInitialHighlight()
  }

  beginThemeReplacement(): number {
    return this.#publication.beginReplacement('theme')
  }

  completeThemeReplacement(configurationGeneration: number): boolean {
    if (!this.options.getSession()) return false
    if (!this.#publication.pendingReplacementMatches('theme', configurationGeneration)) return false

    this.#publication.commit(
      'plain',
      () => this.#publication.publishTokens(),
      configurationGeneration,
    )
    return true
  }

  refreshHighlighterTheme(): void {
    this.#settlePlainInitialHighlight()
  }

  refresh(
    documentVersion: number,
    change: DocumentSessionChange | null,
    options: EditorSyntaxRefreshOptions = {},
  ): void {
    if (!this.options.getSession()) return
    if (change && ignoresChange(change)) return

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
  }

  acceptChange(change: DocumentSessionChange): void {
    if (ignoresChange(change)) return
    this.#publication.advanceContentVersion()
    this.#publication.setCopyOwner('none')
    this.#publication.clearExternalBaseTokens()
  }

  refreshVisibleRange(): void {}

  prefetchVisibleRange(): boolean {
    return false
  }

  warmSyntaxAroundRange(): void {}

  #needsCaptures(): boolean {
    return this.options.needsSyntaxCaptures?.() ?? false
  }

  #settlePlainInitialHighlight(): void {
    if (!this.options.getSession() || hasAnalysisProviders(this.options.pluginHost)) return
    this.#publication.commit('plain', () => this.options.notifyViewUpdate())
  }

  #logStatus(action: string): void {
    const context = () => this.#debugContext()
    recordEditorPerformanceDiagnostic(action, context)
    this.options.log?.({ action, level: 'info', syntax: context() })
  }

  #debugContext(): Record<string, unknown> {
    const session = this.options.getSession()
    const documentVersion = this.options.getDocumentVersion()
    return {
      currentDocumentVersion: documentVersion,
      documentId: this.options.getCurrentSessionDocumentId(),
      documentLength: session?.getSnapshot().length ?? null,
      documentVersion,
      hasHighlighterSession: false,
      hasSyntaxSession: false,
      languageId: this.options.getLanguageId(),
      syntaxStatus: 'plain',
      ...this.fallbackFoldSelection,
    }
  }
}
