import {
  createEditorBufferSession,
  createEditorTextBuffer,
  createEmptySyntaxResult,
  EditorTokenStore,
  type EditorDisposable,
  type EditorSyntaxProvider,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorTheme,
  type PortableAbortSignal,
} from '@singapore-editor/core'
import {
  createEditorDocumentAnalysis,
  createEditorStructuralOperation,
  setRetainedSyntaxDisplayDemand,
  type DocumentRead,
} from '@singapore-editor/core/internals'
import { describe, expect, it, vi } from 'vitest'

import { createSnippetTokensFeature } from '../src/editor/language/snippetTokensFeature'
import {
  createEditorSyntaxController,
  EditorSyntaxController,
  type EditorThemeCommitEvent,
} from '../src/editor/language/syntaxController'
import { createEditorPreparedDocument } from '../src/editor/preparedDocument'
import { EditorPluginHost } from '../src/plugins'
import { createEmptySyntaxRuntime } from './factories/syntaxRuntime'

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

function makeTokens(range: EditorSyntaxRange, color: string): EditorTokenStore {
  if (range.endIndex <= range.startIndex) return EditorTokenStore.empty()
  return EditorTokenStore.fromTokens([
    {
      start: range.startIndex,
      end: Math.min(range.endIndex, range.startIndex + 4),
      style: { color },
    },
  ])
}

function makeRangeResult(
  range: EditorSyntaxRange,
  color: string,
  options: {
    readonly colorKey?: string | null
    readonly theme?: EditorTheme | null
    readonly themeId?: string | null
    readonly partial?: boolean
    readonly coveredRange?: EditorSyntaxRange
  } = {},
): EditorSyntaxResult {
  const base = createEmptySyntaxResult({ requestedRanges: [range] })
  return {
    ...base,
    colorKey: options.colorKey,
    theme: options.theme,
    themeId: options.themeId,
    tokens: makeTokens(range, color),
    projection: {
      ...base.projection,
      analysis: options.partial
        ? { kind: 'partial', coveredRange: options.coveredRange ?? range }
        : { kind: 'full', coveredRange: options.coveredRange ?? range },
    },
  }
}

function createControllerHarness(options: {
  readonly text: string
  readonly languageId: string | null
  readonly provider: EditorSyntaxProvider
  readonly visibleRange: EditorSyntaxRange | null
  readonly mountedRange?: EditorSyntaxRange | null
  readonly documentId?: string
}) {
  const buffer = createEditorTextBuffer(options.text)
  const session = createEditorBufferSession(buffer)
  const analysis = createEditorDocumentAnalysis({
    buffer,
    documentId: options.documentId ?? 'color-revision.ts',
  })
  const pluginHost = new EditorPluginHost([
    {
      name: 'test-syntax-plugin',
      activate: (context) => {
        context.registerSyntaxProvider(options.provider, createEditorSyntaxController)
      },
    },
  ])

  let visibleRange = options.visibleRange
  let mountedRange = options.mountedRange ?? null
  const adoptedTokens: EditorTokenStore[] = []
  const themeChanges: Array<EditorTheme | null> = []
  const committedThemes: EditorThemeCommitEvent[] = []
  const initialPaints: Array<{ readonly phase: string; readonly status?: string }> = []

  const syntax = new EditorSyntaxController({
    pluginHost,
    getDocumentVersion: () => 1,
    getDocumentId: () => options.documentId ?? 'color-revision.ts',
    getCurrentSessionDocumentId: () => options.documentId ?? 'color-revision.ts',
    getTextVersion: () => 1,
    getLanguageId: () => options.languageId,
    getSession: () => session,
    getVisibleSyntaxRange: () => visibleRange,
    getMountedSyntaxRange: () => mountedRange,
    adoptTokens: (tokens) => {
      adoptedTokens.push(tokens)
    },
    clearSyntaxFolds: () => undefined,
    setSyntaxFolds: () => undefined,
    notifyChange: () => undefined,
    notifyViewUpdate: () => undefined,
    onInitialPaint: (event) => {
      initialPaints.push(event)
    },
    notifyThemeChanged: () => {
      themeChanges.push(syntax.theme ?? syntax.providerTheme)
    },
    onDidCommitTheme: (event) => {
      committedThemes.push(event)
    },
  })

  syntax.startDocument({
    documentId: options.documentId ?? 'color-revision.ts',
    languageId: options.languageId,
    snapshot: session.getSnapshot(),
    textSnapshot: session.getTextSnapshot(),
    analysis,
  })
  syntax.notifyBaseTextPainted()

  return {
    buffer,
    session,
    analysis,
    pluginHost,
    syntax,
    adoptedTokens,
    themeChanges,
    committedThemes,
    initialPaints,
    setVisibleRange(next: EditorSyntaxRange | null) {
      visibleRange = next
    },
    setMountedRange(next: EditorSyntaxRange | null) {
      mountedRange = next
    },
    dispose() {
      syntax.dispose()
      pluginHost.dispose()
      analysis.dispose()
    },
  }
}

describe('StructuralEntry color revision isolation', () => {
  it('does not abort or drop an in-flight analyze() when the theme changes', async () => {
    const buffer = createEditorTextBuffer('const answer = 42;\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'analyze-inflight.ts' })
    const analyzeGate = deferred<EditorSyntaxResult>()
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    let analyzeCalls = 0
    let analyzeAborted = false
    let recolorCalls = 0

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        analyze: (_read: DocumentRead, signal: PortableAbortSignal) => {
          analyzeCalls += 1
          signal.addEventListener('abort', () => {
            analyzeAborted = true
          })
          return analyzeGate.promise
        },
        // Full-mode provider that also supports queryRange (like TreeSitterSyntaxSession).
        canQueryRange: () => true,
        queryRange: async (range: EditorSyntaxRange) =>
          makeRangeResult(range, 'green', { colorKey: activeColorKey }),
        recolorFull: async () => {
          recolorCalls += 1
          return {
            ...createEmptySyntaxResult(),
            colorKey: activeColorKey,
            tokens: makeTokens({ startIndex: 0, endIndex: 5 }, 'green'),
          }
        },
      })),
    }

    const lease = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      syntaxMode: 'full',
    })!

    try {
      const initialRecolor = lease.recolor()
      await vi.waitFor(() => expect(analyzeCalls).toBe(1))

      // Switch theme while analyze() is still in flight.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      expect(analyzeAborted).toBe(false)

      // Complete initial parse with old theme A colors: parse commits independently without reparsing.
      analyzeGate.resolve({
        ...createEmptySyntaxResult(),
        colorKey: 'theme-a',
        tokens: makeTokens({ startIndex: 0, endIndex: 5 }, 'red'),
      })

      const settled = await initialRecolor
      expect(analyzeCalls).toBe(1)
      expect(recolorCalls).toBe(1)
      expect(settled.colorKey).toBe('theme-b')
      expect(settled.tokens).toBeInstanceOf(EditorTokenStore)
      expect((settled.tokens as EditorTokenStore).styles[0]?.color).toBe('green')
      expect(lease.read()).toMatchObject({ kind: 'ready', result: settled })
    } finally {
      lease.dispose()
      analysis.dispose()
    }
  })

  it('commits initial full-mode parse even when theme coloring fails and recolors on next theme without reparsing', async () => {
    const buffer = createEditorTextBuffer('const answer = 42;\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'full-theme-fail.ts' })
    let activeColorKey = 'broken-theme'
    const themeListeners = new Set<() => void>()
    let analyzeCalls = 0
    let recolorCalls = 0

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        analyze: async () => {
          analyzeCalls += 1
          // Cold parseOnly commit: parse succeeds with colorKey: null even while theme fails.
          return { ...createEmptySyntaxResult(), colorKey: null }
        },
        canQueryRange: () => true,
        queryRange: async (range) => makeRangeResult(range, 'unused', { colorKey: activeColorKey }),
        recolorFull: async () => {
          recolorCalls += 1
          if (activeColorKey === 'broken-theme') {
            throw new Error('theme resolver failed')
          }
          return {
            ...createEmptySyntaxResult(),
            colorKey: activeColorKey,
            tokens: makeTokens({ startIndex: 0, endIndex: 5 }, 'blue'),
          }
        },
      })),
    }

    const lease = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      syntaxMode: 'full',
    })!

    try {
      await expect(lease.recolor()).rejects.toThrow('theme resolver failed')
      expect(analyzeCalls).toBe(1)
      expect(recolorCalls).toBe(1)
      // Base parse is committed, but full read is pending because currentColorKey has no valid fullColored.
      expect(lease.readBaseResult()).not.toBeNull()
      expect(lease.read().kind).toBe('pending')
      expect(lease.getTokens()).toEqual([])

      activeColorKey = 'working-theme'
      for (const listener of themeListeners) listener()

      const recovered = await lease.refresh(buffer.getTextSnapshot())
      expect(analyzeCalls).toBe(1)
      expect(recolorCalls).toBe(2)
      expect(recovered.colorKey).toBe('working-theme')
      expect((recovered.tokens as EditorTokenStore).styles[0]?.color).toBe('blue')
      expect(lease.read()).toMatchObject({ kind: 'ready', result: recovered })
      expect(lease.getResult()).toBe(recovered)
      expect(lease.getTokens()).toBe(recovered.tokens)
    } finally {
      lease.dispose()
      analysis.dispose()
    }
  })

  it('never resurrects old-theme ReadyRange via protectContributor or return-only queries', async () => {
    const buffer = createEditorTextBuffer('const alpha = 1;\nconst beta = 2;\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'contributor-iso.ts' })
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const inFlightQuery = deferred<EditorSyntaxResult>()
    let rangeCalls = 0
    const rangeA: EditorSyntaxRange = { startIndex: 0, endIndex: 16 }
    const rangeB: EditorSyntaxRange = { startIndex: 17, endIndex: 33 }

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        queryRange: (range: EditorSyntaxRange) => {
          rangeCalls += 1
          if (rangeCalls === 2) return inFlightQuery.promise
          return Promise.resolve(
            makeRangeResult(range, activeColorKey === 'theme-a' ? 'red' : 'blue', {
              colorKey: activeColorKey,
            }),
          )
        },
      })),
    }

    const viewA = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      syntaxMode: 'range',
    })!
    const viewB = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      syntaxMode: 'range',
    })!

    try {
      const oldA = await viewA.queryRange(rangeA)
      const snapshot = buffer.getTextSnapshot()
      setRetainedSyntaxDisplayDemand(viewA, { kind: 'frame', snapshot, ranges: [rangeA] }, [
        { range: rangeA, result: oldA },
      ])

      // Start an in-flight rangeB query under theme-a.
      const pendingB = viewA.queryRange(rangeB)
      await vi.waitFor(() => expect(rangeCalls).toBe(2))

      // Switch to theme-b while viewA still holds oldA contributor and pendingB is in flight.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()

      // Re-assert viewA's old painted contributor: protectContributor must NOT resurrect oldA into ranges.
      setRetainedSyntaxDisplayDemand(viewA, { kind: 'frame', snapshot, ranges: [rangeA] }, [
        { range: rangeA, result: oldA },
      ])
      expect(viewB.read(rangeA).kind).toBe('pending')

      // Resolve the return-only old-theme query for rangeB: must NOT populate ranges or resultOrigins.
      const staleB = makeRangeResult(rangeB, 'red', { colorKey: 'theme-a' })
      inFlightQuery.resolve(staleB)
      await expect(pendingB).resolves.toBe(staleB)

      setRetainedSyntaxDisplayDemand(viewA, { kind: 'frame', snapshot, ranges: [rangeA, rangeB] }, [
        { range: rangeA, result: oldA },
        { range: rangeB, result: staleB },
      ])
      expect(viewB.read(rangeA).kind).toBe('pending')
      expect(viewB.read(rangeB).kind).toBe('pending')
      expect(analysis.inspectRetention().entries[0]?.cachedRangeCount).toBe(0)

      // View B queries rangeA and receives fresh theme-b result.
      const freshA = await viewB.queryRange(rangeA)
      expect(freshA.colorKey).toBe('theme-b')
      expect((freshA.tokens as EditorTokenStore).styles[0]?.color).toBe('blue')
    } finally {
      viewA.dispose()
      viewB.dispose()
      analysis.dispose()
    }
  })

  it('normalizes omitted result.colorKey to null and preserves full range-cache admission', async () => {
    const buffer = createEditorTextBuffer('const x = 1;\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'unthemed.ts' })
    let rangeCalls = 0
    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        queryRange: async (range) => {
          rangeCalls += 1
          return {
            ...createEmptySyntaxResult({ requestedRanges: [range] }),
            tokens: makeTokens(range, 'var(--editor-syntax-keyword)'),
          }
        },
      })),
    }

    const lease = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      syntaxMode: 'range',
    })!

    try {
      const range = { startIndex: 0, endIndex: 12 }
      const first = await lease.queryRange(range)
      expect(first.colorKey).toBeUndefined()
      expect(lease.read(range)).toMatchObject({ kind: 'ready', result: first })
      expect(await lease.queryRange(range)).toBe(first)
      expect(rangeCalls).toBe(1)
    } finally {
      lease.dispose()
      analysis.dispose()
    }
  })

  it('does not join queued range queries across colorKey changes and rejects superseded queued queries', async () => {
    const buffer = createEditorTextBuffer('const x = 1;\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'queued-color.ts' })
    const parseGate = deferred<EditorSyntaxResult>()
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const queriedKeys: string[] = []

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        analyze: () => parseGate.promise,
        queryRange: async (range) => {
          queriedKeys.push(activeColorKey)
          return makeRangeResult(range, activeColorKey === 'theme-a' ? 'red' : 'blue', {
            colorKey: activeColorKey,
          })
        },
      })),
    }

    const lease = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      syntaxMode: 'range',
    })!

    try {
      const range = { startIndex: 0, endIndex: 12 }
      const queuedA = lease.queryRange(range)
      // Switch theme BEFORE analyze() finishes (while queuedA is still queued).
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()

      const queuedB = lease.queryRange(range)
      expect(queuedB).not.toBe(queuedA)

      parseGate.resolve(createEmptySyntaxResult())

      await expect(queuedA).rejects.toThrow()
      const resultB = await queuedB
      expect(resultB.colorKey).toBe('theme-b')
      expect(queriedKeys).toEqual(['theme-b'])
    } finally {
      lease.dispose()
      analysis.dispose()
    }
  })

  it('consults fullColored via explicit syntaxMode full even when provider canQueryRange is true without bumping generation', async () => {
    const buffer = createEditorTextBuffer('const x = 1;\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'full-with-range.ts' })
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    let analyzeCalls = 0
    let recolorCalls = 0
    let queryRangeCalls = 0
    const recolorBGate = deferred<EditorSyntaxResult>()

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        canQueryRange: () => true,
        analyze: async () => {
          analyzeCalls += 1
          return {
            ...createEmptySyntaxResult(),
            colorKey: activeColorKey,
            tokens: makeTokens({ startIndex: 0, endIndex: 5 }, 'red'),
          }
        },
        queryRange: async (range) => {
          queryRangeCalls += 1
          return makeRangeResult(range, 'orange', { colorKey: activeColorKey })
        },
        recolorFull: () => {
          recolorCalls += 1
          return recolorBGate.promise
        },
      })),
    }

    const lease = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      syntaxMode: 'full',
    })!

    try {
      const initial = await lease.recolor()
      const initialParseId = lease.currentParseId()
      expect(analyzeCalls).toBe(1)
      expect(recolorCalls).toBe(0)
      expect(queryRangeCalls).toBe(0)
      expect(lease.read()).toMatchObject({ kind: 'ready', result: initial })
      expect(lease.read({ startIndex: 0, endIndex: 5 })).toMatchObject({
        kind: 'ready',
        result: initial,
      })

      // Switch to theme-b: read/getResult/getTokens must not return stale theme-a as ready.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()

      expect(lease.currentParseId()).toBe(initialParseId)
      expect(lease.read().kind).toBe('pending')
      expect(lease.read({ startIndex: 0, endIndex: 5 }).kind).toBe('pending')
      expect(lease.getTokens()).toEqual([])

      const pendingRefresh = lease.refresh(buffer.getTextSnapshot())
      await vi.waitFor(() => expect(recolorCalls).toBe(1))
      const recoloredB: EditorSyntaxResult = {
        ...createEmptySyntaxResult(),
        colorKey: 'theme-b',
        tokens: makeTokens({ startIndex: 0, endIndex: 5 }, 'blue'),
      }
      recolorBGate.resolve(recoloredB)

      expect(await pendingRefresh).toBe(recoloredB)
      expect(analyzeCalls).toBe(1)
      expect(queryRangeCalls).toBe(0)
      expect(lease.currentParseId()).toBe(initialParseId)
      expect(lease.read()).toMatchObject({ kind: 'ready', result: recoloredB })
      expect(lease.getResult()).toBe(recoloredB)
      expect(lease.getTokens()).toBe(recoloredB.tokens)
    } finally {
      lease.dispose()
      analysis.dispose()
    }
  })
})

describe('EditorSyntaxController atomic theme replacement and failure semantics', () => {
  it('commits structurally partial bootstrap previews atomically while blocking firstRows, prefetch, warm, and incomplete strips', async () => {
    const text = 'const line = 1;\n'.repeat(600)
    const visibleRange: EditorSyntaxRange = { startIndex: 0, endIndex: 5_000 }
    const mountedRange: EditorSyntaxRange = { startIndex: 0, endIndex: 200 }
    const themeA: EditorTheme = { backgroundColor: '#111111', foregroundColor: '#eeeeee' }
    const themeB: EditorTheme = { backgroundColor: '#222222', foregroundColor: '#fafafa' }
    let activeColorKey: string | null = 'theme-a'
    const themeListeners = new Set<() => void>()
    const visibleBGate = deferred<EditorSyntaxResult>()
    const prefetchBGate = deferred<EditorSyntaxResult>()

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        analyze: async () => ({
          ...createEmptySyntaxResult(),
          projection: {
            ...createEmptySyntaxResult().projection,
            analysis: { kind: 'partial', coveredRange: { startIndex: 0, endIndex: 6_000 } },
          },
        }),
        queryRange: (range: EditorSyntaxRange) => {
          if (activeColorKey === 'theme-a') {
            if (range.endIndex === mountedRange.endIndex) {
              return Promise.resolve(
                makeRangeResult(range, 'first-row-a', {
                  colorKey: 'theme-a',
                  theme: themeA,
                  themeId: 'a',
                }),
              )
            }
            // Structurally partial bootstrap preview covering the entire displayed visible range!
            return Promise.resolve(
              makeRangeResult(range, 'color-a', {
                colorKey: 'theme-a',
                theme: themeA,
                themeId: 'a',
                partial: true,
                coveredRange: { startIndex: 0, endIndex: 6_000 },
              }),
            )
          }
          if (range.startIndex === 5_000) return prefetchBGate.promise
          return visibleBGate.promise
        },
      })),
    }

    const harness = createControllerHarness({
      text,
      languageId: 'typescript',
      provider,
      visibleRange,
      mountedRange,
    })

    try {
      harness.syntax.refresh(1, null, { delayMs: 0 })
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))

      // firstRows was blocked by the replacement commit gate; complete partial bootstrap committed atomically.
      expect(harness.syntax.theme).toEqual(themeA)
      expect(harness.syntax.tokens.styles[0]?.color).toBe('color-a')
      expect(harness.committedThemes).toEqual([
        { theme: themeA, colorKey: 'theme-a', themeId: 'a' },
      ])

      // Switch to theme-b: theme-a stays painted until complete visible-viewport theme-b lands.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      expect(harness.syntax.initialHighlightStatus).toBe('loading')
      expect(harness.syntax.theme).toEqual(themeA)
      expect(harness.syntax.tokens.styles[0]?.color).toBe('color-a')

      // Trigger a prefetch under theme-b while visible theme-b is held: must NOT merge into theme-a tokens.
      harness.syntax.prefetchVisibleRange(1, { startIndex: 5_000, endIndex: 6_000 }, { delayMs: 0 })
      prefetchBGate.resolve(
        makeRangeResult({ startIndex: 5_000, endIndex: 6_000 }, 'color-b-prefetch', {
          colorKey: 'theme-b',
          theme: themeB,
          themeId: 'b',
        }),
      )
      await Promise.resolve()
      await Promise.resolve()
      expect(harness.syntax.theme).toEqual(themeA)
      expect(harness.syntax.tokens.styles.map((style) => style.color)).toEqual(['color-a'])

      // Resolve complete visible range for theme-b: replaces tokens and chrome atomically.
      const adoptedBeforeB = harness.adoptedTokens.length
      visibleBGate.resolve(
        makeRangeResult(visibleRange, 'color-b', {
          colorKey: 'theme-b',
          theme: themeB,
          themeId: 'b',
        }),
      )
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(harness.syntax.theme).toEqual(themeB)
      // The atomic replacement store installed at Theme B commit contains ONLY Theme B visible tokens (zero Theme A).
      expect(harness.adoptedTokens[adoptedBeforeB]!.styles.map((style) => style.color)).toEqual([
        'color-b',
      ])
      expect(harness.syntax.tokens.styles.map((style) => style.color)).not.toContain('color-a')
      expect(harness.committedThemes.at(-1)).toEqual({
        theme: themeB,
        colorKey: 'theme-b',
        themeId: 'b',
      })
    } finally {
      harness.dispose()
    }
  })

  it('rejects delayed A failure across A -> B -> A via monotonic colorReplacementEpoch and clears chrome on explicit null', async () => {
    const text = 'const x = 1;\n'
    const visibleRange: EditorSyntaxRange = { startIndex: 0, endIndex: text.length }
    const themeA: EditorTheme = { backgroundColor: '#101010', foregroundColor: '#f0f0f0' }
    const themeB: EditorTheme = { backgroundColor: '#202020', foregroundColor: '#ffffff' }
    let activeColorKey: string | null = 'theme-a'
    const themeListeners = new Set<() => void>()
    const delayedAFailure = deferred<EditorSyntaxResult>()
    let queryCount = 0

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        queryRange: (range: EditorSyntaxRange) => {
          queryCount += 1
          if (queryCount === 1) return delayedAFailure.promise
          if (activeColorKey === null) {
            return Promise.resolve(
              makeRangeResult(range, 'var(--editor-syntax-keyword)', {
                colorKey: null,
                theme: null,
                themeId: null,
              }),
            )
          }
          const isA = activeColorKey === 'theme-a'
          return Promise.resolve(
            makeRangeResult(range, isA ? 'color-a' : 'color-b', {
              colorKey: activeColorKey,
              theme: isA ? themeA : themeB,
              themeId: isA ? 'a' : 'b',
            }),
          )
        },
      })),
    }

    const harness = createControllerHarness({
      text,
      languageId: 'typescript',
      provider,
      visibleRange,
    })

    try {
      // Epoch 1: start A (held in delayedAFailure).
      harness.syntax.refresh(1, null, { delayMs: 0 })
      await vi.waitFor(() => expect(queryCount).toBe(1))

      // Epoch 2: switch to B.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeB))

      // Epoch 3: switch back to A, which succeeds.
      activeColorKey = 'theme-a'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeA))
      expect(harness.syntax.initialHighlightStatus).toBe('painted')

      // Now reject epoch 1's delayed A request: monotonic epoch (1 !== 3) discards it!
      delayedAFailure.reject(new Error('stale epoch 1 A failure'))
      await Promise.resolve()
      await Promise.resolve()
      expect(harness.syntax.theme).toEqual(themeA)
      expect(harness.syntax.tokens.styles[0]?.color).toBe('color-a')
      expect(harness.syntax.initialHighlightStatus).toBe('painted')

      // Switch back to Editor palette (explicit colorKey: null, theme: null): clears chrome atomically.
      activeColorKey = null
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.theme).toBeNull())
      expect(harness.syntax.tokens.styles[0]?.color).toBe('var(--editor-syntax-keyword)')
      expect(harness.committedThemes.at(-1)).toEqual({
        theme: null,
        colorKey: null,
        themeId: null,
      })
    } finally {
      harness.dispose()
    }
  })

  it('keeps last complete paint on post-paint theme failure and blocks subsequent cross-theme prefetch merges', async () => {
    const text = 'const line = 1;\n'.repeat(200)
    const visibleRange: EditorSyntaxRange = { startIndex: 0, endIndex: 1_000 }
    const prefetchRange: EditorSyntaxRange = { startIndex: 1_000, endIndex: 2_000 }
    const themeA: EditorTheme = { backgroundColor: '#111111', foregroundColor: '#eeeeee' }
    const themeB: EditorTheme = { backgroundColor: '#222222', foregroundColor: '#fafafa' }
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const failedBVisible = deferred<EditorSyntaxResult>()

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        queryRange: (range: EditorSyntaxRange) => {
          if (activeColorKey === 'theme-a') {
            return Promise.resolve(
              makeRangeResult(range, 'color-a', {
                colorKey: 'theme-a',
                theme: themeA,
                themeId: 'a',
              }),
            )
          }
          if (range.startIndex === prefetchRange.startIndex) {
            return Promise.resolve(
              makeRangeResult(range, 'color-b-prefetch', {
                colorKey: 'theme-b',
                theme: themeB,
                themeId: 'b',
              }),
            )
          }
          return failedBVisible.promise
        },
      })),
    }

    const harness = createControllerHarness({
      text,
      languageId: 'typescript',
      provider,
      visibleRange,
    })

    try {
      harness.syntax.refresh(1, null, { delayMs: 0 })
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(harness.syntax.theme).toEqual(themeA)

      // Switch to theme-b and fail its visible request.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      expect(harness.syntax.initialHighlightStatus).toBe('loading')
      failedBVisible.reject(new Error('theme B failed'))

      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      // Theme A paint and chrome remain intact.
      expect(harness.syntax.theme).toEqual(themeA)
      expect(harness.syntax.tokens.styles.map((style) => style.color)).toEqual(['color-a'])

      // After #pendingColorReplacement cleared, a Theme B prefetch STILL mismatches #committedColorKey ('theme-a')
      // and must NOT merge into the displayed Theme A token store!
      harness.syntax.prefetchVisibleRange(1, prefetchRange, { delayMs: 0 })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(harness.syntax.theme).toEqual(themeA)
      expect(harness.syntax.tokens.styles.map((style) => style.color)).toEqual(['color-a'])
    } finally {
      harness.dispose()
    }
  })

  it('blocks an incomplete visible strip during theme replacement and re-queries the full displayed viewport', async () => {
    const text = 'const line = 1;\n'.repeat(200)
    const initialVisible: EditorSyntaxRange = { startIndex: 0, endIndex: 1_000 }
    const scrolledVisible: EditorSyntaxRange = { startIndex: 0, endIndex: 1_500 }
    const themeA: EditorTheme = { backgroundColor: '#111111', foregroundColor: '#eeeeee' }
    const themeB: EditorTheme = { backgroundColor: '#222222', foregroundColor: '#fafafa' }
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const firstBStrip = deferred<EditorSyntaxResult>()
    const fullBViewport = deferred<EditorSyntaxResult>()
    const bQueries: EditorSyntaxRange[] = []

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        queryRange: (range: EditorSyntaxRange) => {
          if (activeColorKey === 'theme-a') {
            return Promise.resolve(
              makeRangeResult(range, 'color-a', {
                colorKey: 'theme-a',
                theme: themeA,
                themeId: 'a',
              }),
            )
          }
          bQueries.push(range)
          if (range.endIndex === initialVisible.endIndex) return firstBStrip.promise
          return fullBViewport.promise
        },
      })),
    }

    const harness = createControllerHarness({
      text,
      languageId: 'typescript',
      provider,
      visibleRange: initialVisible,
    })

    try {
      harness.syntax.refresh(1, null, { delayMs: 0 })
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))

      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(bQueries).toHaveLength(1))

      // Expand the displayed viewport before the first [0, 1000) Theme B strip returns.
      harness.setVisibleRange(scrolledVisible)
      firstBStrip.resolve(
        makeRangeResult(initialVisible, 'color-b-incomplete', {
          colorKey: 'theme-b',
          theme: themeB,
          themeId: 'b',
        }),
      )

      // The incomplete strip must NOT commit Theme B chrome or merge into Theme A tokens,
      // and must trigger a query for the full [0, 1500) displayed viewport.
      await vi.waitFor(() => expect(bQueries).toHaveLength(2))
      expect(bQueries[1]).toEqual(scrolledVisible)
      expect(harness.syntax.theme).toEqual(themeA)
      expect(harness.syntax.tokens.styles.map((style) => style.color)).toEqual(['color-a'])

      fullBViewport.resolve(
        makeRangeResult(scrolledVisible, 'color-b-full', {
          colorKey: 'theme-b',
          theme: themeB,
          themeId: 'b',
        }),
      )
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(harness.syntax.theme).toEqual(themeB)
      expect(harness.syntax.tokens.styles.map((style) => style.color)).toEqual(['color-b-full'])
    } finally {
      harness.dispose()
    }
  })

  it('recolors full-mode controllers atomically without reparsing and guards delayed A -> B -> A failure', async () => {
    const text = 'const x = 1;\n'
    const themeA: EditorTheme = { backgroundColor: '#101010', foregroundColor: '#eeeeee' }
    const themeB: EditorTheme = { backgroundColor: '#202020', foregroundColor: '#ffffff' }
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    let analyzeCalls = 0
    let recolorCalls = 0
    const delayedAFailure = deferred<EditorSyntaxResult>()

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        canQueryRange: () => false,
        analyze: async () => {
          analyzeCalls += 1
          return {
            ...createEmptySyntaxResult(),
            colorKey: 'theme-a',
            theme: themeA,
            themeId: 'a',
            tokens: makeTokens({ startIndex: 0, endIndex: 5 }, 'color-a'),
          }
        },
        recolorFull: () => {
          recolorCalls += 1
          if (recolorCalls === 1) return delayedAFailure.promise
          const isA = activeColorKey === 'theme-a'
          return Promise.resolve({
            ...createEmptySyntaxResult(),
            colorKey: activeColorKey,
            theme: isA ? themeA : themeB,
            themeId: isA ? 'a' : 'b',
            tokens: makeTokens({ startIndex: 0, endIndex: 5 }, isA ? 'color-a-2' : 'color-b'),
          })
        },
      })),
    }

    const harness = createControllerHarness({
      text,
      languageId: 'typescript',
      provider,
      visibleRange: { startIndex: 0, endIndex: text.length },
    })

    try {
      harness.syntax.refresh(1, null, { delayMs: 0 })
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(analyzeCalls).toBe(1)
      expect(harness.syntax.theme).toEqual(themeA)

      // Start recolor B (held in delayedAFailure), then supersede with A2.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(recolorCalls).toBe(1))

      activeColorKey = 'theme-a'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.tokens.styles[0]?.color).toBe('color-a-2'))
      expect(analyzeCalls).toBe(1)

      // Reject superseded recolor #1: must be ignored by colorReplacementEpoch.
      delayedAFailure.reject(new Error('superseded full recolor failed'))
      await Promise.resolve()
      await Promise.resolve()
      expect(harness.syntax.theme).toEqual(themeA)
      expect(harness.syntax.tokens.styles[0]?.color).toBe('color-a-2')
      expect(harness.syntax.initialHighlightStatus).toBe('painted')
    } finally {
      harness.dispose()
    }
  })

  it('settles plain and fires onDidCommitTheme(null) on initial-open theme failure, then recovers without reparsing', async () => {
    const text = 'const x = 1;\n'
    const visibleRange: EditorSyntaxRange = { startIndex: 0, endIndex: text.length }
    const themeB: EditorTheme = { backgroundColor: '#123456', foregroundColor: '#abcdef' }
    let activeColorKey = 'broken-a'
    const themeListeners = new Set<() => void>()
    let analyzeCalls = 0

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        analyze: async () => {
          analyzeCalls += 1
          return createEmptySyntaxResult()
        },
        queryRange: async (range) => {
          if (activeColorKey === 'broken-a') throw new Error('initial theme failed')
          return makeRangeResult(range, 'color-b', {
            colorKey: 'theme-b',
            theme: themeB,
            themeId: 'b',
          })
        },
      })),
    }

    const harness = createControllerHarness({
      text,
      languageId: 'typescript',
      provider,
      visibleRange,
    })

    try {
      harness.syntax.refresh(1, null, { delayMs: 0 })
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('plain'))
      expect(analyzeCalls).toBe(1)
      expect(harness.syntax.theme).toBeNull()
      expect(harness.syntax.tokens.length).toBe(0)
      expect(harness.committedThemes).toEqual([{ theme: null, colorKey: null, themeId: null }])
      expect(harness.initialPaints).toContainEqual(
        expect.objectContaining({ phase: 'highlight-settled', status: 'plain' }),
      )

      // Subsequent valid theme switch recovers cleanly with zero reparse.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(analyzeCalls).toBe(1)
      expect(harness.syntax.theme).toEqual(themeB)
      expect(harness.syntax.tokens.styles[0]?.color).toBe('color-b')
      expect(harness.committedThemes.at(-1)).toEqual({
        theme: themeB,
        colorKey: 'theme-b',
        themeId: 'b',
      })
    } finally {
      harness.dispose()
    }
  })

  it('loads and updates providerTheme for plain-text documents without a structural session', async () => {
    const themeA: EditorTheme = { backgroundColor: '#101820', foregroundColor: '#f2aa4c' }
    const themeB: EditorTheme = { backgroundColor: '#00203f', foregroundColor: '#adefd1' }
    let activeTheme: EditorTheme | null = themeA
    let activeKey: string | null = 'plain-a'
    let activeId: string | null = 'a'
    const listeners = new Set<() => void>()

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => null),
      colorKey: () => activeKey,
      themeId: () => activeId,
      loadTheme: async () => activeTheme,
      onDidChangeTheme: (listener): EditorDisposable => {
        listeners.add(listener)
        return { dispose: () => listeners.delete(listener) }
      },
    }

    const harness = createControllerHarness({
      text: 'plain notes',
      languageId: null,
      provider,
      visibleRange: { startIndex: 0, endIndex: 11 },
    })

    try {
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('plain'))
      expect(harness.syntax.providerTheme).toEqual(themeA)
      expect(harness.committedThemes).toEqual([
        { theme: themeA, colorKey: 'plain-a', themeId: 'a' },
      ])

      activeTheme = themeB
      activeKey = 'plain-b'
      activeId = 'b'
      for (const listener of listeners) listener()

      await vi.waitFor(() => expect(harness.syntax.providerTheme).toEqual(themeB))
      expect(harness.syntax.initialHighlightStatus).toBe('plain')
      expect(harness.committedThemes.at(-1)).toEqual({
        theme: themeB,
        colorKey: 'plain-b',
        themeId: 'b',
      })
    } finally {
      harness.dispose()
    }
  })
})

describe('prepared documents and hover snippet theme handling', () => {
  it('preserves parsed sessions across theme changes on prepared documents without reparsing', async () => {
    const text = 'const value = 42;\n'
    const visibleRange: EditorSyntaxRange = { startIndex: 0, endIndex: text.length }
    const themeA: EditorTheme = { backgroundColor: '#111', foregroundColor: '#eee' }
    const themeB: EditorTheme = { backgroundColor: '#222', foregroundColor: '#fff' }
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    let analyzeCalls = 0
    let rangeCalls = 0

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        analyze: async () => {
          analyzeCalls += 1
          return createEmptySyntaxResult()
        },
        queryRange: async (range) => {
          rangeCalls += 1
          const isA = activeColorKey === 'theme-a'
          return makeRangeResult(range, isA ? 'color-a' : 'color-b', {
            colorKey: activeColorKey,
            theme: isA ? themeA : themeB,
            themeId: isA ? 'a' : 'b',
          })
        },
      })),
    }

    const buffer = createEditorTextBuffer(text)
    const session = createEditorBufferSession(buffer)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'prepared-theme.ts' })
    const prepared = createEditorPreparedDocument({
      analysis,
      buffer,
      documentId: 'prepared-theme.ts',
      languageId: 'typescript',
      configuredTabSize: 2,
      tabSizePolicy: 'fixed',
      documentConfigurationTag: [],
    })

    const abort = new AbortController()
    const stageOutcome = await prepared.startStage({
      family: 'structural',
      provider,
      configuration: { includeCaptures: false, includeHighlights: true, syntaxMode: 'range' },
      configurationTag: [],
      range: visibleRange,
      abortSignal: abort.signal,
    })
    expect(stageOutcome).toBe('ready')
    expect(analyzeCalls).toBe(1)
    expect(rangeCalls).toBe(1)

    // Switch theme AFTER prepare completed and BEFORE borrow().
    activeColorKey = 'theme-b'
    for (const listener of themeListeners) listener()

    const pluginHost = new EditorPluginHost([
      {
        name: 'prepared-syntax',
        activate: (context) => {
          context.registerSyntaxProvider(provider, createEditorSyntaxController)
        },
      },
    ])
    const committed: EditorThemeCommitEvent[] = []
    const controller = new EditorSyntaxController({
      pluginHost,
      getDocumentVersion: () => 1,
      getDocumentId: () => 'prepared-theme.ts',
      getCurrentSessionDocumentId: () => 'prepared-theme.ts',
      getTextVersion: () => 1,
      getLanguageId: () => 'typescript',
      getSession: () => session,
      getVisibleSyntaxRange: () => visibleRange,
      adoptTokens: () => undefined,
      clearSyntaxFolds: () => undefined,
      setSyntaxFolds: () => undefined,
      notifyChange: () => undefined,
      notifyViewUpdate: () => undefined,
      notifyThemeChanged: () => undefined,
      onDidCommitTheme: (event) => committed.push(event),
    })

    try {
      const match = controller.preparedDocumentMatch(
        {
          documentId: 'prepared-theme.ts',
          languageId: 'typescript',
          snapshot: session.getSnapshot(),
          textSnapshot: session.getTextSnapshot(),
          analysis,
        },
        {
          configuredTabSize: 2,
          tabSizePolicy: 'fixed',
          documentConfigurationTag: [],
          structuralConfigurationTag: [],
          highlighterConfigurationTag: [],
        },
      )
      const borrowed = prepared.borrow(match)
      expect(borrowed).not.toBeNull()
      expect(borrowed!.structural).not.toBeNull()
      // Mismatched theme means readyResult is null, while the parsed session is reused with zero reparse.
      expect(borrowed!.structural!.readyResult).toBeNull()

      controller.startDocument(
        {
          documentId: 'prepared-theme.ts',
          languageId: 'typescript',
          snapshot: session.getSnapshot(),
          textSnapshot: session.getTextSnapshot(),
          analysis,
        },
        borrowed,
      )
      controller.adoptPreparedReadyResults(borrowed)

      await vi.waitFor(() => expect(controller.theme).toEqual(themeB))
      expect(analyzeCalls).toBe(1)
      expect(rangeCalls).toBe(2)
      expect(controller.tokens.styles[0]?.color).toBe('color-b')
      expect(committed.at(-1)).toEqual({ theme: themeB, colorKey: 'theme-b', themeId: 'b' })
    } finally {
      controller.dispose()
      prepared.dispose()
      pluginHost.dispose()
      analysis.dispose()
    }
  })

  it('notifies snippet listeners on token-only theme changes and awaits cold full recolor before disposing analysis', async () => {
    const hostListeners = new Set<() => void>()
    const sourceListeners = new Set<() => void>()
    const recolorGate = deferred<EditorSyntaxResult>()
    let analyzeCalls = 0
    let recolorCalls = 0

    const hostProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'cold-vscode-theme',
        analyze: async () => {
          analyzeCalls += 1
          // Cold parseOnly analyze returns colorKey: null without awaiting theme resolution.
          return { ...createEmptySyntaxResult(), colorKey: null }
        },
        recolorFull: () => {
          recolorCalls += 1
          return recolorGate.promise
        },
      })),
      onDidChangeTheme: (listener): EditorDisposable => {
        hostListeners.add(listener)
        return { dispose: () => hostListeners.delete(listener) }
      },
    }
    const diffProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => null),
      onDidChangeTheme: (listener): EditorDisposable => {
        sourceListeners.add(listener)
        return { dispose: () => sourceListeners.delete(listener) }
      },
    }

    const pluginHost = new EditorPluginHost([
      {
        name: 'snippet-syntax',
        activate: (context) => {
          context.registerSyntaxProvider(hostProvider, createEditorSyntaxController)
        },
      },
    ])
    const feature = createSnippetTokensFeature(pluginHost)
    const changed = vi.fn()
    const sub = feature.onDidChangeProviders(changed)
    const addedSource = feature.addSource({ syntax: diffProvider })

    try {
      changed.mockClear()
      for (const listener of hostListeners) listener()
      expect(changed).toHaveBeenCalledTimes(1)

      for (const listener of sourceListeners) listener()
      expect(changed).toHaveBeenCalledTimes(2)

      // Cold-theme snippet tokenization waits for session.recolor() before releasing analysis.
      const snippetPromise = feature.tokenize('const x = 1;', 'typescript')
      await vi.waitFor(() => expect(recolorCalls).toBe(1))
      expect(analyzeCalls).toBe(1)

      recolorGate.resolve({
        ...createEmptySyntaxResult(),
        colorKey: 'cold-vscode-theme',
        tokens: makeTokens({ startIndex: 0, endIndex: 5 }, '#ff00ff'),
      })
      const tokens = await snippetPromise
      expect(tokens).toEqual([{ start: 0, end: 4, style: { color: '#ff00ff' } }])

      sub.dispose()
      expect(hostListeners.size).toBe(0)
      expect(sourceListeners.size).toBe(0)
    } finally {
      addedSource.dispose()
      pluginHost.dispose()
    }
  })
})
