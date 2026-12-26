import {
  type EditorSyntaxResult,
  type EditorSyntaxSession,
  recordEditorPerformanceDiagnostic,
  EditorSyntaxAnalysisKind,
} from '@singapore-editor/core'
import type { EditorRetainedSyntaxSession } from '@singapore-editor/core/internals'
import type { SyntaxPublication } from './syntaxPublication'
import type {
  EditorPreparedStructuralBorrow,
  SyntaxHostOptions,
  EditorSyntaxDocumentStartOptions,
  RequestGuard,
} from './syntaxControllerTypes'
import { EditorSyntaxMode } from './syntaxControllerTypes'

export const DocumentParseStateKind = {
  plain: 'plain',
  loading: 'loading',
  parsed: 'parsed',
  error: 'error',
} as const

type DocumentParseState =
  | { readonly kind: 'plain' }
  | { readonly kind: 'loading'; readonly contentVersion: number; readonly parseGeneration: number }
  | {
      readonly kind: 'parsed'
      readonly contentVersion: number
      readonly parseGeneration: number
      readonly parseId: number | null
      readonly mode: 'full' | 'range'
      readonly parseKind: 'full' | 'partial'
      readonly fullResult: EditorSyntaxResult | null
    }
  | { readonly kind: 'error'; readonly contentVersion: number; readonly parseGeneration: number }

type SyntaxRevisionHost = Pick<
  SyntaxHostOptions,
  'getDocumentVersion' | 'getSession' | 'getFilename' | 'pluginHost' | 'needsSyntaxCaptures'
>

export class SyntaxRevision {
  private retainedSyntax: EditorRetainedSyntaxSession | null = null

  #parseState: DocumentParseState = { kind: 'plain' }

  #parseGeneration = 0

  #acceptedContentVersion: number | null = null

  #acceptedParseGeneration: number | null = null

  #acceptedParseId: number | null = null

  private syntaxSession: EditorSyntaxSession | null = null

  #syntaxSessionIncludesCaptures = false

  #unsubscribeProducedSyntax: (() => void) | null = null

  #preparedSyntaxDisposer: (() => void) | null = null

  #preparedStructuralContentVersion: number | null = null

  constructor(
    private readonly options: SyntaxRevisionHost,
    private readonly publication: SyntaxPublication,
    private readonly hasHighlighter: () => boolean,
    private readonly isDisposed: () => boolean,
    private readonly onProduced: (documentVersion: number) => void,
  ) {}

  get retained(): EditorRetainedSyntaxSession | null {
    return this.retainedSyntax
  }

  get session(): EditorSyntaxSession | null {
    return this.syntaxSession
  }

  get state(): DocumentParseState {
    return this.#parseState
  }

  get generation(): number {
    return this.#parseGeneration
  }

  get includesCaptures(): boolean {
    return this.#syntaxSessionIncludesCaptures
  }

  get preparedForCurrentContent(): boolean {
    return this.#preparedStructuralContentVersion === this.publication.contentVersion
  }

  forgetPreparedContent(): void {
    this.#preparedStructuralContentVersion = null
  }

  advance(): void {
    this.#parseGeneration += 1
  }

  markPlain(): void {
    this.#parseState = { kind: 'plain' }
  }

  markLoading(
    contentVersion = this.publication.contentVersion,
    parseGeneration = this.#parseGeneration,
  ): void {
    this.#parseState = { kind: 'loading', contentVersion, parseGeneration }
  }

  trackSession(): void {
    if (this.syntaxSession) this.markLoading()
    else this.markPlain()
  }

  markError(guard: RequestGuard): void {
    this.#parseState = {
      kind: 'error',
      contentVersion: guard.contentVersion,
      parseGeneration: guard.parseGeneration,
    }
  }

  restoreRangeMode(): boolean {
    const state = this.#parseState
    if (
      !this.canProviderQuerySyntaxRange() ||
      state.kind !== DocumentParseStateKind.parsed ||
      state.mode !== EditorSyntaxMode.full ||
      state.parseKind !== EditorSyntaxAnalysisKind.full ||
      state.contentVersion !== this.publication.contentVersion ||
      state.parseGeneration !== this.#parseGeneration
    ) {
      return false
    }
    this.#parseState = { ...state, mode: 'range', fullResult: null }
    return true
  }

  markTerminalPartial(guard: RequestGuard, parseId: number | null): void {
    this.#parseState = {
      kind: 'parsed',
      contentVersion: guard.contentVersion,
      parseGeneration: guard.parseGeneration,
      parseId,
      mode: 'full',
      parseKind: 'partial',
      fullResult: null,
    }
  }

  acceptParse(
    guard: RequestGuard,
    parseId: number | null,
    mode: 'full' | 'range',
    parseKind: 'full' | 'partial',
    fullResult: EditorSyntaxResult | null,
  ): boolean {
    const alreadyAccepted =
      this.#acceptedContentVersion === guard.contentVersion &&
      this.#acceptedParseGeneration === guard.parseGeneration &&
      this.#acceptedParseId === parseId
    this.#acceptedContentVersion = guard.contentVersion
    this.#acceptedParseGeneration = guard.parseGeneration
    this.#acceptedParseId = parseId
    this.#parseState = {
      kind: 'parsed',
      contentVersion: guard.contentVersion,
      parseGeneration: guard.parseGeneration,
      parseId,
      mode,
      parseKind,
      fullResult,
    }
    return !alreadyAccepted
  }

  forgetAcceptedParse(): void {
    this.#acceptedContentVersion = null
    this.#acceptedParseGeneration = null
    this.#acceptedParseId = null
  }

  usesEmptyProviderTheme(snapshotLength: number): boolean {
    if (snapshotLength > 0) return false
    if (this.hasHighlighter()) return false
    if (this.options.pluginHost.getHighlighterProvider() !== null) return false
    return this.options.pluginHost.getSyntaxProvider()?.loadTheme !== undefined
  }

  start(
    document: EditorSyntaxDocumentStartOptions,
    prepared?: EditorPreparedStructuralBorrow | null,
  ): void {
    if (this.usesEmptyProviderTheme(document.snapshot.length)) {
      prepared?.dispose()
      this.syntaxSession = null
      this.retainedSyntax = null
      this.#preparedSyntaxDisposer = null
      this.#preparedStructuralContentVersion = null
      this.#syntaxSessionIncludesCaptures = false
      return
    }
    this.syntaxSession = prepared?.session ?? this.#createSyntaxSession(document)
    if (prepared) this.retainedSyntax = prepared.session
    this.retainedSyntax?.setDisplayDemand({ kind: 'unknown' })
    this.#preparedSyntaxDisposer = prepared?.dispose ?? null
    this.#preparedStructuralContentVersion = prepared ? this.publication.contentVersion : null
    if (prepared) this.#syntaxSessionIncludesCaptures = prepared.configuration.includeCaptures
  }

  reopen(document: EditorSyntaxDocumentStartOptions): void {
    this.syntaxSession = this.#createSyntaxSession(document)
    this.observeProducedStructuralSyntax()
    this.trackSession()
  }

  stopObserving(): void {
    this.#unsubscribeProducedSyntax?.()
    this.#unsubscribeProducedSyntax = null
  }

  release(): void {
    if (this.#preparedSyntaxDisposer) this.#preparedSyntaxDisposer()
    else this.syntaxSession?.dispose()
    this.#preparedSyntaxDisposer = null
    this.#preparedStructuralContentVersion = null
    this.syntaxSession = null
    this.retainedSyntax = null
    this.#syntaxSessionIncludesCaptures = false
  }

  observeProducedStructuralSyntax(): void {
    this.#unsubscribeProducedSyntax?.()
    this.#unsubscribeProducedSyntax = null
    const retained = this.retainedSyntax
    if (!retained) return
    this.#unsubscribeProducedSyntax = retained.onDidProduceSyntax(() => {
      if (this.retainedSyntax !== retained || this.isDisposed()) return
      this.onProduced(this.options.getDocumentVersion())
    })
  }

  #createSyntaxSession(document: EditorSyntaxDocumentStartOptions): EditorSyntaxSession | null {
    if (!document.languageId || this.usesEmptyProviderTheme(document.snapshot.length)) return null

    const includeCaptures = this.options.needsSyntaxCaptures?.() ?? false
    this.#syntaxSessionIncludesCaptures = includeCaptures
    const provider = this.options.pluginHost.getSyntaxProvider()
    const context = this.publication.document
    this.retainedSyntax =
      context?.analysis && provider
        ? context.analysis.borrowStructural({
            provider,
            languageId: document.languageId,
            filename: this.options.getFilename?.(),
            includeHighlights: !this.hasHighlighter(),
            includeCaptures,
            syntaxMode: 'range',
            configurationTag: context.structuralConfigurationTag ?? [],
          })
        : null
    this.retainedSyntax?.setDisplayDemand({ kind: 'unknown' })
    const session = this.retainedSyntax
    if (session) {
      recordEditorPerformanceDiagnostic('editor.syntax.session_created', {
        family: 'structural',
      })
    }
    return session
  }

  captureRequestGuard(documentVersion = this.options.getDocumentVersion()): RequestGuard {
    return {
      documentVersion,
      contentVersion: this.publication.contentVersion,
      configurationGeneration: this.publication.configurationGeneration,
      parseGeneration: this.#parseGeneration,
      replacementEpoch: this.publication.colorReplacementEpoch,
    }
  }

  isRequestCurrent(guard: RequestGuard): boolean {
    return (
      !this.isDisposed() &&
      this.options.getSession() !== null &&
      guard.documentVersion === this.options.getDocumentVersion() &&
      guard.contentVersion === this.publication.contentVersion &&
      guard.configurationGeneration === this.publication.configurationGeneration &&
      guard.parseGeneration === this.#parseGeneration
    )
  }

  canProviderQuerySyntaxRange(): boolean {
    return this.syntaxSession?.canQueryRange?.() ?? true
  }

  isParseIdCurrent(): boolean {
    if (!this.retainedSyntax || this.#parseState.kind !== DocumentParseStateKind.parsed) return true
    if (this.#parseState.parseId === null) return true
    return this.retainedSyntax.currentParseId() === this.#parseState.parseId
  }

  canQueryCurrentSyntaxRange(): boolean {
    return (
      this.canProviderQuerySyntaxRange() &&
      this.#parseState.kind === DocumentParseStateKind.parsed &&
      this.#parseState.mode === EditorSyntaxMode.range &&
      this.#parseState.contentVersion === this.publication.contentVersion &&
      this.#parseState.parseGeneration === this.#parseGeneration &&
      this.isParseIdCurrent()
    )
  }

  canQuerySyntaxRangeForRequest(updatesDocument: boolean): boolean {
    if (updatesDocument) return this.canProviderQuerySyntaxRange()
    return this.canQueryCurrentSyntaxRange()
  }
}
