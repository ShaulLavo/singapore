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
 * The subscriber registry every transport shares: message handlers in registration order, and the
 * close listeners. How and when an unexpected close reaches those listeners stays each transport's
 * own policy.
 */
export abstract class LspSubscribableTransport {
  /** Each handler with the order it registered in. */
  private readonly handlers = new Map<LspTransportHandler, number>()
  private nextRegistration = 0
  protected readonly closeHandlers = new Set<(error?: unknown) => void>()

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

  /** Drops every message handler; nothing more is delivered until a new one subscribes. */
  protected clearSubscribers(): void {
    this.handlers.clear()
  }
}
