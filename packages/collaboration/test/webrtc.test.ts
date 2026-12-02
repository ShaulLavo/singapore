import { expect, test, vi } from 'vitest'
import { createRoomInvitation, RoomCrypto, type SealedPacket } from '../src/room-crypto'
import type { EditEnvelope } from '../src/protocol'
import { TransportRouter } from '../src/transport-router'
import { WebRTCTransport, type WebRTCTransportOptions } from '../src/webrtc-transport'

/** An RTCPeerConnection that answers every offer with the offering peer's name as its SDP. */
class AnsweringConnection extends EventTarget {
  iceGatheringState: RTCIceGatheringState = 'complete'
  signalingState: RTCSignalingState = 'stable'
  ondatachannel = null
  onconnectionstatechange = null
  peer = ''
  localDescription: { toJSON: () => RTCSessionDescriptionInit } | null = null
  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.peer = description.sdp!
  }
  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: this.peer }
  }
  async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.localDescription = { toJSON: () => description }
  }
  close() {}
}

/**
 * Peer `z`'s transport with signaling the test drives: `deliver` hands it a sealed packet and
 * `publications` collects every packet it sends back.
 */
function signaledTransport(
  room: string,
  crypto: RoomCrypto,
  credentials: WebRTCTransportOptions<EditEnvelope>['credentials'],
) {
  const publications: SealedPacket[] = []
  let receive: (packet: unknown) => void = () => {}
  const onError = vi.fn()
  const transport = new WebRTCTransport({
    router: new TransportRouter(
      { room, peer: 'z', document: 'document' },
      { connect() {}, disconnect() {}, receive() {} },
    ),
    crypto,
    signaling: {
      start(handler) {
        receive = handler
      },
      publish(packet) {
        publications.push(packet)
      },
      close() {},
    },
    iceServers: [],
    transportPolicy: 'all',
    credentials,
    announceInterval: 1000,
    connectionTimeout: 5000,
    onError,
  })
  return { transport, publications, onError, deliver: (packet: unknown) => receive(packet) }
}

for (const delay of ['credentials', 'ice'] as const) {
  test(`another peer can answer while ${delay} are stalled`, async () => {
    const { room, secret } = createRoomInvitation()
    const local = await RoomCrypto.create(room, 'z', secret)
    const slow = await RoomCrypto.create(room, 'a', secret)
    const fast = await RoomCrypto.create(room, 'b', secret)
    let release: (servers: readonly RTCIceServer[]) => void = () => {}
    const credentials = new Promise<readonly RTCIceServer[]>((resolve) => {
      release = resolve
    })
    const created: Connection[] = []
    class Connection extends AnsweringConnection {
      constructor() {
        super()
        created.push(this)
      }
      override async setRemoteDescription(description: RTCSessionDescriptionInit) {
        expect(Object.keys(description)).toEqual(['type', 'sdp'])
        this.peer = description.sdp!
        if (delay === 'ice' && this.peer === 'a') this.iceGatheringState = 'gathering'
      }
    }
    vi.stubGlobal('RTCPeerConnection', Connection)
    let slowCredentialCalls = 0
    const { transport, publications, onError, deliver } = signaledTransport(room, local, {
      turn: (peer) => {
        if (peer === 'a') slowCredentialCalls++
        return delay === 'credentials' && peer === 'a' && slowCredentialCalls === 1
          ? credentials
          : Promise.resolve([])
      },
    })
    try {
      deliver(
        await slow.seal('slow-generation', {
          type: 'offer',
          document: 'document',
          to: 'z',
          description: {
            type: 'offer',
            sdp: 'a',
            ...(delay === 'credentials' ? { padding: 'ignored'.repeat(1024) } : {}),
          },
        }),
      )
      if (delay === 'ice')
        await expect
          .poll(() =>
            created.some(
              (connection) =>
                connection.peer === 'a' && connection.iceGatheringState === 'gathering',
            ),
          )
          .toBe(true)
      deliver(
        await fast.seal('fast-generation', {
          type: 'offer',
          document: 'document',
          to: 'z',
          description: { type: 'offer', sdp: 'b' },
        }),
      )
      await expect
        .poll(() => publications.some((packet) => packet.generation === 'fast-generation'), {
          timeout: 500,
        })
        .toBe(true)
      const reply = publications.find((packet) => packet.generation === 'fast-generation')!
      expect((await fast.open(reply))?.payload).toMatchObject({ type: 'answer', to: 'b' })
      expect(publications.some((packet) => packet.generation === 'slow-generation')).toBe(false)
      deliver(
        await slow.seal('replacement-generation', {
          type: 'offer',
          document: 'document',
          to: 'z',
          description: { type: 'offer', sdp: 'a2' },
        }),
      )
      await expect
        .poll(() => publications.some((packet) => packet.generation === 'replacement-generation'), {
          timeout: 500,
        })
        .toBe(true)
      release([])
      expect(publications.some((packet) => packet.generation === 'slow-generation')).toBe(false)
      expect(onError).not.toHaveBeenCalled()
    } finally {
      release([])
      for (const connection of created) {
        connection.iceGatheringState = 'complete'
        connection.dispatchEvent(new Event('icegatheringstatechange'))
      }
      await transport.close()
      vi.unstubAllGlobals()
    }
  })
}

test('a stalled member cannot spend another member handshake byte share', async () => {
  const { room, secret } = createRoomInvitation()
  const local = await RoomCrypto.create(room, 'z', secret)
  const slow = await RoomCrypto.create(room, 'a', secret)
  const fast = await RoomCrypto.create(room, 'b', secret)
  const opened = vi.spyOn(local, 'open')
  let release: () => void = () => {}
  const stalled = new Promise<void>((resolve) => {
    release = resolve
  })
  class Connection extends AnsweringConnection {
    override async setRemoteDescription(description: RTCSessionDescriptionInit) {
      this.peer = description.sdp![0]!
      if (this.peer === 'a') await stalled
    }
  }
  vi.stubGlobal('RTCPeerConnection', Connection)
  const { transport, publications, onError, deliver } = signaledTransport(room, local, {})
  try {
    for (let index = 0; index < 8; index++) {
      deliver(
        await slow.seal(`slow-${index}`, {
          type: 'offer',
          document: 'document',
          to: 'z',
          description: { type: 'offer', sdp: 'a'.repeat(256 * 1024) },
        }),
      )
      await expect.poll(() => opened.mock.calls.length).toBe(index + 1)
      await opened.mock.results[index]!.value
    }
    deliver(
      await fast.seal('fast', {
        type: 'offer',
        document: 'document',
        to: 'z',
        description: { type: 'offer', sdp: 'b'.repeat(256 * 1024) },
      }),
    )
    await expect
      .poll(() => publications.some((packet) => packet.generation === 'fast'), { timeout: 1000 })
      .toBe(true)
    expect(
      (await fast.open(publications.find((packet) => packet.generation === 'fast')!))?.payload,
    ).toMatchObject({ type: 'answer', to: 'b' })
    expect(onError).not.toHaveBeenCalled()
  } finally {
    release()
    await transport.close()
    vi.unstubAllGlobals()
  }
})
