import type { EditorDisposable } from '@singapore-editor/core'
import type { DiffFile, DiffHunk } from './types'

/** Shared expansion state for the projections of one diff. */
export type DiffRegionStore = {
  getExpandedRegions(): ReadonlySet<string>
  isExpanded(key: string): boolean
  toggleRegion(key: string): void
  /**
   * Switching files clears the expansion. If a subscriber rejects the switch, the store restores
   * the previous file and expansion and notifies the current subscribers.
   */
  setFile(file: DiffFile | null): void
  onDidChange(listener: () => void): EditorDisposable
}

export function createDiffRegionStore(): DiffRegionStore {
  const listeners = new Set<() => void>()
  let expanded = new Set<string>()
  let currentFile: DiffFile | null = null

  return {
    getExpandedRegions: () => expanded,
    isExpanded: (key) => expanded.has(key),
    toggleRegion(key) {
      if (!expanded.delete(key)) expanded.add(key)
      notifyRegionListeners(listeners)
    },
    setFile(file) {
      if (sameRegionFile(currentFile, file)) return

      const previousFile = currentFile
      const previousExpanded = expanded
      currentFile = file
      expanded = new Set()
      try {
        notifyRegionListeners(listeners)
      } catch (error) {
        currentFile = previousFile
        expanded = previousExpanded
        notifyRollback(listeners)
        throw error
      }
    },
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
  }
}

function notifyRollback(listeners: ReadonlySet<() => void>): void {
  try {
    notifyRegionListeners(listeners)
  } catch {
    // Report the original rejection after restoring the observers.
  }
}

export function notifyRegionListeners(listeners: ReadonlySet<() => void>): void {
  let failure: { readonly error: unknown } | undefined
  for (const listener of Array.from(listeners)) {
    if (!listeners.has(listener)) continue
    try {
      listener()
    } catch (error) {
      failure ??= { error }
    }
  }
  if (failure) throw failure.error
}

// Region keys are absolute line positions, so changed content or hunk geometry clears expansion.
export function sameRegionFile(left: DiffFile | null, right: DiffFile | null): boolean {
  if (left === right) return true
  if (!left || !right || left.path !== right.path || left.isPartial !== right.isPartial)
    return false
  if (left.cacheKey !== undefined || right.cacheKey !== undefined)
    return left.cacheKey === right.cacheKey

  return (
    sameLines(left.oldLines, right.oldLines) &&
    sameLines(left.newLines, right.newLines) &&
    sameHunks(left.hunks, right.hunks)
  )
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
  return (
    left === right || (left.length === right.length && left.every((line, i) => line === right[i]))
  )
}

function sameHunks(left: readonly DiffHunk[], right: readonly DiffHunk[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every((hunk, i) => {
    const other = right[i]
    return (
      other !== undefined &&
      hunk.oldStart === other.oldStart &&
      hunk.oldLines === other.oldLines &&
      hunk.newStart === other.newStart &&
      hunk.newLines === other.newLines
    )
  })
}
