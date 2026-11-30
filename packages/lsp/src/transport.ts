import type { PortableAbortSignal } from '@singapore-editor/core'
import type { LspTransport } from './types'

export type LspManagedTransport = LspTransport & {
  onDidClose(handler: (error?: unknown) => void): () => void
  close(): void
  /**
   * For a transport whose server outlives `close()` for a while, such as a process being stopped:
   * settles once that server is gone. Whoever replaces the transport waits for it first, so two
   * servers never run side by side.
   */
  readonly gone?: Promise<void>
}

/** A socket close the transport did not ask for: what the socket reported, and how busy it was. */
export class LspTransportClosedError extends Error {
  public readonly code: number | null
  public readonly reason: string
  public readonly wasClean: boolean | null
  public readonly sentCount: number
  public readonly receivedCount: number

  public constructor(close: {
    readonly code: number | null
    readonly reason: string
    readonly wasClean: boolean | null
    readonly sentCount: number
    readonly receivedCount: number
  }) {
    super(close.code === null ? 'LSP transport closed' : `LSP transport closed (${close.code})`)
    this.name = 'LspTransportClosedError'
    this.code = close.code
    this.reason = close.reason
    this.wasClean = close.wasClean
    this.sentCount = close.sentCount
    this.receivedCount = close.receivedCount
  }
}

/**
 * Starts a server and returns its transport. A connection closed while the factory is still running
 * waits for it: the next start for the same work begins only once the factory has settled and the
 * transport's `gone`, if it has one, has too. `signal` is aborted when that connection closes, so
 * honour it: stop a handshake and settle. A factory that ignores it and never settles blocks every
 * later start for its key.
 */
export type LspConnectionTransportFactory = (
  signal: PortableAbortSignal,
) => LspManagedTransport | Promise<LspManagedTransport>
