import type { EditorDocumentRenderer } from '../view/documentRenderer'
import type { EditorNavigationHistory } from '../navigationHistory'
import type { EditorSnapshotReader } from '../view/snapshotReader'
import type { EditorInlinePresentation } from '../view/inlinePresentation'
import { nowMs } from '@singapore-editor/core/internals'
import {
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
  type DocumentSessionChange,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'
import type { InputSelectionController } from '../input/inputSelectionController'
import type { EditorSecondaryChangeWork } from './secondaryChangeWork'
import { appendTiming } from '../timing'
import type { EditorDecorationStore } from '../view/decorationStore'
import {
  coalescedPassChange,
  EditorOperation,
  type EditorOperationFlush,
  EditorOperationFlushScope,
  isTextSessionChange,
  recordEditorOperationUpdate,
} from '../operation'
import { type EditorDocumentController, editorBufferSession } from '../documentController'
import type { EditorLifecycleLogger } from '../lifecycleLogger'
import type { SessionChangeOptions } from '../editorUtils'
import type { EditorOptions, EditorState } from '../types'
import type { EditorContributionChange, EditorViewContributionUpdateKind } from '../../plugins'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import {
  beginRowRectMeasurements,
  endRowRectMeasurements,
  invalidateRowRectMeasurements,
} from '../../virtualization/virtualizedTextViewGeometry'
import { editorSessionChangeLog } from '../../logging'

type OperationHooks = {
  readonly isDisposed: () => boolean
  readonly openInputDocument: () => void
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
    private readonly renderer: EditorDocumentRenderer,
    private readonly snapshots: EditorSnapshotReader,
    private readonly syncInlinePresentation: EditorInlinePresentation['acceptOperation'],
    private readonly navigationHistory: EditorNavigationHistory,
    private readonly decorations: EditorDecorationStore,
    private readonly secondaryChanges: EditorSecondaryChangeWork,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly highlightPrefix: string,
    private readonly options: Pick<EditorOptions, 'onChange' | 'onStateChange' | 'onTextChange'>,
    private readonly hooks: OperationHooks,
  ) {}

  private get stateListener(): EditorOptions['onStateChange'] {
    return this.options.onStateChange ?? this.options.onChange
  }

  get current(): EditorOperation | null {
    return this.operation
  }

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
      // A history-only checkout leaves the drag's document offsets intact.
      if (change.edits.length > 0) this.inputSelection.resetMouseSelection()
      if (this.document.pristine && isTextSessionChange(change)) {
        operation.record(change, totalName, totalStart, options, true)
        this.hooks.openInputDocument()
        return
      }
      operation.record(this.renderer.acceptSessionChange(change), totalName, totalStart, options)
    })
  }

  withOperation<T>(run: (operation: EditorOperation) => T): T {
    const open = this.operation
    if (open) return run(open)

    const operation = new EditorOperation()
    const tokenRevision = this.snapshots.tokenRevision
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
        this.flushOperation(operation, tokenRevision)
      } finally {
        this.navigationHistory.finishOperation()
        endRowRectMeasurements()
        endEditorPerformancePass(performancePass)
      }
    }
  }

  get flushing(): boolean {
    return this.operationFlush.active
  }

  private flushOperation(operation: EditorOperation, tokenRevision: number): void {
    const scope = this.beginPerformanceView()
    try {
      this.operationFlush.run(() => this.flushViewOperation(operation, tokenRevision))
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

  private flushViewOperation(operation: EditorOperation, tokenRevision: number): void {
    const flush = operation.flush()
    if (!flush) return
    const { contributionKind } = flush
    const { onChange: onSessionChange } = this.document.sessionOptions
    if (!contributionKind) {
      const { change } = flush.latest
      this.operationFlush.publish(this.snapshots.captureState(change), change, (state) => {
        onSessionChange?.(change)
        this.stateListener?.(state, change)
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
    // Staged ranges and ranges added during opening already refer to the first live snapshot.
    for (const pending of flush.changes) {
      if (!pending.opensDocument) this.decorations.applyEdits(pending.change.edits)
    }

    let timedChange = flush.latest.change
    this.syncInlinePresentation(timedChange.snapshot, flush.changes)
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
      if (!this.secondaryChanges.isCurrent(documentVersion)) return
      const recorded = pending === flush.latest ? finalChange : pending.change
      if (recorded.kind === DocumentSessionChangeKind.saveCheckpoint) continue
      this.telemetry.log(editorSessionChangeLog(recorded, pending.totalName))
      this.secondaryChanges.schedule(recorded, pending.totalName, documentVersion)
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
          if (!this.secondaryChanges.isCurrent(documentVersion)) return
          const also: EditorViewContributionUpdateKind[] = flush.syncDomSelection
            ? ['selection']
            : []
          // A viewport plugin can leave during the operation. Deliver the
          // actual change together with content, regardless of who owns it now.
          if (contributionKind === 'content' && tokenRevision !== this.snapshots.tokenRevision)
            also.push('tokens')
          this.hooks.notifyViewContributions(contributionKind, contributionChange, also)
        })
        measureEditorPerformance('editor.notifyChangeWithTiming', () =>
          this.notifyChangeWithTiming(change, state),
        )
        if (this.secondaryChanges.isCurrent(documentVersion)) this.notifyLocalText(flush)
      },
    )
    recordEditorOperationUpdate(flush, passChange)
  }

  private notifyLocalText(flush: EditorOperationFlush): void {
    const notify = this.options.onTextChange
    if (!notify) return
    const last = flush.changes.findLast(({ change }) => change.edits.length > 0)
    if (!last || last.options.textSource) return
    const { kind, textSnapshot } = last.change
    if (
      kind !== DocumentSessionChangeKind.edit &&
      kind !== DocumentSessionChangeKind.undo &&
      kind !== DocumentSessionChangeKind.redo
    )
      return
    notify(textSnapshot.materializeFullText())
  }

  notifyChange(change: DocumentSessionChange | null): void {
    this.hooks.publishSyntaxDisplayDemand()
    this.hooks.notifyEditorFeatureContributions(change)
    this.operationFlush.publish(this.snapshots.captureState(change), change, this.stateListener)
  }

  notifySyntaxChange(change: DocumentSessionChange | null): void {
    this.hooks.publishSyntaxDisplayDemand()
    // Preserve the rapid-input feature/decoration debounce while syntax publishes at 0 ms.
    if (!this.secondaryChanges.hasDeferredFeatures) {
      this.hooks.notifyEditorFeatureContributions(change)
    }
    this.operationFlush.publish(this.snapshots.captureState(change), change, this.stateListener)
  }

  notifyChangeWithTiming(change: DocumentSessionChange, state?: EditorState): void {
    this.hooks.publishSyntaxDisplayDemand()
    const notifyStart = nowMs()
    const timedChange = appendTiming(change, 'editor.notify', notifyStart)
    if (state) return this.stateListener?.(state, timedChange)
    this.operationFlush.publish(
      this.snapshots.captureState(timedChange),
      timedChange,
      this.stateListener,
    )
  }
}
