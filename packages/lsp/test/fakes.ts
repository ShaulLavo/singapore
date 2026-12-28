/*
 * Stand-ins for the endpoints a language server is reached through: a managed transport, a
 * browser WebSocket and a Worker. The LSP suites here and in @singapore-editor/typescript-lsp share
 * them, so every suite drives the same model of each endpoint.
 */

import type { LspManagedTransport, LspTransportHandler } from '../src/index.ts'
import type { LspWebSocketLike } from '../src/websocket.ts'
import type { LspWorkerLike } from '../src/worker.ts'

type Listener = (event: Event) => void

/** A transport that records what the client sends and delivers what the test receives. */
export class FakeTransport implements LspManagedTransport {
  public readonly sent: string[] = []
  public closed = false
  private readonly handlers = new Set<LspTransportHandler>()
  private readonly closeHandlers = new Set<(error?: unknown) => void>()
  private readonly sendWaiters = new Set<() => void>()

  public send(message: string): void {
    this.sent.push(message)
    for (const resolve of this.sendWaiters) resolve()
    this.sendWaiters.clear()
  }

  public nextSend(): Promise<void> {
    return new Promise((resolve) => this.sendWaiters.add(resolve))
  }

  public subscribe(handler: LspTransportHandler): void {
    this.handlers.add(handler)
  }

  public unsubscribe(handler: LspTransportHandler): void {
    this.handlers.delete(handler)
  }

  public onDidClose(handler: (error?: unknown) => void): () => void {
    this.closeHandlers.add(handler)
    return () => this.closeHandlers.delete(handler)
  }

  public close(): void {
    this.closed = true
    this.handlers.clear()
  }

  /** Delivers a message from the server. Objects arrive as their JSON text. */
  public receive(message: unknown): void {
    const text = typeof message === 'string' ? message : JSON.stringify(message)
    for (const handler of this.handlers) handler(text)
  }

  /** The server takes the transport away, the way a process exit or a dropped socket does. */
  public drop(error: unknown): void {
    for (const handler of Array.from(this.closeHandlers)) handler(error)
  }
}

/** A browser WebSocket that opens, receives and drops only when the test says so. */
export class FakeWebSocket implements LspWebSocketLike {
  public static readonly instances: FakeWebSocket[] = []
  public readonly sent: string[] = []
  public readyState = 0
  private readonly listeners = new ListenerSets()

  public constructor(
    public readonly url: string | URL,
    public readonly protocols?: string | readonly string[],
  ) {
    FakeWebSocket.instances.push(this)
  }

  /** Throws like a native socket does when it is not open. */
  public send(message: string): void {
    if (this.readyState !== 1) throw new Error(`native send called in state ${this.readyState}`)

    this.sent.push(message)
  }

  public close(): void {
    this.readyState = 3
    this.listeners.dispatch(new Event('close'))
  }

  public addEventListener(type: string, handler: Listener): void {
    this.listeners.for(type).add(handler)
  }

  public removeEventListener(type: string, handler: Listener): void {
    this.listeners.for(type).delete(handler)
  }

  public open(): void {
    this.readyState = 1
    this.listeners.dispatch(new Event('open'))
  }

  /** Delivers a message from the server. Objects arrive as their JSON text, as on the wire. */
  public receive(message: unknown): void {
    this.receiveFrame(typeof message === 'string' ? message : JSON.stringify(message))
  }

  /** Delivers `data` exactly as given, for tests of how the transport reads frames. */
  public receiveFrame(data: unknown): void {
    this.listeners.dispatch(new MessageEvent('message', { data }))
  }

  /** What a browser dispatches when the server or the network ends the socket. */
  public drop(code: number, reason = ''): void {
    this.readyState = 3
    this.listeners.dispatch(new CloseEvent('close', { code, reason, wasClean: false }))
  }

  public listenerCount(type: string): number {
    return this.listeners.for(type).size
  }
}

/** A Worker that records posted messages and delivers what the test receives, as is. */
export class FakeWorker implements LspWorkerLike {
  public readonly sent: unknown[] = []
  public terminated = false
  private readonly listeners = new ListenerSets()

  public postMessage(message: unknown): void {
    this.sent.push(message)
  }

  public addEventListener(type: string, handler: Listener): void {
    this.listeners.for(type).add(handler)
  }

  public removeEventListener(type: string, handler: Listener): void {
    this.listeners.for(type).delete(handler)
  }

  public terminate(): void {
    this.terminated = true
  }

  public receive(message: unknown): void {
    this.listeners.dispatch(new MessageEvent('message', { data: message }))
  }

  public fail(message: string): void {
    this.listeners.dispatch(errorEvent(message))
  }

  public listenerCount(type: string): number {
    return this.listeners.for(type).size
  }
}

class ListenerSets {
  private readonly byType = new Map<string, Set<Listener>>()

  public for(type: string): Set<Listener> {
    let listeners = this.byType.get(type)
    if (listeners) return listeners

    listeners = new Set()
    this.byType.set(type, listeners)
    return listeners
  }

  public dispatch(event: Event): void {
    for (const listener of this.for(event.type)) listener(event)
  }
}

/** An `error` event, built by hand where the environment has no ErrorEvent. */
function errorEvent(message: string): Event {
  if (typeof ErrorEvent !== 'undefined') return new ErrorEvent('error', { message })
  return { type: 'error', message } as ErrorEvent
}
