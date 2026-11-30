import { afterEach, expect, it, vi } from 'vitest'
import type { Editor } from '@singapore-editor/dom'
import { createVisibleEditor } from './support/visibleEditor'
import { createDiffEditorOptions, createDiffPlugin, type DiffPlugin } from '../src/editor'
import { createDiffRegionStore } from '../src'

const mounted: { editor: Editor; host: HTMLElement }[] = []

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    entry.editor.dispose()
    entry.host.remove()
  }
})

const source = {
  kind: 'snapshot',
  original: 'alpha\nbeta\ngamma',
  modified: 'alpha\nbeta\nGAMMA',
  path: 'note.txt',
  contextLines: 0,
} as const

function mount(plugin: DiffPlugin) {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = createVisibleEditor(host, { ...createDiffEditorOptions(), plugins: [plugin] })
  mounted.push({ editor, host })
  return { editor, host }
}

function keyOf(plugin: DiffPlugin) {
  return plugin.getPaneProjection('modified')!.rows.find((row) => row.expandKey)!.expandKey!
}

it('uses one active store subscription across both panes and releases it on removal', () => {
  const regions = createDiffRegionStore()
  const subscribe = regions.onDidChange
  const release = vi.fn()
  const subscription = vi.spyOn(regions, 'onDidChange').mockImplementation((listener) => {
    const active = subscribe(listener)
    return {
      dispose() {
        release()
        active.dispose()
      },
    }
  })
  const options = { source, regions, mode: 'split', syntaxHighlight: false } as const
  createDiffPlugin(options)
  const plugin = createDiffPlugin(options)
  expect(subscription).not.toHaveBeenCalled()

  const { editor } = mount(plugin)
  expect(subscription).toHaveBeenCalledTimes(1)
  const key = keyOf(plugin)
  regions.toggleRegion(key)
  expect(plugin.originalEditor?.materializeFullText()).toBe('alpha\nbeta\ngamma')
  expect(editor.materializeFullText()).toBe('alpha\nbeta\nGAMMA')
  editor.removePlugin(plugin)
  expect(release).toHaveBeenCalledTimes(1)
  expect(plugin.originalEditor).toBeNull()

  const again = mount(plugin)
  expect(subscription).toHaveBeenCalledTimes(2)
  expect(again.editor.materializeFullText()).toContain('alpha')
  regions.toggleRegion(key)
  expect(again.editor.materializeFullText()).toBe('GAMMA')
})

it('retains region expansion across orientation and equivalent source updates', () => {
  const regions = createDiffRegionStore()
  const options = { source, regions, mode: 'split', syntaxHighlight: false } as const
  const plugin = createDiffPlugin(options)
  const { editor } = mount(plugin)
  const key = keyOf(plugin)
  plugin.toggleRegion(key)
  plugin.configure({ ...options, mode: 'unified', source: { ...source } })
  expect(regions.isExpanded(key)).toBe(true)
  expect(editor.materializeFullText()).toBe('alpha\nbeta\ngamma\nGAMMA')

  plugin.configure({ ...options, source: { ...source, modified: 'alpha\nbeta\nnew' } })
  expect(regions.getExpandedRegions().size).toBe(0)
  expect(editor.materializeFullText()).toBe('new')
})

it('keeps the default expansion store isolated to its diff', () => {
  const options = { source, mode: 'split', syntaxHighlight: false } as const
  const first = createDiffPlugin(options)
  const second = createDiffPlugin(options)
  mount(first)
  mount(second)
  first.toggleRegion(keyOf(first))
  expect(first.originalEditor?.materializeFullText()).toBe('alpha\nbeta\ngamma')
  expect(second.originalEditor?.materializeFullText()).toBe('gamma')
})
