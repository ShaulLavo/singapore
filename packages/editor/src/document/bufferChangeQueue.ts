type Delivery<Change> =
  | { readonly kind: 'change'; readonly change: Change }
  | { readonly kind: 'observer'; readonly notify: () => void }

export class EditorBufferChangeQueue<Change> {
  private readonly pending: Delivery<Change>[] = []
  private publishing = false

  constructor(private readonly publish: (change: Change) => void) {}

  record(change: Change): void {
    this.pending.push({ kind: 'change', change })
  }

  afterPending(notify: () => void): void {
    if (this.pending.length === 0) return notify()
    this.pending.push({ kind: 'observer', notify })
  }

  drain(): void {
    if (this.publishing) return
    this.publishing = true
    try {
      for (const entry of this.pending) {
        if (entry.kind === 'change') this.publish(entry.change)
        else deliverObserver(entry.notify)
      }
    } finally {
      this.pending.length = 0
      this.publishing = false
    }
  }
}

function deliverObserver(notify: () => void): void {
  try {
    notify()
  } catch (error) {
    console.error('[editor]', 'editor.buffer.change_listener_failed', error)
  }
}
