import type { EditorDisposable } from '@singapore-editor/core'
import type { DiffFile, DiffHunk } from './types'

/**
 * Which collapsed regions are expanded, and who owns that answer.
 *
 * Split mode is two editors holding two documents, which means two plugin instances — and a
 * separator row is one region shown twice, once per side. If each instance kept its own expansion
 * set, one gutter click would expand the left pane and leave the right where it was, and every row
 * below would be misaligned. That is the single property split mode exists to hold (§C7).
 *
 * So expansion is a store the sides *share* rather than state each side owns. A host building a
 * split view creates one store and passes it to both plugins; a stacked host passes nothing and
 * gets a private one. This is not the mirroring §C5 forbids — nobody is keeping a second copy in
 * sync. There is one copy, and both sides read it.
 */
export type DiffRegionStore = {
  getExpandedRegions(): ReadonlySet<string>
  isExpanded(key: string): boolean
  toggleRegion(key: string): void
  /**
   * Points the store at a diff. Expansion is per *diff*, not per path — see the note below — so
   * this drops the current set whenever the identity changes.
   */
  setFile(file: DiffFile | null): void
  onDidChange(listener: () => void): EditorDisposable
}

export function createDiffRegionStore(): DiffRegionStore {
  const listeners = new Set<() => void>()
  let expanded = new Set<string>()
  let currentFile: DiffFile | null = null

  const notify = (delivered?: (() => void)[]): void => {
    for (const listener of listeners) {
      listener()
      delivered?.push(listener)
    }
  }

  return {
    getExpandedRegions: () => expanded,
    isExpanded: (key) => expanded.has(key),
    toggleRegion(key) {
      if (!expanded.delete(key)) expanded.add(key)
      notify()
    },
    setFile(file) {
      if (sameRegionFile(currentFile, file)) return

      const previousFile = currentFile
      const previousExpanded = expanded
      currentFile = file
      expanded = new Set()
      const delivered: (() => void)[] = []
      try {
        notify(delivered)
      } catch (error) {
        currentFile = previousFile
        expanded = previousExpanded
        notifyRollback(listeners, delivered)
        throw error
      }
    },
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
  }
}

function notifyRollback(
  listeners: ReadonlySet<() => void>,
  delivered: readonly (() => void)[],
): void {
  for (const listener of delivered) {
    if (!listeners.has(listener)) continue
    try {
      listener()
    } catch {
      // Keep restoring the other observers and report the original rejection.
    }
  }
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
