import type { PortableAbortSignal } from './cancellation'

export const hostRuntime = globalThis as typeof globalThis & {
  readonly performance?: { now(): number }
  readonly crypto?: { randomUUID?(): string }
  readonly console?: { error(...values: unknown[]): void }
  readonly scheduler?: {
    postTask(
      run: () => void,
      options: {
        readonly priority: 'user-visible'
        readonly signal: PortableAbortSignal
      },
    ): Promise<unknown>
  }
  reportError?(error: unknown): void
  readonly setTimeout: (run: () => void, delay: number) => unknown
  readonly clearTimeout: (timer: unknown) => void
}

export function reportEditorError(...values: unknown[]): void {
  hostRuntime.console?.error(...values)
}
