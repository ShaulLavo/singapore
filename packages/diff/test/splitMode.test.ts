import { afterEach, expect, it, vi } from 'vitest'
import { createBrowserDispatcher, type BrowserDispatcher } from '@shaulavo/hotkeys'
import { defaultEditorPacks, type Editor, type EditorPlugin } from '@singapore-editor/dom'
import { EditorTokenStore } from '@singapore-editor/core'
import { createLexicalPlugin, highlightLexical } from '@singapore-editor/lexical'
import { createVisibleEditor } from './support/visibleEditor'
import { createDiffEditorOptions, createDiffPlugin, type DiffPlugin } from '../src/editor'
import { createDiffRegionStore } from '../src'
import { PreparedDiffSyntaxSource } from '../src/diffSyntax'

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

const rustSource = {
  ...source,
  path: 'main.rs',
  languageId: 'rust',
  original: 'fn run() { let value = 42; }',
  modified: 'fn run() { let value = 43; }',
} as const

it('uses the file dialect during a pending preview and reconfigures unchanged rows', async () => {
  const waiting = Promise.withResolvers<null>()
  const preview = createLexicalPlugin({ mode: 'preview' })
  const options = {
    mode: 'split',
    source: rustSource,
    borrowPreparedSyntax: () => waiting.promise,
    splitLayout: { paneOptions: { original: { plugins: [preview] } } },
  } as const
  const diff = createDiffPlugin(options)
  mount(diff)
  const editor = diff.originalEditor!
  editor['view'].setScrollMetrics(0, 240, 640)
  const snapshot = editor.getTextSnapshot()
  const expected = (language: string) =>
    highlightLexical(rustSource.original, { language }).toTokens()
  expect(expected('rust')).not.toEqual(expected('python'))
  expect(editor.getState().languageId).toBeNull()
  expect(editor['syntax'].tokens.toTokens()).toEqual(expected('rust'))
  expect(editor['syntax'].copyTokens.length).toBe(0)
  expect(diff.getPaneProjection('original')).toMatchObject({ syntaxReady: false, tokens: [] })
  diff.configure({ ...options, source: { ...rustSource, languageId: 'python', path: 'main.py' } })
  expect(editor.getTextSnapshot()).toBe(snapshot)
  expect(editor.getState().languageId).toBeNull()
  expect(editor['syntax'].tokens.toTokens()).toEqual(expected('python'))
  waiting.resolve(null)
  await expect.poll(() => diff.getPaneProjection('original')?.syntaxReady).toBe(true)
  expect(editor['syntax'].tokens.length).toBe(0)
})

it('lets a standalone lexer color a static diff by filename unless explicitly disabled', () => {
  const lexical = createLexicalPlugin()
  const options = {
    mode: 'split',
    source: { ...rustSource, languageId: undefined },
    splitLayout: { paneOptions: { original: { plugins: [lexical] } } },
  } as const
  const diff = createDiffPlugin(options)
  mount(diff)
  const editor = diff.originalEditor!
  editor['view'].setScrollMetrics(0, 240, 640)
  const snapshot = editor.getTextSnapshot()
  const rust = highlightLexical(rustSource.original, { language: 'rust' }).toTokens()
  expect(editor['syntax'].tokens.toTokens()).toEqual(rust)
  expect(editor['syntax'].copyTokens.toTokens()).toEqual(rust)
  expect(diff.getPaneProjection('original')).toMatchObject({ syntaxReady: true, tokens: rust })
  diff.configure({ ...options, syntaxHighlight: false })
  expect(editor['syntax'].tokens.length).toBe(0)
  expect(editor['syntax'].copyTokens.length).toBe(0)
  expect(diff.getPaneProjection('original')?.tokens).toEqual([])
  diff.configure({ ...options, source: { ...options.source, path: 'main.py' } })
  expect(editor.getTextSnapshot()).toBe(snapshot)
  const python = highlightLexical(rustSource.original, { language: 'python' }).toTokens()
  expect(editor['syntax'].tokens.toTokens()).toEqual(python)
  expect(editor['syntax'].copyTokens.toTokens()).toEqual(python)
  expect(diff.getPaneProjection('original')?.tokens).toEqual(python)
})

it('republishes only the current standalone colors when a static pane scrolls', () => {
  const changes = vi.fn()
  const diff = createDiffPlugin({
    mode: 'split',
    source: {
      ...rustSource,
      original: 'fn old() {}\n'.repeat(500),
      modified: 'fn new() {}\n'.repeat(500),
    },
    splitLayout: { paneOptions: { original: { plugins: [createLexicalPlugin()] } } },
    onProjectionChange: changes,
  })
  mount(diff)
  const editor = diff.originalEditor!
  editor['view'].setScrollMetrics(0, 240, 640)
  const previous = diff.getPaneProjection('original')
  changes.mockClear()
  editor.setScrollPosition({ top: 5000 })
  const next = diff.getPaneProjection('original')!
  expect(next).not.toBe(previous)
  expect(next.tokens[0]?.start).toBeGreaterThan(1000)
  expect(next.tokens).toEqual(editor['syntax'].copyTokens.toTokens())
  expect(changes.mock.calls.at(-1)?.[0].original).toBe(next)
})

it('keeps a preview-only source out of static pane projections without a backend', () => {
  const preview = createLexicalPlugin({ mode: 'preview' })
  const diff = createDiffPlugin({
    mode: 'split',
    source: rustSource,
    splitLayout: { paneOptions: { original: { plugins: [preview] } } },
  })
  mount(diff)
  const editor = diff.originalEditor!
  editor['view'].setScrollMetrics(0, 240, 640)
  expect(editor['syntax'].tokens.length).toBeGreaterThan(0)
  expect(diff.getPaneProjection('original')?.tokens).toEqual([])
  editor.update({ plugins: [] })
  expect(diff.originalEditor).toBe(editor)
  editor.update({ plugins: [createLexicalPlugin()] })
  expect(diff.getPaneProjection('original')?.tokens).toEqual(editor['syntax'].tokens.toTokens())
  expect(diff.getPaneProjection('original')?.tokens.length).toBeGreaterThan(0)
})

it('allows a viewport preview on the original until a pending diff answers, even with no colors', async () => {
  const waiting = Promise.withResolvers<null>()
  const highlight = vi.fn(() =>
    EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'green' } }]),
  )
  const preview: EditorPlugin = {
    activate: (context) => context.registerViewportHighlighter({ mode: 'preview', highlight }),
  }
  const diff = createDiffPlugin({
    source,
    mode: 'split',
    borrowPreparedSyntax: () => waiting.promise,
    splitLayout: { paneOptions: { original: { plugins: [preview] } } },
  })
  mount(diff)
  const original = diff.originalEditor!
  expect(diff.getPaneProjection('original')?.syntaxReady).toBe(false)
  expect(original['syntax'].tokens.length).toBe(1)
  expect(original['syntax'].copyTokens.length).toBe(0)
  waiting.resolve(null)
  await expect.poll(() => diff.getPaneProjection('original')?.syntaxReady).toBe(true)
  expect(original['syntax'].tokens.length).toBe(0)
})

it('releases original paint and copy when a new syntax generation waits on the same rows', async () => {
  const waiting = Promise.withResolvers<null>()
  const highlight = () =>
    EditorTokenStore.fromTokens([{ start: 40, end: 43, style: { color: 'green' } }])
  const preview: EditorPlugin = {
    activate: (context) => context.registerViewportHighlighter({ mode: 'preview', highlight }),
  }
  const options = {
    source: { ...source, original: 'old\n'.repeat(100), modified: 'new\n'.repeat(100) },
    mode: 'split',
    splitLayout: { paneOptions: { original: { plugins: [preview] } } },
  } as const
  const reader = new PreparedDiffSyntaxSource(
    'old',
    Array.from({ length: 101 }, (_, i) => i * 4),
  )
  reader.setTokens([{ start: 40, end: 43, style: { color: 'red' } }])
  const diff = createDiffPlugin({
    ...options,
    borrowPreparedSyntax: ({ side }) => (side === 'old' ? [reader] : null),
  })
  const { editor: modified } = mount(diff)
  const editor = diff.originalEditor!
  editor['view'].setScrollMetrics(0, 240, 640)
  expect(editor['syntax'].copyTokens.styleAt(0).color).toBe('red')
  const snapshot = editor.getTextSnapshot()
  editor.setSelection(40, 43)
  modified.setScrollPosition({ top: 120 })
  editor.setScrollPosition({ top: 120 })
  const selection = editor.getSelections()
  const scroll = editor.getScrollPosition()
  expect(scroll.top).toBeGreaterThan(0)
  diff.configure({ ...options, borrowPreparedSyntax: () => waiting.promise })
  expect(diff.getPaneProjection('original')?.syntaxReady).toBe(false)
  expect(editor.getTextSnapshot()).toBe(snapshot)
  expect(editor.getSelections()).toEqual(selection)
  expect(editor.getScrollPosition()).toEqual(scroll)
  expect(editor['syntax'].copyTokens.length).toBe(0)
  expect(editor['syntax'].tokens.toTokens()).toEqual(highlight().toTokens())
  waiting.resolve(null)
  await expect.poll(() => diff.getPaneProjection('original')?.syntaxReady).toBe(true)
  expect(editor['syntax'].tokens.length).toBe(0)
})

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
  editor.update({ plugins: [] })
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

it('forwards hosted hotkeys, parent, and keymapContext to the split original editor', () => {
  const dispatcher = createBrowserDispatcher({
    root: document,
    platform: 'linux',
    keymap: [
      {
        keys: 'Control+K',
        command: 'workspace.customDiffChord',
        context: 'Editor && mode == diff',
      },
    ],
  })
  const parent = dispatcher.createNode({ context: 'Workspace' })
  const detachRoot = dispatcher.attachElement(parent, document.documentElement)
  const triggered = vi.fn(() => true)
  const removeHandler = parent.handle('workspace.customDiffChord', triggered)

  try {
    const plugin = createDiffPlugin({
      source,
      mode: 'split',
      syntaxHighlight: false,
      splitLayout: {
        paneOptions: {
          original: {
            hotkeys: dispatcher,
            hotkeysParent: parent,
            keymapContext: { mode: 'diff', extension: 'txt' },
          },
        },
      },
    })
    const host = document.createElement('div')
    document.body.append(host)
    const editor = createVisibleEditor(host, {
      ...createDiffEditorOptions(),
      hotkeys: dispatcher,
      hotkeysParent: parent,
      keymapContext: { mode: 'diff', extension: 'txt' },
      plugins: [plugin],
    })
    mounted.push({ editor, host })

    const original = plugin.originalEditor
    expect(original).not.toBeNull()
    expect(original!.getHotkeysHost().dispatcher).toBe(dispatcher)
    expect(editor.getHotkeysHost().dispatcher).toBe(dispatcher)

    const originalInput = original!.getInputElement()
    originalInput.focus()
    originalInput.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(triggered).toHaveBeenCalledTimes(1)

    const modifiedInput = editor.getInputElement()
    modifiedInput.focus()
    modifiedInput.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(triggered).toHaveBeenCalledTimes(2)

    const replacement = createBrowserDispatcher({ root: document, platform: 'linux', keymap: [] })
    const replacementParent = replacement.createNode({ context: 'Workspace' })
    try {
      plugin.configure({
        source,
        mode: 'split',
        syntaxHighlight: false,
        splitLayout: {
          paneOptions: {
            original: {
              hotkeys: replacement,
              hotkeysParent: replacementParent,
              keymapContext: { mode: 'diff', extension: 'ts' },
            },
          },
        },
      })
      expect(plugin.originalEditor?.getHotkeysHost().dispatcher).toBe(replacement)
    } finally {
      replacement.dispose()
    }
  } finally {
    removeHandler()
    detachRoot()
    dispatcher.dispose()
  }
})

it('remounts the split original pane when keymapContext changes between omitted and empty object', () => {
  const dispatcher = createBrowserDispatcher({
    root: document,
    platform: 'linux',
    keymap: [
      { keys: 'Control+K', command: 'workspace.fullModeChord', context: 'Editor && mode == full' },
    ],
  })
  const parent = dispatcher.createNode({ context: 'Workspace' })
  const detachRoot = dispatcher.attachElement(parent, document.documentElement)
  const triggered = vi.fn(() => true)
  const removeHandler = parent.handle('workspace.fullModeChord', triggered)

  try {
    const plugin = createDiffPlugin({
      source,
      mode: 'split',
      syntaxHighlight: false,
      splitLayout: {
        paneOptions: {
          original: { hotkeys: dispatcher, hotkeysParent: parent },
        },
      },
    })
    const host = document.createElement('div')
    document.body.append(host)
    const editor = createVisibleEditor(host, {
      ...createDiffEditorOptions(),
      hotkeys: dispatcher,
      hotkeysParent: parent,
      plugins: [plugin],
    })
    mounted.push({ editor, host })

    const initialOriginal = plugin.originalEditor
    expect(initialOriginal).not.toBeNull()
    initialOriginal!.getInputElement().focus()
    initialOriginal!.getInputElement().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(triggered).not.toHaveBeenCalled()

    plugin.configure({
      source,
      mode: 'split',
      syntaxHighlight: false,
      splitLayout: {
        paneOptions: {
          original: { hotkeys: dispatcher, hotkeysParent: parent, keymapContext: {} },
        },
      },
    })
    const updatedOriginal = plugin.originalEditor
    expect(updatedOriginal).not.toBeNull()
    expect(updatedOriginal).not.toBe(initialOriginal)
    updatedOriginal!.getInputElement().focus()
    updatedOriginal!.getInputElement().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(triggered).toHaveBeenCalledTimes(1)
  } finally {
    removeHandler()
    detachRoot()
    dispatcher.dispose()
  }
})

it('treats explicit undefined keymap and keymapContext identically to omitted on fresh mount and reconfigure', () => {
  const dispatcher = createBrowserDispatcher({
    root: document,
    platform: 'linux',
    keymap: [
      { keys: 'Control+K', command: 'workspace.diffModeChord', context: 'Editor && mode == diff' },
    ],
  })
  const parent = dispatcher.createNode({ context: 'Workspace' })
  const detachRoot = dispatcher.attachElement(parent, document.documentElement)
  const triggered = vi.fn(() => true)
  const removeHandler = parent.handle('workspace.diffModeChord', triggered)

  try {
    const freshPlugin = createDiffPlugin({
      source,
      mode: 'split',
      syntaxHighlight: false,
      splitLayout: {
        paneOptions: {
          original: {
            hotkeys: dispatcher,
            hotkeysParent: parent,
            keymap: undefined,
            keymapContext: undefined,
          },
        },
      },
    })
    const host = document.createElement('div')
    document.body.append(host)
    const editor = createVisibleEditor(host, {
      ...createDiffEditorOptions(),
      hotkeys: dispatcher,
      hotkeysParent: parent,
      plugins: [freshPlugin],
    })
    mounted.push({ editor, host })

    const freshOriginal = freshPlugin.originalEditor
    expect(freshOriginal).not.toBeNull()
    freshOriginal!.getInputElement().focus()
    freshOriginal!.getInputElement().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(triggered).toHaveBeenCalledTimes(1)

    freshPlugin.configure({
      source,
      mode: 'split',
      syntaxHighlight: false,
      splitLayout: {
        paneOptions: {
          original: { hotkeys: dispatcher, hotkeysParent: parent },
        },
      },
    })
    expect(freshPlugin.originalEditor).toBe(freshOriginal)
  } finally {
    removeHandler()
    detachRoot()
    dispatcher.dispose()
  }

  // Standalone (unhosted) original pane with explicit `keymap: undefined` still gets readonlyDiffPack
  // (where Alt+Z has no toggleWordWrap binding, unlike defaultEditorPacks) on mount and reconfigure.
  const standalonePlugin = createDiffPlugin({
    source,
    mode: 'split',
    syntaxHighlight: false,
    splitLayout: {
      paneOptions: {
        original: { keymap: undefined, keymapContext: undefined },
      },
    },
  })
  mount(standalonePlugin)
  const hasToggleWordWrap = (target: Editor) => {
    target.focus()
    const dispatcher = target.getHotkeysHost().dispatcher as BrowserDispatcher
    return dispatcher
      .explain('Alt+Z')
      .candidates.some((candidate) => candidate.binding.command === 'editor.action.toggleWordWrap')
  }
  expect(hasToggleWordWrap(standalonePlugin.originalEditor!)).toBe(false)

  // Reconfiguring to defaultEditorPacks binds Alt+Z, and reconfiguring back to `keymap: undefined` restores readonlyDiffPack.
  standalonePlugin.configure({
    source,
    mode: 'split',
    syntaxHighlight: false,
    splitLayout: {
      paneOptions: {
        original: { keymap: { packs: defaultEditorPacks, bindings: [] } },
      },
    },
  })
  expect(hasToggleWordWrap(standalonePlugin.originalEditor!)).toBe(true)

  standalonePlugin.configure({
    source,
    mode: 'split',
    syntaxHighlight: false,
    splitLayout: {
      paneOptions: {
        original: { keymap: undefined, keymapContext: undefined },
      },
    },
  })
  expect(hasToggleWordWrap(standalonePlugin.originalEditor!)).toBe(false)
})
