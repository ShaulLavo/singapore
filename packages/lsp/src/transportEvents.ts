import type { LspTransportHandler } from './types'

/** Runs every step even after one throws, returning the first failure without throwing. */
export const captureFirstError = (
  steps: readonly (() => void)[],
): { readonly error: unknown } | null => {
  let failure: { readonly error: unknown } | null = null
  for (const step of steps) {
    try {
      step()
    } catch (error) {
      failure ??= { error }
    }
  }
  return failure
}

/** Runs every step even after one throws, then rethrows the first failure. */
export const runEach = (steps: readonly (() => void)[]): void => {
  const failure = captureFirstError(steps)
  if (failure) throw failure.error
}

export const messageEventData = (event: Event): string | null => {
  const data = (event as MessageEvent).data
  if (typeof data === 'string') return data
  if (data === undefined) return null
  return JSON.stringify(data)
}

/**
 * The subscriber half every transport shares. A message reaches only the handlers that registered
 * before it arrived: one that subscribes or resubscribes while a message is out waits for the next.
 */
export abstract class LspSubscribableTransport {
  /** Each handler with the order it registered in. */
  private readonly handlers = new Map<LspTransportHandler, number>()
  private nextRegistration = 0
  private readonly closeHandlers = new Set<(error?: unknown) => void>()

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

  /**
   * The registration a message arriving now is delivered up to. Take it before reading the message:
   * a handler that subscribes or resubscribes while the message is out, including from inside its
   * normalization, waits for the next one.
   */
  protected subscriberCutoff(): number {
    return this.nextRegistration
  }

  /** Hands `message` to every handler registered at or before `cutoff`. */
  protected deliverToSubscribers(message: string, cutoff: number): void {
    for (const [handler, registration] of this.handlers) {
      if (registration <= cutoff) handler(message)
    }
  }

  /** Drops every handler without telling anyone: the transport was closed on purpose. */
  protected dropSubscribers(): void {
    this.handlers.clear()
    this.closeHandlers.clear()
  }

  /**
   * Drops the message handlers and reports `error` to every close handler, skipping one that an
   * earlier handler unsubscribed. All of them run even after one throws; the first throw is rethrown.
   */
  protected closeSubscribers(error: unknown): void {
    this.handlers.clear()
    const handlers = Array.from(this.closeHandlers)
    try {
      runEach(
        handlers.map((handler) => () => {
          if (this.closeHandlers.has(handler)) handler(error)
        }),
      )
    } finally {
      this.closeHandlers.clear()
    }
  }
}
