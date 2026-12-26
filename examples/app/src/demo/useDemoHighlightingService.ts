import { createHighlightingService } from '@singapore-editor/highlighting'
import { useEffect, useRef, useState } from 'react'
import { findDemoTheme } from './themes.ts'

export function useDemoHighlightingService() {
  const [service] = useState(() =>
    createHighlightingService({
      resolveTheme: async (id) => findDemoTheme(id).vscode,
    }),
  )

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    const disposeIfUnmounted = () => {
      if (!mounted.current) void service.dispose()
    }
    return () => {
      mounted.current = false
      // @justification Wait for React to replay the effect during Fast Refresh or Strict Mode.
      // Only dispose the service if the demo is still unmounted after that synchronous replay.
      queueMicrotask(disposeIfUnmounted)
    }
  }, [service])

  return service
}
