import { reportEditorError } from '../runtime/hostRuntime'

export type BufferChangeBatch<Change extends object> = {
  readonly current: EditorBufferChangeQueue<Change>
  readonly previous: EditorBufferChangeQueue<Change> | null
}

export class EditorBufferChangeQueue<Change extends object> {
  private readonly pending: Change[] = []
  private readonly observers: (() => void)[] = []
  private publishing = false
  private capturing = false
  private captured = 0
  private nextCapture: (() => void) | undefined

  constructor(
    private readonly capture: (change: Change) => void,
    private readonly publish: (change: Change) => void,
  ) {}

  record(change: Change): void {
    this.pending.push(change)
  }

  afterPending(notify: () => void): boolean {
    if (this.pending.length === 0 && !this.publishing) return false
    this.observers.push(notify)
    return true
  }

  // An active flush owns its pending list until its callback returns. Give
  // a nested group and all subsequent edits a fresh tail so that even an
  // already running publisher cannot consume the group's first event.
  beginGroup(): BufferChangeBatch<Change> {
    if (!this.publishing && !this.capturing) return { current: this, previous: null }
    return { current: new EditorBufferChangeQueue(this.capture, this.publish), previous: this }
  }

  static drainGroup<T extends object>(batches: readonly BufferChangeBatch<T>[]): void {
    const queues = batches.map(({ current }) => current)
    const predecessors = batches.flatMap(({ previous }) => (previous ? [previous] : []))
    const paused = predecessors.filter((queue) => queue.capturing && !queue.publishing)

    // Keep later edits behind the group, and wait for every older publisher
    // to finish before any of the new changes can reach a view.
    for (const queue of queues) {
      queue.capturing = true
      queue.publishing = true
    }
    let publishers = predecessors.length
    for (const queue of predecessors) {
      queue.afterPending(() => {
        if (--publishers === 0) EditorBufferChangeQueue.release(queues)
      })
    }

    // Capture each transaction as soon as its predecessor has been captured,
    // before a change callback can detach an editor that still needs it.
    for (const queue of paused) queue.publishing = true
    let captures = batches.length
    for (const { current, previous } of batches) {
      const capture = () => {
        current.capturing = false
        current.drain()
        if (--captures === 0) EditorBufferChangeQueue.release(paused)
      }
      if (previous?.capturing) previous.nextCapture = capture
      else capture()
    }
    if (!predecessors.length) EditorBufferChangeQueue.release(queues)
  }

  private static release<T extends object>(queues: readonly EditorBufferChangeQueue<T>[]): void {
    for (const queue of queues) queue.publishing = false
    for (const queue of queues) queue.drain()
  }

  // Capture transactions before change listeners can detach a view. A nested
  // edit can find an earlier group event still waiting on this same buffer.
  private captureTransactions(): void {
    if (this.capturing) return
    this.capturing = true
    try {
      while (this.captured < this.pending.length) this.capture(this.pending[this.captured++]!)
    } finally {
      this.capturing = false
    }
  }

  drain(): void {
    if (this.capturing) return
    this.captureTransactions()
    if (this.publishing) {
      const next = this.nextCapture
      this.nextCapture = undefined
      return next?.()
    }
    this.publishing = true
    try {
      this.flush()
    } finally {
      this.captured = 0
      this.pending.length = 0
      this.observers.length = 0
      this.publishing = false
    }
  }

  private flush(): void {
    let changeIndex = 0
    let observerIndex = 0
    while (changeIndex < this.pending.length || observerIndex < this.observers.length) {
      const change = this.pending[changeIndex]
      if (change) {
        changeIndex++
        this.publish(change)
        continue
      }
      deliverObserver(this.observers[observerIndex++]!)
    }
  }
}

function deliverObserver(notify: () => void): void {
  try {
    notify()
  } catch (error) {
    reportEditorError('[editor]', 'editor.buffer.change_listener_failed', error)
  }
}
