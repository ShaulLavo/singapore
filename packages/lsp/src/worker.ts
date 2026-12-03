import {
  LspTransportClosedError,
  type LspConnectionTransportFactory,
  type LspManagedTransport,
} from './transport'
import { LspSubscribableTransport, messageEventData, runEach } from './transportEvents'

export type LspWorkerMessageFormat = 'string' | 'json'

export type LspWorkerLike = {
  postMessage(message: unknown): void
  addEventListener(type: 'message', handler: EventListener): void
  addEventListener(type: 'error', handler: EventListener): void
  removeEventListener(type: 'message', handler: EventListener): void
  removeEventListener(type: 'error', handler: EventListener): void
  terminate?(): void
}

export type LspWorkerTransportOptions = {
  readonly messageFormat?: LspWorkerMessageFormat
  readonly terminateOnClose?: boolean
}

export const createWorkerLspTransport = (
  worker: LspWorkerLike,
  options: LspWorkerTransportOptions = {},
): LspManagedTransport => new WorkerLspTransport(worker, options)

export function createWorkerLspTransportFactory(
  workerFactory: () => LspWorkerLike,
): LspConnectionTransportFactory {
  return () =>
    createWorkerLspTransport(workerFactory(), {
      messageFormat: 'json',
      terminateOnClose: true,
    })
}

class WorkerLspTransport extends LspSubscribableTransport implements LspManagedTransport {
  private readonly messageFormat: LspWorkerMessageFormat
  private readonly terminateOnClose: boolean
  private closed = false
  private sentCount = 0
  private receivedCount = 0

  public constructor(
    private readonly worker: LspWorkerLike,
    options: LspWorkerTransportOptions,
  ) {
    super()
    this.messageFormat = options.messageFormat ?? 'string'
    this.terminateOnClose = options.terminateOnClose ?? false
    this.worker.addEventListener('message', this.handleMessage)
    this.worker.addEventListener('error', this.handleError)
  }

  public send(message: string): void {
    if (this.closed) {
      throw new LspTransportClosedError({
        code: null,
        reason: 'worker transport closed',
        wasClean: null,
        sentCount: this.sentCount,
        receivedCount: this.receivedCount,
      })
    }
    this.worker.postMessage(this.encodeMessage(message))
    this.sentCount += 1
  }

  public isClosed(): boolean {
    return this.closed
  }

  public close(): void {
    if (this.closed) return

    this.closed = true
    this.clearSubscribers()
    this.closeHandlers.clear()
    runEach([
      () => this.worker.removeEventListener('message', this.handleMessage),
      () => this.worker.removeEventListener('error', this.handleError),
      () => {
        if (this.terminateOnClose) this.worker.terminate?.()
      },
    ])
  }

  private encodeMessage(message: string): unknown {
    if (this.messageFormat === 'string') return message
    return JSON.parse(message) as unknown
  }

  private readonly handleMessage = (event: Event): void => {
    const cutoff = this.subscriberCutoff()
    const message = messageEventData(event)
    if (message === null) return
    this.receivedCount += 1
    this.deliverToSubscribers(message, cutoff)
  }

  private readonly handleError = (event: Event): void => {
    if (this.closed) return

    this.closed = true
    this.clearSubscribers()
    this.worker.removeEventListener('message', this.handleMessage)
    this.worker.removeEventListener('error', this.handleError)
    if (this.terminateOnClose) this.worker.terminate?.()
    const error = workerError(event)
    for (const handler of this.closeHandlers) handler(error)
    this.closeHandlers.clear()
  }
}

function workerError(event: Event): unknown {
  if ('error' in event && event.error !== undefined && event.error !== null) return event.error
  if ('message' in event && typeof event.message === 'string' && event.message.length > 0) {
    return new Error(event.message)
  }

  return new Error('LSP worker transport failed')
}
