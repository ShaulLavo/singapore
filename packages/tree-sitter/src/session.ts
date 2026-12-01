import {
  type PortableAbortSignal,
  type TextEdit,
  type TextReadSnapshot,
  createEmptySyntaxResult,
  createEditorRuntimeSessionId,
  type EditorSyntaxDegradedState,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorSyntaxRuntime,
  type EditorSyntaxFoldingSupport,
  treeSitterCapturesToEditorTokens,
  EditorTokenStore,
} from '@singapore-editor/core'
import { createTreeSitterInputEdits } from './treeSitter/edits'
import { TREE_SITTER_BOOTSTRAP_UNITS } from './treeSitter/source'
import {
  waitForDocumentWork,
  type DocumentContributionSource,
  type DocumentRead,
  type DocumentWorkerReadReference,
} from '@singapore-editor/core/internals'

import type {
  TreeSitterDegradedState,
  TreeSitterLanguageId,
  TreeSitterParseAckResult,
  TreeSitterParseResult,
  TreeSitterRangeResult,
} from './treeSitter/types'
import type {
  TreeSitterLanguageDescriptor,
  TreeSitterLanguageResolver,
  TreeSitterLanguageScope,
} from './treeSitter/registry'
import {
  TreeSitterWorkerClient,
  type TreeSitterBackend,
  type TreeSitterBackendEditPayload,
  type TreeSitterEditPayload,
} from './treeSitter/workerClient'

export type TreeSitterSyntaxSessionOptions = {
  readonly documentId: string
  readonly runtimeSessionId?: string
  readonly languageId: TreeSitterLanguageId
  readonly languageResolver?: TreeSitterLanguageResolver
  readonly foldingSupport?: Exclude<EditorSyntaxFoldingSupport, 'pending'>
  readonly includeHighlights?: boolean
  readonly includeCaptures?: boolean
  readonly syntaxMode?: 'full' | 'range'
  readonly source: DocumentContributionSource
  readonly initialRead: DocumentRead
  readonly backend?: TreeSitterBackend
  /** Called once, after the session's first parse answers. */
  readonly onFirstParse?: () => void
  readonly onDispose?: () => void
}

type LanguageRegistration =
  | { readonly kind: 'pending'; readonly promise: Promise<boolean> }
  | {
      readonly kind: 'ready'
      readonly promise: Promise<boolean>
      readonly generation: number | null
    }

// Yields one macrotask through a posted message without hitting browsers' 4 ms nested timer clamp.
const pendingMacrotaskYields: (() => void)[] = []
let macrotaskYieldChannel: MessageChannel | null = null
const yieldMacrotask = (): Promise<void> =>
  new Promise((resolve) => {
    if (!macrotaskYieldChannel) {
      macrotaskYieldChannel = new MessageChannel()
      macrotaskYieldChannel.port1.onmessage = () => pendingMacrotaskYields.shift()?.()
      ;(macrotaskYieldChannel.port1 as { unref?: () => void }).unref?.()
      ;(macrotaskYieldChannel.port2 as { unref?: () => void }).unref?.()
    }
    pendingMacrotaskYields.push(resolve)
    macrotaskYieldChannel.port2.postMessage(null)
  })

export class TreeSitterSyntaxSession implements EditorSyntaxRuntime {
  private readonly documentId: string
  private runtimeSessionId: string
  private readonly languageId: TreeSitterLanguageId
  private readonly languageResolver: TreeSitterLanguageResolver | undefined
  private readonly languageScope: TreeSitterLanguageScope | undefined
  private readonly includeHighlights: boolean
  private readonly includeCaptures: boolean
  private readonly syntaxMode: 'full' | 'range'
  private readonly backend: TreeSitterBackend
  private snapshotVersion = 0
  /** Range requests issued, and the newest of them whose answer became `result`. */
  private rangeRequests = 0
  private publishedRangeRequest = 0
  private parsedSnapshotVersion = 0
  private analysedRead: DocumentRead | null = null
  private analysedSourceGeneration: number | null = null
  private readonly source: DocumentContributionSource
  private initialLength: number
  private baseResult: EditorSyntaxResult
  private result: EditorSyntaxResult
  private currentFoldingSupport: EditorSyntaxFoldingSupport
  private languageRegistration: LanguageRegistration | null = null
  private readonly pendingLanguages = new Map<
    string,
    Promise<readonly TreeSitterLanguageDescriptor[]>
  >()
  private background: {
    readonly controller: AbortController
    readonly promise: Promise<void>
  } | null = null
  private readonly resultListeners = new Set<
    (read: DocumentRead, result: EditorSyntaxResult) => void
  >()
  private disposed = false
  private onFirstParse: (() => void) | undefined
  private readonly onDispose: (() => void) | undefined

  public constructor(options: TreeSitterSyntaxSessionOptions) {
    this.documentId = options.documentId
    this.runtimeSessionId = options.runtimeSessionId ?? createEditorRuntimeSessionId()
    this.languageId = options.languageId
    this.languageResolver = options.languageResolver
    this.languageScope = this.languageResolver?.languageScope?.()
    this.currentFoldingSupport = options.languageResolver
      ? 'pending'
      : (options.foldingSupport ?? 'supported')
    this.includeHighlights = options.includeHighlights ?? true
    this.includeCaptures = options.includeCaptures ?? true
    this.syntaxMode = options.syntaxMode ?? 'full'
    this.source = options.source
    this.initialLength = options.initialRead.text.length
    this.backend = options.backend ?? new TreeSitterWorkerClient()
    this.onFirstParse = options.onFirstParse
    this.onDispose = options.onDispose
    this.baseResult = this.createEmptyResult({ length: this.initialLength, snapshotVersion: 0 })
    this.result = this.baseResult
  }

  public get foldingSupport(): EditorSyntaxFoldingSupport {
    if (this.baseResult.projection.analysis && this.baseResult.projection.analysis.kind !== 'full')
      return 'pending'
    return this.currentFoldingSupport
  }

  public async analyze(
    read: DocumentRead,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    if (this.disposed) return this.result
    signal?.throwIfAborted()
    if (this.source.read(read.revision) !== read)
      throw new DOMException('Document revision belongs to another source', 'InvalidStateError')
    if (!(await waitForDocumentWork(this.ensureLanguageRegistered(), signal)))
      return this.updateFromUnavailableLanguage(read)
    if (this.disposed) return this.result

    const prepared = await this.source.prepareReader(this.backend.sourceEndpoint, read, signal)
    if (!prepared || this.disposed) {
      await prepared?.dispose()
      throw new DOMException('Document source was released', 'AbortError')
    }
    try {
      signal?.throwIfAborted()
      if (this.analysedSourceGeneration !== prepared.reference.identity.endpointGeneration)
        this.parsedSnapshotVersion = 0
      const result = await this.analyzePrepared(read, prepared.reference, signal)
      this.analysedSourceGeneration = prepared.reference.identity.endpointGeneration
      return result
    } finally {
      await prepared.dispose()
    }
  }

  private async analyzePrepared(
    read: DocumentRead,
    source: DocumentWorkerReadReference,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    const changed = this.analysedRead
      ? this.source.changesBetween(this.analysedRead.revision, read.revision)
      : null
    // The same text: a non-terminal, non-degraded complete or in-flight partial analysis still
    // answers it, while terminal incomplete or degraded bases re-run fresh on explicit retry.
    if (
      this.parsedSnapshotVersion > 0 &&
      changed?.edits?.length === 0 &&
      !isTerminalIncompleteSyntaxResult(this.baseResult) &&
      this.baseResult.degraded === null
    ) {
      this.analysedRead = read
      if (this.baseResult.projection.analysis?.kind !== 'partial') {
        return {
          ...this.baseResult,
          projection: {
            ...this.baseResult.projection,
            invalidation: {
              baseSnapshotVersion: this.parsedSnapshotVersion,
              snapshotVersion: this.parsedSnapshotVersion,
              ranges: [],
            },
          },
        }
      }
      return this.baseResult
    }
    if (
      this.analysedRead !== read ||
      isTerminalIncompleteSyntaxResult(this.baseResult) ||
      this.baseResult.degraded !== null
    ) {
      // An edit's answer can be partial too; its complete analysis is a new one.
      this.background?.controller.abort()
      this.background = null
    }
    if (
      this.parsedSnapshotVersion > 0 &&
      changed?.edits &&
      changed.edits.length > 0 &&
      this.analysedRead &&
      this.baseResult.projection.analysis?.kind !== 'partial' &&
      !isTerminalIncompleteSyntaxResult(this.baseResult)
    ) {
      const payload = {
        documentId: this.documentId,
        runtimeSessionId: this.runtimeSessionId,
        languageId: this.languageId,
        previousSnapshotVersion: this.parsedSnapshotVersion,
        snapshotVersion: ++this.snapshotVersion,
        previousRead: this.analysedRead.text,
        source,
        edits: changed.edits,
        includeHighlights: this.includeHighlights,
        includeCaptures: this.includeCaptures,
      }
      const edit =
        this.syntaxMode === 'range'
          ? createTreeSitterEditPayload({ ...payload, resultMode: 'parseOnly' })
          : createTreeSitterEditPayload({ ...payload, resultMode: 'full' })
      if (edit) return await this.applyIncrementalEdit(edit, read, signal)
    }
    return await this.parseRead(read, source, signal)
  }

  private async parseRead(
    read: DocumentRead,
    source: DocumentWorkerReadReference,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    this.background?.controller.abort()
    this.background = null
    const snapshotVersion = ++this.snapshotVersion
    const parsePayload = {
      documentId: this.documentId,
      runtimeSessionId: this.runtimeSessionId,
      snapshotVersion,
      languageId: this.languageId,
      languageScope: this.languageScope,
      includeHighlights: this.includeHighlights,
      includeCaptures: this.includeCaptures,
      source,
    }
    let result = await this.backend.parse(
      this.syntaxMode === 'range'
        ? { ...parsePayload, resultMode: this.initialParseMode(read) }
        : { ...parsePayload, resultMode: 'full' },
      signal,
    )
    for (let depth = 0; depth < 8 && result?.missingLanguages?.length; depth += 1) {
      if (
        !(await waitForDocumentWork(
          this.registerMissingLanguages(result.missingLanguages, snapshotVersion),
          signal,
        ))
      )
        break
      if (this.disposed || !this.isCurrentSnapshotVersion(snapshotVersion)) return this.result
      result = await this.backend.parse(
        this.syntaxMode === 'range'
          ? { ...parsePayload, resultMode: this.initialParseMode(read) }
          : { ...parsePayload, resultMode: 'full' },
        signal,
      )
    }
    signal?.throwIfAborted()
    const next = this.updateFromTreeSitterResult(result, snapshotVersion, read)
    if (result && !this.disposed && result.analysis?.kind !== 'partial') this.notifyFirstParse()
    return next
  }

  private initialParseMode(read: DocumentRead): 'parseOnly' | 'bootstrap' {
    if (
      read.text.length <= TREE_SITTER_BOOTSTRAP_UNITS ||
      this.languageId === 'markdown' ||
      this.languageId === 'mdx'
    )
      return 'parseOnly'
    return 'bootstrap'
  }

  public subscribeResults(
    listener: (read: DocumentRead, result: EditorSyntaxResult) => void,
  ): () => void {
    this.resultListeners.add(listener)
    return () => this.resultListeners.delete(listener)
  }

  private startCompleteAnalysis(): Promise<void> {
    if (this.background) return this.background.promise
    const read = this.analysedRead
    if (
      !read ||
      this.disposed ||
      this.baseResult.projection.analysis?.kind !== 'partial' ||
      isTerminalIncompleteSyntaxResult(this.baseResult)
    )
      return Promise.resolve()
    const controller = new AbortController()
    const version = this.snapshotVersion
    const promise = this.completeAnalysis(read, version, controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted || this.disposed || this.snapshotVersion !== version) return
        const degraded: EditorSyntaxDegradedState = {
          kind: 'request-failed',
          message: String(error),
        }
        this.baseResult = { ...this.baseResult, degraded }
        this.result =
          this.result.projection.analysis?.kind === 'partial'
            ? { ...this.result, degraded }
            : this.baseResult
        this.notifyResults(this.analysedRead ?? read, this.baseResult)
      })
      .finally(() => {
        if (this.background?.controller === controller) this.background = null
      })
    this.background = { controller, promise }
    return promise
  }

  private async completeAnalysis(
    read: DocumentRead,
    version: number,
    signal: PortableAbortSignal,
  ): Promise<void> {
    // The visible response is delivered before the complete analysis enters the worker queue.
    await yieldMacrotask()
    signal.throwIfAborted()
    const prepared = await this.source.prepareReader(this.backend.sourceEndpoint, read, signal)
    if (!prepared) return
    try {
      const payload: import('./treeSitter/workerClient').TreeSitterParseOnlyPayload = {
        documentId: this.documentId,
        runtimeSessionId: this.runtimeSessionId,
        snapshotVersion: version,
        languageId: this.languageId,
        languageScope: this.languageScope,
        includeHighlights: this.includeHighlights,
        includeCaptures: this.includeCaptures,
        source: prepared.reference,
        resultMode: 'parseOnly',
      }
      const result = await this.parseCompleteLanguages(payload, version, signal)
      signal.throwIfAborted()
      if (this.disposed || this.snapshotVersion !== version || !result) return
      // A revision that left the text alone replaced the read and kept this analysis; the answer
      // is published for the newest read, which is the one listeners still wait on.
      const latest = this.analysedRead ?? read
      if (
        result.analysis?.kind === 'cancelled' &&
        this.baseResult.projection.analysis?.kind === 'partial'
      ) {
        const nextBase: EditorSyntaxResult = {
          ...this.baseResult,
          projection: {
            ...this.baseResult.projection,
            analysis: { ...this.baseResult.projection.analysis, background: result.analysis },
          },
        }
        this.baseResult = nextBase
        this.result =
          this.result.projection.analysis?.kind === 'partial'
            ? {
                ...this.result,
                projection: {
                  ...this.result.projection,
                  analysis: { ...this.result.projection.analysis, background: result.analysis },
                },
              }
            : nextBase
        this.notifyResults(latest, nextBase)
        return
      }
      const next = this.updateFromTreeSitterResult(result, version, latest)
      this.notifyResults(latest, next)
    } finally {
      await prepared.dispose()
    }
  }

  private async parseCompleteLanguages(
    payload: import('./treeSitter/workerClient').TreeSitterParseOnlyPayload,
    version: number,
    signal: PortableAbortSignal,
  ): Promise<TreeSitterParseAckResult | TreeSitterParseResult | undefined> {
    let result = await this.backend.parse(payload, signal)
    for (let depth = 0; depth < 8 && result?.missingLanguages?.length; depth++) {
      if (!(await this.registerMissingLanguages(result.missingLanguages, version))) break
      signal.throwIfAborted()
      result = await this.backend.parse(payload, signal)
    }
    return result
  }

  private notifyResults(read: DocumentRead, result: EditorSyntaxResult): void {
    for (const listener of this.resultListeners) listener(read, result)
  }

  private notifyFirstParse(): void {
    const onFirstParse = this.onFirstParse
    this.onFirstParse = undefined
    onFirstParse?.()
  }

  public async queryRange(
    range: EditorSyntaxRange,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    if (this.disposed) return this.result
    signal?.throwIfAborted()
    if (!this.backend.queryRange) {
      return this.createRangeUnavailableResult(range, 'Tree-sitter range queries are unavailable')
    }
    if (this.backend.generation !== this.analysedSourceGeneration && this.analysedRead) {
      const read = this.analysedRead
      this.parsedSnapshotVersion = 0
      await this.analyze(read, signal)
      signal?.throwIfAborted()
    }

    if (!this.canQueryRange()) {
      return this.createRangeUnavailableResult(range, 'Tree-sitter document has not been parsed')
    }

    const request = ++this.rangeRequests
    let result = await this.readRetainedRange(range, this.includeHighlights, signal)

    signal?.throwIfAborted()
    for (let depth = 0; depth < 8 && result?.missingLanguages?.length; depth++) {
      if (!(await this.registerMissingLanguages(result.missingLanguages, this.snapshotVersion)))
        break
      signal?.throwIfAborted()
      result = await this.readRetainedRange(range, this.includeHighlights, signal)
    }

    if (
      !result &&
      this.baseResult.projection.analysis?.kind === 'partial' &&
      !isTerminalIncompleteSyntaxResult(this.baseResult)
    ) {
      await this.startCompleteAnalysis()
      signal?.throwIfAborted()
      result = await this.readRetainedRange(range, this.includeHighlights, signal)
    }
    if (!result)
      return this.createRangeUnavailableResult(range, 'Complete syntax analysis is pending')
    const baseAnalysis = this.baseResult.projection.analysis
    const baseDegraded = this.baseResult.degraded
    let answer = this.updateFromTreeSitterRangeResult(result, range, request)
    if (answer.projection.analysis?.kind === 'cancelled') return answer
    const answerAnalysis = answer.projection.analysis
    if (answerAnalysis?.kind === 'partial') {
      const published = this.result === answer
      let updated = answer
      if (baseAnalysis?.kind === 'partial' && baseAnalysis.background) {
        updated = {
          ...updated,
          projection: {
            ...updated.projection,
            analysis: { ...answerAnalysis, background: baseAnalysis.background },
          },
        }
      }
      if (baseDegraded?.kind === 'request-failed' && updated.degraded === null) {
        updated = { ...updated, degraded: baseDegraded }
      }
      if (updated !== answer) {
        answer = updated
        if (published) this.result = answer
      }
    }
    if (result?.analysis?.kind === 'partial') {
      this.notifyFirstParse()
      if (!isTerminalIncompleteSyntaxResult(answer)) void this.startCompleteAnalysis()
    }
    return answer
  }

  public async queryStructuralRange(
    range: EditorSyntaxRange,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    signal?.throwIfAborted()
    if (
      this.disposed ||
      !this.canQueryRange() ||
      this.backend.generation !== this.analysedSourceGeneration
    ) {
      return this.createRangeUnavailableResult(range, 'No retained syntax snapshot for this range')
    }

    const version = this.parsedSnapshotVersion
    const generation = this.backend.generation
    const result = await this.readRetainedRange(range, false, signal)
    signal?.throwIfAborted()
    if (
      !result ||
      this.disposed ||
      result.snapshotVersion !== version ||
      !this.isCurrentSnapshotVersion(version) ||
      generation !== this.backend.generation ||
      !sameSyntaxRange(result.range, range)
    ) {
      return this.createRangeUnavailableResult(range, 'The retained syntax snapshot changed')
    }

    return treeSitterParseResultToEditorSyntaxResult(result, {
      ...this.resultContext(this.analysedRead?.text.length ?? this.initialLength, [range]),
      includeHighlights: false,
      mode: 'range',
    })
  }

  private readRetainedRange(
    range: EditorSyntaxRange,
    includeHighlights: boolean,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterRangeResult | undefined> | undefined {
    return this.backend.queryRange?.(
      {
        documentId: this.documentId,
        runtimeSessionId: this.runtimeSessionId,
        snapshotVersion: this.parsedSnapshotVersion,
        languageId: this.languageId,
        includeHighlights,
        includeCaptures: this.includeCaptures,
        range,
      },
      signal,
    )
  }

  public canQueryRange(): boolean {
    return (
      this.baseResult.projection.analysis?.kind !== 'cancelled' &&
      this.parsedSnapshotVersion !== 0 &&
      this.parsedSnapshotVersion === this.snapshotVersion
    )
  }

  public getResult(): EditorSyntaxResult {
    return this.result
  }

  public getTokens(): EditorSyntaxResult['tokens'] {
    return this.result.tokens
  }

  public getSnapshotVersion(): number {
    return this.snapshotVersion
  }

  public dispose(): void {
    if (this.disposed) return

    this.background?.controller.abort()
    this.resultListeners.clear()
    this.disposed = true
    try {
      this.backend.disposeDocument(this.runtimeSessionId)
    } finally {
      this.onDispose?.()
    }
  }

  private async applyIncrementalEdit(
    payload: TreeSitterBackendEditPayload,
    read: DocumentRead,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    try {
      const result = await this.backend.edit(payload, signal)
      signal?.throwIfAborted()
      if (this.disposed) return this.result
      if (!this.isCurrentSnapshotVersion(payload.snapshotVersion)) {
        return this.result
      }

      if (!result) {
        return this.reparseAfterIncrementalFailure(read, signal)
      }

      if (result.snapshotVersion !== payload.snapshotVersion) {
        return this.reparseAfterIncrementalFailure(read, signal)
      }

      if (
        await this.registerMissingLanguages(result.missingLanguages ?? [], payload.snapshotVersion)
      ) {
        if (this.disposed || !this.isCurrentSnapshotVersion(payload.snapshotVersion))
          return this.result
        return this.parseRead(read, payload.source, signal)
      }

      return this.updateFromTreeSitterResult(result, payload.snapshotVersion, read)
    } catch {
      signal?.throwIfAborted()
      if (this.disposed) return this.result
      if (!this.isCurrentSnapshotVersion(payload.snapshotVersion)) {
        return this.result
      }

      return this.reparseAfterIncrementalFailure(read, signal)
    }
  }

  private reparseAfterIncrementalFailure(
    read: DocumentRead,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    if (this.disposed) return Promise.resolve(this.result)

    this.parsedSnapshotVersion = 0
    const disposedRuntimeSessionId = this.runtimeSessionId
    this.runtimeSessionId = createEditorRuntimeSessionId()
    this.backend.disposeDocument(disposedRuntimeSessionId)
    return this.analyze(read, signal)
  }

  private isCurrentSnapshotVersion(snapshotVersion: number): boolean {
    return snapshotVersion === this.snapshotVersion
  }

  private ensureLanguageRegistered(): Promise<boolean> {
    if (!this.languageResolver) return Promise.resolve(true)
    const current = this.languageRegistration
    if (current?.kind === 'pending') return current.promise
    if (current?.kind === 'ready' && current.generation === this.backend.generation)
      return current.promise
    const pending: LanguageRegistration = {
      kind: 'pending',
      promise: this.registerResolvedLanguage(),
    }
    this.languageRegistration = pending
    void pending.promise.then(
      (available) => {
        if (this.languageRegistration !== pending) return
        const generation = this.backend.generation
        if (available && generation === null) {
          this.languageRegistration = null
          return
        }
        this.languageRegistration = {
          kind: 'ready',
          promise: pending.promise,
          generation,
        }
      },
      () => {
        if (this.languageRegistration === pending) this.languageRegistration = null
      },
    )
    return pending.promise
  }

  private async registerResolvedLanguage(): Promise<boolean> {
    const descriptor = await this.resolveSessionLanguage(this.languageId)
    if (!descriptor) {
      this.currentFoldingSupport = 'unsupported'
      return false
    }
    this.currentFoldingSupport = descriptor.foldQuerySource?.trim() ? 'supported' : 'unsupported'

    if (this.disposed) return false
    await this.backend.registerLanguages([descriptor])
    return true
  }

  private async registerMissingLanguages(
    languageIds: readonly string[],
    version: number,
  ): Promise<boolean> {
    let loaded = false
    for (const id of new Set(languageIds)) {
      if (this.disposed || !this.isCurrentSnapshotVersion(version)) return false
      let pending = this.pendingLanguages.get(id)
      if (!pending) {
        pending = this.resolveRequestedLanguage(id)
        this.pendingLanguages.set(id, pending)
      }
      const descriptors = await pending
      if (this.disposed || !this.isCurrentSnapshotVersion(version)) return false
      if (descriptors.length === 0) continue
      await this.backend.registerLanguages(descriptors)
      loaded = true
    }
    return loaded
  }

  private async resolveRequestedLanguage(
    id: string,
  ): Promise<readonly TreeSitterLanguageDescriptor[]> {
    const descriptor = await this.resolveSessionLanguage(id)
    return descriptor && !this.disposed ? [descriptor] : []
  }

  private async resolveSessionLanguage(id: TreeSitterLanguageId) {
    const resolver = this.languageResolver
    if (!resolver) return null
    const scope = this.languageScope
    if (!scope) return resolver.resolveTreeSitterLanguage(id)
    if (!Object.hasOwn(scope.ids, id)) return null

    const descriptor = await (resolver.resolveTreeSitterLanguageById?.(id) ??
      resolver.resolveTreeSitterLanguage(id))
    return descriptor?.registrationKey === scope.ids[id] ? descriptor : null
  }

  private updateFromUnavailableLanguage(read: DocumentRead): EditorSyntaxResult {
    if (this.disposed) return this.result

    this.analysedRead = read
    this.baseResult = this.createEmptyResult({
      degraded: {
        kind: 'language-unavailable',
        message: `Tree-sitter language "${this.languageId}" is unavailable`,
      },
      length: read.text.length,
      snapshotVersion: this.snapshotVersion,
    })
    this.result = this.baseResult
    return this.result
  }

  private updateFromTreeSitterResult(
    result: TreeSitterParseResult | TreeSitterParseAckResult | undefined,
    snapshotVersion: number,
    read: DocumentRead,
  ): EditorSyntaxResult {
    if (this.disposed) return this.result
    if (!result) return this.result
    if (result.snapshotVersion !== snapshotVersion) return this.result
    if (result.snapshotVersion !== this.snapshotVersion) return this.result

    this.analysedRead = read
    this.parsedSnapshotVersion = result.snapshotVersion
    if (isTreeSitterParseAckResult(result)) {
      const empty = this.createEmptyResult({
        degraded: treeSitterDegradedStateToEditorSyntaxState(result.degraded),
        length: read.text.length,
        snapshotVersion: result.snapshotVersion,
      })
      const invalidation =
        result.invalidation?.kind === 'ranges'
          ? {
              baseSnapshotVersion: result.invalidation.baseSnapshotVersion,
              snapshotVersion: result.snapshotVersion,
              ranges: result.invalidation.ranges,
            }
          : undefined
      const next: EditorSyntaxResult = {
        ...empty,
        projection: {
          ...empty.projection,
          source: result.source,
          analysis: result.analysis ?? {
            kind: 'full',
            coveredRange: { startIndex: 0, endIndex: read.text.length },
          },
          invalidation,
        },
      }
      this.baseResult = next
      this.result = next
      return next
    }

    const next = treeSitterParseResultToEditorSyntaxResult(
      result,
      this.resultContext(read.text.length, []),
    )
    this.baseResult = next
    this.result = next
    return next
  }

  private updateFromTreeSitterRangeResult(
    result: TreeSitterRangeResult | undefined,
    range: EditorSyntaxRange,
    request: number,
  ): EditorSyntaxResult {
    if (this.disposed) return this.result
    if (!result) return this.result
    if (result.snapshotVersion !== this.snapshotVersion) return this.result
    if (result.snapshotVersion !== this.parsedSnapshotVersion) return this.result
    if (!sameSyntaxRange(result.range, range)) return this.result

    const next = treeSitterParseResultToEditorSyntaxResult(
      result,
      this.resultContext(this.analysedRead?.text.length ?? this.initialLength, [range]),
    )
    // A failed range operation does not retire the document's usable tree or colors.
    if (next.projection.analysis?.kind === 'cancelled') return next
    // Answers can arrive out of order: a long range runs in slices, and a short one asked after
    // it finishes first. Each caller gets its own answer; the session's result stays the answer
    // to the newest request.
    if (request < this.publishedRangeRequest) return next
    this.publishedRangeRequest = request
    this.result = next
    return next
  }

  private createRangeUnavailableResult(
    range: EditorSyntaxRange,
    message: string,
  ): EditorSyntaxResult {
    const result = this.createEmptyResult({
      degraded: { kind: 'range-unavailable', message },
      requestedRanges: [range],
      length: this.analysedRead?.text.length ?? this.initialLength,
      snapshotVersion: this.parsedSnapshotVersion,
    })
    return {
      ...result,
      projection: {
        ...result.projection,
        source: this.result.projection.source,
        analysis: this.result.projection.analysis,
      },
    }
  }

  private createEmptyResult(options: {
    readonly degraded?: EditorSyntaxDegradedState | null
    readonly requestedRanges?: readonly EditorSyntaxRange[]
    readonly length: number
    readonly snapshotVersion: number
  }): EditorSyntaxResult {
    return createEmptySyntaxResult({
      degraded: options.degraded,
      language: this.languageConfiguration(),
      requestedRanges: options.requestedRanges,
      snapshot: this.snapshotTag(options.length, options.snapshotVersion),
    })
  }

  private resultContext(
    length: number,
    requestedRanges: readonly EditorSyntaxRange[],
  ): TreeSitterSyntaxResultContext {
    return {
      includeCaptures: this.includeCaptures,
      includeHighlights: this.includeHighlights,
      mode: this.syntaxMode,
      requestedRanges,
      snapshotLength: length,
    }
  }

  private languageConfiguration() {
    return {
      includeCaptures: this.includeCaptures,
      includeHighlights: this.includeHighlights,
      languageId: this.languageId,
      mode: this.syntaxMode,
    }
  }

  private snapshotTag(length: number, snapshotVersion: number) {
    return {
      documentId: this.documentId,
      length,
      version: snapshotVersion,
    }
  }
}

type TreeSitterBaseEditPayloadOptions = {
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly languageId: TreeSitterLanguageId
  readonly previousSnapshotVersion: number
  readonly snapshotVersion: number
  readonly previousRead: TextReadSnapshot
  readonly source: DocumentWorkerReadReference
  readonly edits: readonly TextEdit[]
  readonly includeHighlights?: boolean
  readonly includeCaptures?: boolean
}

type TreeSitterEditPayloadOptions = TreeSitterBaseEditPayloadOptions & {
  readonly resultMode?: 'full'
}

type TreeSitterParseOnlyEditPayloadOptions = TreeSitterBaseEditPayloadOptions & {
  readonly resultMode: 'parseOnly'
}

export function createTreeSitterEditPayload(
  options: TreeSitterParseOnlyEditPayloadOptions,
): TreeSitterBackendEditPayload | null
export function createTreeSitterEditPayload(
  options: TreeSitterEditPayloadOptions,
): TreeSitterEditPayload | null
export function createTreeSitterEditPayload(
  options: TreeSitterEditPayloadOptions | TreeSitterParseOnlyEditPayloadOptions,
): TreeSitterBackendEditPayload | null {
  if (options.edits.length === 0) return null

  return {
    documentId: options.documentId,
    runtimeSessionId: options.runtimeSessionId,
    previousSnapshotVersion: options.previousSnapshotVersion,
    snapshotVersion: options.snapshotVersion,
    languageId: options.languageId,
    includeHighlights: options.includeHighlights ?? true,
    includeCaptures: options.includeCaptures,
    resultMode: options.resultMode,
    source: options.source,
    edits: options.edits,
    inputEdits: createTreeSitterInputEdits(options.previousRead, options.edits),
  }
}

type TreeSitterSyntaxResultContext = {
  readonly includeCaptures: boolean
  readonly includeHighlights: boolean
  readonly mode: 'full' | 'range'
  readonly requestedRanges: readonly EditorSyntaxRange[]
  readonly snapshotLength: number
}

const treeSitterParseResultToEditorSyntaxResult: typeof treeSitterParseResultToEditorSyntaxResultInner =
  (result, context) => {
    recordParseResultPayload(result)
    return treeSitterParseResultToEditorSyntaxResultInner(result, context)
  }

const treeSitterParseResultToEditorSyntaxResultInner = (
  result: TreeSitterParseResult,
  context: TreeSitterSyntaxResultContext,
): EditorSyntaxResult => ({
  captures: result.captures,
  records: result.records,
  degraded: treeSitterDegradedStateToEditorSyntaxState(result.degraded),
  folds: result.folds,
  brackets: result.brackets,
  errors: result.errors,
  injections: result.injections,
  projection: {
    source: result.source,
    analysis: result.analysis ?? {
      kind: 'full',
      coveredRange: { startIndex: 0, endIndex: context.snapshotLength },
    },
    language: {
      includeCaptures: context.includeCaptures,
      includeHighlights: context.includeHighlights,
      languageId: result.languageId,
      mode: context.mode,
    },
    requestedRanges: context.requestedRanges,
    snapshot: {
      documentId: result.documentId,
      length: context.snapshotLength,
      version: result.snapshotVersion,
    },
  },
  tokens: resultTokens(result),
})

function resultTokens(result: TreeSitterParseResult): EditorTokenStore {
  if (result.tokensPacked) return EditorTokenStore.fromPacked(result.tokensPacked)
  return EditorTokenStore.fromTokens(
    result.tokens ?? treeSitterCapturesToEditorTokens(result.captures),
  )
}

function recordParseResultPayload(result: TreeSitterParseResult): void {
  const sink = (
    globalThis as {
      __EDITOR_PERFORMANCE_DIAGNOSTICS__?: {
        enabled: boolean
        record(diagnostic: { name: string; detail?: Record<string, unknown> }): void
      } | null
    }
  ).__EDITOR_PERFORMANCE_DIAGNOSTICS__
  if (!sink?.enabled) return

  sink.record({
    name: 'treeSitter.parseResult.payload',
    detail: {
      captures: result.captures.length,
      tokens: result.tokens?.length ?? result.tokensPacked?.starts.length ?? -1,
      folds: result.folds.length,
      brackets: result.brackets.length,
      errors: result.errors.length,
      injections: result.injections.length,
    },
  })
}

const treeSitterDegradedStateToEditorSyntaxState = (
  degraded: readonly TreeSitterDegradedState[] | undefined,
): EditorSyntaxDegradedState | null => {
  const first = degraded?.[0]
  if (!first) return null

  return {
    kind: first.kind,
    phase: first.phase,
    message:
      degraded.length === 1
        ? first.message
        : `${first.message} (${degraded.length} Tree-sitter phases degraded)`,
  }
}

const isTreeSitterParseAckResult = (
  result: TreeSitterParseResult | TreeSitterParseAckResult,
): result is TreeSitterParseAckResult =>
  'status' in result && (result.status === 'parsed' || result.status === 'cancelled')

const sameSyntaxRange = (left: EditorSyntaxRange, right: EditorSyntaxRange): boolean =>
  left.startIndex === right.startIndex && left.endIndex === right.endIndex

const isTerminalIncompleteSyntaxResult = (result: EditorSyntaxResult): boolean => {
  const analysis = result.projection.analysis
  if (analysis?.kind === 'cancelled') return true
  if (analysis?.kind === 'partial') {
    return analysis.background?.kind === 'cancelled' || result.degraded?.kind === 'request-failed'
  }
  return false
}
