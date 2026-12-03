declare const Bun: { gc?: (force?: boolean) => void } | undefined

export type MemorySample = {
  readonly heapUsedMb: number
  readonly heapTotalMb: number
  readonly rssMb: number
}

const toMb = (bytes: number): number => bytes / 1024 / 1024

/** The process heap and resident set, in MiB. */
export const readMemory = (): MemorySample => {
  const usage = process.memoryUsage()
  return {
    heapUsedMb: toMb(usage.heapUsed),
    heapTotalMb: toMb(usage.heapTotal),
    rssMb: toMb(usage.rss),
  }
}

/** Runs a full collection when the runtime exposes one; reports whether it could. */
export const forceGc = (): boolean => {
  if (typeof Bun !== 'undefined' && typeof Bun.gc === 'function') {
    Bun.gc(true)
    return true
  }

  if (typeof globalThis.gc === 'function') {
    globalThis.gc()
    return true
  }

  return false
}
