import { vi } from 'vitest'

/** Lets two rounds of promise reactions run: a settled request and the work chained on it. */
export async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

/** Runs `count` rounds of the fake timers the work scheduler queues its slices on. */
export function flushSchedulerTicks(count = 4): void {
  for (let index = 0; index < count; index += 1) vi.runOnlyPendingTimers()
}
