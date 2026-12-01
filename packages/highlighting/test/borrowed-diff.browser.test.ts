import { afterEach, expect, test } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import {
  createDiffEditorOptions,
  createDiffPlugin,
  type DiffOptions,
  type DiffPlugin,
} from '@singapore-editor/diff/editor'
import { createTextDiff, prepareDiffSyntax } from '@singapore-editor/diff'
import { createHighlightingService, type HighlightingThemeSource } from '../src/index'

const listeners = new Set<() => void>()
const theme: HighlightingThemeSource = {
  current: () => ({ format: 'vscode', id: 'loan-proof' }),
  subscribe: (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
const file = () =>
  createTextDiff({
    oldFile: { path: 'loan.js', text: 'const before = 1;', languageId: 'javascript' },
    newFile: { path: 'loan.js', text: 'const after = 2;', languageId: 'javascript' },
  })

const mounted = new Map<Editor, HTMLElement>()
afterEach(() => {
  for (const editor of mounted.keys()) unmount(editor)
})

function mount(plugin: DiffPlugin): Editor {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:400px;height:180px'
  document.body.append(host)
  const editor = new Editor(host, { ...createDiffEditorOptions(), plugins: [plugin] })
  mounted.set(editor, host)
  return editor
}

function unmount(editor: Editor): void {
  editor.dispose()
  mounted.get(editor)?.remove()
  mounted.delete(editor)
}

function workerBoundary() {
  const sent: string[] = []
  const opened: string[] = []
  let color = '#ff0000'
  const service = createHighlightingService({
    resolveTheme: async () => ({
      name: 'loan-proof',
      tokenColors: [{ scope: ['keyword', 'storage'], settings: { foreground: color } }],
    }),
    treeSitterWorker: () => {
      const worker = new Worker(
        new URL('../../tree-sitter/src/treeSitter/treeSitter.worker.ts', import.meta.url),
        { type: 'module' },
      )
      const postMessage = worker.postMessage.bind(worker)
      worker.postMessage = (message) => {
        sent.push(message.payload.type)
        if (
          (message.payload.type === 'parse' || message.payload.type === 'queryRange') &&
          message.payload.theme
        ) {
          opened.push(message.payload.theme.packLanguageId ?? message.payload.languageId)
        }
        postMessage(message)
      }
      return worker
    },
  })
  return {
    service,
    sent,
    opened,
    recolor(next: string) {
      color = next
      for (const listener of listeners) listener()
    },
  }
}

test.each([
  ['typescript', 'ts', 'tsx'],
  ['javascript', 'js', 'jsx'],
])(
  'equal %s text preserves the real %s and %s grammar dispatch',
  async (languageId, plain, react) => {
    const { service, opened } = workerBoundary()
    const backend = service.documentBackend(theme)
    const first = createTextDiff({
      oldFile: { path: `input.${plain}`, text: 'const before = <Before />;', languageId },
      newFile: { path: `input.${plain}`, text: 'const after = <After />;', languageId },
    })
    const next = { ...first, path: `input.${react}` }
    try {
      const standalone = await prepareDiffSyntax(next, { backend })
      expect(opened).toEqual([react, react])
      const reference = createDiffPlugin({
        source: { kind: 'patch', file: next },
        syntaxBackend: backend,
        borrowPreparedSyntax: () => standalone,
      })
      const referenceEditor = mount(reference)
      expect(pane(reference).syntaxReady).toBe(true)
      const expected = pane(reference).tokens
      unmount(referenceEditor)
      opened.length = 0

      expect(await service.prepareDiff(first, theme)).toBe(true)
      expect(opened).toEqual([languageId, languageId])
      expect(service.canPrepareDiff({ ...first }, theme)).toBe(false)
      expect(service.canPrepareDiff(next, theme)).toBe(true)
      const plugin = createDiffPlugin(options(service, next))
      const editor = mount(plugin)
      await expect.poll(() => pane(plugin).syntaxReady).toBe(true)
      expect(opened).toEqual([languageId, languageId, react, react])
      expect(pane(plugin).tokens.length).toBeGreaterThan(0)
      expect(pane(plugin).tokens).toEqual(expected)
      unmount(editor)
    } finally {
      await service.dispose()
    }
  },
)

function options(
  service: ReturnType<typeof createHighlightingService>,
  current = file(),
): DiffOptions {
  return {
    source: { kind: 'patch', file: current },
    syntaxBackend: service.documentBackend(theme),
    borrowPreparedSyntax: service.borrowDiffSyntax(theme),
  }
}

function pane(plugin: DiffPlugin) {
  return plugin.getPaneProjection('modified')!
}

test('prepared worker syntax remains warm through split, unified and remount', async () => {
  const { service, sent } = workerBoundary()
  const settings = options(service)
  const plugin = createDiffPlugin(settings)
  try {
    expect(await service.prepareDiff(file(), theme)).toBe(true)
    const requests = sent.filter((type) => type === 'parse').length
    expect(service.inspect().diffs).toMatchObject({ viewed: 0, borrowed: 0, prepared: 2 })
    const editor = mount(plugin)
    expect(pane(plugin).syntaxReady).toBe(true)
    expect(pane(plugin).tokens.length).toBeGreaterThan(0)
    expect(editor.materializeFullText()).toBe('const before = 1;\nconst after = 2;')
    expect(service.inspect().diffs).toMatchObject({ viewed: 1, borrowed: 2 })

    plugin.configure({ ...settings, mode: 'split' })
    expect(plugin.originalEditor?.materializeFullText()).toBe('const before = 1;')
    expect(plugin.getPaneProjection('original')?.tokens.length).toBeGreaterThan(0)
    expect(pane(plugin).tokens.length).toBeGreaterThan(0)
    expect(service.inspect().diffs).toMatchObject({ viewed: 2, borrowed: 2 })
    plugin.configure(settings)
    expect(service.inspect().diffs).toMatchObject({ viewed: 1, borrowed: 2 })

    unmount(editor)
    expect(service.inspect().diffs).toMatchObject({ viewed: 0, borrowed: 0, prepared: 2 })
    const remounted = mount(plugin)
    expect(pane(plugin).syntaxReady).toBe(true)
    expect(pane(plugin).tokens.length).toBeGreaterThan(0)
    await service.awaitIdle()
    expect(sent.filter((type) => type === 'parse')).toHaveLength(requests)
    unmount(remounted)
    expect(service.inspect().disposed).toBe(false)
  } finally {
    await service.dispose()
  }
})

test('two mounted views share immutable worker sources', async () => {
  const { service, sent, recolor } = workerBoundary()
  const settings = options(service)
  const first = createDiffPlugin(settings)
  const second = createDiffPlugin(settings)
  try {
    await service.prepareDiff(file(), theme)
    const firstEditor = mount(first)
    const secondEditor = mount(second)
    await expect.poll(() => pane(second).syntaxReady).toBe(true)
    await service.awaitIdle()
    expect(sent.filter((type) => type === 'parse')).toHaveLength(2)
    expect(pane(second).tokens).toEqual(pane(first).tokens)
    unmount(firstEditor)
    expect(pane(second).tokens.length).toBeGreaterThan(0)
    expect(service.inspect().diffs).toMatchObject({ viewed: 1, borrowed: 2 })
    recolor('#0000ff')
    await expect.poll(() => pane(second).tokens[0]?.style.color?.toLowerCase()).toBe('#0000ff')
    expect(first.getProjection()).toBeNull()
    unmount(secondEditor)
  } finally {
    await service.dispose()
  }
})
