import type { Envelope } from '@singapore-editor/collab'
import { EditorDisposableStore } from '@singapore-editor/core/internals'
import { CollaborationDocument, type CollaborationDocumentOptions } from './document'
import { Presence } from './presence'
import { Session, type SessionOptions } from './session'
import { TransportRouter } from './transport-router'

/** Start a monotonic clock and return its stop function. */
export type CollaborationClock = (tick: (now: number) => void, interval: number) => () => void

export interface CollaborationSessionOptions extends CollaborationDocumentOptions {
  readonly room: string
  readonly transport?: (router: TransportRouter<Envelope>) => {
    close(): void | Promise<void>
  }
  readonly clock?: CollaborationClock | 'manual'
  readonly timing?: Partial<
    Pick<
      SessionOptions<Envelope>,
      'pulseInterval' | 'suspicionTimeout' | 'dependencyTimeout' | 'historyChunkRecords'
    >
  >
}

function intervalClock(tick: (now: number) => void, interval: number): () => void {
  // @justification Session liveness needs elapsed time even when no view is attached.
  const timer = setInterval(() => tick(performance.now()), interval)
  return () => clearInterval(timer)
}

/** Owns one participant, its clock, and its transport independently of any view. */
export class CollaborationSession {
  readonly document: CollaborationDocument
  readonly session: Session<Envelope>
  private readonly resources = new EditorDisposableStore()
  private readonly transport?: ReturnType<NonNullable<CollaborationSessionOptions['transport']>>
  private localPresence?: Presence
  private disposal?: Promise<void>
  private rejections = 0

  constructor(readonly options: CollaborationSessionOptions) {
    const { peer, room, document, timing } = options
    this.document = new CollaborationDocument(options, {
      captureOnly: true,
      onReject: (ids) => {
        if (ids.some((id) => id.actor === peer)) this.rejections++
      },
    })
    const pulseInterval = timing?.pulseInterval ?? 50
    this.session = new Session({
      peer,
      room,
      document,
      genesis: this.document.genesis,
      engine: this.document,
      send: (target, message) => router.send(target, message),
      pulseInterval,
      suspicionTimeout: timing?.suspicionTimeout ?? 1000,
      dependencyTimeout: timing?.dependencyTimeout ?? 10_000,
      historyChunkRecords: timing?.historyChunkRecords ?? 64,
    })
    const router = new TransportRouter({ room, document, peer }, this.session)
    this.resources.add({ dispose: () => this.localPresence?.dispose() })
    this.resources.add({ dispose: () => this.session.close() })
    if (options.clock !== 'manual') {
      const stop = (options.clock ?? intervalClock)((now) => this.session.tick(now), pulseInterval)
      this.resources.add({ dispose: stop })
    }
    try {
      this.transport = options.transport?.(router)
    } catch (error) {
      this.resources.dispose()
      throw error
    }
  }

  get presence(): Presence {
    return (this.localPresence ??= new Presence(
      this.options.peer,
      this.options.document,
      this.session,
    ))
  }

  /** Views track settlement independently while sharing the same authored effects. */
  get rejectionVersion(): number {
    return this.rejections
  }

  /** Release attachments before stopping the session. */
  onDispose(listener: () => void): () => void {
    const registration = this.resources.add({ dispose: listener })
    return () => this.resources.delete(registration)
  }

  /** End the local session and release its resources. Use session.leave for a graceful handoff. */
  dispose(): Promise<void> {
    return (this.disposal ??= Promise.resolve().then(async () => {
      try {
        this.resources.dispose()
      } finally {
        await this.transport?.close()
      }
    }))
  }
}
