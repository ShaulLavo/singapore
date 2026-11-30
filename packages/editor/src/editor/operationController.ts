import { EditorDocumentRenderer } from './view/documentRenderer'
import { EditorNavigationHistory } from './navigationHistory'
import { EditorSnapshotReader } from './view/snapshotReader'
import { EditorInlinePresentation } from './view/inlinePresentation'
import { EditorDocumentTransactions } from './documentTransactions'
import {
  nowMs,
  beginEditorPerformanceBatch,
  beginEditorPerformancePass,
  beginEditorPerformanceView,
  editorPerformanceDiagnosticsEnabled,
  endEditorPerformanceInput,
  endEditorPerformancePass,
  endEditorPerformanceScope,
  measureEditorPerformance,
  markEditorPerformanceFlush,
  recordEditorPerformanceDiagnostic,
  traceEditorPerformanceTask,
} from '@singapore-editor/core/internals'
import { type DocumentSessionChange } from '@singapore-editor/core'
import { InputSelectionController } from './input/inputSelectionController'
import { EditorSyntaxInstallation } from './language/syntaxPipeline'
import { EditorSecondaryWorkScheduler } from './secondaryWorkScheduler'
import { appendTiming } from './timing'
import { EditorDecorationStore } from './view/decorationStore'
import {
  coalescedPassChange,
  EditorOperation,
  EditorOperationFlushScope,
  isTextSessionChange,
  recordEditorOperationUpdate,
} from './operation'
import { EditorDocumentController, editorBufferSession } from './documentController'
import { EditorLifecycleLogger } from './lifecycleLogger'
import { type SessionChangeOptions } from './editorUtils'
import type { EditorOptions, EditorState } from './types'
import { type EditorContributionChange, type EditorViewContributionUpdateKind } from '../plugins'
import { VirtualizedTextView } from '../virtualization/virtualizedTextView'
import {
  beginRowRectMeasurements,
  endRowRectMeasurements,
  invalidateRowRectMeasurements,
} from '../virtualization/virtualizedTextViewGeometry'
import { editorSessionChangeLog } from '../logging'

const RAPID_INPUT_SECONDARY_WORK_DELAY_MS = 150

// A sustained typing run never leaves a 150ms gap, so a pure debounce would
// defer syntax and feature work for as long as the user keeps typing. This is
// the ceiling on that wait, measured from the first keystroke of the burst.
const RAPID_INPUT_SECONDARY_WORK_MAX_DELAY_MS = 400

const RAPID_INPUT_TIMING_NAMES = new Set([
  'input.beforeinput',
  'input.composition',
  'input.keydownFallback',
  'input.backspace',
  'input.delete',
])

type OperationHooks = {
  readonly isDisposed: () => boolean
  readonly publishSyntaxDisplayDemand: () => void
  readonly notifyViewContributions: (
    kind: EditorViewContributionUpdateKind,
    change: EditorContributionChange | null,
    also?: readonly EditorViewContributionUpdateKind[],
  ) => void
  readonly notifyEditorFeatureContributions: (change: DocumentSessionChange | null) => void
}

export class EditorOperationController {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly inputSelection: InputSelectionController,
    private readonly syntaxInstallation: EditorSyntaxInstallation,
    private readonly renderer: EditorDocumentRenderer,
    private readonly snapshots: EditorSnapshotReader,
    private readonly inline: EditorInlinePresentation,
    private readonly navigationHistory: EditorNavigationHistory,
    private readonly decorations: EditorDecorationStore,
    private readonly transactions: EditorDocumentTransactions,
    private readonly secondaryWork: EditorSecondaryWorkScheduler,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly highlightPrefix: string,
    private readonly options: Pick<EditorOptions, 'onChange'>,
    private readonly hooks: OperationHooks,
  ) {}

  get current(): EditorOperation | null {
    return this.operation
  }

  private sessionChangeVersion = 0

  private operation: EditorOperation | null = null

  private readonly operationFlush = new EditorOperationFlushScope(
    () => (this.hooks.isDisposed() ? null : editorBufferSession(this.document.session)),
    (change) => this.snapshots.captureState(change),
  )

  /**
   * Runs `run` as a single mutating pass. Whatever it changes, the caret is
   * revealed once, the DOM selection is written back once and listeners hear
   * once, at the end — so a sequence of edits costs one visual update instead of
   * one each. Calls made from inside a pass join it rather than opening another.
   */
  runInOperation<T>(run: () => T): T {
    const scope = beginEditorPerformanceBatch()
    try {
      return this.withOperation(() => run())
    } finally {
      endEditorPerformanceInput(scope)
    }
  }

  applyPublishedSessionChange(
    change: DocumentSessionChange,
    totalName: string,
    totalStart: number,
    options: SessionChangeOptions,
  ): void {
    const scope = this.beginPerformanceView()
    try {
      this.updateSessionView(change, totalName, totalStart, options)
    } finally {
      endEditorPerformanceScope(scope)
    }
  }

  private updateSessionView(
    change: DocumentSessionChange,
    totalName: string,
    totalStart: number,
    options: SessionChangeOptions,
  ): void {
    if (change.edits.length > 0 && editorPerformanceDiagnosticsEnabled()) {
      recordEditorPerformanceDiagnostic('editor.document.committed', () => ({
        kind: change.kind,
        editCount: change.edits.length,
        timingName: totalName,
      }))
    }
    this.withOperation((operation) => {
      this.syntaxInstallation.pipeline.acceptChange(change)
      const renderStart = nowMs()
      measureEditorPerformance('editor.renderSessionChange', () =>
        this.renderer.renderSessionChange(change),
      )
      invalidateRowRectMeasurements()
      operation.record(
        appendTiming(change, 'editor.render', renderStart),
        totalName,
        totalStart,
        options,
      )
    })
  }

  withOperation<T>(run: (operation: EditorOperation) => T): T {
    const open = this.operation
    if (open) return run(open)

    const operation = new EditorOperation()
    this.operation = operation
    this.navigationHistory.beginOperation()
    beginRowRectMeasurements()
    const performancePass = beginEditorPerformancePass()
    try {
      return run(operation)
    } finally {
      // Cleared before the flush so a listener that edits from inside it opens
      // a pass of its own rather than appending to one nobody will drain again,
      // and in a finally so a pass that throws part-way still closes instead of
      // leaving the editor wedged inside it.
      this.operation = null
      markEditorPerformanceFlush(performancePass)
      try {
        this.flushOperation(operation)
      } finally {
        endRowRectMeasurements()
        endEditorPerformancePass(performancePass)
      }
    }
  }

  runDocumentReplacement<T>(run: () => T): T {
    return this.transactions.hold(() => {
      if (this.operationFlush.active) return this.runInOperation(run)
      return run()
    })
  }

  private flushOperation(operation: EditorOperation): void {
    const scope = this.beginPerformanceView()
    try {
      this.operationFlush.run(() => this.flushViewOperation(operation))
    } finally {
      endEditorPerformanceScope(scope)
    }
  }

  private beginPerformanceView(): ReturnType<typeof beginEditorPerformanceView> {
    if (!editorPerformanceDiagnosticsEnabled()) return null

    return beginEditorPerformanceView(
      this.highlightPrefix,
      this.document.documentId,
      this.document.documentVersion,
      editorBufferSession(this.document.session)?.buffer.getRevision() ?? this.document.textVersion,
    )
  }

  private flushViewOperation(operation: EditorOperation): void {
    const flush = operation.flush()
    if (!flush) return
    const { contributionKind } = flush
    const { onChange: onSessionChange } = this.document.sessionOptions
    if (!contributionKind) {
      const { change } = flush.latest
      this.operationFlush.publish(this.snapshots.captureState(change), change, (state) => {
        onSessionChange?.(change)
        this.options.onChange?.(state, change)
      })
      return
    }
    const documentVersion = this.document.documentVersion

    // Ahead of the fan-out below, because a listener that moves the caret from
    // inside it opens a pass of its own and that pass belongs after this one.
    this.navigationHistory.recordCursorHistory(flush)

    // Every range this pass moved is moved before anything outside the editor is
    // told about it: a listener that edits from inside the fan-out opens a pass
    // of its own that projects the moment it closes, and edits still waiting here
    // would then be applied over a range that later edit has already carried.
    for (const pending of flush.changes) this.decorations.applyEdits(pending.change.edits)

    let timedChange = flush.latest.change
    const suggestionMoved = this.inputSelection.syncInlineSuggestion(timedChange.snapshot)
    if (suggestionMoved || this.inline.editRederivesInlineMap(flush.changes))
      this.inline.refreshInlineMap()
    if (flush.revealOffset !== null) {
      const revealStart = nowMs()
      if (flush.revealAffinity) {
        this.view.revealCaret(flush.revealOffset, flush.revealAffinity, flush.revealBlock)
      } else {
        this.view.revealOffset(flush.revealOffset, flush.revealBlock)
      }
      invalidateRowRectMeasurements()
      timedChange = appendTiming(timedChange, 'editor.reveal', revealStart)
    }

    this.navigationHistory.recordJumpHistory()

    if (flush.syncDomSelection) {
      const selectionStart = nowMs()
      // Its `selection` rides on this pass's notification below, so one operation is one pass.
      this.inputSelection.syncDomSelection({ notify: false })
      timedChange = appendTiming(timedChange, 'editor.syncDomSelection', selectionStart)
    }
    const finalChange = appendTiming(timedChange, flush.latest.totalName, flush.latest.totalStart)
    // Queue syntax before listeners can commit the next document generation.
    for (const pending of flush.changes) {
      if (!this.isCurrentSecondaryDocument(documentVersion)) return
      const recorded = pending === flush.latest ? finalChange : pending.change
      if (recorded.kind === 'save-checkpoint') continue
      this.telemetry.log(editorSessionChangeLog(recorded, pending.totalName))
      if (isTextSessionChange(recorded)) this.sessionChangeVersion += 1
      this.scheduleSecondarySessionChangeWork(
        recorded,
        pending.totalName,
        this.sessionChangeVersion,
        documentVersion,
      )
    }
    const passChange = coalescedPassChange(flush, finalChange)
    this.hooks.publishSyntaxDisplayDemand()
    this.operationFlush.publish(
      this.snapshots.captureState(passChange),
      passChange,
      (state, change) => {
        if (!change) return
        onSessionChange?.(change)
        const contributionChange = flush.typing ? { ...change, typing: true as const } : change
        measureEditorPerformance('editor.notifyViewContributions', () => {
          if (!this.isCurrentSecondaryDocument(documentVersion)) return
          this.hooks.notifyViewContributions(
            contributionKind,
            contributionChange,
            flush.syncDomSelection ? ['selection'] : [],
          )
        })
        measureEditorPerformance('editor.notifyChangeWithTiming', () =>
          this.notifyChangeWithTiming(change, state),
        )
      },
    )
    recordEditorOperationUpdate(flush, passChange)
  }

  notifyChange(change: DocumentSessionChange | null): void {
    this.hooks.publishSyntaxDisplayDemand()
    this.hooks.notifyEditorFeatureContributions(change)
    this.operationFlush.publish(this.snapshots.captureState(change), change, this.options.onChange)
  }

  notifySyntaxChange(change: DocumentSessionChange | null): void {
    this.hooks.publishSyntaxDisplayDemand()
    // Preserve the rapid-input feature/decoration debounce while syntax publishes at 0 ms.
    if (!this.secondaryWork.has('editor.featureContributions')) {
      this.hooks.notifyEditorFeatureContributions(change)
    }
    this.operationFlush.publish(this.snapshots.captureState(change), change, this.options.onChange)
  }

  notifyChangeWithTiming(change: DocumentSessionChange, state?: EditorState): void {
    this.hooks.publishSyntaxDisplayDemand()
    const notifyStart = nowMs()
    const timedChange = appendTiming(change, 'editor.notify', notifyStart)
    if (state) return this.options.onChange?.(state, timedChange)
    this.operationFlush.publish(
      this.snapshots.captureState(timedChange),
      timedChange,
      this.options.onChange,
    )
  }

  refreshSyntax(
    documentVersion: number,
    change: DocumentSessionChange | null,
    options: { readonly delayMs?: number } = {},
  ): void {
    // A new document: edit-triggered replacements are derived from its text at once, and the old
    // document's syntax-derived ones go.
    if (!change) {
      this.inline.refreshInlineMap('drop')
      this.secondaryWork.cancel('editor.featureContributions')
    }
    this.syntaxInstallation.pipeline.refresh(documentVersion, change, options)
  }

  private scheduleSecondarySessionChangeWork(
    change: DocumentSessionChange,
    timingName: string,
    sessionChangeVersion: number,
    documentVersion: number,
  ): void {
    if (!this.shouldDeferSecondarySessionWork(change, timingName)) {
      this.runSecondarySessionChangeWork(documentVersion, change)
      return
    }

    // Syntax refreshes immediately via deferred single-flight coalescing in EditorSyntaxController,
    // while synchronous text-derived feature/decoration contributions stay debounced.
    measureEditorPerformance('editor.refreshSyntax', () =>
      this.refreshSyntax(documentVersion, change),
    )
    this.scheduleDeferredFeatureContributions(change, sessionChangeVersion, documentVersion)
  }

  private scheduleDeferredFeatureContributions(
    change: DocumentSessionChange,
    sessionChangeVersion: number,
    documentVersion: number,
  ): void {
    this.secondaryWork.schedule({
      key: 'editor.featureContributions',
      delayMs: RAPID_INPUT_SECONDARY_WORK_DELAY_MS,
      maxDelayMs: RAPID_INPUT_SECONDARY_WORK_MAX_DELAY_MS,
      version: sessionChangeVersion,
      isCurrent: (version) =>
        version === this.sessionChangeVersion && this.isCurrentSecondaryDocument(documentVersion),
      run: traceEditorPerformanceTask('editor.secondary.features', () =>
        measureEditorPerformance('editor.notifyEditorFeatureContributions', () =>
          this.hooks.notifyEditorFeatureContributions(change),
        ),
      ),
    })
  }

  private isCurrentSecondaryDocument(documentVersion: number): boolean {
    return this.document.session !== null && documentVersion === this.document.documentVersion
  }

  private runSecondarySessionChangeWork(
    documentVersion: number,
    change: DocumentSessionChange,
  ): void {
    measureEditorPerformance('editor.refreshSyntax', () =>
      this.refreshSyntax(documentVersion, change),
    )
    if (change.edits.length > 0) {
      this.secondaryWork.cancel('editor.featureContributions')
    }
    measureEditorPerformance('editor.notifyEditorFeatureContributions', () =>
      this.hooks.notifyEditorFeatureContributions(change),
    )
  }

  private shouldDeferSecondarySessionWork(
    change: DocumentSessionChange,
    timingName: string,
  ): boolean {
    if (change.kind === 'selection' || change.kind === 'synchronize' || change.kind === 'none') {
      return false
    }
    return RAPID_INPUT_TIMING_NAMES.has(timingName)
  }
}
