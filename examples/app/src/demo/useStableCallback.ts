import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * A callback with a stable identity that always runs the latest `run`. Editor and plugin callbacks
 * are created once, so they call through this instead of capturing one render's props and state.
 */
export function useStableCallback<Args extends unknown[], Result>(
  run: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(run)
  useLayoutEffect(() => {
    latest.current = run
  })
  return useCallback((...args: Args) => latest.current(...args), [])
}
