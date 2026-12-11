import type {
  DocumentSessionChange,
  EditorSyntaxRange,
  EditorTokenStore,
} from '@singapore-editor/core'
import type { EditorLogInput } from '../../logging/pluginLogger'
import {
  handleStructuralThemeFailure,
  shouldHandleAsThemeFailure,
  shouldHandleDocumentErrorAsThemeFailure,
  type StructuralColorContext,
} from './syntaxColorReplacement'
import {
  EditorSyntaxMode,
  type EditorSyntaxRefreshOptions,
  type RequestGuard,
  type SyntaxHostOptions,
} from './syntaxControllerTypes'
import {
  type EditorSyntaxDebugPayload,
  syntaxDebugError,
  syntaxErrorMessage,
  syntaxLogError,
  warnEditorSyntax,
} from './syntaxDiagnostics'
import type { SettledHighlightStatus, SyntaxPublication } from './syntaxPublication'
import { ReconcileViewportKind } from './syntaxRangePaint'
import type { SyntaxRequests } from './syntaxRequests'
import { DocumentParseStateKind, type SyntaxRevision } from './syntaxRevision'
import type { SyntaxViewport } from './syntaxViewport'

type SyntaxFailureHost = Pick<
  SyntaxHostOptions,
  | 'getVisibleSyntaxRange'
  | 'notifyChange'
  | 'clearSyntaxFolds'
  | 'setSyntaxCaptures'
  | 'notifyViewUpdate'
> & { readonly log?: (input: EditorLogInput) => void }

/** What failure recovery calls back into on the controller that owns it. */
export type SyntaxFailureHooks = {
  readonly isHighlighterActive: () => boolean
  readonly color: () => StructuralColorContext
  readonly refreshVisibleRange: (
    documentVersion: number,
    options?: EditorSyntaxRefreshOptions,
  ) => void
  readonly reloadSyntaxSession: (resetInitialHighlight: boolean) => void
  readonly commitInitialHighlightError: (configurationGeneration: number) => void
  readonly commitInitialHighlightStatus: (
    status: SettledHighlightStatus,
    publish: () => void,
    configurationGeneration: number,
  ) => void
  readonly setTokens: (tokens: EditorTokenStore, current: boolean) => void
  readonly debugContext: (documentVersion: number) => EditorSyntaxDebugPayload
}

type RequiredGaps = ReturnType<SyntaxViewport['stillRequiredGaps']>

/**
 * Structural syntax failures: rejected or failed range requests and failed document parses.
 * Each decides whether the failure is a theme failure, a gap the viewport still needs, or an error
 * the document has to show.
 */
export class SyntaxFailureRecovery {
  constructor(
    private readonly options: SyntaxFailureHost,
    private readonly hooks: SyntaxFailureHooks,
    private readonly publication: SyntaxPublication,
    private readonly revision: SyntaxRevision,
    private readonly viewport: SyntaxViewport,
    private readonly requests: SyntaxRequests,
  ) {}

  handleVisibleRangeRejection(
    range: EditorSyntaxRange,
    error: unknown,
    startedAt: number,
    guard: RequestGuard,
    change: DocumentSessionChange | null = null,
  ): void {
    if (error instanceof DOMException && error.name === 'AbortError') return
    if (!this.revision.isRequestCurrent(guard)) return
    if (
      !this.hooks.isHighlighterActive() &&
      shouldHandleAsThemeFailure(this.hooks.color(), guard)
    ) {
      handleStructuralThemeFailure(this.hooks.color(), guard, error)
      return
    }
    const required = this.#stillRequiredGaps(range, guard)
    if (!required) return
    if (required.recordsGap) {
      const visible = this.options.getVisibleSyntaxRange()
      if (visible) {
        this.viewport.markUnavailableRecords(visible, true)
      }
    }
    this.recoverSyntaxError(change, error, startedAt, guard)
  }

  handleRequiredRangeFailure(
    requestRange: EditorSyntaxRange,
    guard: RequestGuard,
    options: { readonly preserveProvisionalPaint: boolean },
  ): void {
    const required = this.#stillRequiredGaps(requestRange, guard)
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
      this.hooks.refreshVisibleRange(guard.documentVersion, { delayMs: 0, range: visibleRange })
    }
    this.options.notifyChange(null)
  }

  recoverSyntaxError(
    change: DocumentSessionChange | null,
    error: unknown,
    startedAt: number,
    guard: RequestGuard,
  ): void {
    if (error instanceof DOMException && error.name === 'AbortError') return
    if (!this.revision.isRequestCurrent(guard)) return
    if (
      !change &&
      !this.hooks.isHighlighterActive() &&
      shouldHandleDocumentErrorAsThemeFailure(this.hooks.color(), guard)
    ) {
      handleStructuralThemeFailure(this.hooks.color(), guard, error)
      return
    }
    const changeKind = change?.kind ?? 'refresh'

    if (!change) this.#applySyntaxError(guard)
    if (change) {
      this.viewport.forgetCarriedRanges()
      warnEditorSyntax('reload structural syntax after edit failure', {
        ...this.hooks.debugContext(guard.documentVersion),
        changeKind,
      })
      this.hooks.reloadSyntaxSession(false)
    }

    this.options.log?.({
      action: 'editor.syntax.structural_request_failed',
      level: 'error',
      error: syntaxLogError(error),
      syntax: {
        ...this.hooks.debugContext(guard.documentVersion),
        changeKind,
        startedAt,
      },
    })
    warnEditorSyntax(`structural syntax request failed: ${syntaxErrorMessage(error)}`, {
      ...this.hooks.debugContext(guard.documentVersion),
      changeKind,
      error: syntaxDebugError(error),
      startedAt,
    })
  }

  /**
   * The gaps a failed range leaves in the viewport, or null when nothing is left to recover: the
   * document already parsed whole, or other answers covered the range (asking again for the
   * viewport when its published scope still falls short).
   */
  #stillRequiredGaps(range: EditorSyntaxRange, guard: RequestGuard): RequiredGaps | null {
    if (
      this.revision.state.kind === DocumentParseStateKind.parsed &&
      this.revision.state.mode === EditorSyntaxMode.full
    )
      return null
    const required = this.viewport.stillRequiredGaps(
      range,
      this.requests.activePendingVisibleRange(guard),
    )
    if (required.gaps.length > 0 || required.emptyGap || required.recordsGap) return required
    if (
      !this.viewport.publishedScopeCoversViewport() &&
      !this.requests.activePendingVisibleRange(guard)
    ) {
      this.hooks.refreshVisibleRange(guard.documentVersion, { delayMs: 0 })
    }
    return null
  }

  #applySyntaxError(guard: RequestGuard): void {
    if (!this.revision.isRequestCurrent(guard)) return

    this.viewport.forgetCarriedRanges()
    this.revision.markError(guard)
    this.viewport.clearScope()
    this.options.clearSyntaxFolds()
    this.options.setSyntaxCaptures?.([], undefined, { reason: 'structural', degraded: true })
    this.options.notifyViewUpdate()
    if (!this.hooks.isHighlighterActive())
      this.hooks.commitInitialHighlightError(guard.configurationGeneration)
    if (
      this.hooks.isHighlighterActive() &&
      this.publication.pendingReplacementMatches('syntax', guard.configurationGeneration)
    ) {
      const terminalStatus = this.publication.lastTerminalStatus ?? 'painted'
      this.hooks.commitInitialHighlightStatus(
        terminalStatus,
        () => this.hooks.setTokens(this.publication.tokens, false),
        guard.configurationGeneration,
      )
    }
    warnEditorSyntax('mark structural syntax error', this.hooks.debugContext(guard.documentVersion))
    this.options.notifyChange(null)
  }
}
