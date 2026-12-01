import {
  createEmptySyntaxResult,
  EditorTokenStore,
  type EditorSyntaxProvider,
  type EditorSyntaxResult,
  type PortableAbortSignal,
} from '@singapore-editor/core'
import {
  createEditorHighlighterOperation,
  createEditorStructuralOperation,
} from '@singapore-editor/core/internals'
import { describe, expect, it } from 'vitest'

import { createTextDiff, prepareDiffSyntax, type DiffFile, type DiffSyntaxBackend } from '../src'
import { PreparedDiffSyntaxSource } from '../src/diffSyntax'

type Deferred<T> = {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function diffFile(oldText = 'const a = 1;\n', newText = 'const a = 2;\n'): DiffFile {
  return createTextDiff({
    oldFile: { path: 'sample.ts', text: oldText },
    newFile: { path: 'sample.ts', text: newText },
  })
}

describe('diff syntax color revision and epoch guards', () => {
  it('wakes immediately when theme B supersedes a stalled initial theme A without waiting for A', async () => {
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const stalledAGates: Array<Deferred<EditorSyntaxResult>> = []
    const enteredA = deferred<void>()
    let analyzeCalls = 0
    let recolorCalls = 0

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        foldingSupport: 'unsupported',
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        // Full-mode provider that can also query ranges (like TreeSitterSyntaxSession).
        canQueryRange: () => true,
        queryRange: async () => createEmptySyntaxResult(),
        analyze: async () => {
          analyzeCalls += 1
          // Cold parseOnly commit: admits parse immediately with colorKey: null.
          return { ...createEmptySyntaxResult(), colorKey: null }
        },
        recolorFull: (_signal?: PortableAbortSignal) => {
          recolorCalls += 1
          if (activeColorKey === 'theme-a') {
            const gate = deferred<EditorSyntaxResult>()
            stalledAGates.push(gate)
            enteredA.resolve()
            return gate.promise
          }
          return Promise.resolve({
            ...createEmptySyntaxResult(),
            colorKey: 'theme-b',
            tokens: EditorTokenStore.fromTokens([
              { start: 0, end: 5, style: { color: '#00ff00' } },
            ]),
          })
        },
        getResult: createEmptySyntaxResult,
        getTokens: () => [],
        getSnapshotVersion: () => 1,
        dispose: () => undefined,
      })),
    }

    const preparing = prepareDiffSyntax(diffFile(), {
      backend: { kind: 'tree-sitter', provider },
      side: 'new',
    })

    // Wait until initial sync A is stalled inside recolorFull.
    await enteredA.promise
    expect(analyzeCalls).toBe(1)
    expect(recolorCalls).toBe(1)

    // Switch to theme B while A's promise remains permanently unsettled.
    activeColorKey = 'theme-b'
    for (const listener of themeListeners) listener()

    const sources = await preparing
    expect(sources).toHaveLength(1)
    expect(sources[0]!.tokens.styles[0]?.color).toBe('#00ff00')
    expect(analyzeCalls).toBe(1)
    expect(recolorCalls).toBe(2)

    // Late resolution of stalled A must be discarded by colorEpoch.
    stalledAGates[0]!.resolve({
      ...createEmptySyntaxResult(),
      colorKey: 'theme-a',
      tokens: EditorTokenStore.fromTokens([{ start: 0, end: 5, style: { color: '#ff0000' } }]),
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(sources[0]!.tokens.styles[0]?.color).toBe('#00ff00')
    for (const source of sources) source.dispose()
  })

  it('remaps BOM and CRLF offsets via submittedTokens on both initial load and subsequent recolors', async () => {
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    let analyzeCalls = 0
    let recolorCalls = 0

    // Leading BOM (\uFEFF) + CRLF (\r\n) shift normalized document offsets vs submitted text offsets!
    const rawNewText = '\uFEFFconst a = 1;\r\nconst b = 3;'
    const fileWithBomCrlf: DiffFile = {
      ...diffFile(),
      oldLines: ['\uFEFFconst a = 1;\r', 'const b = 2;'],
      newLines: ['\uFEFFconst a = 1;\r', 'const b = 3;'],
    }

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        foldingSupport: 'unsupported',
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        analyze: async (read) => {
          analyzeCalls += 1
          // Document text has BOM stripped and CRLF normalized to LF:
          // "const a = 1;\nconst b = 3;" -> "const" on line 2 starts at offset 13.
          const text = read.text.readRange(0, read.text.length)
          const secondConst = text.indexOf('const b')
          return {
            ...createEmptySyntaxResult(),
            colorKey: activeColorKey,
            tokens: EditorTokenStore.fromTokens([
              { start: secondConst, end: secondConst + 5, style: { color: 'red' } },
            ]),
          }
        },
        recolorFull: async () => {
          recolorCalls += 1
          // Normalized offset 13..18 maps to submitted offset 15..20 (+1 BOM, +1 CR)!
          return {
            ...createEmptySyntaxResult(),
            colorKey: activeColorKey,
            tokens: EditorTokenStore.fromTokens([{ start: 13, end: 18, style: { color: 'blue' } }]),
          }
        },
        getResult: createEmptySyntaxResult,
        getTokens: () => [],
        getSnapshotVersion: () => 1,
        dispose: () => undefined,
      })),
    }

    const sources = await prepareDiffSyntax(fileWithBomCrlf, {
      backend: { kind: 'tree-sitter', provider },
      side: 'new',
    })

    try {
      expect(sources).toHaveLength(1)
      const expectedStart = rawNewText.indexOf('const b')
      expect(expectedStart).toBe(15)
      const initialTokens: Array<{ start: number; end: number; color: string | undefined }> = []
      sources[0]!.tokens.forEachInRange(0, sources[0]!.tokens.length, (start, end, styleId) => {
        initialTokens.push({ start, end, color: sources[0]!.tokens.styles[styleId]?.color })
      })
      expect(initialTokens).toEqual([
        { start: expectedStart, end: expectedStart + 5, color: 'red' },
      ])

      // Recolor on theme switch and verify submittedTokens remapping is preserved.
      const notified = deferred<void>()
      sources[0]!.onDidChangeTokens(() => notified.resolve())
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await notified.promise

      expect(analyzeCalls).toBe(1)
      expect(recolorCalls).toBe(1)
      const recoloredTokens: Array<{ start: number; end: number; color: string | undefined }> = []
      sources[0]!.tokens.forEachInRange(0, sources[0]!.tokens.length, (start, end, styleId) => {
        recoloredTokens.push({ start, end, color: sources[0]!.tokens.styles[styleId]?.color })
      })
      expect(recoloredTokens).toEqual([
        { start: expectedStart, end: expectedStart + 5, color: 'blue' },
      ])
    } finally {
      for (const source of sources) source.dispose()
    }
  })

  it('keeps last painted tokens on post-paint theme failure and preserves highlighter refresh()', async () => {
    let color = 'red'
    let failNext = false
    const listeners = new Set<() => void>()

    const backend: DiffSyntaxBackend = {
      kind: 'highlighter',
      provider: {
        operation: createEditorHighlighterOperation(() => ({
          configurationKey: () => `${color}:${failNext}`,
          onDidChangeTheme: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          analyze: async () => {
            if (failNext) throw new Error('highlighter theme failed')
            return {
              tokens: EditorTokenStore.fromTokens([{ start: 0, end: 5, style: { color } }]),
            }
          },
          dispose: () => undefined,
        })),
      },
    }

    const sources = await prepareDiffSyntax(diffFile(), { backend, side: 'new' })
    try {
      expect(sources[0]!.tokens.styles[0]?.color).toBe('red')

      // Post-paint failure keeps last painted tokens intact.
      failNext = true
      for (const listener of listeners) listener()
      await Promise.resolve()
      await Promise.resolve()
      expect(sources[0]!.tokens.styles[0]?.color).toBe('red')

      // Subsequent valid theme change recovers cleanly.
      const recovered = deferred<void>()
      sources[0]!.onDidChangeTokens(() => recovered.resolve())
      failNext = false
      color = 'green'
      for (const listener of listeners) listener()
      await recovered.promise
      expect(sources[0]!.tokens.styles[0]?.color).toBe('green')
    } finally {
      for (const source of sources) source.dispose()
    }
  })

  it('wakes waitForInitialTokens immediately when sync B supersedes a still-pending session.refresh() A', async () => {
    const source = new PreparedDiffSyntaxSource('new', [0])
    const pendingA = deferred<EditorSyntaxResult>()
    let calls = 0
    const session = {
      refresh: () => {
        calls += 1
        if (calls === 1) return pendingA.promise
        return Promise.resolve({
          ...createEmptySyntaxResult(),
          tokens: EditorTokenStore.fromTokens([{ start: 0, end: 5, style: { color: '#00ff00' } }]),
        })
      },
      dispose: () => undefined,
    }

    try {
      const waiting = source.waitForInitialTokens(session, () => true)
      expect(calls).toBe(1)

      // Start sync B while A's refresh() promise stays genuinely unsettled (never rejects).
      const syncB = source.syncTokens(session)
      await Promise.all([waiting, syncB])

      expect(calls).toBe(2)
      expect(source.tokens.styles[0]?.color).toBe('#00ff00')

      // Late resolution of A must not overwrite B.
      pendingA.resolve({
        ...createEmptySyntaxResult(),
        tokens: EditorTokenStore.fromTokens([{ start: 0, end: 5, style: { color: '#ff0000' } }]),
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(source.tokens.styles[0]?.color).toBe('#00ff00')
    } finally {
      source.dispose()
    }
  })
})
