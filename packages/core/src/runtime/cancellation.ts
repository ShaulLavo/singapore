export interface PortableAbortSignal {
  readonly aborted: boolean
  readonly reason: unknown
  throwIfAborted(): void
  addEventListener(type: 'abort', listener: () => void, options?: { readonly once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

export interface PortableAbortController {
  readonly signal: PortableAbortSignal
  abort(reason?: unknown): void
}

const cancellationRuntime = globalThis as typeof globalThis & {
  readonly AbortController?: new () => PortableAbortController
  readonly AbortSignal?: {
    readonly prototype: object
    any?(signals: readonly PortableAbortSignal[]): PortableAbortSignal
  }
  readonly DOMException?: new (message: string, name: string) => Error
}

export function createAbortError(message: string): Error {
  const Exception = cancellationRuntime.DOMException
  if (Exception) return new Exception(message, 'AbortError')
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export function createPortableAbortController(): PortableAbortController {
  const Controller = cancellationRuntime.AbortController
  return Controller ? new Controller() : new LocalAbortController()
}

class LocalAbortController implements PortableAbortController {
  readonly signal: PortableAbortSignal
  private aborted = false
  private reason: unknown
  private readonly listeners = new Set<() => void>()

  constructor() {
    this.signal = LocalAbortController.signalOf(this)
  }

  private static signalOf(controller: LocalAbortController): PortableAbortSignal {
    return {
      get aborted() {
        return controller.aborted
      },
      get reason() {
        return controller.reason
      },
      throwIfAborted() {
        if (controller.aborted) throw controller.reason
      },
      addEventListener(_type, listener) {
        if (!controller.aborted) controller.listeners.add(listener)
      },
      removeEventListener(_type, listener) {
        controller.listeners.delete(listener)
      },
    }
  }

  abort(reason: unknown = createAbortError('This operation was aborted')): void {
    if (this.aborted) return
    this.aborted = true
    this.reason = reason
    const listeners = this.listeners
    try {
      for (const listener of listeners) {
        try {
          listener()
        } catch (error) {
          void Promise.reject(error)
        }
      }
    } finally {
      listeners.clear()
    }
  }
}

export async function withAbortSignals<T>(
  signals: readonly PortableAbortSignal[],
  run: (signal: PortableAbortSignal) => Promise<T>,
): Promise<T> {
  const firstAbort = signals.find((signal) => signal.aborted)
  if (firstAbort) return run(firstAbort)
  const native = cancellationRuntime.AbortSignal
  if (native?.any && signals.every((signal) => native.prototype.isPrototypeOf(signal)))
    return run(native.any(signals))

  const controller = createPortableAbortController()
  const listeners = signals.map((signal) => () => controller.abort(signal.reason))
  for (const [index, signal] of signals.entries())
    signal.addEventListener('abort', listeners[index]!, { once: true })
  try {
    return await run(controller.signal)
  } finally {
    for (const [index, signal] of signals.entries())
      signal.removeEventListener('abort', listeners[index]!)
  }
}
