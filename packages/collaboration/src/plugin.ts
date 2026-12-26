import {
  createPlugin,
  selectionInput,
  type EditorViewSnapshot,
  type EditorInput,
  type EditorPlugin,
  type Editor,
  type EditorViewScope,
} from '@singapore-editor/dom'
import {
  type DocumentEditAuthor,
  type EditorTextBuffer,
  EditorDisposableStore,
} from '@singapore-editor/core'
import { subscribeDocumentTransactions } from '@singapore-editor/core/internals'
import { CollabFailure, TextbufferEngine, type Envelope } from '@singapore-editor/collab'
import {
  createPieceTableSnapshot,
  diffPieceTableSnapshots,
  materializePieceTableFullText,
  snapBatchEditRanges,
  readPieceTableTextRange,
  type PieceTableSnapshot,
  type PieceTableEdit,
  charIdAt,
  locateCharId,
} from '@singapore-editor/textbuffer'
import type { CollaborationDocument } from './document'
import type { Session } from './session'
import type { CollaborationSession } from './session-host'
import type { Presence, CharacterGap } from './presence'
import { PresenceView } from './presence-view'
import { MergeReview, type MergeReviewOptions } from './review'
import { ReviewView, reviewGutter } from './review-view'
import { SessionPhase } from './sessionPhase'
import { GapBias } from './presence'

export interface CollaborationConnection {
  readonly document: CollaborationDocument
  readonly session: Session<Envelope>
  readonly presence?: Presence
  readonly review?: MergeReview
}

export interface CollaborationPluginOptions {
  readonly host: CollaborationSession
  readonly presence?: { readonly displayName: string; readonly colour: string }
  readonly mergeReview?: MergeReviewOptions
  readonly onReady?: (connection: CollaborationConnection) => void | (() => void)
}

type BufferBinding = {
  views: number
  dispose(): void
}

type Bindings = {
  authoring?: EditorTextBuffer
  lastAuthor?: EditorTextBuffer
  presencePublisher?: symbol
  readonly buffers: WeakMap<EditorTextBuffer, BufferBinding>
  readonly afterCommit: Set<() => void>
  readonly presenceViews: Map<symbol, () => void>
}

const bindingsByHost = new WeakMap<CollaborationSession, Bindings>()
const bufferInput: EditorInput<object | null> = {
  id: 'collaboration.buffer',
  kinds: [],
  read: (_snapshot, editor) => (editor as Editor).getBufferSession()?.buffer ?? null,
}
const viewInput: EditorInput<EditorViewSnapshot> = {
  id: 'collaboration.view',
  kinds: ['content', 'viewport', 'layout'],
  read: (snapshot) => snapshot,
}

/** Bind this view to a session host that may outlive the editor. */
export function createCollaborationPlugin(options: CollaborationPluginOptions): EditorPlugin {
  return createPlugin({
    name: 'editor.collaboration',
    uses: options.mergeReview ? [reviewGutter] : undefined,
    view(scope) {
      bindView(scope, options)
    },
  })
}

function bindView(scope: EditorViewScope, options: CollaborationPluginOptions): void {
  const { host } = options
  if (host.session.status === SessionPhase.left) return
  if (!scope.view.hasDocument()) scope.editor.setText('')
  const buffer = scope.editor.getBufferSession()?.buffer
  if (!buffer) throw new TypeError('edit author requires a document')
  const bindings: Bindings = bindingsByHost.get(host) ?? {
    buffers: new WeakMap(),
    afterCommit: new Set(),
    presenceViews: new Map(),
  }
  bindingsByHost.set(host, bindings)

  const existing = bindings.buffers.get(buffer)
  const binding = existing ?? bindBuffer(host, bindings, buffer)
  const cleanups = new EditorDisposableStore()
  binding.views++
  cleanups.add({
    dispose: () => {
      if (--binding.views === 0) binding.dispose()
    },
  })
  const detach = () => cleanups.dispose()
  scope.onDispose(detach)
  cleanups.add({ dispose: host.onDispose(detach) })
  cleanups.add(
    scope.watch(bufferInput, (current) => {
      if (current !== buffer) detach()
    }),
  )

  if (!existing) {
    const before = collaborationBoundaryText(buffer.getSnapshot())
    const after = host.document.engine.text()
    buffer.reconcile(host.document.engine.snapshot().buffer, [], {
      origin: 'replay',
      edits: before === after ? [] : [{ from: 0, to: before.length, text: after }],
    })
  }
  const presence = options.presence ? host.presence : undefined
  if (presence && options.presence)
    bindPresence(scope, host, presence, options.presence, bindings, Symbol(), cleanups)
  const review = options.mergeReview
    ? bindReview(
        scope,
        host,
        options.mergeReview,
        options.presence?.displayName,
        presence,
        cleanups,
      )
    : undefined
  const cleanup = options.onReady?.({
    document: host.document,
    session: host.session,
    presence,
    review,
  })
  if (cleanup) cleanups.add({ dispose: cleanup })
}

function bindBuffer(
  host: CollaborationSession,
  bindings: Bindings,
  buffer: EditorTextBuffer,
): BufferBinding {
  const authored: Envelope[] = []
  const resources = new EditorDisposableStore()
  // The first view's scope can end while this buffer still has other bound views.
  resources.add(buffer.setEditAuthor(createAuthor(host, bindings, buffer, authored)))

  let projected = host.document.engine.snapshot().buffer
  let disposed = false
  const project = (edits?: readonly PieceTableEdit[]) => {
    if (disposed) return
    const before = buffer.getSnapshot()
    const after = host.document.engine.snapshot().buffer
    const delta = edits && before === projected ? edits : snapshotEdits(before, after)
    projected = after
    buffer.reconcile(after, [], { origin: 'remote', edits: delta })
  }
  resources.add({
    dispose: host.document.participant.subscribe(({ edits }) => {
      if (bindings.authoring === buffer) return
      if (bindings.authoring) {
        bindings.afterCommit.add(project)
        return
      }
      project(edits)
    }),
  })
  resources.add({
    dispose: subscribeDocumentTransactions(buffer, () => {
      if (!authored.length) return
      // Publish local effects only after their source buffer commits.
      for (const envelope of authored.splice(0)) host.session.submit(envelope)
      projected = buffer.getSnapshot()
      const projections = Array.from(bindings.afterCommit)
      bindings.afterCommit.clear()
      for (const update of projections) update()
    }),
  })

  const binding: BufferBinding = {
    views: 0,
    dispose() {
      disposed = true
      bindings.buffers.delete(buffer)
      bindings.afterCommit.delete(project)
      if (bindings.lastAuthor === buffer) bindings.lastAuthor = undefined
      resources.dispose()
      // A leased buffer may still show an older snapshot than the merged engine state.
      const text = collaborationBoundaryText(host.document.engine.snapshot().buffer)
      const snapshot = createPieceTableSnapshot(text)
      buffer.reconcile(snapshot, [], {
        origin: 'replay',
        edits: snapshotEdits(buffer.getSnapshot(), snapshot),
      })
    },
  }
  bindings.buffers.set(buffer, binding)
  return binding
}

function snapshotEdits(before: PieceTableSnapshot, after: PieceTableSnapshot): PieceTableEdit[] {
  const edit = diffPieceTableSnapshots(before, after)
  return edit ? [edit] : []
}

function createAuthor(
  host: CollaborationSession,
  bindings: Bindings,
  buffer: EditorTextBuffer,
  authored: Envelope[],
): DocumentEditAuthor {
  const { document } = host
  const { participant } = document
  const { peer, epoch, document: documentId } = host.options
  let settled = host.rejectionVersion
  const author: DocumentEditAuthor = (before, edits, capture) => {
    const batch = identityEdits(before, edits).filter((edit) => edit.from !== edit.to || edit.text)
    batch.sort((a, b) => b.from - a.from || b.to - a.to)
    if (bindings.lastAuthor !== buffer) participant.undoManager.seal()
    bindings.lastAuthor = buffer
    bindings.authoring = buffer
    try {
      const envelopes = participant.localBatch(
        batch.map((edit) => ({
          offset: edit.from,
          deleteCount: edit.to - edit.from,
          text: edit.text,
        })),
        { history: capture?.history !== 'skip' },
      )
      for (const envelope of envelopes) authored.push(envelope)
      return document.engine.snapshot().buffer
    } finally {
      bindings.authoring = undefined
    }
  }

  return Object.assign(author, {
    history: {
      capture: () => participant.undoManager.lastRecordedTransaction,
      settlement: () => {
        if (settled === host.rejectionVersion) return null
        settled = host.rejectionVersion
        return document.authoredEffects()
      },
      seal: () => participant.undoManager.seal(),
      identity: () => document.historyIdentity(),
      matchesIdentity: (saved) => document.matchesHistoryIdentity(saved),
      preview: (changes) => {
        if (changes.length === 0) return document.engine.snapshot().buffer
        const engine = new TextbufferEngine()
        engine.restore(document.engine.snapshot())
        const command = { actor: peer, seq: Number.MAX_SAFE_INTEGER }
        engine.apply({
          document: documentId,
          epoch,
          id: command,
          lamport: 0,
          deps: [],
          change: {
            kind: 'setEffects',
            command,
            effects: changes.flatMap(({ transaction, active }) =>
              transaction.edits.map((op) => ({ op, active })),
            ),
          },
        })
        return engine.snapshot().buffer
      },
      apply: (changes) => {
        bindings.authoring = buffer
        try {
          authored.push(participant.undoManager.setTransactions(changes))
          return document.engine.snapshot().buffer
        } finally {
          bindings.authoring = undefined
        }
      },
    } satisfies NonNullable<DocumentEditAuthor['history']>,
  })
}

function bindPresence(
  scope: EditorViewScope,
  host: CollaborationSession,
  presence: Presence,
  identity: NonNullable<CollaborationPluginOptions['presence']>,
  bindings: Bindings,
  id: symbol,
  cleanups: EditorDisposableStore,
): void {
  const view = new PresenceView(scope.view, {
    presence,
    resolver: {
      resolveGap(gap) {
        const buffer = host.document.engine.snapshot().buffer
        const left =
          gap.left === 'start' ? { offset: 0, liveness: 'deleted' } : locateCharId(buffer, gap.left)
        const right =
          gap.right === 'end' ? { offset: buffer.length } : locateCharId(buffer, gap.right)
        if (!left || !right) return
        return gap.bias === GapBias.left
          ? left.offset + Number(left.liveness === 'live')
          : right.offset
      },
    },
  })
  const container = scope.view.container
  let suspended = false
  const publish = () => {
    if (suspended || host.session.status === SessionPhase.left) return
    const focused = container.contains(container.ownerDocument.activeElement)
    if (!focused && bindings.presencePublisher && bindings.presencePublisher !== id) return
    bindings.presencePublisher = id
    const buffer = scope.editor.getBufferSession()?.getSnapshot()
    if (!buffer?.charIds) return
    const gap = (offset: number): CharacterGap => ({
      left: offset === 0 ? 'start' : charIdAt(buffer, offset - 1)!,
      right: offset === buffer.length ? 'end' : charIdAt(buffer, offset)!,
      bias: 'right',
    })
    presence.setLocalState({
      ...identity,
      epoch: host.options.epoch,
      tip: host.document.checkpoint(),
      focusedViewId: focused ? host.session.peer : null,
      selections: scope.getSelections().map(({ anchorOffset, headOffset }) => ({
        anchor: gap(anchorOffset),
        head: gap(headOffset),
      })),
    })
  }
  cleanups.add(view)
  bindings.presenceViews.set(id, publish)
  cleanups.add({
    dispose() {
      container.removeEventListener('focusin', publish)
      container.removeEventListener('focusout', publish)
      bindings.presenceViews.delete(id)
      if (bindings.presencePublisher !== id) return
      bindings.presencePublisher = undefined
      const other = bindings.presenceViews.values().next().value
      if (other) other()
      else presence.leave()
    },
  })
  cleanups.add(scope.watch(selectionInput, publish))
  const suspend = () => {
    if (bindings.presencePublisher !== id) return
    bindings.presencePublisher = undefined
    for (const other of bindings.presenceViews.values()) {
      other()
      if (bindings.presencePublisher) return
    }
    presence.setLocalState({
      ...identity,
      epoch: host.options.epoch,
      tip: host.document.checkpoint(),
      focusedViewId: null,
      selections: [],
    })
  }
  cleanups.add(
    scope.watch(viewInput, (snapshot) => {
      view.update(snapshot, 'document')
      if (suspended === Boolean(snapshot.rowsSuspended)) return
      suspended = Boolean(snapshot.rowsSuspended)
      if (suspended) suspend()
      else publish()
    }),
  )
  container.addEventListener('focusin', publish)
  container.addEventListener('focusout', publish)
}

function bindReview(
  scope: EditorViewScope,
  host: CollaborationSession,
  options: MergeReviewOptions,
  displayName: string | undefined,
  presence: Presence | undefined,
  cleanups: EditorDisposableStore,
): MergeReview {
  const peer = host.session.peer
  const review = new MergeReview(host.document, peer, options, (edit) => scope.applyEdits([edit]))
  cleanups.add(review)
  const view = new ReviewView(scope.view, review, (author) => {
    if (author === peer) return displayName ?? author
    return presence?.states.find((state) => state.peerSessionId === author)?.displayName ?? author
  })
  cleanups.add(view)
  cleanups.add(scope.watch(viewInput, (snapshot) => view.update(snapshot, 'document')))
  return review
}

function collaborationBoundaryText(snapshot: PieceTableSnapshot): string {
  return materializePieceTableFullText(snapshot)
}

// Native edits may repair one half of a surrogate pair. Identity edits must name the whole pair.
function identityEdits(
  before: PieceTableSnapshot,
  edits: readonly PieceTableEdit[],
): readonly PieceTableEdit[] {
  const groups: { from: number; to: number; edits: PieceTableEdit[] }[] = []
  for (const edit of snapBatchEditRanges(before, edits)) {
    const from = edit.from - Number(pairSeam(before, edit.from))
    const to = edit.to + Number(pairSeam(before, edit.to))
    const previous = groups.at(-1)
    if (previous && from < previous.to) {
      previous.to = Math.max(previous.to, to)
      previous.edits.push(edit)
      continue
    }
    groups.push({ from, to, edits: [edit] })
  }
  return groups.map((group) => {
    let cursor = group.from
    let text = ''
    for (const edit of group.edits) {
      text += readPieceTableTextRange(before, cursor, edit.from) + edit.text
      cursor = edit.to
    }
    text += readPieceTableTextRange(before, cursor, group.to)
    if (/[\ud800-\udfff]/u.test(text)) throw new CollabFailure('split-surrogate')
    return { from: group.from, to: group.to, text }
  })
}

function pairSeam(before: PieceTableSnapshot, offset: number): boolean {
  if (offset === 0 || offset === before.length || !before.buffers.containsSurrogates) return false
  return readPieceTableTextRange(before, offset - 1, offset + 1).codePointAt(0)! > 0xffff
}
