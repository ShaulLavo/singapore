import { describe, expect, it } from 'vitest'

import {
  LspClient,
  LspTransportClosedError,
  type LspManagedTransport,
  type LspTransportHandler,
} from '../src/index.ts'
import { createStdioLspTransport, encodeLspFrame } from '../src/stdio.ts'
import { createWebSocketLspTransport, type LspWebSocketLike } from '../src/websocket.ts'
import { createWorkerLspTransport, type LspWorkerLike } from '../src/worker.ts'

type Listener = (event: Event) => void

class FakeWebSocket implements LspWebSocketLike {
  public static readonly instances: FakeWebSocket[] = []
  public readonly sent: string[] = []
  public readyState = 0
  private readonly listeners = new Map<string, Set<Listener>>()

  public constructor(
    public readonly url: string | URL,
    public readonly protocols?: string | readonly string[],
  ) {
    FakeWebSocket.instances.push(this)
  }

  public send(message: string): void {
    if (this.readyState !== 1) throw new Error(`native send called in state ${this.readyState}`)

    this.sent.push(message)
  }

  public close(): void {
    this.readyState = 3
    this.emit('close')
  }

  public addEventListener(type: string, handler: Listener): void {
    this.listenersFor(type).add(handler)
  }

  public removeEventListener(type: string, handler: Listener): void {
    this.listenersFor(type).delete(handler)
  }

  public open(): void {
    this.readyState = 1
    this.emit('open')
  }

  public receive(message: unknown): void {
    this.emit('message', message)
  }

  /** What a browser dispatches when the server or the network ends the socket. */
  public drop(code: number, reason = ''): void {
    this.readyState = 3
    const event = new CloseEvent('close', { code, reason, wasClean: false })
    for (const listener of this.listenersFor('close')) listener(event)
  }

  public listenerCount(type: string): number {
    return this.listenersFor(type).size
  }

  private emit(type: string, data?: unknown): void {
    const event = data === undefined ? new Event(type) : new MessageEvent(type, { data })
    for (const listener of this.listenersFor(type)) listener(event)
  }

  private listenersFor(type: string): Set<Listener> {
    let listeners = this.listeners.get(type)
    if (listeners) return listeners

    listeners = new Set()
    this.listeners.set(type, listeners)
    return listeners
  }
}

class FakeWorker implements LspWorkerLike {
  public readonly sent: unknown[] = []
  public terminated = false
  private readonly listeners = new Map<string, Set<Listener>>()

  public postMessage(message: unknown): void {
    this.sent.push(message)
  }

  public addEventListener(type: string, handler: Listener): void {
    this.listenersFor(type).add(handler)
  }

  public removeEventListener(type: string, handler: Listener): void {
    this.listenersFor(type).delete(handler)
  }

  public terminate(): void {
    this.terminated = true
  }

  public receive(message: unknown): void {
    const event = new MessageEvent('message', { data: message })
    for (const listener of this.listenersFor('message')) listener(event)
  }

  public fail(message: string): void {
    const event = new ErrorEvent('error', { message })
    for (const listener of this.listenersFor('error')) listener(event)
  }

  public listenerCount(type: string): number {
    return this.listenersFor(type).size
  }

  private listenersFor(type: string): Set<Listener> {
    let listeners = this.listeners.get(type)
    if (listeners) return listeners

    listeners = new Set()
    this.listeners.set(type, listeners)
    return listeners
  }
}

describe('WebSocket LSP transport', () => {
  it.each([2, 3])(
    'reports physical state %i closed before the close event while sends remain failures',
    async (state) => {
      const pending = createWebSocketLspTransport('ws://fixture', { WebSocketCtor: FakeWebSocket })
      const socket = FakeWebSocket.instances.at(-1)!
      socket.open()
      const transport = await pending
      expect(transport.isClosed?.()).toBe(false)
      socket.readyState = state
      expect(transport.isClosed?.()).toBe(true)
      expect(() => transport.send('{"method":"textDocument/didChange"}')).toThrow('closed')
      transport.close()
    },
  )
  it('waits for the socket to open, then sends and receives JSON strings', async () => {
    FakeWebSocket.instances.length = 0
    const promise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: FakeWebSocket,
      protocols: 'lsp',
    })
    const socket = FakeWebSocket.instances[0]
    if (!socket) throw new Error('missing socket')

    socket.open()
    const transport = await promise
    const received: string[] = []
    transport.subscribe((message) => received.push(message))

    transport.send('{"method":"initialize"}')
    socket.receive('{"result":true}')

    expect(socket.url).toBe('ws://localhost:3000')
    expect(socket.protocols).toBe('lsp')
    expect(socket.sent).toEqual(['{"method":"initialize"}'])
    expect(received).toEqual(['{"result":true}'])
  })

  it('closes a socket that has not opened when its signal is aborted', async () => {
    FakeWebSocket.instances.length = 0
    const controller = new AbortController()
    const promise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: FakeWebSocket,
      signal: controller.signal,
    })
    const socket = FakeWebSocket.instances[0]!
    const reason = new Error('connection closed')

    controller.abort(reason)

    await expect(promise).rejects.toBe(reason)
    expect(socket.readyState).toBe(3)
    for (const type of ['open', 'error', 'close', 'message']) {
      expect(socket.listenerCount(type)).toBe(0)
    }
  })

  it('cancels a handshake whose signal aborts while the socket is being built', async () => {
    FakeWebSocket.instances.length = 0
    const controller = new AbortController()
    const reason = new Error('connection closed')
    class AbortingWebSocket extends FakeWebSocket {
      public constructor(url: string | URL, protocols?: string | readonly string[]) {
        super(url, protocols)
        controller.abort(reason)
      }
    }

    await expect(
      createWebSocketLspTransport('ws://localhost:3000', {
        WebSocketCtor: AbortingWebSocket,
        signal: controller.signal,
      }),
    ).rejects.toBe(reason)
    expect(FakeWebSocket.instances[0]!.readyState).toBe(3)
  })

  it('settles a cancelled handshake whose socket fails to close', async () => {
    const closeFailure = new Error('socket would not close')
    class UnclosableWebSocket extends FakeWebSocket {
      public override close(): void {
        throw closeFailure
      }
    }
    const controller = new AbortController()
    const promise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: UnclosableWebSocket,
      signal: controller.signal,
    })

    controller.abort(new Error('connection closed'))

    await expect(promise).rejects.toBe(closeFailure)
  })

  it('closes the socket and rejects cancellation even when removeEventListener throws', async () => {
    FakeWebSocket.instances.length = 0
    const removeFailure = new Error('removeEventListener failed')
    class ThrowingRemoveWebSocket extends FakeWebSocket {
      public override removeEventListener(type: string, handler: Listener): void {
        super.removeEventListener(type, handler)
        if (type === 'open' || type === 'message') throw removeFailure
      }
    }
    const controller = new AbortController()
    const promise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: ThrowingRemoveWebSocket,
      signal: controller.signal,
    })
    const socket = FakeWebSocket.instances[0]!

    controller.abort(new Error('connection closed'))

    await expect(promise).rejects.toBe(removeFailure)
    expect(socket.readyState).toBe(3)
    for (const type of ['open', 'error', 'close', 'message']) {
      expect(socket.listenerCount(type)).toBe(0)
    }
  })

  it('rejects a handshake when the socket closes before opening even if removeEventListener throws', async () => {
    FakeWebSocket.instances.length = 0
    const removeFailure = new Error('removeEventListener failed')
    class ThrowingRemoveWebSocket extends FakeWebSocket {
      public override removeEventListener(type: string, handler: Listener): void {
        super.removeEventListener(type, handler)
        if (type === 'message' || type === 'open') throw removeFailure
      }
    }
    const promise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: ThrowingRemoveWebSocket,
    })
    const socket = FakeWebSocket.instances[0]!

    socket.close()

    await expect(promise).rejects.toBe(removeFailure)
    expect(socket.readyState).toBe(3)
    for (const type of ['open', 'error', 'close', 'message']) {
      expect(socket.listenerCount(type)).toBe(0)
    }
  })

  it('opens no socket for a signal that is already aborted', async () => {
    FakeWebSocket.instances.length = 0
    const reason = new Error('connection closed')

    await expect(
      createWebSocketLspTransport('ws://localhost:3000', {
        WebSocketCtor: FakeWebSocket,
        signal: AbortSignal.abort(reason),
      }),
    ).rejects.toBe(reason)
    expect(FakeWebSocket.instances).toHaveLength(0)
  })

  it('removes listeners and closes the socket', async () => {
    FakeWebSocket.instances.length = 0
    const promise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: FakeWebSocket,
    })
    const socket = FakeWebSocket.instances[0]
    if (!socket) throw new Error('missing socket')

    socket.open()
    const transport = await promise
    const handler: LspTransportHandler = () => undefined
    transport.subscribe(handler)
    transport.close()

    expect(socket.readyState).toBe(3)
    expect(socket.listenerCount('message')).toBe(0)
  })

  it('fails sends after the socket closes without calling native send', async () => {
    FakeWebSocket.instances.length = 0
    const promise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: FakeWebSocket,
    })
    const socket = FakeWebSocket.instances[0]
    if (!socket) throw new Error('missing socket')

    socket.open()
    const transport = await promise
    socket.close()

    expect(() => transport.send('{"method":"initialize"}')).toThrow(
      'WebSocket LSP transport is closed',
    )
    expect(socket.sent).toEqual([])
    expect(socket.listenerCount('message')).toBe(0)
  })

  it('signals an unexpected socket close but not an owned close', async () => {
    FakeWebSocket.instances.length = 0
    const firstPromise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: FakeWebSocket,
    })
    const firstSocket = FakeWebSocket.instances[0]
    if (!firstSocket) throw new Error('missing socket')
    firstSocket.open()
    const first = await firstPromise
    let unexpectedCloses = 0
    first.onDidClose(() => {
      unexpectedCloses += 1
    })

    firstSocket.close()

    const secondPromise = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: FakeWebSocket,
    })
    const secondSocket = FakeWebSocket.instances[1]
    if (!secondSocket) throw new Error('missing socket')
    secondSocket.open()
    const second = await secondPromise
    second.onDidClose(() => {
      unexpectedCloses += 1
    })
    second.close()

    expect(unexpectedCloses).toBe(1)
  })

  it('reports the close code and traffic of a socket the transport did not close', async () => {
    FakeWebSocket.instances.length = 0
    const pending = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: FakeWebSocket,
    })
    const socket = FakeWebSocket.instances[0]
    if (!socket) throw new Error('missing socket')
    socket.open()
    const transport = await pending
    const errors: unknown[] = []
    transport.onDidClose((error) => errors.push(error))
    transport.subscribe(() => undefined)
    transport.send('{}')
    socket.receive('{}')
    socket.receive('{}')

    socket.drop(1006)

    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(LspTransportClosedError)
    expect(errors[0]).toMatchObject({
      code: 1006,
      message: 'LSP transport closed (1006)',
      receivedCount: 2,
      sentCount: 1,
      wasClean: false,
    })
  })

  it('skips close listeners unsubscribed during dispatch while still notifying remaining ones after a throw', async () => {
    FakeWebSocket.instances.length = 0
    const pending = createWebSocketLspTransport('ws://localhost:3000', {
      WebSocketCtor: FakeWebSocket,
    })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    const transport = await pending
    const listenerFailure = new Error('first close listener failed')
    const called: string[] = []
    let unsubscribeSecond: () => void = () => undefined

    transport.onDidClose(() => {
      called.push('first')
      unsubscribeSecond()
      throw listenerFailure
    })
    unsubscribeSecond = transport.onDidClose(() => {
      called.push('second')
    })
    transport.onDidClose(() => {
      called.push('third')
    })

    expect(() => socket.drop(1006)).toThrow(listenerFailure)
    expect(called).toEqual(['first', 'third'])
  })
})

describe('Worker LSP transport', () => {
  it('reports typed closed-worker state with actual send and receive counts', () => {
    const worker = new FakeWorker()
    const transport = createWorkerLspTransport(worker)
    transport.send('{"method":"initialize"}')
    worker.receive('{"result":true}')
    transport.close()
    let failure: unknown
    try {
      transport.send('{"method":"textDocument/didChange"}')
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(LspTransportClosedError)
    expect(failure).toMatchObject({
      code: null,
      reason: 'worker transport closed',
      wasClean: null,
      sentCount: 1,
      receivedCount: 1,
    })
    expect(worker.sent).toHaveLength(1)
  })
  it('sends and receives JSON strings by default', () => {
    const worker = new FakeWorker()
    const transport = createWorkerLspTransport(worker)
    const received: string[] = []
    transport.subscribe((message) => received.push(message))

    transport.send('{"method":"initialize"}')
    worker.receive('{"result":true}')

    expect(worker.sent).toEqual(['{"method":"initialize"}'])
    expect(received).toEqual(['{"result":true}'])
  })

  it('can post structured JSON messages for worker servers', () => {
    const worker = new FakeWorker()
    const transport = createWorkerLspTransport(worker, { messageFormat: 'json' })
    const received: string[] = []
    transport.subscribe((message) => received.push(message))

    transport.send('{"method":"initialize","params":{}}')
    worker.receive({ result: true })

    expect(worker.sent).toEqual([{ method: 'initialize', params: {} }])
    expect(received).toEqual(['{"result":true}'])
  })

  it('can terminate an owned worker on close', () => {
    const worker = new FakeWorker()
    const transport = createWorkerLspTransport(worker, { terminateOnClose: true })

    transport.close()

    expect(worker.listenerCount('message')).toBe(0)
    expect(worker.terminated).toBe(true)
    expect(transport.isClosed?.()).toBe(true)
    expect(() => transport.send('{"method":"textDocument/didChange"}')).toThrow('closed')
  })

  it('signals the worker error that closed the transport', () => {
    const worker = new FakeWorker()
    const transport = createWorkerLspTransport(worker)
    const errors: unknown[] = []
    transport.onDidClose((error) => errors.push(error))

    worker.fail('worker crashed')

    expect(errors).toHaveLength(1)
    expect(errors[0]).toEqual(new Error('worker crashed'))
  })
})

type TransportFixture = {
  transport: LspManagedTransport
  sent: readonly unknown[]
  receive(message: unknown): void
}

/** Sends are recorded at the call, since the process reads its stdin stream later. */
function stdioFixture(): TransportFixture {
  const stdio = createStdioLspTransport({ stop: () => undefined })
  const sent: string[] = []
  const transport: LspManagedTransport = {
    send(message) {
      sent.push(message)
      stdio.transport.send(message)
    },
    subscribe: (handler) => stdio.transport.subscribe(handler),
    unsubscribe: (handler) => stdio.transport.unsubscribe(handler),
    onDidClose: (handler) => stdio.transport.onDidClose(handler),
    close: () => stdio.transport.close(),
  }
  return {
    transport,
    sent,
    receive(message) {
      const text = typeof message === 'string' ? message : JSON.stringify(message)
      stdio.stdout(encodeLspFrame(text))
    },
  }
}

async function transportFixture(kind: 'worker' | 'socket' | 'stdio'): Promise<TransportFixture> {
  if (kind === 'stdio') return stdioFixture()
  if (kind === 'worker') {
    const worker = new FakeWorker()
    return {
      transport: createWorkerLspTransport(worker),
      sent: worker.sent,
      receive: (message) => worker.receive(message),
    }
  }
  const pending = createWebSocketLspTransport('ws://fixture', { WebSocketCtor: FakeWebSocket })
  const socket = FakeWebSocket.instances.at(-1)!
  socket.open()
  return {
    transport: await pending,
    sent: socket.sent,
    receive: (message) => socket.receive(message),
  }
}

function parseSentFrame(encoded: unknown): object {
  if (typeof encoded !== 'string') throw new Error('Expected an encoded outgoing frame')
  const frame: unknown = JSON.parse(encoded)
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
    throw new Error('Expected an outgoing object frame')
  }
  return frame
}

function lastSentFrame(fixture: TransportFixture): object {
  return parseSentFrame(fixture.sent.at(-1))
}

function answerInitialization(fixture: TransportFixture): void {
  const frame = fixture.sent
    .map(parseSentFrame)
    .findLast((frame) => 'method' in frame && frame.method === 'initialize')
  if (!frame || !('id' in frame)) throw new Error('Expected an initialize request')
  fixture.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { capabilities: {} } }))
}

describe.each(['worker', 'socket', 'stdio'] as const)(
  '%s dispatch registration lifetimes',
  (kind) => {
    it.each([false, true])(
      'does not redeliver a frame after same-transport reconnect, throw %s',
      async (throws) => {
        const fixture = await transportFixture(kind)
        let calls = 0
        let reconnect: Promise<void> | undefined
        const client = new LspClient({
          serverRequestHandlers: {
            'test/reconnect': (client) => {
              calls++
              if (calls === 1) reconnect = client.connect(fixture.transport)
              if (throws) throw new Error('retired request failure')
              return 'retired result'
            },
            'test/current': () => 'current result',
          },
        })
        try {
          const connected = client.connect(fixture.transport)
          answerInitialization(fixture)
          await connected
          fixture.receive(
            JSON.stringify({ jsonrpc: '2.0', id: 'retired', method: 'test/reconnect' }),
          )
          answerInitialization(fixture)
          await reconnect
          await Promise.resolve()
          expect(calls).toBe(1)
          expect(
            fixture.sent.some((frame) => typeof frame === 'string' && frame.includes('"retired"')),
          ).toBe(false)
          fixture.receive(JSON.stringify({ jsonrpc: '2.0', id: 'current', method: 'test/current' }))
          await Promise.resolve()
          expect(lastSentFrame(fixture)).toEqual({
            jsonrpc: '2.0',
            id: 'current',
            result: 'current result',
          })
          expect(client.initialized).toBe(true)
        } finally {
          client.disconnect()
          fixture.transport.close()
        }
      },
    )

    it('does not deliver an old frame to added or renewed registrations', async () => {
      const fixture = await transportFixture(kind)
      const received: string[] = []
      const renewed = (message: string): void => {
        received.push(`renewed:${message}`)
      }
      const added = (message: string): void => {
        received.push(`added:${message}`)
      }
      let first = true
      fixture.transport.subscribe((message) => {
        received.push(`first:${message}`)
        if (!first) return
        first = false
        fixture.transport.unsubscribe(renewed)
        fixture.transport.subscribe(renewed)
        fixture.transport.subscribe(added)
      })
      fixture.transport.subscribe(renewed)
      try {
        fixture.receive('old')
        expect(received).toEqual(['first:old'])
        fixture.receive('new')
        expect(received).toEqual(['first:old', 'first:new', 'renewed:new', 'added:new'])
      } finally {
        fixture.transport.close()
      }
    })

    it('admits new registrations for a genuinely nested new frame only', async () => {
      const fixture = await transportFixture(kind)
      const received: string[] = []
      const added = (message: string): void => {
        received.push(`added:${message}`)
      }
      fixture.transport.subscribe((message) => {
        received.push(`first:${message}`)
        if (message !== 'outer') return
        fixture.transport.subscribe(added)
        fixture.receive('inner')
      })
      try {
        fixture.receive('outer')
        expect(received).toEqual(['first:outer', 'first:inner', 'added:inner'])
      } finally {
        fixture.transport.close()
      }
    })
  },
)

// Only these two turn an object message into text themselves, which is where the reentry is.
describe.each(['worker', 'socket'] as const)('%s dispatch registration lifetimes', (kind) => {
  it('captures registrations before object-message normalization reentry', async () => {
    const fixture = await transportFixture(kind)
    const received: string[] = []
    const handler = (message: string): void => {
      received.push(message)
    }
    fixture.transport.subscribe(handler)
    try {
      fixture.receive({
        toJSON: () => {
          fixture.transport.unsubscribe(handler)
          fixture.transport.subscribe(handler)
          return { method: 'old' }
        },
      })
      expect(received).toEqual([])
      fixture.receive('new')
      expect(received).toEqual(['new'])
    } finally {
      fixture.transport.close()
    }
  })
})
