import { recordEditorPerformanceDiagnostic } from '@singapore-editor/core/internals'
import type {
  EditorLogError,
  EditorLogInput,
  EditorPlugin,
  EditorPluginHost,
  EditorPluginHostEvents,
} from '../plugins'
import type { FoldRange } from '@singapore-editor/core'
import type { VirtualizedFoldMarker } from '../virtualization/virtualizedTextView'
import type { EditorContributionFailurePhase, EditorContributionKind } from './contributionLifetime'
import type { EditorDocumentController } from './documentController'
import type { FoldRangeRejection } from './folding/folds'

type EditorLifecycleSummary = {
  readonly pluginNames: Set<string>
  readonly plugin: {
    activatedCount: number
    deactivatedCount: number
    disposedCount: number
    failedCount: number
    installedCount: number
    slowestActivationMs: number | null
    updatedCount: number
  }
  readonly folds: {
    firstSyntaxRejection: Record<string, unknown> | null
    syntaxRejectedCount: number
  }
  readonly syntax: {
    refreshScheduledCount: number
  }
  readonly document: {
    attachedCount: number
    clearedCount: number
    detachedCount: number
    openedCount: number
    setTextCount: number
    startedCount: number
    syncedTextCount: number
  }
  readonly content: {
    setCount: number
  }
  mountDurationMs: number | null
  mountedAt: string | null
  disposingAt: string | null
}

export class EditorLifecycleLogger {
  private readonly lifecycleSummary = createEditorLifecycleSummary()

  constructor(
    private readonly pluginHost: EditorPluginHost,
    private readonly document: EditorDocumentController,
    private readonly highlightPrefix: string,
  ) {}

  pluginEvents(): Pick<
    EditorPluginHostEvents,
    Extract<keyof EditorPluginHostEvents, `onPlugin${string}`>
  > {
    return {
      onPluginInstalled: (name, durationMs) =>
        this.recordPluginLifecycle('installed', name, durationMs),
      onPluginInstallFailed: (name, error, durationMs) =>
        this.pluginFailure('editor.plugin.install_failed', name, error, durationMs),
      onPluginActivated: (name, durationMs) =>
        this.recordPluginLifecycle('activated', name, durationMs),
      onPluginActivationFailed: (name, error, durationMs) =>
        this.pluginFailure('editor.plugin.activation_failed', name, error, durationMs),
      onPluginUpdated: (name, durationMs) =>
        this.recordPluginLifecycle('updated', name, durationMs),
      onPluginUpdateFailed: (name, error, durationMs) =>
        this.pluginFailure('editor.plugin.update_failed', name, error, durationMs),
      onPluginDeactivated: (name, durationMs) =>
        this.recordPluginLifecycle('deactivated', name, durationMs),
      onPluginDeactivateFailed: (name, error, durationMs) =>
        this.pluginFailure('editor.plugin.deactivate_failed', name, error, durationMs),
      onPluginDisposed: (name) => this.recordPluginLifecycle('disposed', name),
      onPluginDisposeFailed: (name, error, durationMs) =>
        this.pluginFailure('editor.plugin.dispose_failed', name, error, durationMs),
    }
  }

  recordSnapshotAdmission(
    document: Document,
    documentKey: string | null,
    reason: string,
    fields: Readonly<Record<string, unknown>>,
    markOnly: Readonly<Record<string, unknown>>,
  ): void {
    const detail = {
      reason,
      documentKey,
      documentId: this.document.documentId,
      generation: this.document.documentVersion,
      hasSession: this.document.session !== null,
      ...fields,
    }
    this.log({ action: 'editor.snapshot.admission', level: 'info', snapshot: detail })
    recordEditorPerformanceDiagnostic('editor.snapshot.admission', detail)
    document.defaultView?.performance.mark('editor.snapshot.admission', {
      detail: { ...detail, ...markOnly },
    })
  }

  recordPresentation(document: Document, documentKey: string | null, name: string): void {
    const detail = {
      documentKey,
      documentId: this.document.documentId,
      documentGeneration: this.document.documentVersion,
      textVersion: this.document.textVersion,
    }
    recordEditorPerformanceDiagnostic(name, detail)
    document.defaultView?.performance.mark(name, { detail })
  }

  pluginsSet(plugins: readonly EditorPlugin[]): void {
    this.log({
      action: 'editor.plugins.set',
      level: 'info',
      plugins: plugins.map((plugin) => plugin.name ?? 'anonymous'),
    })
  }

  documentEvent(counter: keyof EditorLifecycleSummary['document']): void {
    this.lifecycleSummary.document[counter] += 1
  }

  beginDisposal(): void {
    this.lifecycleSummary.disposingAt = new Date().toISOString()
  }

  private logInitialPlugins(): void {
    for (const name of this.pluginHost.getActivePluginNames()) {
      this.recordPluginLifecycle('activated', name)
    }
  }

  mounted(durationMs: number): void {
    this.logInitialPlugins()
    this.lifecycleSummary.mountDurationMs = durationMs
    this.lifecycleSummary.mountedAt = new Date().toISOString()

    for (const name of this.pluginHost.getActivePluginNames()) {
      this.lifecycleSummary.pluginNames.add(name)
    }
  }

  contentSet(): void {
    this.lifecycleSummary.content.setCount += 1
  }

  private recordPluginLifecycle(
    phase: 'activated' | 'deactivated' | 'disposed' | 'installed' | 'updated',
    name: string,
    durationMs?: number,
  ): void {
    this.lifecycleSummary.pluginNames.add(name)
    if (phase === 'activated') this.recordPluginActivation(durationMs)
    if (phase === 'deactivated') this.lifecycleSummary.plugin.deactivatedCount += 1
    if (phase === 'disposed') this.lifecycleSummary.plugin.disposedCount += 1
    if (phase === 'installed') this.lifecycleSummary.plugin.installedCount += 1
    if (phase === 'updated') this.lifecycleSummary.plugin.updatedCount += 1
  }

  private recordPluginActivation(durationMs?: number): void {
    this.lifecycleSummary.plugin.activatedCount += 1
    if (durationMs === undefined) return

    const slowest = this.lifecycleSummary.plugin.slowestActivationMs
    if (slowest !== null && slowest >= durationMs) return

    this.lifecycleSummary.plugin.slowestActivationMs = durationMs
  }

  pluginFailure(
    action:
      | 'editor.plugin.activation_failed'
      | 'editor.plugin.deactivate_failed'
      | 'editor.plugin.dispose_failed'
      | 'editor.plugin.install_failed'
      | 'editor.plugin.update_failed',
    name: string,
    error: unknown,
    durationMs: number,
  ): void {
    this.lifecycleSummary.pluginNames.add(name)
    this.lifecycleSummary.plugin.failedCount += 1
    this.log({
      action,
      level: 'error',
      durationMs,
      error: editorLogError(error),
      plugin: { name },
    })
  }

  syntaxEvent(event: EditorLogInput): void {
    if (event.action === 'editor.syntax.refresh_scheduled') {
      this.lifecycleSummary.syntax.refreshScheduledCount += 1
      return
    }

    this.log(event)
  }

  logSummary(): void {
    const disposingPluginNames = this.pluginHost.getActivePluginNames()
    this.log({
      action: 'editor.lifecycle.summary',
      level: 'info',
      content: this.lifecycleSummary.content,
      document: this.lifecycleSummary.document,
      folds: this.lifecycleSummary.folds,
      lifecycle: {
        disposingAt: this.lifecycleSummary.disposingAt,
        mountDurationMs: this.lifecycleSummary.mountDurationMs,
        mountedAt: this.lifecycleSummary.mountedAt,
      },
      plugin: {
        ...this.lifecycleSummary.plugin,
        deactivatedCount:
          this.lifecycleSummary.plugin.deactivatedCount + disposingPluginNames.length,
        disposedCount: this.lifecycleSummary.plugin.disposedCount + disposingPluginNames.length,
        names: Array.from(this.lifecycleSummary.pluginNames).sort(),
      },
      syntax: this.lifecycleSummary.syntax,
    })
  }

  log(event: EditorLogInput): void {
    if (!this.pluginHost.hasLoggers()) return

    this.pluginHost.log({
      ...event,
      editor: {
        ...event.editor,
        documentId: this.document.documentId,
        documentMode: this.document.documentMode,
        documentVersion: this.document.documentVersion,
        editability: this.document.editability,
        instanceId: this.highlightPrefix,
        languageId: this.document.languageId,
        textVersion: this.document.textVersion,
      },
      source: 'editor',
      timestamp: event.timestamp ?? new Date().toISOString(),
    })
  }

  contributionFailure(
    kind: EditorContributionKind,
    phase: EditorContributionFailurePhase,
    error: unknown,
  ): void {
    this.log({
      action: editorContributionFailureAction(phase),
      level: 'error',
      error: editorLogError(error),
      contribution: { kind, phase },
    })
  }

  rejectedSyntaxFolds(rejected: readonly FoldRangeRejection[]): void {
    const first = rejected[0]
    if (!first) return

    this.lifecycleSummary.folds.syntaxRejectedCount += rejected.length
    if (this.lifecycleSummary.folds.firstSyntaxRejection) return

    this.lifecycleSummary.folds.firstSyntaxRejection = {
      message: 'Rejected invalid syntax fold projection ranges',
      syntax: {
        firstRejectedFold: foldLogContext(first.fold),
        previousFold: first.previous ? foldLogContext(first.previous) : null,
        reason: first.kind,
        rejectedFoldCount: rejected.length,
      },
    }
  }
}

function createEditorLifecycleSummary(): EditorLifecycleSummary {
  return {
    pluginNames: new Set<string>(),
    plugin: {
      activatedCount: 0,
      deactivatedCount: 0,
      disposedCount: 0,
      failedCount: 0,
      installedCount: 0,
      slowestActivationMs: null,
      updatedCount: 0,
    },
    folds: {
      firstSyntaxRejection: null,
      syntaxRejectedCount: 0,
    },
    syntax: {
      refreshScheduledCount: 0,
    },
    document: {
      attachedCount: 0,
      clearedCount: 0,
      detachedCount: 0,
      openedCount: 0,
      setTextCount: 0,
      startedCount: 0,
      syncedTextCount: 0,
    },
    content: {
      setCount: 0,
    },
    mountDurationMs: null,
    mountedAt: null,
    disposingAt: null,
  }
}

export function foldLogContext(fold: FoldRange | VirtualizedFoldMarker): Record<string, unknown> {
  if ('startOffset' in fold) {
    return {
      collapsed: fold.collapsed,
      endIndex: fold.endOffset,
      endLine: fold.endRow,
      startIndex: fold.startOffset,
      startLine: fold.startRow,
    }
  }

  return {
    endIndex: fold.endIndex,
    endLine: fold.endLine,
    startIndex: fold.startIndex,
    startLine: fold.startLine,
  }
}

export function editorLogError(error: unknown): EditorLogError {
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
      stack: error.stack,
    }
  }

  return { message: String(error) }
}

function editorContributionFailureAction(phase: EditorContributionFailurePhase): string {
  if (phase === 'factory') return 'editor.contribution.factory_failed'
  if (phase === 'dispose') return 'editor.contribution.dispose_failed'
  if (phase === 'press') return 'editor.contribution.press_failed'
  if (phase === 'reserved-width') return 'editor.contribution.reserved_width_failed'
  if (phase === 'non-caret-row') return 'editor.contribution.non_caret_row_failed'
  if (phase === 'capture-visible-paint') return 'editor.contribution.capture_visible_paint_failed'
  return 'editor.contribution.update_failed'
}
