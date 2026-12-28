import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import {
  createEditorHighlighterOperation,
  createEditorStructuralOperation,
  type EditorStructuralOperationContext,
  type DocumentRead,
} from '@singapore-editor/core/internals'
import { createEmptySyntaxResult, EditorTokenStore, type EditorToken } from '@singapore-editor/core'

import { createDiffPlugin, type DiffOptions, type DiffPlugin } from '../src/editor'
import { createTextDiff, prepareDiffSyntax, type DiffFile, type DiffSyntaxBackend } from '../src'

/**
 * A diff prepared on intent paints coloured with its first rows: the plugin adopts the prepared
 * streams instead of scheduling a parse, and releases its readers when the view leaves.
 */

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function mountDiff(options: Omit<DiffOptions, 'source'> & { source?: DiffOptions['source'] }) {
  const config = { source: { kind: 'patch', file: typescriptDiff() } as const, ...options }
  const plugin = createDiffPlugin(config)
  const editor = new Editor(document.createElement('div'), { plugins: [plugin] })
  editors.push(editor)
  return { plugin, editor }
}

function pane(plugin: DiffPlugin) {
  return plugin.getPaneProjection('modified')!
}

describe('prepared diff syntax', () => {
  it('adopts prepared streams synchronously, without a parse', async () => {
    const backend = countingBackend()
    const file = typescriptDiff()
    const prepared = await prepareDiffSyntax(file, { backend: backend.backend, side: 'stacked' })
    expect(prepared.map((source) => source.side)).toEqual(['old', 'new'])
    const sessions = backend.sessions

    const { plugin } = mountDiff({
      source: { kind: 'patch', file },
      syntaxBackend: backend.backend,
      borrowPreparedSyntax: () => prepared,
    })

    expect(pane(plugin).syntaxReady).toBe(true)
    expect(tokenTexts(pane(plugin).tokens, pane(plugin).text)).toEqual(['old', 'new'])
    await flushPromises()
    expect(backend.sessions).toBe(sessions)
  })

  it('plain syntax release disposes owned sessions while retaining rows and expansion', async () => {
    const backend = countingBackend()
    const file = typescriptDiff()
    const prepared = await prepareDiffSyntax(file, { backend: backend.backend })
    const { plugin } = mountDiff({
      source: { kind: 'patch', file },
      syntaxBackend: backend.backend,
      borrowPreparedSyntax: () => prepared,
    })
    const key = pane(plugin).rows.find((row) => row.expandKey)?.expandKey
    expect(key).toBeDefined()
    if (!key) return
    plugin.toggleRegion(key)
    const rows = pane(plugin).rows
    plugin.configure({ source: { kind: 'patch', file }, syntaxHighlight: false })
    expect(pane(plugin).tokens).toEqual([])
    expect(pane(plugin).rows).toBe(rows)
    expect(pane(plugin).rows.find((row) => row.expandKey === key)?.expanded).toBe(true)
    expect(backend.disposed).toBe(2)
  })

  it('parses and disposes prepared streams that do not cover the pane side', async () => {
    const backend = countingBackend()
    const file = typescriptDiff()
    const prepared = await prepareDiffSyntax(file, { backend: backend.backend, side: 'new' })

    const { plugin } = mountDiff({
      source: { kind: 'patch', file },
      syntaxBackend: backend.backend,
      borrowPreparedSyntax: () => prepared,
    })

    expect(pane(plugin).syntaxReady).toBe(false)
    expect(backend.disposed).toBe(1)
    await flushUntil(() => pane(plugin).syntaxReady)
    expect(tokenTexts(pane(plugin).tokens, pane(plugin).text)).toEqual(['old', 'new'])
  })

  it('keeps prepared streams coloured across a theme change, adopted or not', async () => {
    const theme = themedBackend()
    const prepared = await prepareDiffSyntax(typescriptDiff(), { backend: theme.backend })

    theme.change('blue')
    await flushUntil(() => prepared.every((source) => source.tokens.styles[0]?.color === 'blue'))
    expect(prepared.map((source) => source.tokens.styles[0]?.color)).toEqual(['blue', 'blue'])

    const { editor, plugin } = mountDiff({
      syntaxBackend: theme.backend,
      borrowPreparedSyntax: () => prepared,
    })
    theme.change('green')
    await flushUntil(() => pane(plugin).tokens[0]?.style.color === 'green')
    expect(pane(plugin).tokens.every((token) => token.style.color === 'green')).toBe(true)

    editor.update({ plugins: [] })
    expect(theme.listeners.size).toBe(0)
  })

  it('awaits a preparation still running instead of parsing the file again', async () => {
    const backend = countingBackend()
    const file = typescriptDiff()
    const preparing = prepareDiffSyntax(file, { backend: backend.backend })
    let notified = 0
    const { plugin } = mountDiff({
      source: { kind: 'patch', file },
      syntaxBackend: backend.backend,
      borrowPreparedSyntax: () => preparing,
      onProjectionChange: (projection) => {
        if (projection.modified.syntaxReady) notified++
      },
    })
    expect(pane(plugin).syntaxReady).toBe(false)
    await flushUntil(() => pane(plugin).syntaxReady)

    expect(pane(plugin).tokens).toHaveLength(2)
    expect(notified).toBe(1)
    expect(backend.sessions).toBe(2)
  })

  it('falls back to parsing when the reader factory throws', async () => {
    const backend = countingBackend()
    const cancelled = vi.fn()
    const { plugin } = mountDiff({
      syntaxBackend: backend.backend,
      borrowPreparedSyntax: ({ signal }) => {
        signal.addEventListener('abort', cancelled, { once: true })
        throw new Error('No prepared readers')
      },
    })

    expect(cancelled).toHaveBeenCalledOnce()
    await flushUntil(() => pane(plugin).syntaxReady)
    expect(pane(plugin).tokens).toHaveLength(2)
    expect(backend.sessions).toBe(2)
  })

  it('rejects an older preparation when the same file object is attached again', async () => {
    const theme = themedBackend()
    const file = typescriptDiff()
    const older = await prepareDiffSyntax(file, { backend: theme.backend })
    const newer = await prepareDiffSyntax(file, { backend: theme.backend })
    const first = Promise.withResolvers<Awaited<ReturnType<typeof prepareDiffSyntax>>>()
    const second = Promise.withResolvers<Awaited<ReturnType<typeof prepareDiffSyntax>>>()
    const options = { source: { kind: 'patch', file } as const, syntaxBackend: theme.backend }
    const { plugin, editor } = mountDiff({ ...options, borrowPreparedSyntax: () => first.promise })
    plugin.configure({ ...options, borrowPreparedSyntax: () => second.promise })
    first.resolve(older)
    await flushPromises()
    expect(pane(plugin).syntaxReady).toBe(false)
    expect(pane(plugin).tokens).toEqual([])
    second.resolve(newer)
    await flushUntil(() => pane(plugin).syntaxReady)
    expect(pane(plugin).tokens).toHaveLength(2)
    expect(theme.listeners.size).toBe(2)
    editor.update({ plugins: [] })
    expect(theme.listeners.size).toBe(0)
  })

  it('disposes a late preparation for a file the view has left', async () => {
    const backend = countingBackend()
    const file = typescriptDiff()
    let finish!: () => void
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    const preparing = gate.then(() => prepareDiffSyntax(file, { backend: backend.backend }))
    const { editor } = mountDiff({
      source: { kind: 'patch', file },
      syntaxBackend: backend.backend,
      borrowPreparedSyntax: () => preparing,
    })
    editor.update({ plugins: [] })
    finish()
    await preparing
    await flushPromises()

    expect(backend.disposed).toBe(2)
  })

  it.each(['partial', 'disabled', 'live'] as const)(
    'does not acquire prepared sources when the pane is %s',
    async (mode) => {
      const file = { ...typescriptDiff(), isPartial: mode === 'partial' }
      const source =
        mode === 'live'
          ? ({ kind: 'live', original: '' } as const)
          : ({ kind: 'patch', file } as const)
      const borrowPreparedSyntax = vi.fn(() => [])
      const { plugin } = mountDiff({
        source,
        syntaxHighlight: mode !== 'disabled',
        borrowPreparedSyntax,
      })
      expect(borrowPreparedSyntax).not.toHaveBeenCalled()
      await flushPromises()
      expect(pane(plugin).tokens).toEqual([])
    },
  )

  it('an aborted preparation resolves empty and keeps no session', async () => {
    const backend = countingBackend()
    const controller = new AbortController()
    const preparing = prepareDiffSyntax(typescriptDiff(), {
      backend: backend.backend,
      signal: controller.signal,
    })
    controller.abort()

    await expect(preparing).resolves.toEqual([])
    expect(backend.disposed).toBe(backend.sessions)
  })
})

function typescriptDiff(): DiffFile {
  return createTextDiff({
    contextLines: 0,
    oldFile: { path: 'note.ts', text: 'keep\nold\nskip\n', languageId: 'typescript' },
    newFile: { path: 'note.ts', text: 'keep\nnew\nskip\n', languageId: 'typescript' },
  })
}

function countingBackend() {
  const counts = { sessions: 0, disposed: 0 }
  const backend: DiffSyntaxBackend = {
    kind: 'tree-sitter',
    provider: {
      operation: createEditorStructuralOperation((options) => {
        counts.sessions += 1
        let currentRead = options.initialRead
        let current = syntaxResultForOptions(options, currentRead)
        return {
          foldingSupport: 'supported',
          dispose: () => {
            counts.disposed += 1
          },
          getResult: () => current,
          getTokens: () => current.tokens,
          getSnapshotVersion: () => currentRead.revision.point.textVersion,
          analyze: async (read) => {
            currentRead = read
            current = syntaxResultForOptions(options, read)
            return current
          },
        }
      }),
    },
  }
  return {
    backend,
    get sessions() {
      return counts.sessions
    },
    get disposed() {
      return counts.disposed
    },
  }
}

function themedBackend() {
  const listeners = new Set<() => void>()
  let color = 'red'
  const refresh = async () => ({
    tokens: EditorTokenStore.fromTokens([{ start: 5, end: 8, style: { color } }]),
  })
  const backend: DiffSyntaxBackend = {
    kind: 'highlighter',
    provider: {
      operation: createEditorHighlighterOperation(() => ({
        analyze: refresh,
        dispose: () => undefined,
        onDidChangeTheme: (listener: () => void) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      })),
    },
  }
  return {
    backend,
    listeners,
    change(next: string) {
      color = next
      for (const listener of listeners) listener()
    },
  }
}

function syntaxResultForOptions(options: EditorStructuralOperationContext, read: DocumentRead) {
  const target = options.documentId.endsWith('#diff-old') ? 'old' : 'new'
  const start = read.text.readRange(0, read.text.length).indexOf(target)
  const tokens: EditorToken[] =
    start === -1 ? [] : [{ end: start + target.length, start, style: { color: 'rgb(1, 2, 3)' } }]
  return { ...createEmptySyntaxResult(), tokens }
}

function tokenTexts(tokens: readonly EditorToken[], text: string): string[] {
  return tokens.map((token) => text.slice(token.start, token.end))
}

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function flushUntil(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (done()) return
    await flushPromises()
  }
}
