import type { Envelope } from '@singapore-editor/collab'
import type { EditEnvelope } from './protocol'
import type { TransportRouter } from './transport-router'

/** Connect local peers with asynchronous delivery and the same routing as network transports. */
export class InMemoryTransport<E extends EditEnvelope = Envelope> {
  private readonly peers = new Map<string, TransportRouter<E>>()

  connect(router: TransportRouter<E>): { close(): void } {
    const { peer, room, document } = router.identity
    if (this.peers.has(peer)) throw new TypeError('The peer is already connected')
    if (this.peers.size >= 8) throw new RangeError('A session supports up to eight peers')
    for (const other of this.peers.values()) {
      if (other.identity.room !== room || other.identity.document !== document)
        throw new TypeError('In-memory peers must belong to the same room and document')
    }
    this.peers.set(peer, router)
    for (const other of this.peers.values()) {
      if (other === router) continue
      this.link(router, other)
      this.link(other, router)
    }
    return {
      close: () => {
        if (this.peers.get(peer) !== router) return
        this.peers.delete(peer)
        for (const [id, other] of this.peers) {
          other.remove(peer, 'memory')
          router.remove(id, 'memory')
        }
      },
    }
  }

  private link(from: TransportRouter<E>, to: TransportRouter<E>): void {
    const sender = from.identity.peer
    const recipient = to.identity.peer
    from.add(recipient, 'memory', (message) => {
      const packet = structuredClone(message)
      void Promise.resolve().then(() => {
        if (this.peers.get(sender) !== from || this.peers.get(recipient) !== to) return
        to.receive(sender, packet)
      })
    })
  }
}
