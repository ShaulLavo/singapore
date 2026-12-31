import type { EditorDocumentAnchors } from './documentAnchors'
import type { EditorDocumentTransactions } from './documentTransactions'
import {
  acquireEditorDocumentAnalysis,
  type DocumentLogicalRevisionScope,
  type EditorDocumentAnalysis,
  attachBufferWorkScheduler,
  DocumentEditChain,
  nowMs,
  publishedSelectionForView,
  markSelectionSetDirty,
  subscribeDocumentTransactions,
} from '@singapore-editor/core/internals'
import type {
  DocumentChangesSinceSyncPoint,
  DocumentSession,
  DocumentSessionChange,
  DocumentSyncPoint,
  EditorBufferSession,
  EditorTextBufferChange,
  EditorWorkScheduler,
  TextEdit,
  TextSnapshot,
} from '@singapore-editor/core'
import { type EditorOperation, isTextSessionChange } from '../operation'
import { type EditorDocumentController, editorBufferSession } from '../documentController'
import { TextChangeSource, type SessionChangeOptions } from '../editorUtils'
import type { EditorViewSnapshot } from '../../plugins'
import { DocumentSessionChangeKind } from '@singapore-editor/core'

type BufferBindingHooks = {
  readonly operation: () => EditorOperation | null
  readonly withOperation: <T>(run: (operation: EditorOperation) => T) => T
  readonly applyPublishedSessionChange: (
    change: DocumentSessionChange,
    totalName: string,
    totalStart: number,
    options: SessionChangeOptions,
  ) => void
  readonly acceptReconcile: () => void
}

export function requireAnalysisBuffer(
  session: DocumentSession,
  analysis?: EditorDocumentAnalysis | null,
): void {
  if (analysis && analysis.buffer !== editorBufferSession(session)?.buffer)
    throw new TypeError('Document analysis must reference the attached buffer')
}

export class EditorDocumentBufferBinding {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly workScheduler: EditorWorkScheduler,
    private readonly transactions: EditorDocumentTransactions,
    private readonly anchors: EditorDocumentAnchors,
    private readonly hooks: BufferBindingHooks,
  ) {}

  get hasDocument(): boolean {
    return this.document.session !== null
  }

  get analysis(): EditorDocumentAnalysis | null {
    return this.currentAnalysis
  }

  rotateDetachedHistory(): void {
    this.detachedEditChain.rotate()
  }

  private currentAnalysis: EditorDocumentAnalysis | null = null

  private analysisInterest: { dispose(): void } | null = null

  private readonly detachedEditChain = new DocumentEditChain(0, 0)

  private unsubscribeBufferChanges: (() => void) | null = null

  private detachBufferWorkScheduler: (() => void) | null = null

  private detachAnchors: (() => void) | null = null

  private readonly publishedBufferSnapshots = new WeakSet<TextSnapshot>()

  private readonly pendingBufferChangeOptions = new WeakMap<
    TextSnapshot,
    {
      readonly change: DocumentSessionChange
      readonly totalName: string
      readonly totalStart: number
      readonly options: SessionChangeOptions
    }
  >()

  recordDetachedTextChange(edits: readonly TextEdit[] | null): void {
    if (editorBufferSession(this.document.session)) return

    const point = this.detachedEditChain.point
    this.detachedEditChain.record({
      edits,
      logicalRevisionCount: 1,
      logicalRevisionScope: null,
      revisionAfter: point.revision + 1,
      revisionBefore: point.revision,
      textChanged: true,
    })
  }

  private bufferPublication: EditorTextBufferChange | null = null

  contributionTextSnapshot(): TextSnapshot {
    return this.bufferPublication?.change.textSnapshot ?? this.document.liveTextSnapshot
  }

  currentDocumentSnapshot(): Pick<EditorViewSnapshot, 'textSnapshot' | 'documentSyncPoint'> | null {
    if (!this.document.session) return null
    return {
      textSnapshot: this.document.session.getTextSnapshot(),
      documentSyncPoint:
        editorBufferSession(this.document.session)?.buffer.getDocumentSyncPoint() ??
        this.detachedEditChain.point,
    }
  }

  currentDocumentEditChain(): Pick<DocumentEditChain, 'changesSince' | 'point'> & {
    changesBetween(
      base: DocumentSyncPoint,
      target: DocumentSyncPoint,
      scope: DocumentLogicalRevisionScope | null,
    ): DocumentChangesSinceSyncPoint | null
  } {
    const session = editorBufferSession(this.document.session)
    if (!session) {
      return {
        point: this.detachedEditChain.point,
        changesSince: (point, scope) => this.detachedEditChain.changesSince(point, scope),
        changesBetween: (base, target, scope) =>
          this.detachedEditChain.changesSince(base, scope, target),
      }
    }
    const publication = this.bufferPublication
    if (publication) {
      return {
        point: publication.syncPointAfter,
        changesSince: publication.changesSinceDocumentSyncPoint,
        changesBetween: (base, target, scope) =>
          session.buffer.changesBetweenDocumentSyncPoints(base, target, scope),
      }
    }
    return {
      point: session.buffer.getDocumentSyncPoint(),
      changesSince: (point, scope) => session.buffer.changesSinceDocumentSyncPoint(point, scope),
      changesBetween: (base, target, scope) =>
        session.buffer.changesBetweenDocumentSyncPoints(base, target, scope),
    }
  }

  attachAnalysis(session: DocumentSession, analysis?: EditorDocumentAnalysis | null): void {
    requireAnalysisBuffer(session, analysis)
    const buffer = editorBufferSession(session)?.buffer
    this.releaseAnalysis()
    if (analysis || !buffer) {
      this.currentAnalysis = analysis ?? null
      return
    }
    const interest = acquireEditorDocumentAnalysis({
      buffer,
      documentId: this.document.currentSessionDocumentId(),
      workScheduler: this.workScheduler,
    })
    this.analysisInterest = interest
    this.currentAnalysis = interest.analysis
  }

  releaseAnalysis(): void {
    this.analysisInterest?.dispose()
    this.analysisInterest = null
    this.currentAnalysis = null
  }

  subscribeToBufferSession(session: DocumentSession): void {
    const bufferSession = editorBufferSession(session)
    if (!bufferSession) return

    this.transactions.attach()
    // A change listener can edit again and then ask for a tracked range. Commits reach this
    // subscription at once, ahead of the views they are still queued for.
    this.detachAnchors = subscribeDocumentTransactions(bufferSession.buffer, (event) =>
      this.anchors.followTextChange(bufferSession.buffer, event),
    )
    this.detachBufferWorkScheduler = attachBufferWorkScheduler(
      bufferSession.buffer,
      this.workScheduler,
    )
    this.unsubscribeBufferChanges = bufferSession.buffer.subscribe((event) =>
      this.handleBufferChange(bufferSession, event),
    )
  }

  private handleBufferChange(session: EditorBufferSession, event: EditorTextBufferChange): void {
    if (this.document.inputSession !== session) return
    if (this.document.pristine && !isTextSessionChange(event.change)) return
    const selections = publishedSelectionForView(event.change, session.view)
    if (event.change.kind === DocumentSessionChangeKind.saveCheckpoint) {
      const change = { ...event.change, selections }
      this.hooks.withOperation((pass) => pass.record(change, 'editor.saveCheckpoint', nowMs(), {}))
      return
    }
    if (event.change.kind === DocumentSessionChangeKind.reconcile) this.hooks.acceptReconcile()
    this.bufferPublication = event
    this.transactions.deliverBufferChange(event, () => {
      try {
        const pending = this.pendingBufferChangeOptions.get(event.change.textSnapshot)
        const peer = event.sourceViewId !== session.view.viewId
        const external =
          peer ||
          event.origin === 'remote' ||
          event.origin === 'external' ||
          event.origin === 'replay'
        // Clearing or restoring history publishes a checkout without moving any anchors.
        if (
          event.revisionBefore !== event.revisionAfter &&
          event.change.kind !== DocumentSessionChangeKind.synchronize &&
          peer
        )
          session.view.acceptBufferSelections(markSelectionSetDirty(session.view.getSelections()))
        this.pendingBufferChangeOptions.delete(event.change.textSnapshot)
        const change = {
          ...event.change,
          timings: pending?.change.timings ?? event.change.timings,
          selections,
        }
        if (isTextSessionChange(change)) this.publishedBufferSnapshots.add(change.textSnapshot)
        this.hooks.applyPublishedSessionChange(
          change,
          pending?.totalName ?? 'editor.bufferChange',
          pending?.totalStart ?? nowMs(),
          publicationOptions(external, pending?.options),
        )
      } finally {
        if (this.bufferPublication === event) this.bufferPublication = null
      }
    })
  }

  disposeBufferSubscriptions(): void {
    // A paint callback may have replaced the document before the input pass flushes.
    // Drop its view updates while preserving the independently queued transactions.
    this.hooks.operation()?.discardViewChanges()
    this.transactions.detach()
    this.bufferPublication = null
    this.unsubscribeBufferChanges?.()
    this.detachAnchors?.()
    this.detachBufferWorkScheduler?.()
    this.unsubscribeBufferChanges = null
    this.detachAnchors = null
    this.detachBufferWorkScheduler = null
  }

  applySessionChange(
    change: DocumentSessionChange,
    totalName = 'editor.change',
    totalStart = nowMs(),
    options: SessionChangeOptions = {},
  ): void {
    if (!isTextSessionChange(change))
      return this.hooks.applyPublishedSessionChange(change, totalName, totalStart, options)

    // Buffer listeners run before the input handler returns. The callback may even have
    // detached the originating buffer, so check publication before consulting the new view.
    if (this.hooks.operation()?.amend(change, totalName, totalStart, options)) return
    if (this.publishedBufferSnapshots.has(change.textSnapshot)) return
    if (!editorBufferSession(this.document.inputSession))
      return this.hooks.applyPublishedSessionChange(change, totalName, totalStart, options)

    this.pendingBufferChangeOptions.set(change.textSnapshot, {
      change,
      totalName,
      totalStart,
      options,
    })
  }
}

// Several editors can attach the same session, including its view ID. A local
// write either has pending options here or amends its own operation after publish.
function publicationOptions(
  external: boolean,
  pending?: SessionChangeOptions,
): SessionChangeOptions {
  if (external) return { ...pending, textSource: TextChangeSource.external }
  return pending ?? { textSource: TextChangeSource.unclaimed }
}
