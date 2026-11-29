import { afterEach, expect, test } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import {
  createDiffEditorOptions,
  createDiffPlugin,
  type DiffPlugin,
} from '@singapore-editor/diff/editor'
import { createTextDiff, joinRenderLines, prepareDiffSyntax } from '@singapore-editor/diff'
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
        if (message.payload.type === 'highlightOpen') {
          opened.push(message.payload.packLanguageId ?? message.payload.languageId)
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
    const plugin = createDiffPlugin({ mode: 'document', syntaxBackend: backend })
    const reference = createDiffPlugin({ mode: 'document', syntaxBackend: backend })
    mount(plugin)
    mount(reference)
    let shown: { dispose(): void } | undefined
    try {
      const standalone = await prepareDiffSyntax(next, { backend })
      expect(opened).toEqual([react, react])
      reference.setFile(next, () => standalone)
      expect(reference.isSyntaxReady()).toBe(true)
      const expected = reference.getTokens()
      reference.setFile(null)
      opened.length = 0

      expect(await service.prepareDiff(first, theme)).toBe(true)
      expect(opened).toEqual([languageId, languageId])
      expect(service.canPrepareDiff({ ...first }, theme)).toBe(false)
      expect(service.canPrepareDiff(next, theme)).toBe(true)
      shown = service.showDiff(plugin, next, 'stacked', theme)
      await expect.poll(() => plugin.isSyntaxReady()).toBe(true)
      expect(opened).toEqual([languageId, languageId, react, react])
      expect(plugin.getTokens().length).toBeGreaterThan(0)
      expect(plugin.getTokens()).toEqual(expected)
    } finally {
      shown?.dispose()
      plugin.setFile(null)
      reference.setFile(null)
      await service.dispose()
    }
  },
)

test('known-good real worker prepared view paints synchronously and retains its owner', async () => {
  const { service, sent } = workerBoundary()
  const plugin = createDiffPlugin({
    mode: 'document',
    syntaxBackend: service.documentBackend(theme),
  })
  let shown: { dispose(): void } | undefined
  try {
    expect(await service.prepareDiff(file(), theme)).toBe(true)
    const requests = sent.filter((type) => type === 'highlightOpen').length
    shown = service.showDiff(plugin, file(), 'stacked', theme)
    expect(service.inspect().diffs).toMatchObject({ viewed: 0, borrowed: 0, prepared: 2 })
    const editor = mount(plugin)
    expect(plugin.isSyntaxReady()).toBe(true)
    expect(plugin.getTokens().length).toBeGreaterThan(0)
    editor.setText(joinRenderLines(plugin.getRows()), { tokens: plugin.getTokens() })
    expect(editor.materializeFullText()).toBe('const before = 1;\nconst after = 2;')
    expect(service.inspect().diffs).toMatchObject({ viewed: 1, borrowed: 2 })
    unmount(editor)
    expect(service.inspect().diffs).toMatchObject({ viewed: 0, borrowed: 0, prepared: 2 })
    const remounted = mount(plugin)
    expect(plugin.isSyntaxReady()).toBe(true)
    expect(plugin.getTokens().length).toBeGreaterThan(0)
    await service.awaitIdle()
    expect(sent.filter((type) => type === 'highlightOpen')).toHaveLength(requests)
    unmount(remounted)
    shown.dispose()
    plugin.setFile(null)
    expect(service.inspect().disposed).toBe(false)
  } finally {
    shown?.dispose()
    plugin.setFile(null)
    await service.dispose()
  }
})

test('bounded real worker two-view requests share active immutable sources', async () => {
  const { service, sent, recolor } = workerBoundary()
  const backend = service.documentBackend(theme)
  const first = createDiffPlugin({ mode: 'document', syntaxBackend: backend })
  const second = createDiffPlugin({ mode: 'document', syntaxBackend: backend })
  mount(first)
  mount(second)
  let a: { dispose(): void } | undefined
  let b: { dispose(): void } | undefined
  try {
    await service.prepareDiff(file(), theme)
    a = service.showDiff(first, file(), 'stacked', theme)
    b = service.showDiff(second, file(), 'stacked', theme)
    await expect.poll(() => second.isSyntaxReady()).toBe(true)
    await service.awaitIdle()
    expect(sent.filter((type) => type === 'highlightOpen')).toHaveLength(2)
    expect(second.getTokens()).toEqual(first.getTokens())
    a.dispose()
    first.setFile(null)
    expect(second.getTokens().length).toBeGreaterThan(0)
    expect(service.inspect().diffs).toMatchObject({ viewed: 1, borrowed: 2 })
    expect(service.inspect().disposed).toBe(false)
    recolor('#0000ff')
    await expect.poll(() => second.getTokens()[0]?.style.color?.toLowerCase()).toBe('#0000ff')
    expect(first.getTokens()).toEqual([])
  } finally {
    a?.dispose()
    b?.dispose()
    first.setFile(null)
    second.setFile(null)
    await service.dispose()
  }
})
