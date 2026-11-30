// @vitest-environment node
import { expect, it, vi } from 'vitest'
import {
  createDiffProjectionController,
  createDiffRegionStore,
  createSplitProjection,
  createStackedProjection,
  createTextDiff,
} from '../src'

const file = createTextDiff({
  contextLines: 0,
  oldFile: { path: 'note.txt', text: 'alpha\nbeta\ngamma\n' },
  newFile: { path: 'note.txt', text: 'alpha\nbeta\nGAMMA\n' },
})

it('shares expansion and caches projections until the store changes', () => {
  const regions = createDiffRegionStore()
  const independentRegions = createDiffRegionStore()
  const left = createDiffProjectionController(file, regions)
  const right = createDiffProjectionController(file, regions)
  const independent = createDiffProjectionController(file, independentRegions)
  const onChange = vi.fn()
  left.onDidChange(onChange)
  try {
    const collapsed = left.getStackedProjection()
    const split = left.getSplitProjection()
    expect(collapsed).toEqual(createStackedProjection(file))
    expect(split).toEqual(createSplitProjection(file))
    expect(left.getStackedProjection()).toBe(collapsed)
    expect(left.getSplitProjection()).toBe(split)
    const key = collapsed.rows.find((row) => row.expandable)?.expandKey
    if (!key) throw new Error('Expected an expandable region')
    regions.toggleRegion(key)
    expect(onChange).toHaveBeenCalledTimes(1)
    const expanded = left.getStackedProjection()
    expect(expanded.rows.map((row) => row.text)).toContain('alpha')
    expect(right.getStackedProjection()).toEqual(expanded)
    expect(independent.getStackedProjection()).toEqual(collapsed)
    expect(left.getStackedProjection()).toBe(expanded)
    expect(left.getSplitProjection()).not.toBe(split)
    expect(left.getSplitProjection().rightRows[1]?.newLineNumber).toBe(1)
    expect(createStackedProjection(file)).toEqual(collapsed)

    left.dispose()
    regions.toggleRegion(key)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(left.getStackedProjection()).toBe(expanded)
    expect(right.getStackedProjection()).toEqual(collapsed)
  } finally {
    left.dispose()
    right.dispose()
    independent.dispose()
  }
})

it('restores a published projection even when its observer rejected the new file', () => {
  const regions = createDiffRegionStore()
  const controller = createDiffProjectionController(file, regions)
  try {
    const key = controller.getStackedProjection().rows.find((row) => row.expandable)?.expandKey
    if (!key) throw new Error('Expected an expandable region')
    regions.toggleRegion(key)
    const expanded = controller.getStackedProjection()
    let published = expanded
    const failure = new Error('Observer rejected the new file')
    controller.onDidChange(() => {
      published = controller.getStackedProjection()
      if (!regions.isExpanded(key)) throw failure
    })
    const replacement = createTextDiff({
      contextLines: 0,
      oldFile: { path: 'note.txt', text: 'alpha\nbeta\ngamma\n' },
      newFile: { path: 'note.txt', text: 'alpha\nbeta\nchanged\n' },
    })

    expect(() => regions.setFile(replacement)).toThrow(failure)
    expect(regions.isExpanded(key)).toBe(true)
    expect(published).toEqual(expanded)
  } finally {
    controller.dispose()
  }
})

it('restores every controller observer when an earlier callback throws during rollback', () => {
  const regions = createDiffRegionStore()
  const controller = createDiffProjectionController(file, regions)
  try {
    const key = controller.getStackedProjection().rows.find((row) => row.expandable)?.expandKey
    if (!key) throw new Error('Expected an expandable region')
    regions.toggleRegion(key)
    const expanded = controller.getStackedProjection()
    let published = expanded
    let restoring = false
    const rejection = new Error('Host rejected the proposed file')
    controller.onDidChange(() => {
      if (restoring) throw new Error('Earlier observer failed during restoration')
    })
    controller.onDidChange(() => {
      published = controller.getStackedProjection()
    })
    const rejecting = regions.onDidChange(() => {
      if (regions.isExpanded(key)) return
      restoring = true
      throw rejection
    })
    const replacement = createTextDiff({
      contextLines: 0,
      oldFile: { path: 'note.txt', text: 'alpha\nbeta\ngamma\n' },
      newFile: { path: 'note.txt', text: 'alpha\nbeta\nchanged\n' },
    })
    try {
      expect(() => regions.setFile(replacement)).toThrow(rejection)
    } finally {
      rejecting.dispose()
    }
    expect(restoring).toBe(true)
    expect(regions.isExpanded(key)).toBe(true)
    expect(published).toEqual(expanded)
  } finally {
    controller.dispose()
  }
})
