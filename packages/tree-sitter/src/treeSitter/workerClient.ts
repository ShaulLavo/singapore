import { ParseAckStatus, ReviewRequest } from './types'
import { SourceSender } from './sourceTransfer'
import type { MarkdownPresentation, PresentationRequest } from '../markdownPresentation'
import type { PortableAbortSignal } from '@singapore-editor/core'
import type { TreeSitterLanguageDescriptor, TreeSitterLanguageScope } from './registry'
import { REVIEW_BATCH_RANGE_LIMIT } from './reviewBatch'
import {
  type DocumentSourceConnection,
  type DocumentSourceEndpoint,
  type DocumentWorkerReadReference,
  waitForDocumentWork,
  WorkerTaskTracker,
} from '@singapore-editor/core/internals'

import type {
  ParseResultMode,
  TreeSitterEditRequest,
  TreeSitterHighlightSliceResult,
  TreeSitterLanguageId,
  TreeSitterMissingThemeResult,
  TreeSitterParseAckResult,
  TreeSitterParseRequest,
  TreeSitterParseResult,
  TreeSitterRangeRequest,
  TreeSitterRangeResult,
  TreeSitterRequestTheme,
  TreeSitterSelectionRequest,
  TreeSitterMergeUnitRequest,
  TreeSitterReviewBatchRequest,
  TreeSitterReviewBatchResult,
  TreeSitterMergeUnitResult,
  TreeSitterProjectedMergeUnitsRequest,
  TreeSitterProjectedMergeUnitsResult,
  TreeSitterSelectionResult,
  TreeSitterSyntaxRange,
  TreeSitterWorkerRequest,
  TreeSitterWorkerRequestPayload,
  TreeSitterWorkerResponse,
  TreeSitterWorkerResult,
  TreeSitterWorkerRetentionSnapshot,
} from './types'
import { CancellationFlag } from './cancellationFlag'

type PendingRequest = {
  readonly cleanup: () => void
  readonly runtimeSessionId: string | null
  readonly cancellationFlag: Int32Array | null
  /** The caller cancels this request through its own signal. */
  readonly owned: boolean
  readonly payload: TreeSitterWorkerRequestPayload
  readonly resolve: (result: TreeSitterWorkerResult) => void
  readonly reject: (error: Error) => void
  readonly onWorkerAck?: () => void
}

type SliceLanguageEntry = {
  readonly id: number
  readonly descriptor: TreeSitterLanguageDescriptor
  refs: number
  worker: Worker | null
  preparation: Promise<TreeSitterWorkerResult> | null
}

export type TreeSitterSliceLanguage = {
  prepare(): Promise<'ready' | 'unavailable' | 'unsupported-query'>
  highlight(
    text: string,
    signal: PortableAbortSignal,
  ): Promise<TreeSitterHighlightSliceResult | undefined>
  dispose(): void
}

type TreeSitterParseDocumentRequest = Omit<
  TreeSitterParseRequest,
  'generation' | 'cancellationBuffer'
>
type TreeSitterEditDocumentRequest = Omit<
  TreeSitterEditRequest,
  'generation' | 'cancellationBuffer'
>
type TreeSitterRangeDocumentRequest = Omit<
  TreeSitterRangeRequest,
  'generation' | 'cancellationBuffer'
>

export type TreeSitterParsePayload = {
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly languageScope?: TreeSitterLanguageScope
  readonly includeHighlights?: boolean
  readonly includeCaptures?: boolean
  readonly resultMode?: typeof ParseResultMode.full
  readonly theme?: TreeSitterRequestTheme
  /** Immutable snapshots need no background warm-up for a later edit. */
  readonly readOnly?: boolean
  readonly source: DocumentWorkerReadReference
}
export type TreeSitterParseOnlyPayload = Omit<TreeSitterParsePayload, 'resultMode' | 'theme'> & {
  readonly resultMode: typeof ParseResultMode.parseOnly | typeof ParseResultMode.bootstrap
}
export type TreeSitterBackendParsePayload = TreeSitterParsePayload | TreeSitterParseOnlyPayload

export type TreeSitterEditPayload = {
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly previousSnapshotVersion: number
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly includeHighlights: boolean
  readonly includeCaptures?: boolean
  readonly resultMode?: typeof ParseResultMode.full
  readonly invalidationPolicy?: 'narrow' | 'all'
  readonly theme?: TreeSitterRequestTheme
  readonly source: DocumentWorkerReadReference
  readonly edits: readonly TreeSitterEditRequest['edits'][number][]
  readonly inputEdits: readonly TreeSitterEditRequest['inputEdits'][number][]
}
export type TreeSitterEditOnlyPayload = Omit<TreeSitterEditPayload, 'resultMode' | 'theme'> & {
  readonly resultMode: typeof ParseResultMode.parseOnly
}
export type TreeSitterBackendEditPayload = TreeSitterEditPayload | TreeSitterEditOnlyPayload
export type TreeSitterRangePayload = {
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly includeHighlights?: boolean
  readonly includeCaptures?: boolean
  readonly theme?: TreeSitterRequestTheme
  readonly range: TreeSitterSyntaxRange
}
export type TreeSitterMergeUnitPayload = Omit<TreeSitterMergeUnitRequest, 'type'>
export type TreeSitterProjectedMergeUnitsPayload = Omit<
  TreeSitterProjectedMergeUnitsRequest,
  'type'
>

export type TreeSitterSelectionPayload = Omit<TreeSitterSelectionRequest, 'type'>

export type TreeSitterWorkerLifecycleState =
  | 'idle'
  | 'initializing'
  | 'ready'
  | 'disposing'
  | 'disposed'
  | 'crashed'

export type TreeSitterWorkerCacheSnapshot = {
  readonly registeredLanguages: number
}

export const DEFAULT_TREE_SITTER_MAX_TOKENIZATION_LINE_LENGTH = 20_000

export type TreeSitterWorkerOwnerOptions = {
  readonly workerFactory?: () => Worker
  /** Read on every VS Code theme highlight open; documents pick up a change on their next refresh. */
  readonly maxTokenizationLineLength?: () => number
}

export type TreeSitterWorkerOwnerSnapshot = {
  readonly lifecycle: TreeSitterWorkerLifecycleState
  readonly pendingRequests: number
  readonly workerGeneration: number
  readonly cache: TreeSitterWorkerCacheSnapshot
  readonly lastError: string | null
  readonly maxTokenizationLineLength: number
  /** Plain lines exceeding `maxTokenizationLineLength` across live VS Code highlight sessions. */
  readonly untokenizedLines: number
}

export type TreeSitterBackend = {
  readonly generation: number | null
  readonly sourceEndpoint: DocumentSourceEndpoint
  canUseWorker?(): boolean
  maxTokenizationLineLength?(): number
  setHighlightUntokenizedLines?(runtimeSessionId: string, count: number | null): void
  registerLanguages(
    languages: readonly TreeSitterLanguageDescriptor[],
    options?: { readonly retryBootstrap?: boolean },
  ): Promise<void>
  /** Starts the worker, then registers and compiles `languages` ahead of their first document. */
  warmLanguages?(languages: readonly TreeSitterLanguageDescriptor[]): Promise<void>
  parse(
    payload: TreeSitterBackendParsePayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined>
  edit(
    payload: TreeSitterBackendEditPayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined>
  markdownPresentation?(payload: PresentationRequest): Promise<MarkdownPresentation | undefined>
  queryRange?(
    payload: TreeSitterRangePayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterRangeResult | undefined>
  reviewBatch?(
    payload: Omit<TreeSitterReviewBatchRequest, 'type'>,
  ): Promise<TreeSitterReviewBatchResult | undefined>
  projectMergeUnits?(
    payload: TreeSitterProjectedMergeUnitsPayload,
  ): Promise<TreeSitterProjectedMergeUnitsResult | undefined>
  mergeUnit?(payload: TreeSitterMergeUnitPayload): Promise<TreeSitterMergeUnitResult | undefined>
  select(payload: TreeSitterSelectionPayload): Promise<TreeSitterSelectionResult | undefined>
  disposeDocument(runtimeSessionId: string): void
  awaitRuntimeSessionIdle?(runtimeSessionId: string): Promise<void>
  awaitIdleFence?(): Promise<void>
  inspectRetention?(): Promise<TreeSitterWorkerRetentionSnapshot | null>
  dispose?(): Promise<void>
}

const supportsWorkers = (): boolean => typeof Worker !== 'undefined'
const supportsSharedCancellation = (): boolean => typeof SharedArrayBuffer !== 'undefined'

export const canUseTreeSitterWorker = (): boolean => supportsWorkers()

export function createDefaultTreeSitterWorker(): Worker {
  return new Worker(new URL('./treeSitter.worker.ts', import.meta.url), {
    type: 'module',
  })
}

export class TreeSitterWorkerClient implements TreeSitterBackend {
  public constructor(private readonly options: TreeSitterWorkerOwnerOptions = {}) {}
  private worker: Worker | null = null
  private disposeTask: Promise<void> | null = null
  private nextRequestId = 1
  private nextGeneration = 1
  private nextSliceLanguageId = 0
  private workerGeneration = 0
  private lifecycle: TreeSitterWorkerLifecycleState = 'idle'
  private lastError: Error | null = null
  private initPromise: Promise<void> | null = null
  private bootstrapRetry: {
    readonly failedGeneration: number
    readonly targetGeneration: number
    readonly promise: Promise<Worker | null>
  } | null = null
  private readonly pendingRequests = new Map<number, PendingRequest>()
  private readonly abortedWorkerAcks = new Map<
    number,
    { readonly runtimeSessionId: string | null; readonly resolve: () => void }
  >()
  private readonly activeDocumentAcks = new Map<
    string,
    { readonly requestId: number; readonly promise: Promise<void>; readonly resolve: () => void }
  >()
  private readonly tasks = new WorkerTaskTracker()
  private readonly highlightUntokenizedLines = new Map<string, number>()
  private connection: DocumentSourceConnection | null = null
  private nextRegistration = 0
  public readonly sourceEndpoint: DocumentSourceEndpoint = {
    acceptsPrefixes: true,
    connect: () => this.connectSource(),
  }
  private readonly registeredLanguages = new Map<
    TreeSitterLanguageId,
    TreeSitterLanguageDescriptor
  >()
  private readonly registeredThemes = new Set<string>()
  private readonly warmedLanguages = new Set<TreeSitterLanguageId>()
  private readonly sliceLanguages = new Set<SliceLanguageEntry>()

  public get generation(): number | null {
    return this.worker ? this.workerGeneration : null
  }

  public canUseWorker(): boolean {
    if (this.lifecycle === 'disposing' || this.lifecycle === 'disposed') return false
    return Boolean(this.options.workerFactory) || supportsWorkers()
  }

  public maxTokenizationLineLength(): number {
    const value = this.options.maxTokenizationLineLength?.()
    if (value === undefined || !Number.isInteger(value) || value < 1) {
      return DEFAULT_TREE_SITTER_MAX_TOKENIZATION_LINE_LENGTH
    }
    return value
  }

  public setHighlightUntokenizedLines(runtimeSessionId: string, count: number | null): void {
    if (count === null || count <= 0) {
      this.highlightUntokenizedLines.delete(runtimeSessionId)
      return
    }
    this.highlightUntokenizedLines.set(runtimeSessionId, count)
  }

  public inspect(): TreeSitterWorkerOwnerSnapshot {
    let untokenizedLines = 0
    for (const count of this.highlightUntokenizedLines.values()) untokenizedLines += count
    return {
      lifecycle: this.lifecycle,
      pendingRequests: this.pendingRequests.size,
      workerGeneration: this.workerGeneration,
      cache: {
        registeredLanguages: this.registeredLanguages.size,
      },
      lastError: this.lastError?.message ?? null,
      maxTokenizationLineLength: this.maxTokenizationLineLength(),
      untokenizedLines,
    }
  }

  private wireThemeForRequest(
    theme: TreeSitterRequestTheme | undefined,
    forceRegistration: boolean | undefined,
  ): TreeSitterRequestTheme | undefined {
    if (!theme) return undefined
    if (forceRegistration || !this.registeredThemes.has(theme.themeRevision)) return theme
    const { themeRegistration: _omitted, ...idOnly } = theme
    return idOnly
  }

  private recordThemeOutcome(
    handle: Worker,
    theme: TreeSitterRequestTheme | undefined,
    result: TreeSitterWorkerResult,
  ): void {
    if (!theme || this.worker !== handle) return
    if (isTreeSitterMissingThemeResult(result)) {
      this.registeredThemes.delete(result.missingTheme)
      return
    }
    if (!result || !('colorReceipt' in result) || !result.colorReceipt) return
    if (result.colorReceipt.status === 'failed') return
    this.registeredThemes.add(theme.themeRevision)
  }

  public registerLanguages(
    languages: readonly TreeSitterLanguageDescriptor[],
    options?: { readonly retryBootstrap?: boolean },
  ): Promise<void> {
    return this.tasks.trackClientTask(
      this.finishRegisterLanguages(languages, options?.retryBootstrap === true),
    )
  }

  public resolveRegisteredLanguage(languageId: TreeSitterLanguageId): TreeSitterLanguageId | null {
    const normalized = languageId.trim().toLowerCase()
    if (!normalized) return null
    const exact = this.registeredLanguages.get(languageId)
    if (exact) return exact.id
    const registered = Array.from(this.registeredLanguages.values())
    registered.reverse()
    const byId = registered.find((descriptor) => descriptor.id.toLowerCase() === normalized)
    if (byId) return byId.id
    const byAlias = registered.find((descriptor) =>
      descriptor.aliases.some((alias) => alias.toLowerCase() === normalized),
    )
    return byAlias?.id ?? null
  }

  private async finishRegisterLanguages(
    languages: readonly TreeSitterLanguageDescriptor[],
    retryBootstrap = false,
  ): Promise<void> {
    const nextLanguages = this.unregisteredLanguages(languages)
    if (nextLanguages.length === 0) return

    const handle = await this.ensureWorkerReady(retryBootstrap)
    if (!handle) return

    await this.postRequest({ type: 'registerLanguages', languages: nextLanguages })
    if (this.worker !== handle) return

    for (const language of nextLanguages) {
      this.registeredLanguages.set(language.id, language)
      // A changed registration drops the worker's compiled runtime for that id.
      this.warmedLanguages.delete(language.id)
    }
  }

  public warmLanguages(languages: readonly TreeSitterLanguageDescriptor[]): Promise<void> {
    return this.tasks.trackClientTask(this.finishWarmLanguages(languages))
  }

  private async finishWarmLanguages(
    languages: readonly TreeSitterLanguageDescriptor[],
  ): Promise<void> {
    const handle = await this.ensureWorkerReady()
    if (!handle) return

    await this.finishRegisterLanguages(languages)
    if (this.worker !== handle) return

    const languageIds = [...new Set(languages.map((language) => language.id))].filter(
      (languageId) => !this.warmedLanguages.has(languageId),
    )
    if (languageIds.length === 0) return

    for (const languageId of languageIds) this.warmedLanguages.add(languageId)
    await this.postRequest({ type: 'warmLanguages', languageIds })
  }

  public retainSliceLanguage(descriptor: TreeSitterLanguageDescriptor): TreeSitterSliceLanguage {
    const existing = Array.from(this.sliceLanguages).find((entry) =>
      sameLanguageRegistration(entry.descriptor, descriptor),
    )
    const entry = existing ?? {
      id: ++this.nextSliceLanguageId,
      descriptor,
      refs: 0,
      worker: null,
      preparation: null,
    }
    this.sliceLanguages.add(entry)
    entry.refs++
    return {
      prepare: () => this.tasks.trackClientTask(this.prepareSliceLanguage(entry)),
      highlight: (text, signal) =>
        this.tasks.trackClientTask(this.highlightSlice(entry, text, signal)),
      dispose: () => this.releaseSliceLanguage(entry),
    }
  }

  private async prepareSliceLanguage(
    entry: SliceLanguageEntry,
  ): ReturnType<TreeSitterSliceLanguage['prepare']> {
    const handle = await this.ensureWorkerReady()
    if (!handle || !entry.refs) return 'unavailable'
    if (entry.worker !== handle || !entry.preparation) {
      entry.worker = handle
      entry.preparation = this.postRequest(
        {
          type: 'prepareSliceLanguage',
          sliceLanguageId: entry.id,
          descriptor: entry.descriptor,
        },
        false,
      )
    }
    const preparation = entry.preparation
    try {
      const result = await preparation
      if (this.worker !== handle || !entry.refs || !result || !('slicePreparation' in result))
        return 'unavailable'
      return result.slicePreparation
    } catch (error) {
      if (entry.preparation === preparation) entry.preparation = null
      if (!entry.refs) this.discardSliceLanguage(entry)
      throw error
    }
  }

  private releaseSliceLanguage(entry: SliceLanguageEntry): void {
    if (--entry.refs !== 0) return
    const preparation = entry.preparation
    if (!preparation) {
      this.discardSliceLanguage(entry)
      return
    }
    // Let another view join the same in-progress grammar load before releasing the registration.
    const discard = () => {
      if (entry.refs === 0 && entry.preparation === preparation) this.discardSliceLanguage(entry)
    }
    void preparation.then(discard, discard)
  }

  private discardSliceLanguage(entry: SliceLanguageEntry): void {
    if (!this.sliceLanguages.delete(entry)) return
    if (entry.worker && entry.worker === this.worker) {
      const release = this.postRequest(
        { type: 'disposeSliceLanguage', sliceLanguageId: entry.id },
        false,
      )
      void this.tasks.trackClientTask(release).catch(() => undefined)
    }
  }

  private async highlightSlice(
    entry: SliceLanguageEntry,
    text: string,
    signal: PortableAbortSignal,
  ): Promise<TreeSitterHighlightSliceResult | undefined> {
    if (!entry.worker || this.worker !== entry.worker || signal.aborted) return
    const cancellationBuffer = supportsSharedCancellation() ? new SharedArrayBuffer(4) : undefined
    const flag = cancellationBuffer ? new Int32Array(cancellationBuffer) : null
    const cancel = () => {
      if (flag) Atomics.store(flag, 0, CancellationFlag.cancelled)
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      // Wait for the worker's reply before sending the next slice, even after abort.
      const result = await this.postRequest(
        {
          type: 'highlightSlice',
          sliceLanguageId: entry.id,
          text,
          cancellationBuffer,
        },
        false,
      )
      return result && 'sliceStatus' in result ? result : undefined
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  public parse(
    payload: TreeSitterParseOnlyPayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined>
  public parse(
    payload: TreeSitterParsePayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | undefined>
  public parse(
    payload: TreeSitterBackendParsePayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined>
  public parse(
    payload: TreeSitterBackendParsePayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> {
    return this.tasks.trackRuntimeTask(payload.runtimeSessionId, this.finishParse(payload, signal))
  }

  private finishParse(
    payload: TreeSitterBackendParsePayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> {
    const rawTheme = 'theme' in payload ? payload.theme : undefined
    return this.sendDocumentRequest(
      payload.runtimeSessionId,
      rawTheme,
      signal,
      (theme): TreeSitterParseDocumentRequest => ({
        type: 'parse',
        documentId: payload.documentId,
        runtimeSessionId: payload.runtimeSessionId,
        snapshotVersion: payload.snapshotVersion,
        languageId: payload.languageId,
        languageScope: payload.languageScope,
        includeHighlights: payload.includeHighlights ?? true,
        includeCaptures: payload.includeCaptures,
        resultMode: payload.resultMode,
        ...(theme ? { theme } : {}),
        readOnly: payload.readOnly,
        source: payload.source,
      }),
    )
  }

  public edit(
    payload: TreeSitterEditOnlyPayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined>
  public edit(
    payload: TreeSitterEditPayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | undefined>
  public edit(
    payload: TreeSitterBackendEditPayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined>
  public edit(
    payload: TreeSitterBackendEditPayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> {
    return this.tasks.trackRuntimeTask(payload.runtimeSessionId, this.finishEdit(payload, signal))
  }

  private finishEdit(
    payload: TreeSitterBackendEditPayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> {
    const rawTheme = 'theme' in payload ? payload.theme : undefined
    return this.sendDocumentRequest(
      payload.runtimeSessionId,
      rawTheme,
      signal,
      (theme): TreeSitterEditDocumentRequest => ({
        type: 'edit',
        documentId: payload.documentId,
        runtimeSessionId: payload.runtimeSessionId,
        previousSnapshotVersion: payload.previousSnapshotVersion,
        snapshotVersion: payload.snapshotVersion,
        languageId: payload.languageId,
        includeHighlights: payload.includeHighlights,
        includeCaptures: payload.includeCaptures,
        resultMode: payload.resultMode,
        invalidationPolicy: payload.invalidationPolicy,
        ...(theme ? { theme } : {}),
        source: payload.source,
        edits: payload.edits,
        inputEdits: payload.inputEdits,
      }),
    )
  }

  /**
   * Posts a parse or edit built around the wire form of `rawTheme`, behind any request of the same
   * session still being acknowledged. A worker that lost the theme's registration answers
   * `missing-theme`; the request then goes out once more carrying the full registration.
   */
  private async sendDocumentRequest(
    runtimeSessionId: string,
    rawTheme: TreeSitterRequestTheme | undefined,
    signal: PortableAbortSignal | undefined,
    buildRequest: (
      theme: TreeSitterRequestTheme | undefined,
    ) => TreeSitterParseDocumentRequest | TreeSitterEditDocumentRequest,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | undefined> {
    let result = await this.postDocumentAttempt(
      runtimeSessionId,
      rawTheme,
      signal,
      buildRequest,
      false,
    )
    if (isTreeSitterMissingThemeResult(result) && rawTheme?.themeRegistration) {
      signal?.throwIfAborted()
      result = await this.postDocumentAttempt(
        runtimeSessionId,
        rawTheme,
        signal,
        buildRequest,
        true,
      )
    }
    if (isTreeSitterParseResult(result)) return result
    if (isTreeSitterParseAckResult(result)) return result
    return undefined
  }

  /** One send of a parse or edit, with the theme inline when `forceTheme` asks for it. */
  private async postDocumentAttempt(
    runtimeSessionId: string,
    rawTheme: TreeSitterRequestTheme | undefined,
    signal: PortableAbortSignal | undefined,
    buildRequest: (
      theme: TreeSitterRequestTheme | undefined,
    ) => TreeSitterParseDocumentRequest | TreeSitterEditDocumentRequest,
    forceTheme: boolean,
  ) {
    const handle = await waitForDocumentWork(this.ensureWorkerReady(), signal)
    if (!handle || this.worker !== handle) return undefined
    const request = buildRequest(this.wireThemeForRequest(rawTheme, forceTheme))
    const response = this.activeDocumentAcks.has(runtimeSessionId)
      ? await this.awaitAndPostDocumentRequest(handle, request, signal)
      : await this.postDocumentRequest(request, signal)
    this.recordThemeOutcome(handle, rawTheme, response)
    return response
  }

  public async markdownPresentation(
    payload: PresentationRequest,
  ): Promise<MarkdownPresentation | undefined> {
    const result = await this.tasks.trackRuntimeTask(
      payload.runtimeSessionId,
      this.postRequest(payload, false),
    )
    if (result && 'extractionMs' in result) return result
    return undefined
  }

  public queryRange(
    payload: TreeSitterRangePayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterRangeResult | undefined> {
    return this.tasks.trackRuntimeTask(
      payload.runtimeSessionId,
      this.finishQueryRange(payload, signal),
    )
  }

  private async finishQueryRange(
    payload: TreeSitterRangePayload,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterRangeResult | undefined> {
    const send = async (forceTheme: boolean) => {
      const handle = await waitForDocumentWork(this.ensureWorkerReady(), signal)
      if (!handle) return undefined
      const theme = this.wireThemeForRequest(payload.theme, forceTheme)
      const response = await this.postRangeRequest(
        {
          type: 'queryRange',
          documentId: payload.documentId,
          runtimeSessionId: payload.runtimeSessionId,
          snapshotVersion: payload.snapshotVersion,
          languageId: payload.languageId,
          includeHighlights: payload.includeHighlights ?? true,
          includeCaptures: payload.includeCaptures,
          ...(theme ? { theme } : {}),
          range: payload.range,
        },
        signal,
      )
      this.recordThemeOutcome(handle, payload.theme, response)
      return response
    }
    let result = await send(false)
    if (isTreeSitterMissingThemeResult(result) && payload.theme?.themeRegistration) {
      signal?.throwIfAborted()
      result = await send(true)
    }
    return isTreeSitterRangeResult(result) ? result : undefined
  }

  public reviewBatch(
    payload: Omit<TreeSitterReviewBatchRequest, 'type'>,
  ): Promise<TreeSitterReviewBatchResult | undefined> {
    return this.tasks.trackRuntimeTask(payload.runtimeSessionId, this.finishReviewBatch(payload))
  }

  private async finishReviewBatch(
    payload: Omit<TreeSitterReviewBatchRequest, 'type'>,
  ): Promise<TreeSitterReviewBatchResult | undefined> {
    if (!(await this.ensureWorkerReady())) return undefined
    const cancellationBuffer =
      payload.cancellationBuffer ??
      (this.createCancellationFlag()?.buffer as SharedArrayBuffer | undefined)
    const results: TreeSitterProjectedMergeUnitsResult[] = payload.queries.map((query) => ({
      documentId: query.documentId,
      snapshotVersion: query.snapshotVersion,
      languageId: query.languageId,
      status: 'ok',
      units: [],
    }))
    const cancellationFlag = cancellationBuffer ? new Int32Array(cancellationBuffer) : null
    const cancelRemaining = (first: number): void => {
      for (let remaining = first; remaining < results.length; remaining++)
        results[remaining] = { ...results[remaining]!, status: 'cancelled', units: [] }
    }
    let queries: TreeSitterReviewBatchRequest['queries'][number][] = []
    let indices: number[] = []
    let ranges = 0
    let sent = false
    const send = async (): Promise<boolean> => {
      if (!queries.length) return true
      const result = await this.postRequest({
        type: ReviewRequest.reviewBatch,
        runtimeSessionId: payload.runtimeSessionId,
        cancellationBuffer,
        queries,
      })
      if (!result || !('results' in result) || result.results.length !== indices.length)
        return false
      sent = true
      for (let part = 0; part < indices.length; part++) {
        const index = indices[part]!
        const next = result.results[part]!
        const previous = results[index]!
        if (previous.status !== 'ok') continue
        results[index] =
          next.status === 'ok' ? { ...next, units: previous.units.concat(next.units) } : next
      }
      queries = []
      indices = []
      ranges = 0
      return true
    }
    for (let index = 0; index < payload.queries.length; index++) {
      const query = payload.queries[index]!
      for (let start = 0; start < Math.max(1, query.ranges.length);) {
        if (
          sent &&
          cancellationFlag &&
          Atomics.load(cancellationFlag, 0) === CancellationFlag.cancelled
        ) {
          cancelRemaining(Math.min(index, indices[0] ?? index))
          return { results }
        }
        const count = Math.min(
          REVIEW_BATCH_RANGE_LIMIT - ranges,
          Math.max(1, query.ranges.length - start),
        )
        queries.push({ ...query, ranges: query.ranges.slice(start, start + count) })
        indices.push(index)
        ranges += count
        start += count
        if (ranges === REVIEW_BATCH_RANGE_LIMIT && !(await send())) return undefined
      }
    }
    if (!(await send())) return undefined
    return { results }
  }

  public mergeUnit(
    payload: TreeSitterMergeUnitPayload,
  ): Promise<TreeSitterMergeUnitResult | undefined> {
    return this.tasks.trackRuntimeTask(payload.runtimeSessionId, this.finishMergeUnit(payload))
  }

  private async finishMergeUnit(
    payload: TreeSitterMergeUnitPayload,
  ): Promise<TreeSitterMergeUnitResult | undefined> {
    const handle = await this.ensureWorkerReady()
    if (!handle) return undefined
    const result = await this.postRequest({ type: ReviewRequest.mergeUnit, ...payload })
    return result && 'unit' in result ? result : undefined
  }

  public projectMergeUnits(
    payload: TreeSitterProjectedMergeUnitsPayload,
  ): Promise<TreeSitterProjectedMergeUnitsResult | undefined> {
    return this.tasks.trackRuntimeTask(
      payload.runtimeSessionId,
      this.finishProjectedMergeUnits(payload),
    )
  }

  private async finishProjectedMergeUnits(
    payload: TreeSitterProjectedMergeUnitsPayload,
  ): Promise<TreeSitterProjectedMergeUnitsResult | undefined> {
    const handle = await this.ensureWorkerReady()
    if (!handle) return undefined
    const result = await this.postRequest({ type: ReviewRequest.projectMergeUnits, ...payload })
    return result && 'units' in result ? (result as TreeSitterProjectedMergeUnitsResult) : undefined
  }

  public select(
    payload: TreeSitterSelectionPayload,
  ): Promise<TreeSitterSelectionResult | undefined> {
    return this.tasks.trackRuntimeTask(payload.runtimeSessionId, this.finishSelect(payload))
  }

  private async finishSelect(
    payload: TreeSitterSelectionPayload,
  ): Promise<TreeSitterSelectionResult | undefined> {
    const handle = await this.ensureWorkerReady()
    if (!handle) return undefined
    const result = await this.postRequest({ type: 'selection', ...payload })
    return isTreeSitterSelectionResult(result) ? result : undefined
  }

  public disposeDocument(runtimeSessionId: string): void {
    this.cancelRuntimeRequests(runtimeSessionId)
    this.releaseRuntimeDocumentAcks(runtimeSessionId)
    this.announceClose(runtimeSessionId)
    const precedingTasks = this.tasks.runtimeTasksOf(runtimeSessionId)
    const disposal = Promise.allSettled(precedingTasks).then(async () => {
      if (!this.worker) return

      await this.postRequest({ type: 'disposeDocument', runtimeSessionId }, false)
    })
    void this.tasks.trackRuntimeTask(runtimeSessionId, disposal).catch(() => undefined)
  }

  /**
   * The close below is posted once the session's requests have settled, so that none of them
   * arrives after it. A request that is still running would never hear of it: the cancellation
   * flags need shared memory, which a page without cross-origin isolation does not have. This
   * goes out at once, and the worker stops the session's running request at its next pause.
   */
  private announceClose(runtimeSessionId: string): void {
    // Only a session with work under way has anything to stop; that includes a request that is
    // about to be posted, which then arrives after this and is refused.
    if (!this.worker || !this.tasks.hasRuntimeTasks(runtimeSessionId)) return
    const announced = this.postRequest({ type: 'closeRuntimeSession', runtimeSessionId }, false)
    void this.tasks.trackClientTask(announced).catch(() => undefined)
  }

  public async awaitRuntimeSessionIdle(runtimeSessionId: string): Promise<void> {
    await this.tasks.awaitRuntimeTasks(runtimeSessionId)
    if (!this.worker) return Promise.resolve()

    await this.postRequest({ type: 'runtimeBarrier', runtimeSessionId }, false)
  }

  public async awaitIdleFence(): Promise<void> {
    await this.tasks.awaitClientTasks()
    if (!this.worker) return Promise.resolve()

    await this.postRequest({ type: 'idleFence' }, false)
  }

  /** Null means no live worker, including an unstarted, unsupported or disposed owner. */
  public async inspectRetention(): Promise<TreeSitterWorkerRetentionSnapshot | null> {
    await this.tasks.awaitClientTasks()
    if (!this.worker) return null

    const result = await this.postRequest({ type: 'idleFence', includeRetention: true }, false)
    return result && 'retention' in result ? result.retention : null
  }

  public dispose(): Promise<void> {
    if (this.disposeTask) return this.disposeTask

    this.lifecycle = 'disposing'
    this.disposeTask = this.finishDispose()
    return this.disposeTask
  }

  private async finishDispose(): Promise<void> {
    const handle = this.worker
    this.worker = null
    try {
      if (handle) {
        handle.onmessage = null
        handle.onerror = null
        // A busy worker cannot acknowledge disposal; termination releases its message loop.
        handle.terminate()
      }
    } finally {
      this.clearRetainedState('disposed')
      this.rejectPendingRequests(new Error('Tree-sitter worker disposed'))
    }
  }

  private getWorker(): Worker | null {
    if (this.lifecycle === 'disposing' || this.lifecycle === 'disposed') return null
    if (!this.options.workerFactory && !supportsWorkers()) return null
    if (this.worker) return this.worker

    const handle = this.options.workerFactory?.() ?? createDefaultTreeSitterWorker()
    handle.onmessage = (event) => this.handleWorkerMessage(event)
    handle.onerror = (event) => this.handleWorkerError(handle, event)
    this.worker = handle
    this.workerGeneration += 1
    this.lifecycle = 'initializing'
    this.lastError = null
    return handle
  }

  private async ensureWorkerReady(retryBootstrap = false): Promise<Worker | null> {
    const handle = this.getWorker()
    if (!handle) return null

    const attemptGeneration = this.workerGeneration
    this.initPromise ??= this.postRequest({ type: 'init' }).then(() => {
      if (this.worker === handle) this.lifecycle = 'ready'
    })

    try {
      await this.initPromise
    } catch (error) {
      if (!retryBootstrap || this.lifecycle === 'disposing' || this.lifecycle === 'disposed') {
        throw error
      }
      return await this.retryFailedBootstrap(attemptGeneration, error)
    }
    if (this.lifecycle === 'disposing' || this.lifecycle === 'disposed') return null
    if (this.worker !== handle) return null
    return handle
  }

  private async retryFailedBootstrap(
    failedGeneration: number,
    originalError: unknown,
  ): Promise<Worker | null> {
    if (this.bootstrapRetry?.failedGeneration === failedGeneration) {
      const retried = await this.bootstrapRetry.promise
      return this.worker === retried ? retried : null
    }
    if (this.bootstrapRetry?.targetGeneration === failedGeneration) throw originalError
    if (this.worker !== null || this.lifecycle !== 'crashed') throw originalError
    const promise = this.ensureWorkerReady(false)
    this.bootstrapRetry = { failedGeneration, targetGeneration: this.workerGeneration, promise }
    const retried = await promise
    return this.worker === retried ? retried : null
  }

  private postRequest(
    payload: TreeSitterWorkerRequestPayload,
    createIfMissing = true,
    signal?: PortableAbortSignal,
    onWorkerAck?: () => void,
  ): Promise<TreeSitterWorkerResult> {
    const handle = createIfMissing ? this.getWorker() : this.worker
    if (!handle) {
      onWorkerAck?.()
      return Promise.resolve(undefined)
    }

    if (signal?.aborted) {
      onWorkerAck?.()
      return Promise.reject(new DOMException('Document source was released', 'AbortError'))
    }
    const id = this.nextRequestId
    this.nextRequestId += 1
    const request: TreeSitterWorkerRequest = { id, payload }
    markEditorWorkerRequest('tree-sitter', payload.type, runtimeSessionIdForPayload(payload))

    return new Promise((resolve, reject) => {
      const abort = () => {
        const pending = this.pendingRequests.get(id)
        if (pending) this.abortPendingRequest(handle, id, pending)
        reject(new DOMException('Document source was released', 'AbortError'))
      }
      this.pendingRequests.set(id, {
        cleanup: () => signal?.removeEventListener('abort', abort),
        runtimeSessionId: runtimeSessionIdForPayload(payload),
        cancellationFlag: cancellationFlagForPayload(payload),
        owned: signal !== undefined,
        payload,
        resolve,
        reject,
        onWorkerAck,
      })
      signal?.addEventListener('abort', abort, { once: true })
      try {
        handle.postMessage(request)
      } catch (error) {
        signal?.removeEventListener('abort', abort)
        this.pendingRequests.delete(id)
        onWorkerAck?.()
        reject(workerRequestError(error))
      }
    })
  }

  private abortPendingRequest(handle: Worker, id: number, pending: PendingRequest): void {
    this.pendingRequests.delete(id)
    if (pending.onWorkerAck) {
      this.abortedWorkerAcks.set(id, {
        runtimeSessionId: pending.runtimeSessionId,
        resolve: pending.onWorkerAck,
      })
    }
    if (pending.cancellationFlag) {
      Atomics.store(pending.cancellationFlag, 0, CancellationFlag.cancelled)
      return
    }
    if (pending.payload.type === 'queryRange') {
      this.supersedeDocument(handle, pending.payload.runtimeSessionId, id)
    }
  }

  private async awaitAndPostDocumentRequest(
    handle: Worker,
    payload: TreeSitterParseDocumentRequest | TreeSitterEditDocumentRequest,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterWorkerResult> {
    let lastSuperseded: { readonly requestId: number; readonly promise: Promise<void> } | null =
      null
    while (true) {
      const prior = this.activeDocumentAcks.get(payload.runtimeSessionId)
      if (!prior) break
      if (prior !== lastSuperseded) {
        lastSuperseded = prior
        this.supersedeDocument(handle, payload.runtimeSessionId, prior.requestId)
      }
      await waitForDocumentWork(prior.promise, signal)
      if (this.worker !== handle) return undefined
    }
    if (this.worker !== handle) return undefined
    // Claim and post synchronously in the same turn so concurrent waiters re-enter the loop.
    return await this.postDocumentRequest(payload, signal)
  }

  private supersedeDocument(handle: Worker, runtimeSessionId: string, requestId: number): void {
    if (this.worker !== handle) return
    try {
      handle.postMessage({
        id: this.nextRequestId++,
        payload: { type: 'supersedeDocument', runtimeSessionId, requestId },
      })
    } catch (error) {
      this.lastError = workerRequestError(error)
    }
  }

  private releaseRuntimeDocumentAcks(runtimeSessionId: string): void {
    const active = this.activeDocumentAcks.get(runtimeSessionId)
    if (active) {
      this.activeDocumentAcks.delete(runtimeSessionId)
      active.resolve()
    }
    for (const [id, entry] of this.abortedWorkerAcks) {
      if (entry.runtimeSessionId !== runtimeSessionId) continue
      this.abortedWorkerAcks.delete(id)
      entry.resolve()
    }
  }

  private postDocumentRequest(
    payload: TreeSitterParseDocumentRequest | TreeSitterEditDocumentRequest,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterWorkerResult> {
    let resolveAck!: () => void
    const ackPromise = new Promise<void>((resolve) => {
      resolveAck = resolve
    })
    let settled = false
    const finishAck = () => {
      if (settled) return
      settled = true
      if (this.activeDocumentAcks.get(payload.runtimeSessionId) === entry) {
        this.activeDocumentAcks.delete(payload.runtimeSessionId)
      }
      resolveAck()
    }
    const entry = { requestId: this.nextRequestId, promise: ackPromise, resolve: finishAck }
    this.activeDocumentAcks.set(payload.runtimeSessionId, entry)
    return this.postRequest(
      this.withCancellation(
        this.cancelPreviousDocumentRequests(payload.runtimeSessionId, payload.snapshotVersion),
        payload,
      ),
      false,
      signal,
      finishAck,
    )
  }

  private postRangeRequest(
    payload: TreeSitterRangeDocumentRequest,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterWorkerResult> {
    // A caller with a signal cancels its own query when it is superseded. Cancelling every earlier
    // query here would also stop another caller's query that is still wanted, such as look-ahead
    // while each scroll step asks for its rows, and it would be asked for again.
    const cancellation = signal
      ? this.createCancellationFlag()
      : this.cancelPreviousRangeRequests(payload.runtimeSessionId)
    return this.postRequest(this.withCancellation(cancellation, payload), false, signal)
  }

  private cancelPreviousDocumentRequests(
    runtimeSessionId: string,
    snapshotVersion: number,
  ): Int32Array | null {
    const cancellationFlag = this.createCancellationFlag()
    for (const pending of this.pendingRequests.values()) {
      if (pending.runtimeSessionId !== runtimeSessionId) continue
      // Completing a bootstrap preview into a full tree for the same snapshot must never cancel
      // an in-flight visible range query for that snapshot.
      if (
        pending.payload.type === 'queryRange' &&
        pending.payload.snapshotVersion === snapshotVersion
      ) {
        continue
      }
      if (pending.cancellationFlag)
        Atomics.store(pending.cancellationFlag, 0, CancellationFlag.cancelled)
    }

    return cancellationFlag
  }

  private cancelPreviousRangeRequests(runtimeSessionId: string): Int32Array | null {
    const cancellationFlag = this.createCancellationFlag()
    for (const pending of this.pendingRequests.values()) {
      if (pending.runtimeSessionId !== runtimeSessionId) continue
      if (pending.payload.type !== 'queryRange' || pending.owned) continue
      if (pending.cancellationFlag)
        Atomics.store(pending.cancellationFlag, 0, CancellationFlag.cancelled)
    }

    return cancellationFlag
  }

  private cancelRuntimeRequests(runtimeSessionId: string): void {
    for (const pending of this.pendingRequests.values()) {
      if (pending.runtimeSessionId !== runtimeSessionId) continue
      if (pending.cancellationFlag)
        Atomics.store(pending.cancellationFlag, 0, CancellationFlag.cancelled)
    }
  }

  private createCancellationFlag(): Int32Array | null {
    if (!supportsSharedCancellation()) return null
    return new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  }

  private withCancellation<
    TPayload extends
      | TreeSitterParseDocumentRequest
      | TreeSitterEditDocumentRequest
      | TreeSitterRangeDocumentRequest,
  >(
    cancellationFlag: Int32Array | null,
    payload: TPayload,
  ): TPayload & { readonly generation: number; readonly cancellationBuffer?: SharedArrayBuffer } {
    const generation = this.nextGeneration
    this.nextGeneration += 1
    if (!cancellationFlag) return { ...payload, generation }
    return {
      ...payload,
      generation,
      cancellationBuffer: cancellationFlag.buffer as SharedArrayBuffer,
    }
  }

  private handleWorkerMessage(event: MessageEvent<TreeSitterWorkerResponse>): void {
    const response = event.data
    const pending = this.pendingRequests.get(response.id)
    if (!pending) {
      const aborted = this.abortedWorkerAcks.get(response.id)
      if (aborted) {
        this.abortedWorkerAcks.delete(response.id)
        aborted.resolve()
      }
      return
    }

    pending.cleanup()
    this.pendingRequests.delete(response.id)
    pending.onWorkerAck?.()
    if (response.ok) {
      pending.resolve(response.result)
      return
    }

    pending.reject(new Error(response.error))
  }

  private handleWorkerError(failedWorker: Worker, event: ErrorEvent): void {
    if (failedWorker !== this.worker) return

    const error = new Error(event.message || 'Tree-sitter worker failed')
    failedWorker.terminate()
    this.worker = null
    this.lifecycle = 'crashed'
    this.lastError = error
    this.rejectPendingRequests(error)
    this.clearRetainedState('crashed')
  }

  private rejectPendingRequests(error: Error): void {
    for (const request of this.pendingRequests.values()) {
      request.cleanup()
      request.onWorkerAck?.()
      request.reject(error)
    }
    this.pendingRequests.clear()
    for (const entry of this.abortedWorkerAcks.values()) entry.resolve()
    this.abortedWorkerAcks.clear()
    for (const entry of this.activeDocumentAcks.values()) entry.resolve()
    this.activeDocumentAcks.clear()
  }

  private shouldRegisterLanguageWithWorker(language: TreeSitterLanguageDescriptor): boolean {
    return !sameLanguageRegistration(this.registeredLanguages.get(language.id), language)
  }

  private unregisteredLanguages(
    languages: readonly TreeSitterLanguageDescriptor[],
  ): readonly TreeSitterLanguageDescriptor[] {
    const nextLanguages: TreeSitterLanguageDescriptor[] = []
    const nextById = new Map<TreeSitterLanguageId, TreeSitterLanguageDescriptor>()

    for (const language of languages) {
      if (!this.shouldRegisterLanguageWithWorker(language)) continue
      if (sameLanguageRegistration(nextById.get(language.id), language)) continue

      nextById.set(language.id, language)
      nextLanguages.push(language)
    }

    return nextLanguages
  }

  private async connectSource(): Promise<DocumentSourceConnection | null> {
    const worker = await this.ensureWorkerReady()
    if (!worker) return null
    if (this.connection) return this.connection
    const generation = this.workerGeneration
    const sender = new SourceSender(async (payload, signal) => {
      if (this.worker !== worker)
        throw new DOMException('Document worker was replaced', 'AbortError')
      return this.postRequest(payload, false, signal)
    })
    this.connection = {
      generation,
      nextRegistration: () => ++this.nextRegistration,
      send: async (command, signal) => {
        if (this.worker !== worker)
          return { kind: 'rejected', identity: command.identity, reason: 'generation' }
        return this.tasks.trackClientTask(sender.send(command, signal))
      },
      release: (identity) => {
        if (this.worker !== worker) return
        worker.postMessage({
          id: this.nextRequestId++,
          payload: { type: 'source', command: { kind: 'release', identity } },
        })
      },
    }
    return this.connection
  }

  private clearRetainedState(lifecycle: TreeSitterWorkerLifecycleState): void {
    this.lifecycle = lifecycle
    this.initPromise = null
    this.registeredLanguages.clear()
    this.registeredThemes.clear()
    this.warmedLanguages.clear()
    if (lifecycle === 'disposed') {
      this.bootstrapRetry = null
      this.sliceLanguages.clear()
      this.highlightUntokenizedLines.clear()
    }
    this.connection = null
    this.nextRegistration = 0
  }
}

const backendBinding = Symbol('tree-sitter.backend')

export class TreeSitterWorkerOwner {
  readonly #backend: TreeSitterWorkerClient
  constructor(options: TreeSitterWorkerOwnerOptions = {}) {
    this.#backend = new TreeSitterWorkerClient(options)
  }
  [backendBinding](): TreeSitterWorkerClient {
    return this.#backend
  }
  canUseWorker(): boolean {
    return this.#backend.canUseWorker()
  }
  maxTokenizationLineLength(): number {
    return this.#backend.maxTokenizationLineLength()
  }
  reviewBatch(payload: Omit<TreeSitterReviewBatchRequest, 'type'>) {
    return this.#backend.reviewBatch(payload)
  }
  projectMergeUnits(
    payload: TreeSitterProjectedMergeUnitsPayload,
  ): Promise<TreeSitterProjectedMergeUnitsResult | undefined> {
    return this.#backend.projectMergeUnits(payload)
  }
  mergeUnit(payload: TreeSitterMergeUnitPayload): Promise<TreeSitterMergeUnitResult | undefined> {
    return this.#backend.mergeUnit(payload)
  }
  inspect(): TreeSitterWorkerOwnerSnapshot {
    return this.#backend.inspect()
  }
  awaitRuntimeSessionIdle(runtimeSessionId: string): Promise<void> {
    return this.#backend.awaitRuntimeSessionIdle(runtimeSessionId)
  }
  awaitIdleFence(): Promise<void> {
    return this.#backend.awaitIdleFence()
  }
  inspectRetention(): Promise<TreeSitterWorkerRetentionSnapshot | null> {
    return this.#backend.inspectRetention()
  }
  dispose(): Promise<void> {
    return this.#backend.dispose()
  }
}

export function createTreeSitterWorkerOwner(
  options: TreeSitterWorkerOwnerOptions = {},
): TreeSitterWorkerOwner {
  return new TreeSitterWorkerOwner(options)
}

export function treeSitterBackendForOwner(owner: TreeSitterWorkerOwner): TreeSitterWorkerClient {
  return owner[backendBinding]()
}

// `wasmUrl` can be the grammar as a multi-megabyte data URL: it is compared by value, never
// serialised, and each descriptor's signature is computed once.
const languageSignatures = new WeakMap<TreeSitterLanguageDescriptor, string>()

function sameLanguageRegistration(
  registered: TreeSitterLanguageDescriptor | undefined,
  language: TreeSitterLanguageDescriptor,
): boolean {
  if (!registered) return false
  if (registered === language) return true
  if (registered.registrationKey !== language.registrationKey) return false
  if (registered.wasmUrl !== language.wasmUrl) return false
  return languageDescriptorSignature(registered) === languageDescriptorSignature(language)
}

function languageDescriptorSignature(language: TreeSitterLanguageDescriptor): string {
  const cached = languageSignatures.get(language)
  if (cached !== undefined) return cached

  const signature = JSON.stringify({
    aliases: sortedItems(language.aliases),
    extensions: sortedItems(language.extensions),
    extraWasmUrls: language.extraWasmUrls,
    foldQuerySource: language.foldQuerySource,
    highlightQuerySource: language.highlightQuerySource,
    id: language.id,
    injectionQuerySource: language.injectionQuerySource,
    mergeUnitQuerySource: language.mergeUnitQuerySource,
  })
  languageSignatures.set(language, signature)
  return signature
}

function sortedItems(items: readonly string[]): readonly string[] {
  return items.toSorted()
}

const runtimeSessionIdForPayload = (payload: TreeSitterWorkerRequestPayload): string | null => {
  if ('runtimeSessionId' in payload) return payload.runtimeSessionId
  return null
}

const cancellationFlagForPayload = (payload: TreeSitterWorkerRequestPayload): Int32Array | null => {
  if (!('cancellationBuffer' in payload)) return null
  if (!payload.cancellationBuffer) return null
  return new Int32Array(payload.cancellationBuffer)
}

const workerRequestError = (error: unknown): Error => {
  if (error instanceof Error) return error
  return new Error(String(error))
}

function markEditorWorkerRequest(
  family: string,
  type: string,
  runtimeSessionId: string | null,
): void {
  const traceGlobal = globalThis as typeof globalThis & { readonly __editorPerfTrace?: unknown }
  if (!traceGlobal.__editorPerfTrace) return

  globalThis.performance?.mark('editor.worker.request', {
    detail: { family, runtimeSessionId, type },
  })
}

const isTreeSitterParseResult = (result: TreeSitterWorkerResult): result is TreeSitterParseResult =>
  Boolean(result && 'captures' in result && 'folds' in result)

const isTreeSitterParseAckResult = (
  result: TreeSitterWorkerResult,
): result is TreeSitterParseAckResult =>
  Boolean(
    result &&
    'status' in result &&
    (result.status === ParseAckStatus.parsed || result.status === ParseAckStatus.cancelled),
  )

const isTreeSitterRangeResult = (result: TreeSitterWorkerResult): result is TreeSitterRangeResult =>
  Boolean(result && 'range' in result && 'captures' in result && 'folds' in result)

const isTreeSitterSelectionResult = (
  result: TreeSitterWorkerResult,
): result is TreeSitterSelectionResult =>
  Boolean(result && 'status' in result && 'ranges' in result)

const isTreeSitterMissingThemeResult = (
  result: TreeSitterWorkerResult,
): result is TreeSitterMissingThemeResult =>
  Boolean(result && 'status' in result && result.status === 'missing-theme')
