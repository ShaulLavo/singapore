import type { PortableAbortSignal } from '@singapore-editor/core'
import {
  LspTransportClosedError,
  type LspConnectionTransportFactory,
  type LspManagedTransport,
} from './transport'
import type { LspTransportHandler } from './types'
import { captureFirstError, messageEventData, runEach } from './transportEvents'

export type LspWebSocketLike = {
  readonly readyState?: number
  send(message: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open', handler: EventListener): void
  addEventListener(type: 'message', handler: EventListener): void
  addEventListener(type: 'error', handler: EventListener): void
  addEventListener(type: 'close', handler: EventListener): void
  removeEventListener(type: 'open', handler: EventListener): void
  removeEventListener(type: 'message', handler: EventListener): void
  removeEventListener(type: 'error', handler: EventListener): void
  removeEventListener(type: 'close', handler: EventListener): void
}

export type LspWebSocketConstructor = new (
  url: string | URL,
  protocols?: string | readonly string[],
) => LspWebSocketLike

export type LspWebSocketTransportOptions = {
  readonly protocols?: string | readonly string[]
  readonly WebSocketCtor?: LspWebSocketConstructor
  /** Aborting it before the socket opens closes the socket and rejects with the abort reason. */
  readonly signal?: PortableAbortSignal
}

/** WebSocket options for a connection's factory. The signal is the connection's own. */
export type LspWebSocketFactoryOptions = Omit<LspWebSocketTransportOptions, 'signal'> & {
  readonly signal?: never
}

const WEB_SOCKET_CONNECTING = 0
const WEB_SOCKET_OPEN = 1
const WEB_SOCKET_CLOSING = 2
const WEB_SOCKET_CLOSED = 3

const mutableProtocols = (
  protocols: string | readonly string[] | undefined,
): string | string[] | undefined => {
  if (typeof protocols === 'string') return protocols
  if (!protocols) return undefined
  return [...protocols]
}

export const createWebSocketLspTransport = (
  url: string | URL,
  options: LspWebSocketTransportOptions = {},
): Promise<LspManagedTransport> => {
  const WebSocketCtor = options.WebSocketCtor ?? globalThis.WebSocket
  if (!WebSocketCtor) return Promise.reject(new Error('WebSocket is not available'))
  if (options.signal?.aborted) return Promise.reject(options.signal.reason)

  const socket = new WebSocketCtor(url, mutableProtocols(options.protocols))
  if (options.signal?.aborted) return Promise.reject(closeSocketForAbort(socket, options.signal))
  if (socket.readyState === WEB_SOCKET_OPEN)
    return Promise.resolve(new WebSocketLspTransport(socket))

  return waitForWebSocketOpen(socket, options.signal)
}

export function createWebSocketLspTransportFactory(
  route: string | URL,
  options?: LspWebSocketFactoryOptions,
): LspConnectionTransportFactory {
  return (signal) =>
    createWebSocketLspTransport(route, {
      protocols: options?.protocols,
      WebSocketCtor: options?.WebSocketCtor,
      signal,
    })
}

class WebSocketLspTransport implements LspManagedTransport {
  private readonly handlers = new Map<LspTransportHandler, number>()
  private nextRegistration = 0
  private readonly closeHandlers = new Set<(error?: unknown) => void>()
  private closed = false
  private sentCount = 0
  private receivedCount = 0

  public constructor(private readonly socket: LspWebSocketLike) {
    this.socket.addEventListener('message', this.handleMessage)
    this.socket.addEventListener('close', this.handleClose)
  }

  public send(message: string): void {
    if (this.closed || isWebSocketClosingOrClosed(this.socket)) {
      throw new Error('WebSocket LSP transport is closed')
    }
    if (!isWebSocketOpen(this.socket)) {
      throw new Error('WebSocket LSP transport is not open')
    }

    this.socket.send(message)
    this.sentCount += 1
  }

  public isClosed(): boolean {
    return this.closed || isWebSocketClosingOrClosed(this.socket)
  }

  public subscribe(handler: LspTransportHandler): void {
    if (this.handlers.has(handler)) return
    this.handlers.set(handler, ++this.nextRegistration)
  }

  public unsubscribe(handler: LspTransportHandler): void {
    this.handlers.delete(handler)
  }

  public onDidClose(handler: (error?: unknown) => void): () => void {
    this.closeHandlers.add(handler)
    return () => this.closeHandlers.delete(handler)
  }

  public close(): void {
    if (this.closed) return

    this.closed = true
    runEach([
      () => this.detachSocketListeners(),
      () => {
        if (canCloseWebSocket(this.socket)) this.socket.close()
      },
    ])
  }

  private readonly handleMessage = (event: Event): void => {
    const cutoff = this.nextRegistration
    const message = messageEventData(event)
    if (message === null) return
    this.receivedCount += 1
    for (const [handler, registration] of this.handlers) {
      if (registration > cutoff) continue
      handler(message)
    }
  }

  private readonly handleClose = (event: Event): void => {
    if (this.closed) return

    this.closed = true
    const error = new LspTransportClosedError({
      ...closeEventDetails(event),
      receivedCount: this.receivedCount,
      sentCount: this.sentCount,
    })
    const handlers = Array.from(this.closeHandlers)
    try {
      runEach(
        [() => this.detachSocketListeners()].concat(
          handlers.map((handler) => () => {
            if (this.closeHandlers.has(handler)) handler(error)
          }),
        ),
      )
    } finally {
      this.closeHandlers.clear()
    }
  }

  private detachSocketListeners(): void {
    this.handlers.clear()
    runEach([
      () => this.socket.removeEventListener('message', this.handleMessage),
      () => this.socket.removeEventListener('close', this.handleClose),
    ])
  }
}

const waitForWebSocketOpen = (
  socket: LspWebSocketLike,
  signal: PortableAbortSignal | undefined,
): Promise<LspManagedTransport> =>
  new Promise((resolve, reject) => {
    let settled = false
    const cleanup = (): { readonly error: unknown } | null =>
      captureFirstError([
        () => socket.removeEventListener('open', handleOpen),
        () => socket.removeEventListener('error', handleError),
        () => socket.removeEventListener('close', handleClose),
        () => signal?.removeEventListener('abort', handleAbort),
      ])
    const closeSocket = (): { readonly error: unknown } | null =>
      captureFirstError([
        () => {
          if (canCloseWebSocket(socket)) socket.close()
        },
      ])
    const handleAbort = (): void => {
      if (settled) return
      settled = true
      const cleanupFailure = cleanup()
      const abortReason = signal?.reason
      const closeFailure = closeSocket()
      const failure = closeFailure ?? cleanupFailure
      reject(failure ? failure.error : abortReason)
    }
    const handleOpen = (): void => {
      if (settled) return
      settled = true
      const cleanupFailure = cleanup()
      if (cleanupFailure) {
        closeSocket()
        reject(cleanupFailure.error)
        return
      }
      let transport: WebSocketLspTransport
      try {
        transport = new WebSocketLspTransport(socket)
      } catch (error) {
        closeSocket()
        reject(error)
        return
      }
      resolve(transport)
    }
    const handleError = (): void => {
      if (settled) return
      settled = true
      const cleanupFailure = cleanup()
      reject(
        cleanupFailure
          ? cleanupFailure.error
          : new Error('WebSocket LSP transport failed to connect'),
      )
    }
    const handleClose = (): void => {
      if (settled) return
      settled = true
      const cleanupFailure = cleanup()
      reject(
        cleanupFailure
          ? cleanupFailure.error
          : new Error('WebSocket LSP transport closed before opening'),
      )
    }

    socket.addEventListener('open', handleOpen)
    socket.addEventListener('error', handleError)
    socket.addEventListener('close', handleClose)
    signal?.addEventListener('abort', handleAbort)
    // The socket's own listener calls may have aborted it before that listener was in place.
    if (signal?.aborted) handleAbort()
  })

/** Closes a cancelled handshake's socket; the abort reason, or what closing threw instead. */
const closeSocketForAbort = (socket: LspWebSocketLike, signal: PortableAbortSignal): unknown => {
  try {
    if (canCloseWebSocket(socket)) socket.close()
  } catch (error) {
    return error
  }
  return signal.reason
}

const isWebSocketOpen = (socket: LspWebSocketLike): boolean =>
  socket.readyState === undefined || socket.readyState === WEB_SOCKET_OPEN

const isWebSocketClosingOrClosed = (socket: LspWebSocketLike): boolean =>
  socket.readyState === WEB_SOCKET_CLOSING || socket.readyState === WEB_SOCKET_CLOSED

const canCloseWebSocket = (socket: LspWebSocketLike): boolean =>
  socket.readyState === undefined ||
  socket.readyState === WEB_SOCKET_CONNECTING ||
  socket.readyState === WEB_SOCKET_OPEN

/** Read structurally: a socket-like adapter may dispatch a plain `Event` without close fields. */
const closeEventDetails = (event: Event) => {
  const close = event as Partial<Pick<CloseEvent, 'code' | 'reason' | 'wasClean'>>
  return {
    code: typeof close.code === 'number' ? close.code : null,
    reason: typeof close.reason === 'string' ? close.reason : '',
    wasClean: typeof close.wasClean === 'boolean' ? close.wasClean : null,
  }
}
