import { SyntaxRangeCoverage, EditorSyntaxLoadSource } from './syntaxRangeKinds'
import {
  editorThemesEqual,
  isTerminalIncompleteSyntaxResult,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorTheme,
  EditorTokenStore,
  EditorSyntaxAnalysisKind,
} from '@singapore-editor/core'
import { sameSyntaxRange, syntaxRangeCoverage } from '@singapore-editor/core/internals'
import type {
  EditorSyntaxLoadResult,
  RequestGuard,
  SyntaxHostOptions,
} from './syntaxControllerTypes'
import type { LatestAsyncRequest } from '../latestAsyncRequest'
import type {
  InitialHighlightReplacement,
  SettledHighlightStatus,
  SyntaxPublication,
} from './syntaxPublication'
import type { SyntaxViewport } from './syntaxViewport'
import type { SyntaxRevision } from './syntaxRevision'
import type { SyntaxRequests } from './syntaxRequests'
import { syntaxLogError } from './syntaxDiagnostics'
import { DocumentParseStateKind } from './syntaxRevision'
import { ReconcileViewportKind } from './syntaxRangePaint'

export type PendingColorReplacement = {
  readonly epoch: number
}

export type StructuralColorState = {
  committedColorKey: string | null
  hasCommittedStructuralPaint: boolean
  pendingColorReplacement: PendingColorReplacement | null
  structuralTheme: EditorTheme | null
  structuralProviderTheme: EditorTheme | null
  unsubscribeStructuralTheme: (() => void) | null
  unsubscribeProviderTheme: (() => void) | null
}

export type StructuralColorContext = {
  readonly state: StructuralColorState
  readonly options: Omit<SyntaxHostOptions, 'log'>
  readonly publication: SyntaxPublication
  readonly viewport: SyntaxViewport
  readonly revision: SyntaxRevision
  readonly requests: SyntaxRequests
  readonly themeRequests: LatestAsyncRequest<EditorTheme | null | undefined>
  readonly recolorRequests: LatestAsyncRequest<EditorSyntaxResult>
  isDisposed(): boolean
  isHighlighterActive(): boolean
  beginInitialHighlightReplacement(replacement: InitialHighlightReplacement): number
  settlePlainInitialHighlightIfNeeded(): void
  commitInitialHighlightStatus(
    status: SettledHighlightStatus,
    commit: () => void,
    configurationGeneration: number,
  ): void
  publishFullDocumentResult(result: EditorSyntaxResult, guard: RequestGuard): boolean
  handleRequiredRangeFailure(
    range: EditorSyntaxRange,
    guard: RequestGuard,
    options?: { readonly preserveProvisionalPaint?: boolean },
  ): void
  refreshVisibleRange(
    documentVersion: number,
    options?: { readonly delayMs?: number; readonly range?: EditorSyntaxRange },
  ): void
  refreshStructuralRecords(documentVersion: number, range: EditorSyntaxRange): boolean
  warmSyntaxAroundRange(documentVersion: number, range: EditorSyntaxRange): void
  logThemeFailure(
    guard: RequestGuard,
    error: ReturnType<typeof syntaxLogError>,
    hasPriorPaint: boolean,
  ): void
}

type DocumentSnapshot = NonNullable<
  ReturnType<NonNullable<ReturnType<SyntaxHostOptions['getSession']>>['getTextSnapshot']>
>

export function createStructuralColorState(): StructuralColorState {
  return {
    committedColorKey: null,
    hasCommittedStructuralPaint: false,
    pendingColorReplacement: null,
    structuralTheme: null,
    structuralProviderTheme: null,
    unsubscribeStructuralTheme: null,
    unsubscribeProviderTheme: null,
  }
}

export function matchesTargetStructuralColor(
  ctx: StructuralColorContext,
  result: Pick<EditorSyntaxResult, 'colorKey'>,
): boolean {
  return ctx.isHighlighterActive() || (result.colorKey ?? null) === currentTargetColorKey(ctx)
}

export function resetStructuralColorState(ctx: StructuralColorContext): void {
  ctx.state.committedColorKey = null
  ctx.state.hasCommittedStructuralPaint = false
  ctx.state.pendingColorReplacement = null
  ctx.themeRequests.cancel()
  ctx.recolorRequests.cancel()
}

export function disposeStructuralColorState(ctx: StructuralColorContext): void {
  ctx.state.unsubscribeStructuralTheme?.()
  ctx.state.unsubscribeStructuralTheme = null
  ctx.state.unsubscribeProviderTheme?.()
  ctx.state.unsubscribeProviderTheme = null
  ctx.themeRequests.dispose()
  ctx.recolorRequests.dispose()
}

export function currentTargetColorKey(ctx: StructuralColorContext): string | null {
  if (ctx.revision.retained) return ctx.revision.retained.colorKey()
  if (ctx.revision.session) return ctx.revision.session.colorKey?.() ?? null
  return ctx.options.pluginHost.getSyntaxProvider()?.colorKey?.() ?? null
}

export function isThemedStructuralProvider(ctx: StructuralColorContext): boolean {
  if (ctx.state.pendingColorReplacement !== null) return true
  if (currentTargetColorKey(ctx) !== null) return true
  const provider = ctx.options.pluginHost.getSyntaxProvider()
  return provider?.loadTheme !== undefined || provider?.onDidChangeTheme !== undefined
}

export function needsColorReplacement(
  ctx: StructuralColorContext,
  result: EditorSyntaxResult,
): boolean {
  if (ctx.isHighlighterActive()) return false
  return (
    ctx.state.pendingColorReplacement !== null ||
    currentTargetColorKey(ctx) !== ctx.state.committedColorKey ||
    (result.colorKey ?? null) !== ctx.state.committedColorKey
  )
}

export function isFirstRowsColorEligible(ctx: StructuralColorContext): boolean {
  if (ctx.isHighlighterActive()) return false
  if (ctx.state.pendingColorReplacement !== null) return false
  return currentTargetColorKey(ctx) === ctx.state.committedColorKey
}

export function needsFullViewportColorReplacement(ctx: StructuralColorContext): boolean {
  if (ctx.isHighlighterActive()) return false
  return (
    ctx.state.pendingColorReplacement !== null ||
    currentTargetColorKey(ctx) !== ctx.state.committedColorKey
  )
}

export function shouldHandleAsThemeFailure(
  ctx: StructuralColorContext,
  guard: RequestGuard,
): boolean {
  if (ctx.state.pendingColorReplacement !== null) return true
  if (guard.replacementEpoch !== ctx.publication.colorReplacementEpoch) return false
  if (currentTargetColorKey(ctx) !== ctx.state.committedColorKey) return true
  return isThemedStructuralProvider(ctx) && !ctx.state.hasCommittedStructuralPaint
}

export function shouldHandleDocumentErrorAsThemeFailure(
  ctx: StructuralColorContext,
  guard: RequestGuard,
): boolean {
  if (ctx.state.pendingColorReplacement !== null) return true
  if (guard.replacementEpoch !== ctx.publication.colorReplacementEpoch) return false
  if (ctx.revision.retained?.readBaseResult() === null) return false
  if (currentTargetColorKey(ctx) !== ctx.state.committedColorKey) return true
  return isThemedStructuralProvider(ctx) && !ctx.state.hasCommittedStructuralPaint
}

export function beginStructuralColorReplacement(ctx: StructuralColorContext): number {
  const epoch = ctx.publication.advanceColorReplacementEpoch()
  ctx.beginInitialHighlightReplacement('theme')
  ctx.state.pendingColorReplacement = { epoch }
  return epoch
}

export function observeStructuralTheme(ctx: StructuralColorContext): void {
  ctx.state.unsubscribeStructuralTheme?.()
  ctx.state.unsubscribeStructuralTheme = null
  const retained = ctx.revision.retained
  if (retained) {
    ctx.state.unsubscribeStructuralTheme = retained.onDidChangeTheme(() => {
      if (ctx.revision.retained !== retained) return
      handleStructuralThemeChange(ctx)
    })
    return
  }
  const session = ctx.revision.session
  const unsubscribe = session?.onDidChangeTheme?.(() => {
    if (ctx.revision.session !== session) return
    handleStructuralThemeChange(ctx)
  })
  ctx.state.unsubscribeStructuralTheme = typeof unsubscribe === 'function' ? unsubscribe : null
}

export function observeStructuralProviderTheme(ctx: StructuralColorContext): void {
  ctx.state.unsubscribeProviderTheme?.()
  ctx.state.unsubscribeProviderTheme = null
  const provider = ctx.options.pluginHost?.getSyntaxProvider?.()
  if (!provider?.onDidChangeTheme) return
  const disposable = provider.onDidChangeTheme(() => {
    if (ctx.options.pluginHost?.getSyntaxProvider?.() !== provider) return
    handleProviderThemeChange(ctx)
  })
  ctx.state.unsubscribeProviderTheme = () => disposable.dispose()
}

function handleProviderThemeChange(ctx: StructuralColorContext): void {
  if (ctx.isDisposed() || ctx.isHighlighterActive()) return
  if (ctx.revision.retained) {
    // Syncing colorKey triggers retained.onDidChangeTheme once if the key drifted, without
    // duplicating notifications when the session also fires onDidChangeTheme.
    ctx.revision.retained.colorKey()
    return
  }
  if (ctx.revision.session) {
    handleStructuralThemeChange(ctx)
    return
  }
  refreshStructuralProviderTheme(ctx, true)
}

export function handleStructuralThemeChange(ctx: StructuralColorContext): void {
  if (ctx.isDisposed() || ctx.isHighlighterActive()) return
  const epoch = beginStructuralColorReplacement(ctx)
  ctx.requests.cancelRanges()
  ctx.recolorRequests.cancel()
  ctx.themeRequests.cancel()
  ctx.viewport.clearRangeCacheForThemeReplacement()

  const documentSession = ctx.options.getSession()
  if (!documentSession || !ctx.revision.session) {
    refreshStructuralProviderTheme(ctx, false, epoch)
    return
  }
  const documentVersion = ctx.options.getDocumentVersion()
  if (ctx.revision.state.kind === DocumentParseStateKind.loading) {
    // Keep the in-flight structural parse alive and join it under the new replacement epoch.
    ctx.requests.refreshStructuralSyntax(documentVersion, null, { delayMs: 0 }, false)
    return
  }
  if (ctx.revision.session.queryRange && ctx.revision.canQueryCurrentSyntaxRange()) {
    const visibleRange = ctx.options.getVisibleSyntaxRange()
    if (visibleRange) {
      ctx.requests.refreshVisibleRange(documentVersion, { delayMs: 0, range: visibleRange })
    }
    return
  }
  recolorStructuralFull(ctx, ctx.revision.captureRequestGuard(documentVersion))
}

export function recolorStructuralFull(ctx: StructuralColorContext, guard: RequestGuard): void {
  const session = ctx.revision.session
  const retained = ctx.revision.retained
  const documentSession = ctx.options.getSession()
  if (!session || !documentSession) return
  ctx.recolorRequests.schedule({
    delayMs: 0,
    tags: { version: guard.documentVersion, configuration: 'structuralRecolor' },
    run: (signal) => {
      if (retained) return retained.recolor(signal)
      if (session.recolorFull) return session.recolorFull(signal)
      return session.refresh(documentSession.getTextSnapshot())
    },
    apply: (result) => {
      if (!ctx.revision.isRequestCurrent(guard)) return
      if (guard.replacementEpoch !== ctx.publication.colorReplacementEpoch) return
      ctx.viewport.duringPublication(() => ctx.publishFullDocumentResult(result, guard))
    },
    fail: (error) => {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (!ctx.revision.isRequestCurrent(guard)) return
      if (guard.replacementEpoch !== ctx.publication.colorReplacementEpoch) return
      handleStructuralThemeFailure(ctx, guard, error)
    },
  })
}

export function refreshStructuralProviderTheme(
  ctx: StructuralColorContext,
  advanceEpoch: boolean,
  explicitEpoch?: number,
): void {
  if (
    ctx.isDisposed() ||
    ctx.isHighlighterActive() ||
    ctx.options.pluginHost.getHighlighterProvider() !== null ||
    ctx.revision.session
  ) {
    return
  }
  const provider = ctx.options.pluginHost.getSyntaxProvider()
  if (!provider?.loadTheme) {
    ctx.themeRequests.cancel()
    ctx.state.pendingColorReplacement = null
    ctx.state.committedColorKey = null
    applyCommittedStructuralTheme(ctx, null)
    ctx.settlePlainInitialHighlightIfNeeded()
    return
  }

  const epoch =
    explicitEpoch ??
    (advanceEpoch ? beginStructuralColorReplacement(ctx) : ctx.publication.colorReplacementEpoch)
  const targetColorKey = provider.colorKey?.() ?? null
  const targetThemeId = provider.themeId?.() ?? null
  ctx.state.pendingColorReplacement = { epoch }
  const documentVersion = ctx.options.getDocumentVersion()
  const configurationGeneration = ctx.publication.configurationGeneration
  const guard: RequestGuard = {
    documentVersion,
    contentVersion: ctx.publication.contentVersion,
    configurationGeneration,
    parseGeneration: ctx.revision.generation,
    replacementEpoch: epoch,
  }
  ctx.themeRequests.schedule({
    tags: { configuration: 'structuralTheme' },
    run: (signal) => provider.loadTheme!(signal),
    apply: (theme) => {
      if (ctx.isDisposed() || ctx.isHighlighterActive() || ctx.revision.session) return
      if (documentVersion !== ctx.options.getDocumentVersion()) return
      if (configurationGeneration !== ctx.publication.configurationGeneration) return
      if (epoch !== ctx.publication.colorReplacementEpoch) return
      ctx.state.pendingColorReplacement = null
      if (theme === undefined) {
        ctx.settlePlainInitialHighlightIfNeeded()
        return
      }
      ctx.state.committedColorKey = targetColorKey
      ctx.state.hasCommittedStructuralPaint = true
      setStructuralTheme(ctx, null)
      setStructuralProviderTheme(ctx, theme)
      if (ctx.options.getSession()) {
        ctx.commitInitialHighlightStatus(
          'plain',
          () => ctx.options.notifyViewUpdate(),
          configurationGeneration,
        )
      }
      emitThemeCommitted(ctx, targetColorKey, targetThemeId)
    },
    fail: (error) => {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (ctx.isDisposed() || ctx.isHighlighterActive() || ctx.revision.session) return
      if (documentVersion !== ctx.options.getDocumentVersion()) return
      if (configurationGeneration !== ctx.publication.configurationGeneration) return
      if (epoch !== ctx.publication.colorReplacementEpoch) return
      handleStructuralThemeFailure(ctx, guard, error)
    },
  })
}

export function handleUnderCoveredRangeColorReplacement(
  ctx: StructuralColorContext,
  loadResult: EditorSyntaxLoadResult,
  guard: RequestGuard,
  partial = false,
  coveredPartialRange: EditorSyntaxRange | null = null,
): boolean | null {
  if (guard.replacementEpoch !== ctx.publication.colorReplacementEpoch) return false
  const isOptional =
    loadResult.source === EditorSyntaxLoadSource.prefetch ||
    loadResult.source === EditorSyntaxLoadSource.warm
  const isFirstRows = loadResult.firstRows === true
  if (isOptional || isFirstRows) return false

  const displayedVisible = ctx.options.getVisibleSyntaxRange()
  if (!displayedVisible) return false
  if (
    partial &&
    coveredPartialRange &&
    rangeCoversDisplayedViewport(coveredPartialRange, displayedVisible)
  ) {
    return null
  }
  if (
    ctx.state.pendingColorReplacement?.epoch !== guard.replacementEpoch &&
    currentTargetColorKey(ctx) === ctx.state.committedColorKey &&
    ctx.state.hasCommittedStructuralPaint
  ) {
    return false
  }
  if (!loadResult.range || !rangeCoversDisplayedViewport(loadResult.range, displayedVisible)) {
    ctx.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: displayedVisible })
    return false
  }
  handleStructuralThemeFailure(
    ctx,
    guard,
    new Error('Syntax theme range result did not cover displayed viewport'),
  )
  return true
}

export function tryCommitRangeColorReplacement(
  ctx: StructuralColorContext,
  admitRange: EditorSyntaxRange,
  loadResult: EditorSyntaxLoadResult,
  guard: RequestGuard,
  snapshot: DocumentSnapshot,
): boolean {
  if (guard.replacementEpoch !== ctx.publication.colorReplacementEpoch) return false
  const result = loadResult.result
  const incomingColorKey = result.colorKey ?? null
  const targetColorKey = currentTargetColorKey(ctx)
  const isOptional =
    loadResult.source === EditorSyntaxLoadSource.prefetch ||
    loadResult.source === EditorSyntaxLoadSource.warm
  const isFirstRows = loadResult.firstRows === true
  if (incomingColorKey !== targetColorKey) {
    if (
      !isOptional &&
      !isFirstRows &&
      (ctx.state.pendingColorReplacement?.epoch === guard.replacementEpoch ||
        currentTargetColorKey(ctx) !== ctx.state.committedColorKey ||
        !ctx.state.hasCommittedStructuralPaint)
    ) {
      handleStructuralThemeFailure(ctx, guard, new Error('Syntax result colorKey mismatch'))
    }
    return false
  }
  if (loadResult.contentVersion !== ctx.publication.contentVersion) return false
  const isVisibleOrFull =
    loadResult.source === EditorSyntaxLoadSource.visible ||
    loadResult.source === EditorSyntaxLoadSource.full
  const displayedVisible = ctx.options.getVisibleSyntaxRange()
  if (
    !isVisibleOrFull ||
    isFirstRows ||
    !displayedVisible ||
    !rangeCoversDisplayedViewport(admitRange, displayedVisible)
  ) {
    return handleUnderCoveredRangeColorReplacement(ctx, loadResult, guard) ?? false
  }

  return commitRangeColorReplacement(ctx, admitRange, loadResult, displayedVisible, guard, snapshot)
}

function commitRangeColorReplacement(
  ctx: StructuralColorContext,
  admitRange: EditorSyntaxRange,
  loadResult: EditorSyntaxLoadResult,
  displayedVisible: EditorSyntaxRange,
  guard: RequestGuard,
  snapshot: DocumentSnapshot,
): boolean {
  const result = loadResult.result
  const partial = result.projection.analysis?.kind === EditorSyntaxAnalysisKind.partial
  const terminalPartial = isTerminalIncompleteSyntaxResult(result)
  const incomingColorKey = result.colorKey ?? null
  const entry = ctx.viewport.commitColorReplacementRangeEntry(admitRange, result, snapshot)

  ctx.state.committedColorKey = incomingColorKey
  ctx.state.hasCommittedStructuralPaint = true
  ctx.state.pendingColorReplacement = null
  if (result.theme !== undefined) applyCommittedStructuralTheme(ctx, result.theme)

  const reconciled =
    !terminalPartial && !partial
      ? ctx.viewport.reconcileViewportScope(displayedVisible, {
          configurationGeneration: guard.configurationGeneration,
        })
      : null
  const status = resolveReplacementStatus(terminalPartial, partial, result, reconciled)
  ctx.viewport.paint.commitColorReplacementTokens(entry, status, guard.configurationGeneration)
  emitThemeCommitted(ctx, incomingColorKey, result.themeId ?? null)

  if (terminalPartial) {
    ctx.handleRequiredRangeFailure(loadResult.range!, guard, {
      preserveProvisionalPaint: true,
    })
    return true
  }
  if (reconciled?.kind === ReconcileViewportKind.needsAuthoritativeRecordsQuery) {
    if (!ctx.refreshStructuralRecords(guard.documentVersion, displayedVisible)) {
      ctx.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: displayedVisible })
    }
  }
  if (!loadResult.suppressWarm && !ctx.requests.hasPendingWarm) {
    ctx.warmSyntaxAroundRange(guard.documentVersion, admitRange)
  }
  ctx.options.notifyChange(null)
  return true
}

function resolveReplacementStatus(
  terminalPartial: boolean,
  partial: boolean,
  result: EditorSyntaxResult,
  reconciled: ReturnType<SyntaxViewport['reconcileViewportScope']> | null,
): 'painted' | 'degraded' {
  if (terminalPartial) return 'degraded'
  if (partial) return result.degraded ? 'degraded' : 'painted'
  const degraded =
    (reconciled?.kind === ReconcileViewportKind.settled && reconciled.degraded) ||
    result.degraded !== null
  return degraded ? 'degraded' : 'painted'
}

function handleUnderCoveredFullReplacement(
  ctx: StructuralColorContext,
  guard: RequestGuard,
  displayedVisible: EditorSyntaxRange,
): boolean {
  if (ctx.revision.session?.queryRange && ctx.revision.canQueryCurrentSyntaxRange()) {
    ctx.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: displayedVisible })
    return false
  }
  handleStructuralThemeFailure(
    ctx,
    guard,
    new Error('Partial full-mode color result did not cover displayed viewport'),
  )
  return true
}

export function tryCommitFullColorReplacement(
  ctx: StructuralColorContext,
  result: EditorSyntaxResult,
  guard: RequestGuard,
): boolean {
  if (guard.replacementEpoch !== ctx.publication.colorReplacementEpoch) return false
  const analysis = result.projection.analysis
  if (analysis?.kind === EditorSyntaxAnalysisKind.cancelled) {
    if (analysis.reason === 'superseded') return false
    handleStructuralThemeFailure(ctx, guard, new Error('Syntax theme request cancelled'))
    return true
  }
  if (result.degraded?.kind === 'range-unavailable') {
    handleStructuralThemeFailure(ctx, guard, new Error(result.degraded.message))
    return true
  }
  const incomingColorKey = result.colorKey ?? null
  if (incomingColorKey !== currentTargetColorKey(ctx)) {
    handleStructuralThemeFailure(ctx, guard, new Error('Syntax result colorKey mismatch'))
    return false
  }
  if (guard.contentVersion !== ctx.publication.contentVersion) return false

  const partial = analysis?.kind === EditorSyntaxAnalysisKind.partial
  const displayedVisible = partial ? ctx.options.getVisibleSyntaxRange() : null
  if (
    partial &&
    displayedVisible &&
    !rangeCoversDisplayedViewport(analysis.coveredRange, displayedVisible)
  ) {
    return handleUnderCoveredFullReplacement(ctx, guard, displayedVisible)
  }
  const degraded = result.degraded !== null
  ctx.requests.cancelRanges()
  ctx.viewport.publishFullScope(result, partial, degraded)
  ctx.state.committedColorKey = incomingColorKey
  ctx.state.hasCommittedStructuralPaint = true
  ctx.state.pendingColorReplacement = null
  if (result.theme !== undefined) applyCommittedStructuralTheme(ctx, result.theme)
  ctx.viewport.paint.applyFullTokens(
    result,
    degraded ? 'degraded' : 'painted',
    guard.configurationGeneration,
  )
  emitThemeCommitted(ctx, incomingColorKey, result.themeId ?? null)
  ctx.options.notifyChange(null)
  return true
}

export function handleStructuralThemeFailure(
  ctx: StructuralColorContext,
  guard: RequestGuard,
  error: unknown,
): void {
  if (ctx.isDisposed() || ctx.isHighlighterActive()) return
  if (guard.replacementEpoch !== ctx.publication.colorReplacementEpoch) return

  ctx.state.pendingColorReplacement = null
  ctx.logThemeFailure(guard, syntaxLogError(error), ctx.state.hasCommittedStructuralPaint)

  if (ctx.state.hasCommittedStructuralPaint) {
    const restoredStatus: SettledHighlightStatus = ctx.revision.session
      ? (ctx.publication.lastTerminalStatus ?? 'painted')
      : 'plain'
    if (ctx.options.getSession()) {
      ctx.commitInitialHighlightStatus(
        restoredStatus,
        () => ctx.options.notifyViewUpdate(),
        guard.configurationGeneration,
      )
    }
    ctx.options.notifyChange(null)
    return
  }

  ctx.state.committedColorKey = null
  applyCommittedStructuralTheme(ctx, null)
  if (ctx.options.getSession()) {
    ctx.commitInitialHighlightStatus(
      'plain',
      () =>
        ctx.viewport.paint.applyTokens(
          EditorTokenStore.empty(),
          true,
          EditorTokenStore.empty(),
          'none',
        ),
      guard.configurationGeneration,
    )
  }
  emitThemeCommitted(ctx, null, null)
  ctx.options.notifyChange(null)
}

export function recolorPreparedMismatch(ctx: StructuralColorContext, guard: RequestGuard): void {
  ctx.revision.forgetPreparedContent()
  beginStructuralColorReplacement(ctx)
  ctx.viewport.clearRangeCacheForThemeReplacement()
  const canRange = Boolean(
    ctx.revision.session?.queryRange && ctx.revision.canProviderQuerySyntaxRange(),
  )
  if (!canRange) {
    recolorStructuralFull(ctx, ctx.revision.captureRequestGuard(guard.documentVersion))
    return
  }
  ctx.requests.refreshStructuralSyntax(guard.documentVersion, null, { delayMs: 0 }, false)
}

export function rangeCoversDisplayedViewport(
  admitRange: EditorSyntaxRange,
  displayedVisible: EditorSyntaxRange,
): boolean {
  if (displayedVisible.endIndex <= displayedVisible.startIndex) {
    return sameSyntaxRange(displayedVisible, admitRange)
  }
  return syntaxRangeCoverage(displayedVisible, [admitRange]) === SyntaxRangeCoverage.full
}

export function applyCommittedStructuralTheme(
  ctx: StructuralColorContext,
  theme: EditorTheme | null,
): void {
  const providerChanged = theme === null && ctx.state.structuralProviderTheme !== null
  if (providerChanged) ctx.state.structuralProviderTheme = null
  const themeChanged = !editorThemesEqual(ctx.state.structuralTheme, theme)
  ctx.state.structuralTheme = theme
  if (providerChanged || themeChanged) ctx.options.notifyThemeChanged()
}

export function setStructuralTheme(ctx: StructuralColorContext, theme: EditorTheme | null): void {
  if (editorThemesEqual(ctx.state.structuralTheme, theme)) return
  ctx.state.structuralTheme = theme
  ctx.options.notifyThemeChanged()
}

function setStructuralProviderTheme(ctx: StructuralColorContext, theme: EditorTheme | null): void {
  if (editorThemesEqual(ctx.state.structuralProviderTheme, theme)) return
  ctx.state.structuralProviderTheme = theme
  ctx.options.notifyThemeChanged()
}

function emitThemeCommitted(
  ctx: StructuralColorContext,
  colorKey: string | null,
  themeId: string | null,
): void {
  ctx.options.onDidCommitTheme?.({
    theme: ctx.state.structuralTheme ?? ctx.state.structuralProviderTheme,
    colorKey,
    themeId,
  })
}
