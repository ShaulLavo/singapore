import type { Envelope } from '@singapore-editor/collab'
import { CollaborationSession, MergeReviewDetector } from '@singapore-editor/collaboration'
import {
  InMemoryTransport,
  WebSocketSignaling,
  type WebSocketSignalingOptions,
} from '@singapore-editor/collaboration/transports'
import type { PortableAbortSignal } from '@singapore-editor/core'

if (Reflect.has(globalThis, 'document')) throw new Error('Run this probe without a DOM')
if (typeof MergeReviewDetector !== 'function') throw new Error('Merge review is unavailable')

const clock = new Set<(now: number) => void>()
const transport = new InMemoryTransport<Envelope>()
const peer = (id: string) =>
  new CollaborationSession({
    peer: id,
    room: 'headless',
    document: 'probe',
    epoch: '1',
    text: 'seed',
    clock(tick) {
      clock.add(tick)
      return () => clock.delete(tick)
    },
    transport: (router) => transport.connect(router),
  })

const first = peer('first')
const second = peer('second')
try {
  const edit = second.document.participant.local({ offset: 4, deleteCount: 0, text: ' 😀' })
  second.session.submit(edit)
  for (let now = 50; now <= 1000 && second.session.pending.size > 0; now += 50) {
    for (const tick of clock) tick(now)
    await Promise.resolve()
  }
  if (first.document.engine.text() !== 'seed 😀' || second.document.engine.text() !== 'seed 😀')
    throw new Error('The edit did not reach both peers')
  if (second.session.pending.size || second.document.participant.hasPending())
    throw new Error('The edit was not confirmed')
} finally {
  await Promise.all([first.dispose(), second.dispose()])
}
if (clock.size) throw new Error('Session disposal did not stop the clock')

let signal: PortableAbortSignal | undefined
const signalingOptions: WebSocketSignalingOptions = {
  urls: ['ws://localhost'],
  room: 'headless',
  credentials: {
    protocols(cancellation) {
      signal = cancellation
      return new Promise(() => {})
    },
  },
  reconnectInterval: 100,
  onError(error) {
    throw error
  },
}
const signaling = new WebSocketSignaling(signalingOptions)
signaling.start(
  () => {},
  () => {},
)
signaling.close()
if (!signal?.aborted) throw new Error('Closing signaling did not cancel credential lookup')
