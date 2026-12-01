import {
  type PortableAbortSignal,
  type TextEdit,
  type TextReadSnapshot,
  createEmptySyntaxResult,
  createEditorRuntimeSessionId,
  importVscodeTheme,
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

import {
  buildTreeSitterRequestTheme,
  type TreeSitterColorSnapshot,
  type TreeSitterSessionThemeController,
} from './treeSitter/themeController'
import type {
  TreeSitterDegradedState,
  TreeSitterLanguageId,
  TreeSitterMissingThemeResult,
  TreeSitterParseAckResult,
  TreeSitterParseResult,
  TreeSitterRangeResult,
  TreeSitterRequestTheme,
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
  type TreeSitterParseOnlyPayload,
} from './treeSitter/workerClient'

export type TreeSitterSyntaxSessionOptions = {
  readonly documentId: string
  readonly runtimeSessionId?: string
  readonly languageId: TreeSitterLanguageId
  readonly packLanguageId?: string
  readonly languageResolver?: TreeSitterLanguageResolver
  readonly foldingSupport?: Exclude<EditorSyntaxFoldingSupport, 'pending'>
  readonly includeHighlights?: boolean
  readonly includeCaptures?: boolean
  readonly syntaxMode?: 'full' | 'range'
  readonly source: DocumentContributionSource
  readonly initialRead: DocumentRead
  readonly backend?: TreeSitterBackend
  readonly themeController?: TreeSitterSessionThemeController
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

type PendingRecovery = {
  readonly read: DocumentRead
  readonly analysisVersion: number
  readonly resultMode: 'parseOnly' | 'bootstrap' | 'full'
  readonly themeKey: string | null
  readonly generation: number | null
  readonly controller: AbortController
  holders: number
  readonly promise: Promise<TreeSitterParseResult | TreeSitterParseAckResult | null>
}

type RecoveryThemeOptions = {
  readonly colorSnapshot: TreeSitterColorSnapshot | null
  readonly requestTheme: TreeSitterRequestTheme | undefined
}

type AppliedThemeMetadata = {
  readonly colorKey?: string | null
  readonly theme?: EditorSyntaxResult['theme']
  readonly themeId?: string | null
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
  private readonly packLanguageId: string | undefined
  private readonly languageResolver: TreeSitterLanguageResolver | undefined
  private readonly languageScope: TreeSitterLanguageScope | undefined
  private readonly includeHighlights: boolean
  private readonly includeCaptures: boolean
  private readonly syntaxMode: 'full' | 'range'
  private readonly backend: TreeSitterBackend
  private readonly themeController: TreeSitterSessionThemeController | undefined
  public readonly onDidChangeTheme: ((listener: () => void) => () => void) | undefined
  /** Monotonic epoch advanced only by real analyze() parse/edit operations. */
  private analysisVersion = 0
  private parsedAnalysisVersion = 0
  private activeAnalysisOps = 0
  /** Monotonic worker RPC snapshot version shared across normal parses and recovery. */
  private workerSnapshotVersion = 0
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
  private pendingRecovery: PendingRecovery | null = null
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
    this.packLanguageId = options.packLanguageId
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
    this.themeController = options.themeController
    this.onDidChangeTheme = options.themeController
      ? (listener) => {
          const subscription = options.themeController!.subscribe(listener)
          return () => subscription.dispose()
        }
      : undefined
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

  public colorKey(): string | null {
    if (this.disposed || !this.themeController) return null
    return this.themeController.colorKey()
  }

  public async analyze(
    read: DocumentRead,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    if (this.disposed) return this.result
    signal?.throwIfAborted()
    if (this.source.read(read.revision) !== read)
      throw new DOMException('Document revision belongs to another source', 'InvalidStateError')

    this.activeAnalysisOps += 1
    try {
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
        return await this.analyzePrepared(read, prepared.reference, signal)
      } finally {
        await prepared.dispose()
      }
    } finally {
      this.activeAnalysisOps -= 1
    }
  }

  private async analyzePrepared(
    read: DocumentRead,
    source: DocumentWorkerReadReference,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    const endpointGeneration = source.identity.endpointGeneration
    const sameWorkerGeneration = this.analysedSourceGeneration === endpointGeneration
    const changed = this.analysedRead
      ? this.source.changesBetween(this.analysedRead.revision, read.revision)
      : null
    const canReuseSnapshot =
      sameWorkerGeneration &&
      this.parsedSnapshotVersion > 0 &&
      !isTerminalIncompleteSyntaxResult(this.baseResult) &&
      this.baseResult.degraded === null

    // The same text: a non-terminal, non-degraded complete or in-flight partial analysis still
    // answers it, while terminal incomplete or degraded bases re-run fresh on explicit retry.
    if (canReuseSnapshot && changed?.edits?.length === 0) {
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
      !sameWorkerGeneration ||
      isTerminalIncompleteSyntaxResult(this.baseResult) ||
      this.baseResult.degraded !== null
    ) {
      // An edit's answer can be partial too; its complete analysis is a new one.
      this.abortBackground()
      this.abortRecovery()
    }

    const plan = this.planAnalyzeTheme()
    if (
      canReuseSnapshot &&
      changed?.edits &&
      changed.edits.length > 0 &&
      this.analysedRead &&
      this.baseResult.projection.analysis?.kind !== 'partial'
    ) {
      const targetAnalysisVersion = ++this.analysisVersion
      const snapshotVersion = ++this.workerSnapshotVersion
      const payload = {
        documentId: this.documentId,
        runtimeSessionId: this.runtimeSessionId,
        languageId: this.languageId,
        previousSnapshotVersion: this.parsedSnapshotVersion,
        snapshotVersion,
        previousRead: this.analysedRead.text,
        source,
        edits: changed.edits,
        includeHighlights: this.includeHighlights,
        includeCaptures: this.includeCaptures,
        theme: plan.requestTheme,
        invalidationPolicy: plan.invalidationPolicy,
      }
      const edit =
        plan.resultMode === 'parseOnly'
          ? createTreeSitterEditPayload({ ...payload, resultMode: 'parseOnly' })
          : createTreeSitterEditPayload({ ...payload, resultMode: 'full' })
      if (edit) {
        return await this.applyIncrementalEdit(
          edit,
          read,
          targetAnalysisVersion,
          endpointGeneration,
          plan.colorSnapshot,
          signal,
        )
      }
    }
    return await this.parseRead(read, source, plan, signal)
  }

  private planAnalyzeTheme(): {
    readonly colorSnapshot: TreeSitterColorSnapshot | null
    readonly requestTheme: TreeSitterRequestTheme | undefined
    readonly resultMode: 'full' | 'parseOnly'
    readonly invalidationPolicy: 'narrow' | 'all' | undefined
  } {
    const colorSnapshot = this.themeController?.captureSnapshot() ?? null
    if (this.syntaxMode === 'range') {
      return {
        colorSnapshot,
        requestTheme: undefined,
        resultMode: 'parseOnly',
        invalidationPolicy: colorSnapshot?.format === 'vscode' ? 'all' : 'narrow',
      }
    }
    if (!this.includeHighlights || !colorSnapshot || colorSnapshot.format === 'editor') {
      return {
        colorSnapshot,
        requestTheme: undefined,
        resultMode: 'full',
        invalidationPolicy: undefined,
      }
    }
    // Full-mode analyze() NEVER awaits async resolveTheme(): attach theme on sync hit, or admit
    // the structural parse immediately via parseOnly so recolorFull() handles cold themes cleanly.
    const peeked = this.themeController!.peekResolvedTheme(colorSnapshot)
    if (!peeked) {
      return {
        colorSnapshot,
        requestTheme: undefined,
        resultMode: 'parseOnly',
        invalidationPolicy: undefined,
      }
    }
    return {
      colorSnapshot,
      requestTheme: buildTreeSitterRequestTheme(
        peeked,
        colorSnapshot.maxLineLength,
        this.packLanguageId,
      ),
      resultMode: 'full',
      invalidationPolicy: undefined,
    }
  }

  private async parseRead(
    read: DocumentRead,
    source: DocumentWorkerReadReference,
    plan: ReturnType<TreeSitterSyntaxSession['planAnalyzeTheme']>,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    this.abortBackground()
    this.abortRecovery()
    const targetAnalysisVersion = ++this.analysisVersion
    const snapshotVersion = ++this.workerSnapshotVersion
    const endpointGeneration = source.identity.endpointGeneration
    const resultMode = this.syntaxMode === 'range' ? this.initialParseMode(read) : plan.resultMode
    const basePayload = {
      documentId: this.documentId,
      runtimeSessionId: this.runtimeSessionId,
      snapshotVersion,
      languageId: this.languageId,
      languageScope: this.languageScope,
      includeHighlights: this.includeHighlights,
      includeCaptures: this.includeCaptures,
      theme: resultMode === 'full' ? plan.requestTheme : undefined,
      source,
    }

    const runParse = (forceThemeRegistration: boolean) =>
      this.backend.parse(
        resultMode === 'full'
          ? { ...basePayload, resultMode: 'full', forceThemeRegistration }
          : { ...basePayload, resultMode },
        signal,
      )

    let result = await this.runWithMissingThemeRetry(runParse, signal)
    for (let depth = 0; depth < 8 && result?.missingLanguages?.length; depth += 1) {
      if (
        !(await waitForDocumentWork(
          this.registerMissingLanguages(result.missingLanguages, targetAnalysisVersion),
          signal,
        ))
      )
        break
      if (this.disposed || this.analysisVersion !== targetAnalysisVersion) return this.result
      result = await this.runWithMissingThemeRetry(runParse, signal)
    }
    signal?.throwIfAborted()
    const next = this.updateFromTreeSitterResult(
      result,
      targetAnalysisVersion,
      snapshotVersion,
      endpointGeneration,
      read,
      plan.colorSnapshot,
      plan.requestTheme !== undefined,
    )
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
    const targetAnalysisVersion = this.analysisVersion
    const workerVersion = this.parsedSnapshotVersion
    const promise = this.completeAnalysis(
      read,
      targetAnalysisVersion,
      workerVersion,
      controller.signal,
    )
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          this.disposed ||
          this.analysisVersion !== targetAnalysisVersion
        )
          return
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
    targetAnalysisVersion: number,
    workerVersion: number,
    signal: PortableAbortSignal,
  ): Promise<void> {
    // The visible response is delivered before the complete analysis enters the worker queue.
    await yieldMacrotask()
    signal.throwIfAborted()
    if (!(await waitForDocumentWork(this.ensureLanguageRegistered(), signal))) return
    signal.throwIfAborted()
    if (
      this.disposed ||
      this.analysisVersion !== targetAnalysisVersion ||
      this.activeAnalysisOps > 0
    )
      return

    const prepared = await this.source.prepareReader(this.backend.sourceEndpoint, read, signal)
    if (!prepared) return
    try {
      const endpointGeneration = prepared.reference.identity.endpointGeneration
      const completeVersion =
        endpointGeneration === this.analysedSourceGeneration
          ? workerVersion
          : ++this.workerSnapshotVersion
      const payload: TreeSitterParseOnlyPayload = {
        documentId: this.documentId,
        runtimeSessionId: this.runtimeSessionId,
        snapshotVersion: completeVersion,
        languageId: this.languageId,
        languageScope: this.languageScope,
        includeHighlights: this.includeHighlights,
        includeCaptures: this.includeCaptures,
        source: prepared.reference,
        resultMode: 'parseOnly',
      }
      const result = await this.parseCompleteLanguages(payload, targetAnalysisVersion, signal)
      signal.throwIfAborted()
      if (
        this.disposed ||
        this.analysisVersion !== targetAnalysisVersion ||
        this.activeAnalysisOps > 0 ||
        this.backend.generation !== endpointGeneration ||
        !result
      ) {
        return
      }
      // A revision that left the text alone replaced the read and kept this analysis; the answer
      // is published for the newest read, which is the one listeners still wait on.
      const latest = this.analysedRead ?? read
      if (result.analysis?.kind === 'cancelled') {
        if (
          result.analysis.reason === 'budget' &&
          this.baseResult.projection.analysis?.kind === 'partial'
        ) {
          this.settleBackgroundBudgetCancellation(latest, result.analysis)
        }
        return
      }
      if (isCancelledWorkerReply(result)) return
      const next = this.updateFromTreeSitterResult(
        result,
        targetAnalysisVersion,
        completeVersion,
        endpointGeneration,
        latest,
        null,
        false,
      )
      this.notifyResults(latest, next)
    } finally {
      await prepared.dispose()
    }
  }

  private settleBackgroundBudgetCancellation(
    latest: DocumentRead,
    background: Extract<
      NonNullable<EditorSyntaxResult['projection']['analysis']>,
      { kind: 'cancelled' }
    >,
  ): void {
    const baseAnalysis = this.baseResult.projection.analysis
    if (baseAnalysis?.kind !== 'partial') return
    const nextBase: EditorSyntaxResult = {
      ...this.baseResult,
      projection: {
        ...this.baseResult.projection,
        analysis: { ...baseAnalysis, background },
      },
    }
    this.baseResult = nextBase
    this.result =
      this.result.projection.analysis?.kind === 'partial'
        ? {
            ...this.result,
            projection: {
              ...this.result.projection,
              analysis: { ...this.result.projection.analysis, background },
            },
          }
        : nextBase
    this.notifyResults(latest, nextBase)
  }

  private async parseCompleteLanguages(
    payload: TreeSitterParseOnlyPayload,
    targetAnalysisVersion: number,
    signal: PortableAbortSignal,
  ): Promise<TreeSitterParseAckResult | TreeSitterParseResult | undefined> {
    let result = await this.backend.parse(payload, signal)
    for (
      let depth = 0;
      depth < 8 &&
      result &&
      !isTreeSitterMissingThemeResult(result) &&
      result.missingLanguages?.length;
      depth++
    ) {
      if (!(await this.registerMissingLanguages(result.missingLanguages, targetAnalysisVersion)))
        break
      signal.throwIfAborted()
      result = await this.backend.parse(payload, signal)
    }
    return isTreeSitterMissingThemeResult(result) ? undefined : result
  }

  private notifyResults(read: DocumentRead, result: EditorSyntaxResult): void {
    for (const listener of this.resultListeners) listener(read, result)
  }

  private notifyFirstParse(): void {
    const onFirstParse = this.onFirstParse
    this.onFirstParse = undefined
    onFirstParse?.()
  }

  public async recolorFull(signal?: PortableAbortSignal): Promise<EditorSyntaxResult> {
    if (this.disposed) return this.result
    signal?.throwIfAborted()
    const colorSnapshot = this.themeController?.captureSnapshot() ?? null

    if (this.baseResult.degraded?.kind === 'language-unavailable') {
      return this.recolorUnavailableLanguage(colorSnapshot, signal)
    }
    const targetRead = this.analysedRead
    if (!targetRead) return this.result

    const requestTheme = await this.resolveRequestTheme(colorSnapshot, signal)
    if (this.disposed) return this.result

    if (
      this.backend.queryRange &&
      this.backend.generation === this.analysedSourceGeneration &&
      this.canQueryRange()
    ) {
      const fullRange: EditorSyntaxRange = { startIndex: 0, endIndex: targetRead.text.length }
      const targetAnalysisVersion = this.analysisVersion
      const result = await this.dispatchRangeQuery(
        fullRange,
        targetAnalysisVersion,
        this.parsedSnapshotVersion,
        this.includeHighlights,
        requestTheme,
        signal,
      )
      signal?.throwIfAborted()
      if (this.disposed) return this.result
      if (result) {
        return this.commitFullRecolorResult(
          result,
          targetRead,
          targetAnalysisVersion,
          colorSnapshot,
          requestTheme !== undefined,
        )
      }
    }

    const recovered = await this.reparseCurrentRead('full', signal, {
      colorSnapshot,
      requestTheme,
    })
    signal?.throwIfAborted()
    if (this.disposed) return this.result
    if (!recovered) {
      throw new DOMException('Tree-sitter recolor recovery was superseded', 'AbortError')
    }
    if (
      requestTheme &&
      !isTreeSitterParseAckResult(recovered) &&
      recovered.colorReceipt?.status === 'failed'
    ) {
      throw new Error(recovered.colorReceipt.error ?? 'Tree-sitter theme coloring failed')
    }
    return this.result
  }

  private async recolorUnavailableLanguage(
    colorSnapshot: TreeSitterColorSnapshot | null,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    if (!colorSnapshot) return this.baseResult
    if (colorSnapshot.format === 'editor') {
      this.backend.setHighlightUntokenizedLines?.(this.runtimeSessionId, 0)
      const next: EditorSyntaxResult = {
        ...this.baseResult,
        colorKey: colorSnapshot.colorKey,
        theme: null,
        themeId: null,
      }
      this.baseResult = next
      this.result = next
      return next
    }
    const resolved = await this.themeController!.resolveTheme(colorSnapshot, signal)
    signal?.throwIfAborted()
    if (this.disposed) return this.result
    if (this.themeController!.colorKey() !== colorSnapshot.colorKey) {
      throw new DOMException('Theme selection changed during recolor', 'AbortError')
    }
    this.backend.setHighlightUntokenizedLines?.(this.runtimeSessionId, 0)
    const next: EditorSyntaxResult = {
      ...this.baseResult,
      colorKey: colorSnapshot.colorKey,
      theme: importVscodeTheme(resolved.registration),
      themeId: colorSnapshot.themeId,
    }
    this.baseResult = next
    this.result = next
    return next
  }

  private commitFullRecolorResult(
    result: TreeSitterRangeResult,
    targetRead: DocumentRead,
    targetAnalysisVersion: number,
    colorSnapshot: TreeSitterColorSnapshot | null,
    themedRequest: boolean,
  ): EditorSyntaxResult {
    if (themedRequest && result.colorReceipt?.status === 'failed') {
      throw new Error(result.colorReceipt.error ?? 'Tree-sitter theme coloring failed')
    }
    const themeMeta = this.themeMetadataForResult(colorSnapshot, result, themedRequest)
    const next = treeSitterParseResultToEditorSyntaxResult(
      result,
      this.resultContext(targetRead.text.length, []),
      themeMeta,
    )
    if (
      !this.disposed &&
      this.analysisVersion === targetAnalysisVersion &&
      this.activeAnalysisOps === 0 &&
      next.projection.analysis?.kind !== 'cancelled'
    ) {
      this.updateUntokenizedLines(colorSnapshot, result)
      this.baseResult = next
      this.result = next
    }
    return next
  }

  /**
   * Records-only structural range query (PR #227 seam): sends includeHighlights: false without
   * awaiting theme resolution or mutating the session's colored result state.
   */
  public async queryStructuralRange(
    range: EditorSyntaxRange,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    if (this.disposed) return this.result
    signal?.throwIfAborted()
    if (!this.backend.queryRange) {
      return this.createRangeUnavailableResult(range, 'Tree-sitter range queries are unavailable')
    }
    if (this.backend.generation !== this.analysedSourceGeneration && this.analysedRead) {
      const ready = await this.ensureRangeSnapshotReady(signal)
      if (!ready) {
        return this.createRangeUnavailableResult(range, 'Tree-sitter document has not been parsed')
      }
    } else if (!this.canQueryRange()) {
      return this.createRangeUnavailableResult(range, 'Tree-sitter document has not been parsed')
    }
    const targetAnalysisVersion = this.analysisVersion
    let result = await this.dispatchRangeQuery(
      range,
      targetAnalysisVersion,
      this.parsedSnapshotVersion,
      false,
      undefined,
      signal,
    )
    signal?.throwIfAborted()
    if (!result) {
      result = await this.recoverMissingRangeSnapshot(range, false, undefined, signal)
    }
    if (
      !result ||
      this.disposed ||
      !this.isCurrentSnapshotVersion(result.snapshotVersion) ||
      !sameSyntaxRange(result.range, range)
    ) {
      return this.createRangeUnavailableResult(range, 'Complete syntax analysis is pending')
    }
    return treeSitterParseResultToEditorSyntaxResult(result, {
      ...this.resultContext(this.analysedRead?.text.length ?? this.initialLength, [range]),
      includeHighlights: false,
      mode: 'range',
    })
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
    const colorSnapshot = this.themeController?.captureSnapshot() ?? null

    if (this.backend.generation !== this.analysedSourceGeneration && this.analysedRead) {
      const ready = await this.ensureRangeSnapshotReady(signal)
      if (!ready) {
        return this.createRangeUnavailableResult(range, 'Tree-sitter document has not been parsed')
      }
    } else if (!this.canQueryRange()) {
      return this.createRangeUnavailableResult(range, 'Tree-sitter document has not been parsed')
    }

    let requestTheme: TreeSitterRequestTheme | undefined
    if (this.includeHighlights && colorSnapshot?.format === 'vscode') {
      const peeked = this.themeController!.peekResolvedTheme(colorSnapshot)
      requestTheme = peeked
        ? buildTreeSitterRequestTheme(peeked, colorSnapshot.maxLineLength, this.packLanguageId)
        : await this.resolveRequestTheme(colorSnapshot, signal)
    }
    if (this.disposed) return this.result
    if (!this.canQueryRange()) {
      return this.createRangeUnavailableResult(range, 'Tree-sitter document has not been parsed')
    }

    const request = ++this.rangeRequests
    const targetAnalysisVersion = this.analysisVersion
    let result = await this.dispatchRangeQuery(
      range,
      targetAnalysisVersion,
      this.parsedSnapshotVersion,
      this.includeHighlights,
      requestTheme,
      signal,
    )
    signal?.throwIfAborted()

    if (!result) {
      result = await this.recoverMissingRangeSnapshot(
        range,
        this.includeHighlights,
        requestTheme,
        signal,
      )
    }
    if (!result) {
      return this.createRangeUnavailableResult(range, 'Complete syntax analysis is pending')
    }
    if (requestTheme && result.colorReceipt?.status === 'failed') {
      throw new Error(result.colorReceipt.error ?? 'Tree-sitter theme coloring failed')
    }
    return this.publishRangeResult(
      result,
      range,
      request,
      colorSnapshot,
      requestTheme !== undefined,
    )
  }

  private async ensureRangeSnapshotReady(signal?: PortableAbortSignal): Promise<boolean> {
    if (this.backend.generation !== this.analysedSourceGeneration && this.analysedRead) {
      const mode =
        this.baseResult.projection.analysis?.kind === 'partial'
          ? this.initialParseMode(this.analysedRead)
          : 'parseOnly'
      const recovered = await this.reparseCurrentRead(mode, signal)
      signal?.throwIfAborted()
      if (!recovered) return false
    }
    return this.canQueryRange()
  }

  private async recoverMissingRangeSnapshot(
    range: EditorSyntaxRange,
    includeHighlights: boolean,
    requestTheme: TreeSitterRequestTheme | undefined,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterRangeResult | undefined> {
    if (
      this.baseResult.projection.analysis?.kind === 'partial' &&
      !isTerminalIncompleteSyntaxResult(this.baseResult)
    ) {
      await this.startCompleteAnalysis()
      signal?.throwIfAborted()
      if (!this.canQueryRange()) return undefined
      return this.dispatchRangeQuery(
        range,
        this.analysisVersion,
        this.parsedSnapshotVersion,
        includeHighlights,
        requestTheme,
        signal,
      )
    }
    if (!this.analysedRead || !this.canQueryRange()) return undefined
    const recovered = await this.reparseCurrentRead('parseOnly', signal)
    signal?.throwIfAborted()
    if (!recovered || !this.canQueryRange()) return undefined
    return this.dispatchRangeQuery(
      range,
      this.analysisVersion,
      this.parsedSnapshotVersion,
      includeHighlights,
      requestTheme,
      signal,
    )
  }

  private async dispatchRangeQuery(
    range: EditorSyntaxRange,
    targetAnalysisVersion: number,
    targetSnapshotVersion: number,
    includeHighlights: boolean,
    requestTheme: TreeSitterRequestTheme | undefined,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterRangeResult | undefined> {
    if (!this.backend.queryRange) return undefined
    const callRange = (forceThemeRegistration: boolean) =>
      this.backend.queryRange!(
        {
          documentId: this.documentId,
          runtimeSessionId: this.runtimeSessionId,
          snapshotVersion: targetSnapshotVersion,
          languageId: this.languageId,
          includeHighlights,
          includeCaptures: this.includeCaptures,
          theme: includeHighlights ? requestTheme : undefined,
          forceThemeRegistration,
          range,
        },
        signal,
      )

    let result = await this.runWithMissingThemeRetry(callRange, signal)
    signal?.throwIfAborted()
    for (let depth = 0; depth < 8 && result?.missingLanguages?.length; depth++) {
      if (!(await this.registerMissingLanguages(result.missingLanguages, targetAnalysisVersion)))
        break
      signal?.throwIfAborted()
      if (
        this.disposed ||
        this.analysisVersion !== targetAnalysisVersion ||
        this.parsedSnapshotVersion !== targetSnapshotVersion
      ) {
        return undefined
      }
      result = await this.runWithMissingThemeRetry(callRange, signal)
      signal?.throwIfAborted()
    }
    return result
  }

  private publishRangeResult(
    result: TreeSitterRangeResult,
    range: EditorSyntaxRange,
    request: number,
    colorSnapshot: TreeSitterColorSnapshot | null,
    themedRequest: boolean,
  ): EditorSyntaxResult {
    const baseAnalysis = this.baseResult.projection.analysis
    const baseDegraded = this.baseResult.degraded
    let answer = this.updateFromTreeSitterRangeResult(
      result,
      range,
      request,
      colorSnapshot,
      themedRequest,
    )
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
    if (result.analysis?.kind === 'partial') {
      this.notifyFirstParse()
      if (!isTerminalIncompleteSyntaxResult(answer)) void this.startCompleteAnalysis()
    }
    return answer
  }

  private async resolveRequestTheme(
    colorSnapshot: TreeSitterColorSnapshot | null,
    signal?: PortableAbortSignal,
  ): Promise<TreeSitterRequestTheme | undefined> {
    if (!this.includeHighlights || !colorSnapshot || colorSnapshot.format !== 'vscode') {
      return undefined
    }
    const resolved = await this.themeController!.resolveTheme(colorSnapshot, signal)
    signal?.throwIfAborted()
    if (this.disposed) return undefined
    if (this.themeController!.colorKey() !== colorSnapshot.colorKey) {
      throw new DOMException('Theme selection changed during request', 'AbortError')
    }
    return buildTreeSitterRequestTheme(resolved, colorSnapshot.maxLineLength, this.packLanguageId)
  }

  private async reparseCurrentRead(
    resultMode: 'parseOnly' | 'bootstrap' | 'full',
    signal?: PortableAbortSignal,
    themeOptions?: RecoveryThemeOptions,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | null> {
    if (
      this.disposed ||
      this.analysedRead === null ||
      this.activeAnalysisOps !== 0 ||
      this.analysisVersion !== this.parsedAnalysisVersion
    ) {
      return null
    }
    signal?.throwIfAborted()

    const targetRead = this.analysedRead
    const targetAnalysisVersion = this.analysisVersion
    const targetGeneration = this.backend.generation
    const themeKey = themeOptions?.colorSnapshot?.colorKey ?? null
    const existing = this.pendingRecovery
    const recovery =
      existing &&
      existing.read === targetRead &&
      existing.analysisVersion === targetAnalysisVersion &&
      existing.resultMode === resultMode &&
      existing.themeKey === themeKey &&
      existing.generation === targetGeneration
        ? existing
        : this.startRecovery(targetRead, targetAnalysisVersion, resultMode, themeKey, themeOptions)

    recovery.holders += 1
    try {
      return await waitForDocumentWork(recovery.promise, signal)
    } finally {
      recovery.holders -= 1
      if (recovery.holders <= 0) {
        recovery.controller.abort()
        if (this.pendingRecovery === recovery) this.pendingRecovery = null
      }
    }
  }

  private startRecovery(
    targetRead: DocumentRead,
    targetAnalysisVersion: number,
    resultMode: 'parseOnly' | 'bootstrap' | 'full',
    themeKey: string | null,
    themeOptions: RecoveryThemeOptions | undefined,
  ): PendingRecovery {
    this.abortBackground()
    this.abortRecovery()
    const controller = new AbortController()
    const recoveryWorkerVersion = ++this.workerSnapshotVersion
    const generation = this.backend.generation
    const promise = this.runRecovery(
      targetRead,
      targetAnalysisVersion,
      recoveryWorkerVersion,
      resultMode,
      themeOptions,
      controller.signal,
    )
    const entry: PendingRecovery = {
      read: targetRead,
      analysisVersion: targetAnalysisVersion,
      resultMode,
      themeKey,
      generation,
      controller,
      holders: 0,
      promise,
    }
    this.pendingRecovery = entry
    const clearPending = () => {
      if (this.pendingRecovery === entry) this.pendingRecovery = null
    }
    void promise.then(clearPending, clearPending)
    return entry
  }

  private async runRecovery(
    targetRead: DocumentRead,
    targetAnalysisVersion: number,
    recoveryWorkerVersion: number,
    resultMode: 'parseOnly' | 'bootstrap' | 'full',
    themeOptions: RecoveryThemeOptions | undefined,
    recoverySignal: PortableAbortSignal,
  ): Promise<TreeSitterParseResult | TreeSitterParseAckResult | null> {
    const registered = await waitForDocumentWork(this.ensureLanguageRegistered(), recoverySignal)
    if (
      !registered ||
      recoverySignal.aborted ||
      this.disposed ||
      this.analysisVersion !== targetAnalysisVersion ||
      this.activeAnalysisOps > 0
    ) {
      return null
    }

    const prepared = await this.source.prepareReader(
      this.backend.sourceEndpoint,
      targetRead,
      recoverySignal,
    )
    if (!prepared) return null

    try {
      const endpointGeneration = prepared.reference.identity.endpointGeneration
      if (
        recoverySignal.aborted ||
        this.disposed ||
        this.analysisVersion !== targetAnalysisVersion ||
        this.activeAnalysisOps > 0 ||
        this.backend.generation !== endpointGeneration
      ) {
        return null
      }

      const requestTheme = resultMode === 'full' ? themeOptions?.requestTheme : undefined
      const basePayload = {
        documentId: this.documentId,
        runtimeSessionId: this.runtimeSessionId,
        snapshotVersion: recoveryWorkerVersion,
        languageId: this.languageId,
        languageScope: this.languageScope,
        includeHighlights: this.includeHighlights,
        includeCaptures: this.includeCaptures,
        theme: requestTheme,
        source: prepared.reference,
      }
      const runParse = (forceThemeRegistration: boolean) =>
        this.backend.parse(
          resultMode === 'full'
            ? { ...basePayload, resultMode: 'full', forceThemeRegistration }
            : { ...basePayload, resultMode },
          recoverySignal,
        )

      let result = await this.runWithMissingThemeRetry(runParse, recoverySignal)
      for (let depth = 0; depth < 8 && result?.missingLanguages?.length; depth += 1) {
        if (
          !(await waitForDocumentWork(
            this.registerMissingLanguages(result.missingLanguages, targetAnalysisVersion),
            recoverySignal,
          ))
        )
          break
        if (
          recoverySignal.aborted ||
          this.disposed ||
          this.analysisVersion !== targetAnalysisVersion ||
          this.activeAnalysisOps > 0
        ) {
          return null
        }
        result = await this.runWithMissingThemeRetry(runParse, recoverySignal)
      }

      // Single atomic publication boundary: reject aborts, edit races, or cancelled worker replies
      // without mutating committed session state so canQueryRange() stays open for retry.
      if (
        recoverySignal.aborted ||
        !result ||
        isCancelledWorkerReply(result) ||
        result.snapshotVersion !== recoveryWorkerVersion ||
        this.disposed ||
        this.analysisVersion !== targetAnalysisVersion ||
        this.activeAnalysisOps > 0 ||
        this.analysedRead !== targetRead ||
        this.backend.generation !== endpointGeneration
      ) {
        return null
      }

      this.commitTreeSitterResult(
        result,
        recoveryWorkerVersion,
        endpointGeneration,
        targetRead,
        themeOptions?.colorSnapshot ?? null,
        requestTheme !== undefined,
      )
      return result
    } finally {
      await prepared.dispose()
    }
  }

  public canQueryRange(): boolean {
    return (
      this.baseResult.projection.analysis?.kind !== 'cancelled' &&
      this.parsedSnapshotVersion !== 0 &&
      this.activeAnalysisOps === 0 &&
      this.analysedRead !== null &&
      this.analysisVersion === this.parsedAnalysisVersion
    )
  }

  public getResult(): EditorSyntaxResult {
    return this.result
  }

  public getTokens(): EditorSyntaxResult['tokens'] {
    return this.result.tokens
  }

  public getSnapshotVersion(): number {
    return this.parsedSnapshotVersion !== 0
      ? this.parsedSnapshotVersion
      : this.workerSnapshotVersion
  }

  public dispose(): void {
    if (this.disposed) return

    this.abortBackground()
    this.abortRecovery()
    this.resultListeners.clear()
    this.disposed = true
    this.backend.setHighlightUntokenizedLines?.(this.runtimeSessionId, null)
    try {
      this.backend.disposeDocument(this.runtimeSessionId)
    } finally {
      this.onDispose?.()
    }
  }

  private abortBackground(): void {
    this.background?.controller.abort()
    this.background = null
  }

  private abortRecovery(): void {
    this.pendingRecovery?.controller.abort()
    this.pendingRecovery = null
  }

  private async runWithMissingThemeRetry<T>(
    run: (forceThemeRegistration: boolean) => Promise<T | TreeSitterMissingThemeResult | undefined>,
    signal?: PortableAbortSignal,
  ): Promise<T | undefined> {
    const first = await run(false)
    if (!isTreeSitterMissingThemeResult(first)) return first
    signal?.throwIfAborted()
    if (this.disposed) return undefined
    const retry = await run(true)
    if (isTreeSitterMissingThemeResult(retry)) return undefined
    return retry
  }

  private async applyIncrementalEdit(
    payload: TreeSitterBackendEditPayload,
    read: DocumentRead,
    targetAnalysisVersion: number,
    endpointGeneration: number,
    colorSnapshot: TreeSitterColorSnapshot | null,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    try {
      const hasTheme = payload.resultMode !== 'parseOnly' && payload.theme !== undefined
      const result = await this.runWithMissingThemeRetry(
        (forceThemeRegistration) =>
          this.backend.edit(
            payload.resultMode === 'parseOnly' ? payload : { ...payload, forceThemeRegistration },
            signal,
          ),
        signal,
      )
      signal?.throwIfAborted()
      if (this.disposed || this.analysisVersion !== targetAnalysisVersion) return this.result

      if (!result || result.snapshotVersion !== payload.snapshotVersion) {
        return this.reparseAfterIncrementalFailure(read, signal)
      }

      if (
        await this.registerMissingLanguages(result.missingLanguages ?? [], targetAnalysisVersion)
      ) {
        if (this.disposed || this.analysisVersion !== targetAnalysisVersion) return this.result
        return this.parseRead(read, payload.source, this.planAnalyzeTheme(), signal)
      }

      return this.updateFromTreeSitterResult(
        result,
        targetAnalysisVersion,
        payload.snapshotVersion,
        endpointGeneration,
        read,
        colorSnapshot,
        hasTheme,
      )
    } catch {
      signal?.throwIfAborted()
      if (this.disposed || this.analysisVersion !== targetAnalysisVersion) return this.result
      return this.reparseAfterIncrementalFailure(read, signal)
    }
  }

  private reparseAfterIncrementalFailure(
    read: DocumentRead,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult> {
    if (this.disposed) return Promise.resolve(this.result)

    this.parsedSnapshotVersion = 0
    this.parsedAnalysisVersion = 0
    const disposedRuntimeSessionId = this.runtimeSessionId
    this.runtimeSessionId = createEditorRuntimeSessionId()
    this.backend.setHighlightUntokenizedLines?.(disposedRuntimeSessionId, null)
    this.backend.disposeDocument(disposedRuntimeSessionId)
    return this.analyze(read, signal)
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
    targetAnalysisVersion: number,
  ): Promise<boolean> {
    let loaded = false
    for (const id of new Set(languageIds)) {
      if (this.disposed || this.analysisVersion !== targetAnalysisVersion) return false
      let pending = this.pendingLanguages.get(id)
      if (!pending) {
        pending = this.resolveRequestedLanguage(id)
        this.pendingLanguages.set(id, pending)
      }
      const descriptors = await pending
      if (this.disposed || this.analysisVersion !== targetAnalysisVersion) return false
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
    const colorSnapshot = this.themeController?.captureSnapshot() ?? null
    const empty = this.createEmptyResult({
      degraded: {
        kind: 'language-unavailable',
        message: `Tree-sitter language "${this.languageId}" is unavailable`,
      },
      length: read.text.length,
      snapshotVersion: this.workerSnapshotVersion,
    })
    let next: EditorSyntaxResult = empty
    if (colorSnapshot?.format === 'editor') {
      next = { ...empty, colorKey: colorSnapshot.colorKey, theme: null, themeId: null }
    } else if (colorSnapshot?.format === 'vscode') {
      const peeked = this.themeController!.peekResolvedTheme(colorSnapshot)
      next = peeked
        ? {
            ...empty,
            colorKey: colorSnapshot.colorKey,
            theme: importVscodeTheme(peeked.registration),
            themeId: colorSnapshot.themeId,
          }
        : { ...empty, colorKey: null, themeId: null }
    }
    this.baseResult = next
    this.result = next
    return this.result
  }

  private updateFromTreeSitterResult(
    result: TreeSitterParseResult | TreeSitterParseAckResult | undefined,
    targetAnalysisVersion: number,
    snapshotVersion: number,
    endpointGeneration: number,
    read: DocumentRead,
    colorSnapshot: TreeSitterColorSnapshot | null,
    themedRequest: boolean,
  ): EditorSyntaxResult {
    if (this.disposed || !result) return this.result
    if (result.snapshotVersion !== snapshotVersion) return this.result
    if (this.analysisVersion !== targetAnalysisVersion) return this.result

    this.parsedAnalysisVersion = targetAnalysisVersion
    return this.commitTreeSitterResult(
      result,
      snapshotVersion,
      endpointGeneration,
      read,
      colorSnapshot,
      themedRequest,
    )
  }

  private commitTreeSitterResult(
    result: TreeSitterParseResult | TreeSitterParseAckResult,
    snapshotVersion: number,
    endpointGeneration: number,
    read: DocumentRead,
    colorSnapshot: TreeSitterColorSnapshot | null,
    themedRequest: boolean,
  ): EditorSyntaxResult {
    this.analysedRead = read
    this.parsedSnapshotVersion = snapshotVersion
    this.analysedSourceGeneration = endpointGeneration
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
        colorKey: this.themeController ? null : undefined,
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

    const themeMeta = this.themeMetadataForResult(colorSnapshot, result, themedRequest)
    this.updateUntokenizedLines(colorSnapshot, result)
    const next = treeSitterParseResultToEditorSyntaxResult(
      result,
      this.resultContext(read.text.length, []),
      themeMeta,
    )
    this.baseResult = next
    this.result = next
    return next
  }

  private updateFromTreeSitterRangeResult(
    result: TreeSitterRangeResult | undefined,
    range: EditorSyntaxRange,
    request: number,
    colorSnapshot: TreeSitterColorSnapshot | null,
    themedRequest: boolean,
  ): EditorSyntaxResult {
    if (this.disposed || !result) return this.result
    if (result.snapshotVersion !== this.parsedSnapshotVersion) return this.result
    if (!sameSyntaxRange(result.range, range)) return this.result

    const themeMeta = this.themeMetadataForResult(colorSnapshot, result, themedRequest)
    const next = treeSitterParseResultToEditorSyntaxResult(
      result,
      this.resultContext(this.analysedRead?.text.length ?? this.initialLength, [range]),
      themeMeta,
    )
    // A failed range operation does not retire the document's usable tree or colors.
    if (next.projection.analysis?.kind === 'cancelled') return next
    // Answers can arrive out of order: a long range runs in slices, and a short one asked after
    // it finishes first. Each caller gets its own answer; the session's result stays the answer
    // to the newest request.
    if (request < this.publishedRangeRequest) return next
    this.publishedRangeRequest = request
    this.updateUntokenizedLines(colorSnapshot, result)
    this.result = next
    return next
  }

  private themeMetadataForResult(
    colorSnapshot: TreeSitterColorSnapshot | null,
    result: TreeSitterParseResult,
    themedRequest: boolean,
  ): AppliedThemeMetadata | undefined {
    if (!colorSnapshot) return undefined
    if (themedRequest && result.colorReceipt?.status === 'failed') {
      return { colorKey: null, theme: null, themeId: null }
    }
    if (this.themeController && this.themeController.colorKey() !== colorSnapshot.colorKey) {
      return { colorKey: null, theme: undefined, themeId: null }
    }
    if (colorSnapshot.format === 'editor') {
      return { colorKey: colorSnapshot.colorKey, theme: null, themeId: null }
    }
    if (!themedRequest) {
      return { colorKey: null, theme: undefined, themeId: null }
    }
    return {
      colorKey: colorSnapshot.colorKey,
      theme: result.theme ?? null,
      themeId: colorSnapshot.themeId,
    }
  }

  private updateUntokenizedLines(
    colorSnapshot: TreeSitterColorSnapshot | null,
    result: TreeSitterParseResult,
  ): void {
    if (!this.backend.setHighlightUntokenizedLines) return
    if (colorSnapshot?.format === 'vscode') {
      this.backend.setHighlightUntokenizedLines(this.runtimeSessionId, result.untokenizedLines ?? 0)
      return
    }
    if (this.themeController) {
      this.backend.setHighlightUntokenizedLines(this.runtimeSessionId, 0)
    }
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
  readonly theme?: TreeSitterRequestTheme
  readonly invalidationPolicy?: 'narrow' | 'all'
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
    theme: options.resultMode === 'parseOnly' ? undefined : options.theme,
    invalidationPolicy: options.invalidationPolicy,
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

const treeSitterParseResultToEditorSyntaxResult = (
  result: TreeSitterParseResult,
  context: TreeSitterSyntaxResultContext,
  themeMeta?: AppliedThemeMetadata,
): EditorSyntaxResult => {
  recordParseResultPayload(result)
  return treeSitterParseResultToEditorSyntaxResultInner(result, context, themeMeta)
}

const treeSitterParseResultToEditorSyntaxResultInner = (
  result: TreeSitterParseResult,
  context: TreeSitterSyntaxResultContext,
  themeMeta?: AppliedThemeMetadata,
): EditorSyntaxResult => ({
  captures: result.captures,
  records: result.records,
  degraded: treeSitterDegradedStateToEditorSyntaxState(result.degraded),
  folds: result.folds,
  brackets: result.brackets,
  errors: result.errors,
  injections: result.injections,
  colorKey: themeMeta?.colorKey,
  theme: themeMeta?.theme,
  themeId: themeMeta?.themeId,
  highlightGrammarId: result.grammarId ?? null,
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

const isTreeSitterMissingThemeResult = (result: unknown): result is TreeSitterMissingThemeResult =>
  typeof result === 'object' &&
  result !== null &&
  'status' in result &&
  (result as { readonly status?: unknown }).status === 'missing-theme'

const isCancelledWorkerReply = (
  result: TreeSitterParseResult | TreeSitterParseAckResult,
): boolean =>
  ('status' in result && result.status === 'cancelled') || result.analysis?.kind === 'cancelled'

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
