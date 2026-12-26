import { createElement, StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import type { HighlightingService } from '@singapore-editor/highlighting'
import { useDemoHighlightingService } from '../src/demo/useDemoHighlightingService'

it('keeps highlighting alive through effect replay and releases it on unmount', async () => {
  const owners: HighlightingService[] = []
  function Demo() {
    const service = useDemoHighlightingService()
    useEffect(() => {
      owners.push(service)
    }, [service])
    return null
  }

  const root = createRoot(document.createElement('div'))
  try {
    root.render(createElement(StrictMode, null, createElement(Demo)))
    await expect.poll(() => owners.length).toBe(2)
    expect(owners[1]).toBe(owners[0])
    expect(owners[1]!.inspect().disposed).toBe(false)
  } finally {
    root.unmount()
  }
  await expect.poll(() => owners[1]!.inspect().disposed).toBe(true)
})
