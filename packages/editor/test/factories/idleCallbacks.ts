type IdleWindow = {
  requestIdleCallback?: unknown
  cancelIdleCallback?: unknown
}

/** The idle queue, held open so what is waiting in it can be counted and run on demand. */
export function captureIdleCallbacks(): {
  readonly pending: ReadonlyMap<number, () => void>
  readonly restore: () => void
} {
  const pending = new Map<number, () => void>()
  const win = window as unknown as IdleWindow
  const methods = ['requestIdleCallback', 'cancelIdleCallback'] as const
  const original = methods.map(
    (name) => [name, Object.getOwnPropertyDescriptor(win, name)] as const,
  )
  let nextHandle = 1

  win.requestIdleCallback = (callback: () => void) => {
    const handle = nextHandle
    nextHandle += 1
    pending.set(handle, callback)
    return handle
  }
  win.cancelIdleCallback = (handle: number) => {
    pending.delete(handle)
  }

  return {
    pending,
    restore: () => {
      for (const [name, descriptor] of original) {
        if (descriptor) Object.defineProperty(win, name, descriptor)
        else Reflect.deleteProperty(win, name)
      }
      pending.clear()
    },
  }
}
