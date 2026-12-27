import type { EditorDisposable } from '@singapore-editor/core'
import {
  createTreeSitterWorkerOwner,
  type TreeSitterWorkerOwner,
  type TreeSitterWorkerOwnerOptions,
} from './treeSitter/workerClient'

export type TreeSitterWorkerLease = EditorDisposable & {
  readonly workerOwner: TreeSitterWorkerOwner
}

export type TreeSitterWorkerResourceOptions =
  | {
      /** The caller keeps ownership of this worker. */
      readonly workerOwner: TreeSitterWorkerOwner
      readonly idleTimeoutMs?: never
      readonly workerOptions?: never
    }
  | {
      readonly workerOwner?: never
      /** Retire the owned worker after this many idle milliseconds. Omit to keep it warm. */
      readonly idleTimeoutMs?: number
      readonly workerOptions?: TreeSitterWorkerOwnerOptions
    }

export class TreeSitterWorkerResource {
  private workerOwner: TreeSitterWorkerOwner | undefined
  private references = 0
  private idleTimer?: ReturnType<typeof setTimeout>
  private disposal?: Promise<void>

  constructor(private readonly options: TreeSitterWorkerResourceOptions) {
    const delay = options.idleTimeoutMs
    if (delay !== undefined && (!Number.isFinite(delay) || delay < 0 || delay > 2 ** 31 - 1)) {
      throw new RangeError('Tree-sitter idle timeout is outside the timer range')
    }
    this.workerOwner = options.workerOwner
  }

  get disposed(): boolean {
    return this.disposal !== undefined
  }

  acquire(): TreeSitterWorkerLease | null {
    if (this.disposed) return null
    this.cancelIdleTimer()
    const workerOwner = (this.workerOwner ??= createTreeSitterWorkerOwner(
      this.options.workerOptions,
    ))
    this.references++
    let released = false
    return {
      workerOwner,
      dispose: () => {
        if (released) return
        released = true
        if (--this.references === 0) this.scheduleRetirement()
      },
    }
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    this.cancelIdleTimer()
    // Close admission before terminate can re-enter the provider, but start
    // shutdown in this turn even when a grammar failed during preparation.
    let finish!: (shutdown: Promise<void>) => void
    this.disposal = new Promise<void>((resolve) => {
      finish = resolve
    })
    finish(this.retireWorker())
    return this.disposal
  }

  private scheduleRetirement(): void {
    const delay = this.options.idleTimeoutMs
    if (this.disposed || delay === undefined) return
    if (delay === 0) {
      void this.retireWorker().catch(() => undefined)
      return
    }
    // @justification Idle retirement measures elapsed time after the last lease.
    // A new lease or provider disposal cancels the timer.
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      void this.retireWorker().catch(() => undefined)
    }, delay)
    const timer: unknown = this.idleTimer
    if (
      timer &&
      typeof timer === 'object' &&
      'unref' in timer &&
      typeof timer.unref === 'function'
    ) {
      timer.unref()
    }
  }

  private cancelIdleTimer(): void {
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
  }

  private retireWorker(): Promise<void> {
    const workerOwner = this.workerOwner
    this.workerOwner = undefined
    if (!workerOwner || this.options.workerOwner) return Promise.resolve()
    return workerOwner.dispose()
  }
}
