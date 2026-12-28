import type { EditorPerformanceDiagnostic } from '@singapore-editor/core'
import { vi } from 'vitest'

/** Count string copies at the snapshot, including reads that bypass the editor facade. */
export function captureMaterializations() {
  const materialize = vi.fn()
  vi.stubGlobal('__EDITOR_PERFORMANCE_DIAGNOSTICS__', (event: EditorPerformanceDiagnostic) => {
    if (event.name === 'textSnapshot.materializeFullText') materialize()
  })
  return materialize
}
