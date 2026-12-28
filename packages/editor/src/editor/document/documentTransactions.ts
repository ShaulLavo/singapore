import { subscribeDocumentTransactions } from '@singapore-editor/core/internals'
import {
  EditorEventSource,
  type DocumentSession,
  type EditorTextTransaction,
  type EditorBufferSession,
  type EditorTextBufferChange,
  type EditorDisposable,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'
import { editorBufferSession, type EditorDocumentController } from '../documentController'
import { pieceTableSnapshotsHaveSameText } from '@singapore-editor/textbuffer'

type PendingTextTransaction = {
  readonly attachment: TransactionAttachment
  readonly event: EditorTextTransaction
  ready: boolean
}

type TransactionAttachment = {
  readonly session: EditorBufferSession
  readonly pending: Set<PendingTextTransaction>
  readonly pendingByChange: Map<EditorTextBufferChange, PendingTextTransaction>
  readonly unsubscribe: () => void
}

export type ReplacementTransactionBefore = Pick<
  EditorTextTransaction,
  'snapshotBefore' | 'textSnapshotBefore' | 'revisionBefore' | 'sourceViewId'
>

export class EditorDocumentTransactions {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly isDisposed: () => boolean,
  ) {}

  private transactionAttachment: TransactionAttachment | null = null

  private readonly transactionListeners = new EditorEventSource<EditorTextTransaction>({
    action: 'editor.transaction_listener_failed',
  })

  private readonly pendingTransactions: PendingTextTransaction[] = []

  private publishingTransactions = false

  private transactionPublicationDepth = 0

  private flushTransactions(): void {
    if (this.isDisposed() || this.publishingTransactions || this.transactionPublicationDepth > 0)
      return
    this.publishingTransactions = true
    try {
      while (this.pendingTransactions[0]?.ready) {
        const transaction = this.pendingTransactions.shift()!
        transaction.attachment.pending.delete(transaction)
        this.transactionListeners.fire(transaction.event)
      }
    } finally {
      this.publishingTransactions = false
    }
  }

  hold<T>(run: () => T): T {
    this.transactionPublicationDepth++
    try {
      return run()
    } finally {
      this.transactionPublicationDepth--
      this.flushTransactions()
    }
  }

  detach(): void {
    const attachment = this.transactionAttachment
    if (!attachment) return
    this.transactionAttachment = null
    attachment.unsubscribe()
    // The commits remain authored when their attachment's view delivery is superseded.
    for (const transaction of attachment.pending) transaction.ready = true
    attachment.pending.clear()
    attachment.pendingByChange.clear()
  }

  attach(): void {
    if (this.isDisposed() || this.transactionAttachment || this.transactionListeners.size === 0)
      return
    const session = editorBufferSession(this.document.inputSession)
    if (!session) return
    const attachment: TransactionAttachment = {
      session,
      pending: new Set(),
      pendingByChange: new Map(),
      unsubscribe: subscribeDocumentTransactions(session.buffer, (event) => {
        if (
          this.transactionAttachment !== attachment ||
          this.document.inputSession !== session ||
          event.revisionAfter === event.revisionBefore ||
          event.change.kind === DocumentSessionChangeKind.reconcile
        )
          return
        const pending: PendingTextTransaction = {
          attachment,
          ready: false,
          event: {
            snapshotBefore: event.textSnapshotBefore.snapshot,
            snapshotAfter: event.change.snapshot,
            textSnapshotBefore: event.textSnapshotBefore,
            edits: event.change.edits,
            origin: event.origin,
            sourceViewId: event.sourceViewId,
            author: event.author,
            revisionBefore: event.revisionBefore,
            revisionAfter: event.revisionAfter,
          },
        }
        attachment.pending.add(pending)
        attachment.pendingByChange.set(event, pending)
        this.pendingTransactions.push(pending)
      }),
    }
    this.transactionAttachment = attachment
  }

  queueReplacement(
    before: ReplacementTransactionBefore | undefined,
    session: DocumentSession,
    text: string,
  ): (() => void) | null {
    if (!before) return null
    const next = editorBufferSession(session)
    if (!next || pieceTableSnapshotsHaveSameText(before.snapshotBefore, next.getSnapshot()))
      return null
    this.attach()
    const attachment = this.transactionAttachment
    if (!attachment || attachment.session !== next) return null
    const pending: PendingTextTransaction = {
      attachment,
      ready: false,
      event: {
        ...before,
        snapshotAfter: next.getSnapshot(),
        edits: [{ from: 0, to: before.textSnapshotBefore.length, text }],
        origin: 'local',
        revisionAfter: next.buffer.getRevision(),
      },
    }
    attachment.pending.add(pending)
    this.pendingTransactions.push(pending)
    return () => {
      pending.ready = true
    }
  }

  /** Each logical edit, before view updates can coalesce it. The registration survives document swaps. */
  onDidTransaction(listener: (event: EditorTextTransaction) => void): EditorDisposable {
    if (this.isDisposed()) return { dispose() {} }
    const subscription = this.transactionListeners.subscribe(listener)
    this.attach()
    return {
      dispose: () => {
        subscription.dispose()
        if (this.transactionListeners.size > 0) return
        this.detach()
        this.pendingTransactions.length = 0
      },
    }
  }
  captureReplacement(): ReplacementTransactionBefore | undefined {
    if (this.transactionListeners.size === 0) return undefined
    const previous = editorBufferSession(this.document.session)
    if (!previous) return undefined
    return {
      snapshotBefore: previous.getSnapshot(),
      textSnapshotBefore: previous.getTextSnapshot(),
      revisionBefore: previous.buffer.getRevision(),
      sourceViewId: previous.view.viewId,
    }
  }

  deliverBufferChange(event: EditorTextBufferChange, updateView: () => void): void {
    const attachment = this.transactionAttachment
    this.hold(() => {
      try {
        updateView()
      } finally {
        const transaction = attachment?.pendingByChange.get(event)
        if (transaction) transaction.ready = true
        attachment?.pendingByChange.delete(event)
      }
    })
  }

  dispose(): void {
    this.transactionListeners.clear()
    this.detach()
    this.pendingTransactions.length = 0
  }
}
