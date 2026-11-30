import type { EditorDisposable } from '@singapore-editor/core'
import {
  createSplitProjection,
  createStackedProjection,
  type SplitDiffProjection,
  type StackedDiffProjection,
} from './projection'
import { notifyRegionListeners, type DiffRegionStore } from './regions'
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
  const refreshRegions = (changed = false): void => {
    if (disposed) return
    const latest = regions.getExpandedRegions()
    if (!changed && sameRegions(latest, expandedRegions)) return
    expandedRegions = latest
    split = undefined
    stacked = undefined
  }
  const subscription = regions.onDidChange(() => {
    refreshRegions(true)
    notifyRegionListeners(listeners)
  })

  return {
    getSplitProjection() {
      refreshRegions()
      return (split ??= createSplitProjection(file, { expandedRegions }))
    },
    getStackedProjection() {
      refreshRegions()
      return (stacked ??= createStackedProjection(file, { expandedRegions }))
    },
    onDidChange(listener) {
      if (disposed) return { dispose() {} }
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
    dispose() {
      if (disposed) return
      try {
        refreshRegions()
      } finally {
        disposed = true
        listeners.clear()
        expandedRegions = new Set(expandedRegions)
        subscription.dispose()
      }
    },
  }
}

function sameRegions(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left === right) return true
  if (left.size !== right.size) return false
  for (const key of left) if (!right.has(key)) return false
  return true
}
