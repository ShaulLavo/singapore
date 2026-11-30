import type { EditorDisposable } from '@singapore-editor/core'
import {
  createSplitProjection,
  createStackedProjection,
  type SplitDiffProjection,
  type StackedDiffProjection,
} from './projection'
import type { DiffRegionStore } from './regions'
import type { DiffFile } from './types'

export type DiffProjectionController = EditorDisposable & {
  getSplitProjection(): SplitDiffProjection
  getStackedProjection(): StackedDiffProjection
  onDidChange(listener: () => void): EditorDisposable
}

/** Tracks expansion for one file. Dispose when the consumer stops reading its projections. */
export function createDiffProjectionController(
  file: DiffFile,
  regions: DiffRegionStore,
): DiffProjectionController {
  regions.setFile(file)
  const listeners = new Set<() => void>()
  let disposed = false
  let split: SplitDiffProjection | undefined
  let stacked: StackedDiffProjection | undefined
  let expandedRegions = regions.getExpandedRegions()
  const subscription = regions.onDidChange(() => {
    expandedRegions = regions.getExpandedRegions()
    split = undefined
    stacked = undefined
    for (const listener of listeners) listener()
  })

  return {
    getSplitProjection: () => (split ??= createSplitProjection(file, { expandedRegions })),
    getStackedProjection: () => (stacked ??= createStackedProjection(file, { expandedRegions })),
    onDidChange(listener) {
      if (disposed) return { dispose() {} }
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
    dispose() {
      if (disposed) return
      disposed = true
      subscription.dispose()
      listeners.clear()
      expandedRegions = new Set(expandedRegions)
    },
  }
}
