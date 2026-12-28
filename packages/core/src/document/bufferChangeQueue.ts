import { reportEditorError } from '../runtime/hostRuntime'
export class EditorBufferChangeQueue<Change extends object> {
  private readonly pending: Change[] = []
  private readonly observers: (() => void)[] = []
  private publishing = false
  private capturing = false
  private captured = 0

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

  // Capture transactions before change listeners can detach a view. A nested
  // edit can find an earlier group event still waiting on this same buffer.
  captureTransactions(): void {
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
    if (this.publishing) return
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
