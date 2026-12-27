import {
  EditorTokenStore,
  type DocumentSessionChange,
  type DocumentSession,
  type DocumentTextSnapshot,
} from '@singapore-editor/core'
import { createTextEditBatch } from '../../syntax/textEditBatch'
import type { EditorDocumentAnalysis } from '@singapore-editor/core/internals'
import { projectTokensThroughEdit, projectTokensThroughEdits } from '../../syntax/tokenProjection'

/** `idle` before any document and `loading` while its highlight runs; the rest are settled. */
export const EditorInitialHighlightStatus = {
  idle: 'idle',
  loading: 'loading',
  painted: 'painted',
  plain: 'plain',
  degraded: 'degraded',
  error: 'error',
} as const
export type EditorInitialHighlightStatus =
  (typeof EditorInitialHighlightStatus)[keyof typeof EditorInitialHighlightStatus]
export type EditorInitialPaintEvent =
  | {
      readonly phase: 'text'
      readonly documentId: string | null
      readonly documentGeneration: number
      readonly textVersion: number
    }
  | {
      readonly phase: 'highlight-settled'
      readonly documentId: string | null
      readonly documentGeneration: number
      readonly textVersion: number
      readonly status: Exclude<EditorInitialHighlightStatus, 'idle' | 'loading'>
    }

export type InitialHighlightReplacement = 'all' | 'syntax' | 'theme'
export type SettledHighlightStatus = Exclude<EditorInitialHighlightStatus, 'idle' | 'loading'>
export const CopyTokenOwner = {
  none: 'none',
  range: 'range',
  external: 'external',
  highlighter: 'highlighter',
} as const

export type CopyTokenOwner = (typeof CopyTokenOwner)[keyof typeof CopyTokenOwner]

type SyntaxConfigurationTag = Parameters<
  EditorDocumentAnalysis['borrowStructural']
>[0]['configurationTag']

export type SyntaxDocumentContext = {
  readonly analysis?: EditorDocumentAnalysis | null
  readonly structuralConfigurationTag?: SyntaxConfigurationTag
  readonly highlighterConfigurationTag?: SyntaxConfigurationTag
}

export type SyntaxPublicationOptions = {
  getDocumentVersion(): number
  getDocumentId(): string | null
  getTextVersion(): number
  getSession(): DocumentSession | null
  adoptTokens(tokens: EditorTokenStore): void
  notifyViewUpdate(): void
  /** The view will request publication again after its outer render. */
  deferInitialPaint?(): boolean
  onInitialPaint?(event: EditorInitialPaintEvent): void
}

export type SyntaxPublication = Pick<EditorSyntaxPublication, keyof EditorSyntaxPublication>

const replacementPriority: Record<InitialHighlightReplacement, number> = {
  all: 2,
  syntax: 1,
  theme: 0,
}

/** Owns the current document's tokens and first-paint events for the lifetime of the editor. */
export class EditorSyntaxPublication {
  document: SyntaxDocumentContext | null = null
  /** A view-local paint. Never part of the worker's range store or the host's base. */
  viewport: { readonly tokens: EditorTokenStore; readonly standalone: boolean } | null = null
  /** Explicit host colors keep their priority when an edit projects them. */
  #hostColors = false
  #tokens = EditorTokenStore.empty()
  #copyOwner: CopyTokenOwner = 'none'
  #externalBaseTokens: {
    store: EditorTokenStore
    snapshot: DocumentTextSnapshot
    compacted: boolean
  } | null = null
  contentVersion = 0
  configurationGeneration = 0
  colorReplacementEpoch = 0
  #initialHighlightStatus: EditorInitialHighlightStatus = 'idle'
  lastTerminalStatus: SettledHighlightStatus | null = 'plain'
  pendingReplacement: {
    readonly generation: number
    readonly kind: InitialHighlightReplacement
  } | null = null
  #pendingThemeTerminal: {
    readonly configurationGeneration: number
    readonly status: SettledHighlightStatus
  } | null = null
  #paintDocumentVersion = 0
  #textPainted = false
  #highlightPaintEmitted = false
  #acceptedCopyTokens = EditorTokenStore.empty()
  #acceptedDocumentVersion = -1
  #acceptedTextVersion = -1
  #disposed = false

  constructor(private readonly options: SyntaxPublicationOptions) {}

  get tokens(): EditorTokenStore {
    return this.#tokens
  }

  get hostColors(): boolean {
    return this.#hostColors
  }

  get hasHostTokens(): boolean {
    // Explicit empty answers own paint. After a range takes over copy,
    // only a nonempty base can still contribute host colors elsewhere.
    return this.#hostColors || Boolean(this.#externalBaseTokens?.store.length)
  }

  stageTokens(tokens: EditorTokenStore): void {
    this.#tokens = tokens
  }

  get copyOwner(): CopyTokenOwner {
    return this.#copyOwner
  }

  setCopyOwner(owner: 'none' | 'range'): void {
    this.#copyOwner = owner
  }

  externalTokensFor(
    snapshot: DocumentTextSnapshot | null,
    compact: (store: EditorTokenStore) => EditorTokenStore,
  ): EditorTokenStore {
    const base = this.#externalBaseTokens
    if (!base || base.snapshot !== snapshot) return EditorTokenStore.empty()
    // Hand-built tokens can have a distinct style object per token. Pay for merging
    // equal styles once, when range paint first needs the host palette.
    if (!base.compacted) {
      const original = base.store
      base.store = compact(original)
      base.compacted = true
      if (this.#tokens === original) this.#tokens = base.store
    }
    return base.store
  }

  setExternalBaseTokens(tokens: EditorTokenStore): void {
    const snapshot = this.options.getSession()?.getTextSnapshot()
    this.#externalBaseTokens = snapshot
      ? { store: tokens, snapshot, compacted: tokens.styles.length <= 1 }
      : null
  }

  clearExternalBaseTokens(): void {
    this.#externalBaseTokens = null
  }

  projectExternalBaseTokens(change: DocumentSessionChange): void {
    const base = this.#externalBaseTokens
    if (!base) return
    if (change.edits.length === 0) {
      base.snapshot = change.textSnapshot
      return
    }
    const edit = change.edits[0]
    const tokens =
      change.edits.length === 1 && edit
        ? projectTokensThroughEdit(base.store, edit, base.snapshot)
        : projectTokensThroughEdits(
            base.store,
            createTextEditBatch(base.snapshot, change.textSnapshot, change.edits),
          )
    base.store = tokens
    base.snapshot = change.textSnapshot
  }

  get initialHighlightStatus(): EditorInitialHighlightStatus {
    if (this.viewport?.standalone && this.#initialHighlightStatus === 'plain') return 'painted'
    return this.#initialHighlightStatus
  }

  markHighlightLoading(): void {
    this.#initialHighlightStatus = 'loading'
  }

  get copyTokens(): EditorTokenStore {
    if (this.viewport?.standalone) return this.viewport.tokens
    return this.hasCurrentCopyTokens() ? this.#acceptedCopyTokens : EditorTokenStore.empty()
  }

  hasCurrentCopyTokens(documentVersion = this.options.getDocumentVersion()): boolean {
    return (
      this.#acceptedDocumentVersion === documentVersion &&
      this.#acceptedTextVersion === this.options.getTextVersion()
    )
  }

  replaceAcceptedCopyTokens(tokens: EditorTokenStore): void {
    if (this.hasCurrentCopyTokens()) this.#acceptedCopyTokens = tokens
  }

  setTokens(
    tokens: EditorTokenStore,
    current: boolean,
    copyTokens: EditorTokenStore,
    owner: CopyTokenOwner,
  ): void {
    if (!current && tokens !== this.#tokens) {
      this.#acceptedCopyTokens = EditorTokenStore.empty()
      if (this.#copyOwner === 'range') this.#copyOwner = 'none'
    }
    this.#tokens = tokens
    if (!current) return

    this.#copyOwner = owner
    this.#hostColors = owner === CopyTokenOwner.external
    if (this.#hostColors) this.setExternalBaseTokens(tokens)
    if (owner === CopyTokenOwner.none || owner === CopyTokenOwner.highlighter)
      this.clearExternalBaseTokens()
    this.#acceptedCopyTokens = copyTokens
    this.#acceptedDocumentVersion = this.options.getDocumentVersion()
    this.#acceptedTextVersion = this.options.getTextVersion()
  }

  publishTokens(): void {
    if (!this.#disposed) this.options.adoptTokens(this.#tokens)
  }

  releaseTokens(): void {
    this.#tokens = EditorTokenStore.empty()
    this.#clearTokenOwnership()
  }

  #clearTokenOwnership(): void {
    this.#hostColors = false
    this.#acceptedDocumentVersion = -1
    this.#acceptedTextVersion = -1
    this.#acceptedCopyTokens = EditorTokenStore.empty()
    this.#externalBaseTokens = null
    this.#copyOwner = 'none'
    this.viewport = null
  }

  resetDocument(document: SyntaxDocumentContext | null): void {
    this.#clearTokenOwnership()
    this.document = document && {
      analysis: document.analysis,
      structuralConfigurationTag: document.structuralConfigurationTag,
      highlighterConfigurationTag: document.highlighterConfigurationTag,
    }
    this.advanceColorReplacementEpoch()
    this.advanceContentVersion()
  }

  advanceContentVersion(): void {
    this.viewport = null
    this.contentVersion += 1
    this.pendingReplacement = null
    this.#pendingThemeTerminal = null
  }

  advanceConfiguration(): void {
    this.configurationGeneration += 1
    this.advanceColorReplacementEpoch()
    this.#pendingThemeTerminal = null
  }

  advanceColorReplacementEpoch(): number {
    this.colorReplacementEpoch += 1
    return this.colorReplacementEpoch
  }

  resetPaint(status: 'idle' | 'loading' | 'plain'): void {
    this.#paintDocumentVersion = this.options.getDocumentVersion()
    this.#textPainted = false
    this.#highlightPaintEmitted = false
    this.pendingReplacement = null
    this.#initialHighlightStatus = status
    this.lastTerminalStatus = status === EditorInitialHighlightStatus.loading ? null : 'plain'
  }

  notifyBaseTextPainted(): void {
    if (this.#disposed || this.#paintDocumentVersion !== this.options.getDocumentVersion()) return
    if (this.options.deferInitialPaint?.()) return

    if (!this.#textPainted) {
      this.#textPainted = true
      this.options.onInitialPaint?.({ ...this.#paintEventBase(), phase: 'text' })
    }
    this.#emitHighlightPaint()
  }

  beginReplacement(kind: InitialHighlightReplacement): number {
    if (this.#disposed || !this.options.getSession()) return this.configurationGeneration

    const pending = this.pendingReplacement
    if (
      !pending &&
      this.#initialHighlightStatus === EditorInitialHighlightStatus.loading &&
      kind !== 'all'
    ) {
      return this.configurationGeneration
    }
    if (pending && replacementPriority[kind] < replacementPriority[pending.kind]) {
      return pending.generation
    }

    if (kind !== 'theme') {
      this.advanceConfiguration()
      this.#highlightPaintEmitted = false
    }
    const generation = this.configurationGeneration
    this.pendingReplacement = { generation, kind }
    this.#initialHighlightStatus = 'loading'
    this.options.notifyViewUpdate()
    return generation
  }

  pendingReplacementMatches(kind: InitialHighlightReplacement, generation: number): boolean {
    return (
      this.pendingReplacement?.generation === generation && this.pendingReplacement.kind === kind
    )
  }

  takeThemeTerminal() {
    const terminal = this.#pendingThemeTerminal
    this.#pendingThemeTerminal = null
    return terminal
  }

  commit(
    status: SettledHighlightStatus,
    publish: () => void,
    configurationGeneration = this.configurationGeneration,
    themePending = false,
  ): void {
    if (this.#disposed || configurationGeneration !== this.configurationGeneration) return

    const contentVersion = this.contentVersion
    this.lastTerminalStatus = status
    this.pendingReplacement = null
    if (themePending) {
      this.#pendingThemeTerminal = { configurationGeneration, status }
      publish()
      return
    }

    this.#initialHighlightStatus = status
    publish()
    if (
      configurationGeneration !== this.configurationGeneration ||
      contentVersion !== this.contentVersion
    )
      return
    this.#emitHighlightPaint()
  }

  dispose(): void {
    this.#disposed = true
    this.viewport = null
    this.document = null
  }

  #emitHighlightPaint(): void {
    if (this.#disposed || !this.#textPainted || this.#highlightPaintEmitted) return
    const status = this.initialHighlightStatus
    if (
      status === EditorInitialHighlightStatus.loading ||
      status === EditorInitialHighlightStatus.idle
    )
      return
    if (this.#paintDocumentVersion !== this.options.getDocumentVersion()) return
    if (this.options.deferInitialPaint?.()) return

    this.#highlightPaintEmitted = true
    this.options.onInitialPaint?.({ ...this.#paintEventBase(), phase: 'highlight-settled', status })
  }

  #paintEventBase(): Omit<EditorInitialPaintEvent, 'phase' | 'status'> {
    return {
      documentId: this.options.getDocumentId(),
      documentGeneration: this.#paintDocumentVersion,
      textVersion: this.options.getTextVersion(),
    }
  }
}
