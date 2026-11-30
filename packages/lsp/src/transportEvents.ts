/** Runs every step even after one throws, returning the first failure without throwing. */
export const captureFirstError = (
  steps: readonly (() => void)[],
): { readonly error: unknown } | null => {
  let failure: { readonly error: unknown } | null = null
  for (const step of steps) {
    try {
      step()
    } catch (error) {
      failure ??= { error }
    }
  }
  return failure
}

/** Runs every step even after one throws, then rethrows the first failure. */
export const runEach = (steps: readonly (() => void)[]): void => {
  const failure = captureFirstError(steps)
  if (failure) throw failure.error
}

export const messageEventData = (event: Event): string | null => {
  const data = (event as MessageEvent).data
  if (typeof data === 'string') return data
  if (data === undefined) return null
  return JSON.stringify(data)
}
