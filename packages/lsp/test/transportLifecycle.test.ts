import { describe, expect, it } from 'vitest'

import { createStdioLspTransport } from '../src/stdio.ts'
import { createWebSocketLspTransport, type LspWebSocketLike } from '../src/websocket.ts'
import { createWorkerLspTransport, type LspWorkerLike } from '../src/worker.ts'

// Each transport owns how it reports an unexpected close; these pin that policy per transport.

type Listener = (event: Event) => void

/** An adapter whose `beforeRemove` hook runs adapter code while the transport detaches. */
class LifecycleAdapter {
  public beforeRemove: (type: string) => void = () => undefined
  private readonly listeners = new Map<string, readonly Listener[]>()

  public addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).concat(listener))
  }

  public removeEventListener(type: string, listener: Listener): void {
    this.beforeRemove(type)
    const remaining = (this.listeners.get(type) ?? []).filter((entry) => entry !== listener)
    this.listeners.set(type, remaining)
  }

  public dispatch(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  public message(data: string): void {
    this.dispatch('message', new MessageEvent('message', { data }))
  }
}

class LifecycleWorker extends LifecycleAdapter implements LspWorkerLike {
  public postMessage(): void {}
  public terminate(): void {}

  public fail(): void {
    this.dispatch('error', new ErrorEvent('error', { message: 'worker failed' }))
  }
}

class LifecycleSocket extends LifecycleAdapter implements LspWebSocketLike {
  public static latest: LifecycleSocket | undefined
  public readyState = 0

  public constructor() {
    super()
    LifecycleSocket.latest = this
  }

  public send(): void {}
  public close(): void {
    this.readyState = 3
  }

  public drop(): void {
    this.readyState = 3
    this.dispatch('close', new CloseEvent('close', { code: 1006, wasClean: false }))
  }
}

async function openSocket() {
  const pending = createWebSocketLspTransport('ws://lifecycle', { WebSocketCtor: LifecycleSocket })
  const socket = LifecycleSocket.latest!
  socket.readyState = 1
  socket.dispatch('open', new Event('open'))
  return { socket, transport: await pending }
}

describe('stdio unexpected exit', () => {
  it('reports to every listener registered when the server exited', () => {
    const stdio = createStdioLspTransport({ stop: () => undefined })
    const reported: string[] = []
    let disposeSecond = (): void => undefined
    stdio.transport.onDidClose(() => {
      reported.push('first')
      disposeSecond()
    })
    disposeSecond = stdio.transport.onDidClose(() => reported.push('second'))
    stdio.exited(new Error('gone'))
    expect(reported).toEqual(['first', 'second'])
  })

  it('stops reporting at the first listener that throws', () => {
    const stdio = createStdioLspTransport({ stop: () => undefined })
    const reported: string[] = []
    stdio.transport.onDidClose(() => {
      throw new Error('listener failed')
    })
    stdio.transport.onDidClose(() => reported.push('second'))
    expect(() => stdio.exited(new Error('gone'))).toThrow('listener failed')
    expect(reported).toEqual([])
  })
})

describe('worker unexpected error', () => {
  it('reports to a listener registered by an earlier listener in the same dispatch', () => {
    const worker = new LifecycleWorker()
    const transport = createWorkerLspTransport(worker)
    const reported: string[] = []
    transport.onDidClose(() => {
      reported.push('first')
      transport.onDidClose(() => reported.push('late'))
    })
    worker.fail()
    expect(reported).toEqual(['first', 'late'])
  })

  it('stops reporting at the first listener that throws', () => {
    const worker = new LifecycleWorker()
    const transport = createWorkerLspTransport(worker)
    const reported: string[] = []
    transport.onDidClose(() => {
      throw new Error('listener failed')
    })
    transport.onDidClose(() => reported.push('second'))
    expect(() => worker.fail()).toThrow('listener failed')
    expect(reported).toEqual([])
  })

  it('delivers nothing the adapter flushes while it detaches', () => {
    const worker = new LifecycleWorker()
    const transport = createWorkerLspTransport(worker)
    const received: string[] = []
    transport.subscribe((message) => received.push(message))
    worker.beforeRemove = (type) => {
      if (type === 'message') worker.message('flushed')
    }
    worker.fail()
    expect(received).toEqual([])
  })

  it('delivers nothing after an adapter fails to detach its message listener', () => {
    const worker = new LifecycleWorker()
    const transport = createWorkerLspTransport(worker)
    const received: string[] = []
    transport.subscribe((message) => received.push(message))
    worker.beforeRemove = (type) => {
      if (type === 'message') throw new Error('detach failed')
    }
    expect(() => worker.fail()).toThrow('detach failed')
    worker.message('after close')
    expect(received).toEqual([])
  })
})

describe('websocket unexpected close', () => {
  it('delivers nothing the socket flushes while it detaches', async () => {
    const { socket, transport } = await openSocket()
    const received: string[] = []
    transport.subscribe((message) => received.push(message))
    socket.beforeRemove = (type) => {
      if (type === 'message') socket.message('flushed')
    }
    socket.drop()
    expect(received).toEqual([])
  })

  it('does not report the current close to a listener registered while detaching', async () => {
    const { socket, transport } = await openSocket()
    const reported: string[] = []
    transport.onDidClose(() => reported.push('registered'))
    socket.beforeRemove = (type) => {
      if (type === 'close') transport.onDidClose(() => reported.push('during detach'))
    }
    socket.drop()
    expect(reported).toEqual(['registered'])
  })
})
