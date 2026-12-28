import './collaboration.css'
import { createSplitPane } from '@shaulavo/workbench/split'
import { Editor } from '@singapore-editor/dom'
import { CollaborationSession } from '@singapore-editor/collaboration'
import { createCollaborationPlugin } from '@singapore-editor/collaboration/editor'
import {
  BroadcastTransport,
  WebRTCTransport,
  type BroadcastTransportOptions,
  type WebRTCTransportOptions,
} from '@singapore-editor/collaboration/browser-transports'
import {
  RoomCrypto,
  WebSocketSignaling,
  createRoomInvitation,
} from '@singapore-editor/collaboration/transports'
import { createTreeSitterReviewSyntax } from '@singapore-editor/collaboration/tree-sitter'
import type { Envelope } from '@singapore-editor/collab'
import { resolveTreeSitterLanguageContribution } from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'
import { typeScript } from '@singapore-editor/tree-sitter-languages/typescript'
import { lexicalPreview } from './lexicalPreview.ts'

const form = document.querySelector<HTMLFormElement>('#configuration')!
const signaling = document.querySelector<HTMLInputElement>('#signaling')!
const admission = document.querySelector<HTMLInputElement>('#admission')!
const ice = document.querySelector<HTMLTextAreaElement>('#ice')!
const policy = document.querySelector<HTMLSelectElement>('#policy')!
const invitation = document.querySelector<HTMLInputElement>('#invitation')!
const status = document.querySelector<HTMLParagraphElement>('#status')!
const peers = document.querySelector<HTMLElement>('#peers')!
const start = document.querySelector<HTMLButtonElement>('#start')!
const initialText =
  '// Type together. Undo changes only your own edits.\nconst message = "Hello, peers";\n'
const fragment = new URLSearchParams(location.hash.slice(1))
const linked = fragment.has('room') && fragment.has('secret')
if (linked) start.textContent = 'Join session'

const mounted: (() => Promise<void>)[] = []
const connections = new Set<CollaborationSession>()
const failures = new Map<string, string>()
const readyStatus = 'Session ready. Share the invitation link to add peers.'
const connectingStatus = 'Connecting peers…'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'The connection failed.'
}

function report(error: unknown): void {
  status.textContent = errorText(error)
}

function refreshStatus(): void {
  const failure = [...failures.values()].at(-1)
  if (failure !== undefined) {
    status.textContent = failure
    return
  }
  const active = [...connections].filter(({ session }) => session.status !== 'left')
  if (!active.length) return
  status.textContent = active.every(({ session }) => session.status === 'stable')
    ? readyStatus
    : connectingStatus
}

function connectTransports(
  broadcastOptions: BroadcastTransportOptions<Envelope>,
  rtcOptions?: WebRTCTransportOptions<Envelope>,
): { close(): Promise<void> } {
  const broadcast = new BroadcastTransport(broadcastOptions)
  const closeBroadcast = () => broadcast.close().catch(report)
  try {
    const rtc = rtcOptions ? new WebRTCTransport(rtcOptions) : undefined
    return {
      async close() {
        await Promise.all([closeBroadcast(), rtc?.close().catch(report)])
      },
    }
  } catch (error) {
    void closeBroadcast()
    throw error
  }
}

async function mountPeer(
  panel: HTMLElement,
  name: string,
  room: string,
  secret: string,
  urls: readonly string[],
  signalingProtocols: readonly string[],
  iceServers: readonly RTCIceServer[],
  transportPolicy: RTCIceTransportPolicy,
): Promise<void> {
  const peer = crypto.randomUUID()
  const displayName = `${name} · ${peer.slice(0, 8)}`
  let connection: CollaborationSession | undefined
  const failureKeys = new Set<string>()
  const clearFailures = () => {
    for (const key of failureKeys) failures.delete(key)
    failureKeys.clear()
    refreshStatus()
  }
  const transportStatus = (transport: string) => ({
    onError(error: unknown, target = '', direction = '') {
      if (connection?.session.status === 'left') return
      const key = `${peer}/${transport}/${target}/${direction}`
      failureKeys.add(key)
      failures.delete(key)
      failures.set(key, errorText(error))
      refreshStatus()
    },
    onRecovery(target = '', direction = '') {
      const key = `${peer}/${transport}/${target}/${direction}`
      failureKeys.delete(key)
      failures.delete(key)
      refreshStatus()
    },
  })
  const rtcStatus = transportStatus('webrtc')
  const signalingClient = urls.length
    ? new WebSocketSignaling({
        urls,
        room,
        credentials: { protocols: () => signalingProtocols },
        reconnectInterval: 1000,
        ...transportStatus('signaling'),
      })
    : undefined
  const cleanups: (() => void | Promise<void>)[] = []
  const dispose = async () => {
    const pending = cleanups.splice(0)
    pending.reverse()
    await Promise.allSettled(pending.map((cleanup) => Promise.resolve().then(cleanup)))
    clearFailures()
  }
  mounted.push(dispose)
  if (signalingClient) cleanups.push(() => signalingClient.close())
  try {
    const roomCrypto = await RoomCrypto.create(room, peer, secret)
    panel.className = 'peer'
    const header = document.createElement('div')
    header.className = 'peer-header'
    const label = document.createElement('strong')
    label.textContent = displayName
    const state = document.createElement('span')
    const leave = document.createElement('button')
    leave.textContent = 'Leave session'
    const element = document.createElement('div')
    element.className = 'peer-editor'
    element.setAttribute('aria-label', `${name} editor`)
    header.append(label, state, leave)
    panel.append(header, element)
    const syntax = createTreeSitterReviewSyntax({
      languageId: 'typescript',
      languages: [
        await resolveTreeSitterLanguageContribution(
          TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === 'typescript')!,
        ),
      ],
    })
    cleanups.push(() => syntax.dispose())
    const host = new CollaborationSession({
      peer,
      room,
      document: 'example-document',
      epoch: room,
      text: initialText,
      transport: (router) =>
        connectTransports(
          {
            router,
            crypto: roomCrypto,
            heartbeatInterval: 500,
            peerTimeout: 2000,
            ...transportStatus('broadcast'),
          },
          signalingClient
            ? {
                router,
                crypto: roomCrypto,
                signaling: signalingClient,
                iceServers,
                transportPolicy,
                credentials: {},
                announceInterval: 1000,
                connectionTimeout: 10_000,
                ...rtcStatus,
                onPeerLeft: rtcStatus.onRecovery,
              }
            : undefined,
        ),
    })
    connection = host
    cleanups.push(() => host.dispose())
    const editor = new Editor(element, {
      defaultText: initialText,
      languageId: 'typescript',
      theme: { type: 'dark' },
      wordWrap: true,
      plugins: [
        lexicalPreview,
        typeScript(),
        createCollaborationPlugin({
          host,
          presence: { displayName, colour: name === 'Peer one' ? '#a8ddc4' : '#e8be82' },
          mergeReview: { syntax, onError: report },
        }),
      ],
    })
    connections.add(host)
    cleanups.push(() => {
      connections.delete(host)
      editor.dispose()
    })
    const { session } = host
    // @justification Session roles change outside editor events; this small status clock
    // is cleared on departure and page teardown.
    const timer = setInterval(() => {
      const role = session.isHost ? 'Ordering host' : 'Participant'
      state.textContent =
        session.status === 'stable' ? `${role} · ${session.members.size} peers` : session.status
      refreshStatus()
      if (session.status !== 'left') return
      clearInterval(timer)
      clearFailures()
      editor.update({ plugins: [] })
      leave.disabled = true
      void host.dispose().catch(report)
    }, 100)
    leave.addEventListener('click', () => {
      const others = [...session.members].filter((id) => id !== peer)
      others.sort()
      const successor = others[0]
      session.leave(session.isHost ? successor : undefined)
      leave.disabled = true
    })
    cleanups.push(() => clearInterval(timer))
  } catch (error) {
    await dispose()
    const index = mounted.indexOf(dispose)
    if (index >= 0) mounted.splice(index, 1)
    throw error
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault()
  void begin().catch((error) => {
    start.disabled = false
    report(error)
  })
})

async function begin(): Promise<void> {
  start.disabled = true
  const servers: unknown = JSON.parse(ice.value)
  if (
    !Array.isArray(servers) ||
    servers.some((server) => !server || typeof server !== 'object' || !('urls' in server))
  )
    throw new TypeError('ICE servers must be an array of objects with urls')
  const urls = signaling.value.split(/\s+/).filter(Boolean)
  if (urls.length && !admission.value.trim())
    throw new TypeError('Enter your member’s broker token to use WebRTC')
  const signalingProtocols = admission.value.trim() ? [admission.value.trim()] : []
  const identity = linked
    ? { room: fragment.get('room')!, secret: fragment.get('secret')! }
    : createRoomInvitation()
  const hash = new URLSearchParams(identity).toString()
  history.replaceState(null, '', `#${hash}`)
  invitation.value = location.href
  status.textContent = connectingStatus
  try {
    const first = document.createElement('article')
    const second = document.createElement('article')
    const narrow = matchMedia('(max-width: 800px)')
    const split = createSplitPane({
      first,
      second,
      label: 'Resize collaboration panes',
      axis: narrow.matches ? 'vertical' : 'horizontal',
    })
    const orient = () => split.setAxis(narrow.matches ? 'vertical' : 'horizontal')
    narrow.addEventListener('change', orient)
    peers.append(split)
    mounted.push(async () => {
      narrow.removeEventListener('change', orient)
      split.remove()
    })
    await mountPeer(
      first,
      'Peer one',
      identity.room,
      identity.secret,
      urls,
      signalingProtocols,
      servers,
      policy.value as RTCIceTransportPolicy,
    )
    await mountPeer(
      second,
      'Peer two',
      identity.room,
      identity.secret,
      urls,
      signalingProtocols,
      servers,
      policy.value as RTCIceTransportPolicy,
    )
    refreshStatus()
  } catch (error) {
    await close()
    throw error
  }
}

async function close(): Promise<void> {
  await Promise.allSettled(mounted.splice(0).map((dispose) => dispose()))
}
window.addEventListener('pagehide', () => {
  void close()
})
