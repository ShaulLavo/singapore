import {
  createEditorBufferSession,
  createEditorTextBuffer,
  createEmptySyntaxResult,
  EditorTokenStore,
  EditorWorkScheduler,
  type BracketInfo,
  type EditorSyntaxCapture,
  type EditorSyntaxProvider,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorTheme,
  type PortableAbortSignal,
} from '@singapore-editor/core'
import {
  createEditorDocumentAnalysis,
  createEditorStructuralOperation,
} from '@singapore-editor/core/internals'
import { describe, expect, it, vi } from 'vitest'

import {
  createEditorSyntaxController,
  EditorSyntaxController,
  type EditorThemeCommitEvent,
} from '../src/editor/language/syntaxController'
import type { EditorSyntaxCapturePublication } from '../src/editor/language/syntaxControllerTypes'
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

function makeBudgetCancelledResult(colorKey?: string | null): EditorSyntaxResult {
  const base = createEmptySyntaxResult()
  return {
    ...base,
    colorKey,
    projection: {
      ...base.projection,
      analysis: {
        kind: 'cancelled',
        coveredRange: { startIndex: 0, endIndex: 0 },
        reason: 'budget',
        elapsedMs: 100,
        budgetMs: 50,
      },
    },
  }
}

function makeRangeUnavailableResult(range: EditorSyntaxRange, message: string): EditorSyntaxResult {
  return {
    ...createEmptySyntaxResult({
      degraded: { kind: 'range-unavailable', message },
      requestedRanges: [range],
    }),
    colorKey: null,
  }
}

function makeTerminalPartialResult(
  range: EditorSyntaxRange,
  coveredRange: EditorSyntaxRange,
  color: string,
  colorKey: string,
  theme: EditorTheme,
): EditorSyntaxResult {
  const base = createEmptySyntaxResult({ requestedRanges: [range] })
  return {
    ...base,
    colorKey,
    theme,
    tokens: makeTokens(coveredRange, color),
    projection: {
      ...base.projection,
      analysis: {
        kind: 'partial',
        coveredRange,
        background: {
          kind: 'cancelled',
          coveredRange,
          reason: 'budget',
          elapsedMs: 100,
          budgetMs: 50,
        },
      },
    },
  }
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
    readonly captures?: readonly EditorSyntaxCapture[]
    readonly brackets?: readonly BracketInfo[]
  } = {},
): EditorSyntaxResult {
  const base = createEmptySyntaxResult({ requestedRanges: [range] })
  return {
    ...base,
    brackets: options.brackets ?? [],
    captures: options.captures ?? [],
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

function createHarness(options: {
  readonly text: string
  readonly languageId: string | null
  readonly provider: EditorSyntaxProvider
  readonly visibleRange: EditorSyntaxRange | null
  readonly mountedRange?: EditorSyntaxRange | null
  readonly needsCaptures?: boolean
  readonly documentId?: string
}) {
  const buffer = createEditorTextBuffer(options.text)
  const session = createEditorBufferSession(buffer)
  const analysis = createEditorDocumentAnalysis({
    buffer,
    documentId: options.documentId ?? 'edge-cases.ts',
  })
  const pluginHost = new EditorPluginHost([
    {
      name: 'edge-syntax-plugin',
      activate: (context) => {
        context.registerSyntaxProvider(options.provider, createEditorSyntaxController)
      },
    },
  ])

  let visibleRange = options.visibleRange
  let mountedRange = options.mountedRange ?? null
  const activeWorkTokens = new Set<number>()
  const workScheduler = new EditorWorkScheduler({
    onEvent: (event) => {
      if (event.type === 'scheduled') activeWorkTokens.add(event.token)
      else if (
        event.type === 'completed' ||
        event.type === 'failed' ||
        event.type === 'cancelled'
      ) {
        activeWorkTokens.delete(event.token)
      }
    },
  })
  const committedThemes: EditorThemeCommitEvent[] = []
  const capturePublications: Array<{
    readonly captures: readonly EditorSyntaxCapture[]
    readonly publication: Omit<EditorSyntaxCapturePublication, 'structuralBindingId'> | undefined
  }> = []

  const syntax = new EditorSyntaxController({
    pluginHost,
    workScheduler,
    getDocumentVersion: () => 1,
    getDocumentId: () => options.documentId ?? 'edge-cases.ts',
    getCurrentSessionDocumentId: () => options.documentId ?? 'edge-cases.ts',
    getTextVersion: () => 1,
    getLanguageId: () => options.languageId,
    getSession: () => session,
    getVisibleSyntaxRange: () => visibleRange,
    getMountedSyntaxRange: () => mountedRange,
    needsSyntaxCaptures: () => options.needsCaptures === true,
    adoptTokens: () => undefined,
    clearSyntaxFolds: () => undefined,
    setSyntaxFolds: () => undefined,
    setSyntaxCaptures: options.needsCaptures
      ? (captures, _records, publication) => {
          capturePublications.push({ captures, publication })
        }
      : undefined,
    notifyChange: () => undefined,
    notifyViewUpdate: () => undefined,
    notifyThemeChanged: () => undefined,
    onDidCommitTheme: (event) => {
      committedThemes.push(event)
    },
  })

  return {
    buffer,
    session,
    analysis,
    pluginHost,
    syntax,
    committedThemes,
    capturePublications,
    start(prepared?: Parameters<EditorSyntaxController['startDocument']>[1]) {
      syntax.startDocument(
        {
          documentId: options.documentId ?? 'edge-cases.ts',
          languageId: options.languageId,
          snapshot: session.getSnapshot(),
          textSnapshot: session.getTextSnapshot(),
          analysis,
        },
        prepared ?? null,
      )
      syntax.notifyBaseTextPainted()
    },
    setVisibleRange(next: EditorSyntaxRange | null) {
      visibleRange = next
    },
    setMountedRange(next: EditorSyntaxRange | null) {
      mountedRange = next
    },
    async drainScheduledWork() {
      await vi.waitFor(() => expect(activeWorkTokens.size).toBe(0))
      await Promise.resolve()
      await vi.waitFor(() => expect(activeWorkTokens.size).toBe(0))
    },
    dispose() {
      syntax.dispose()
      workScheduler.dispose()
      pluginHost.dispose()
      analysis.dispose()
    },
  }
}

describe('syntax color revision edge-case regressions', () => {
  it('ignores late prepared color rejections after theme B commits and preserves theme listeners for C', async () => {
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const themeAGate = deferred<EditorSyntaxResult>()
    let analyzeCalls = 0
    const themeB: EditorTheme = { backgroundColor: '#222222' }
    const themeC: EditorTheme = { backgroundColor: '#333333' }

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
          return { ...createEmptySyntaxResult(), colorKey: null }
        },
        queryRange: (range) => {
          if (activeColorKey === 'theme-a') return themeAGate.promise
          if (activeColorKey === 'theme-b') {
            return Promise.resolve(
              makeRangeResult(range, '#00ff00', { colorKey: 'theme-b', theme: themeB }),
            )
          }
          return Promise.resolve(
            makeRangeResult(range, '#0000ff', { colorKey: 'theme-c', theme: themeC }),
          )
        },
      })),
    }

    const text = 'const x = 1;\n'
    const harness = createHarness({
      text,
      languageId: 'ts',
      provider,
      visibleRange: { startIndex: 0, endIndex: text.length },
      documentId: 'prepared-late-reject.ts',
    })
    const prepared = createEditorPreparedDocument({
      analysis: harness.analysis,
      buffer: harness.buffer,
      documentId: 'prepared-late-reject.ts',
      languageId: 'ts',
      configuredTabSize: 2,
      tabSizePolicy: 'fixed',
      documentConfigurationTag: [],
    })
    const abort = new AbortController()
    const staging = prepared.startStage({
      family: 'structural',
      provider,
      configuration: { includeCaptures: false, includeHighlights: true, syntaxMode: 'range' },
      configurationTag: [],
      range: { startIndex: 0, endIndex: text.length },
      abortSignal: abort.signal,
    })

    try {
      await vi.waitFor(() => expect(analyzeCalls).toBe(1))
      const match = harness.syntax.preparedDocumentMatch(
        {
          documentId: 'prepared-late-reject.ts',
          languageId: 'ts',
          snapshot: harness.session.getSnapshot(),
          textSnapshot: harness.session.getTextSnapshot(),
          analysis: harness.analysis,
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
      expect(borrowed?.structural).not.toBeNull()
      harness.start(borrowed)
      harness.syntax.adoptPreparedReadyResults(borrowed)

      // Switch to B while prepared A query is still pending.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeB))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#00ff00')

      // Late rejection of prepared A must not tear down the live binding or drop theme listeners.
      themeAGate.reject(new Error('late A color failure'))
      await staging?.catch(() => undefined)
      await Promise.resolve()
      await Promise.resolve()
      expect(harness.syntax.theme).toEqual(themeB)

      // Switching to C must still recolor without reparsing.
      activeColorKey = 'theme-c'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeC))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#0000ff')
      expect(analyzeCalls).toBe(1)
    } finally {
      abort.abort()
      prepared.dispose()
      harness.dispose()
    }
  })

  it('preserves last good paint across repeated range-unavailable failures after rollback and recovers on theme C', async () => {
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const themeA: EditorTheme = { backgroundColor: '#101010' }
    const themeC: EditorTheme = { backgroundColor: '#303030' }
    let themeBFailures = 0

    const answerRange = async (range: EditorSyntaxRange): Promise<EditorSyntaxResult> => {
      if (activeColorKey === 'theme-a') {
        return makeRangeResult(range, '#11aa11', { colorKey: 'theme-a', theme: themeA })
      }
      if (activeColorKey === 'theme-c') {
        return makeRangeResult(range, '#3366ff', { colorKey: 'theme-c', theme: themeC })
      }
      themeBFailures += 1
      return makeRangeUnavailableResult(range, 'theme B unavailable')
    }

    const rangeProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: answerRange,
      })),
    }

    const harness = createHarness({
      text: 'const ok = 1;\nconst more = 2;\n',
      languageId: 'ts',
      provider: rangeProvider,
      visibleRange: { startIndex: 0, endIndex: 14 },
    })
    try {
      harness.start()
      harness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#11aa11')
      expect(harness.syntax.theme).toEqual(themeA)

      // First theme B range-unavailable: must keep A's tokens AND chrome intact.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(themeBFailures).toBe(1))
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#11aa11')
      expect(harness.syntax.theme).toEqual(themeA)

      // Scroll to an overlapping range while B is still selected: second range-unavailable
      // must STILL preserve A's tokens AND chrome intact (not erase tokens!).
      harness.setVisibleRange({ startIndex: 4, endIndex: 28 })
      harness.syntax.refreshVisibleRange(1, { delayMs: 0, range: { startIndex: 4, endIndex: 28 } })
      await vi.waitFor(() => expect(themeBFailures).toBe(2))
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#11aa11')
      expect(harness.syntax.theme).toEqual(themeA)

      // Switching to a valid theme C recovers atomically.
      activeColorKey = 'theme-c'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeC))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#3366ff')
      expect(harness.syntax.initialHighlightStatus).toBe('painted')
    } finally {
      harness.dispose()
    }

    // Fresh full-mode open where recolorFull returns an unthemed result (colorKey: null) for a non-null target:
    // must settle 'plain' and emit onDidCommitTheme(null), NOT AbortError -> degraded.
    const fullProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-x',
        canQueryRange: () => false,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        recolorFull: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
      })),
    }
    const fullHarness = createHarness({
      text: 'const full = 2;\n',
      languageId: 'ts',
      provider: fullProvider,
      visibleRange: { startIndex: 0, endIndex: 16 },
    })
    try {
      fullHarness.start()
      fullHarness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(fullHarness.syntax.initialHighlightStatus).toBe('plain'))
      expect(fullHarness.committedThemes).toContainEqual({
        theme: null,
        colorKey: null,
        themeId: null,
      })
    } finally {
      fullHarness.dispose()
    }
  })

  it('settles plain and emits null theme on initial full-recolor budget cancellation while keeping base parse, and keeps degraded for cancelled base parse', async () => {
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const themeB: EditorTheme = { backgroundColor: '#242424' }
    let analyzeCalls = 0

    const runRecolor = async (): Promise<EditorSyntaxResult> =>
      activeColorKey === 'theme-a'
        ? makeBudgetCancelledResult('theme-a')
        : makeRangeResult({ startIndex: 0, endIndex: 12 }, '#22cc88', {
            colorKey: 'theme-b',
            theme: themeB,
          })

    const recolorCancelledProvider: EditorSyntaxProvider = {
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
          return { ...createEmptySyntaxResult(), colorKey: null }
        },
        recolorFull: runRecolor,
      })),
    }

    const harness = createHarness({
      text: 'const x = 1;',
      languageId: 'ts',
      provider: recolorCancelledProvider,
      visibleRange: { startIndex: 0, endIndex: 12 },
    })
    try {
      harness.start()
      harness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('plain'))
      expect(harness.committedThemes).toContainEqual({
        theme: null,
        colorKey: null,
        themeId: null,
      })

      // Base parse was accepted, so switching to theme B recolors without reparsing.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeB))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#22cc88')
      expect(analyzeCalls).toBe(1)
    } finally {
      harness.dispose()
    }

    // An actual cancelled base parse still settles structurally degraded.
    const cancelledBaseProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        canQueryRange: () => false,
        analyze: async () => {
          const base = createEmptySyntaxResult()
          return {
            ...base,
            projection: {
              ...base.projection,
              analysis: {
                kind: 'cancelled',
                coveredRange: { startIndex: 0, endIndex: 0 },
                reason: 'budget',
                elapsedMs: 100,
                budgetMs: 50,
              },
            },
          }
        },
      })),
    }
    const degradedHarness = createHarness({
      text: 'const y = 2;',
      languageId: 'ts',
      provider: cancelledBaseProvider,
      visibleRange: { startIndex: 0, endIndex: 12 },
    })
    try {
      degradedHarness.start()
      degradedHarness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(degradedHarness.syntax.initialHighlightStatus).toBe('degraded'))
    } finally {
      degradedHarness.dispose()
    }
  })

  it('rejects partial full-mode recolor under-covering the viewport and withholds staging of too-small prepared themed strips', async () => {
    const themeA: EditorTheme = { backgroundColor: '#111111' }
    const themeB: EditorTheme = { backgroundColor: '#222222' }
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()

    const fullProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        canQueryRange: () => false,
        analyze: async () =>
          makeRangeResult({ startIndex: 0, endIndex: 12 }, '#aaaaaa', {
            colorKey: 'theme-a',
            theme: themeA,
          }),
        recolorFull: async () =>
          makeRangeResult({ startIndex: 0, endIndex: 4 }, '#bbbbbb', {
            colorKey: 'theme-b',
            theme: themeB,
            partial: true,
            coveredRange: { startIndex: 0, endIndex: 4 },
          }),
      })),
    }

    const fullHarness = createHarness({
      text: 'const a = 1;',
      languageId: 'ts',
      provider: fullProvider,
      visibleRange: { startIndex: 0, endIndex: 12 },
    })
    try {
      fullHarness.start()
      fullHarness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(fullHarness.syntax.theme).toEqual(themeA))

      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      // Full-only provider has no range completion path, so it must settle back to 'painted'
      // (not stay stuck in 'loading') while keeping A's tokens and chrome intact.
      await vi.waitFor(() => expect(fullHarness.syntax.initialHighlightStatus).toBe('painted'))
      expect(fullHarness.syntax.theme).toEqual(themeA)
      expect(fullHarness.syntax.tokens.styles[0]?.color).toBe('#aaaaaa')
    } finally {
      fullHarness.dispose()
    }

    // Prepared themed strip smaller than viewport must not pre-stage tokens with default chrome
    // and must trigger a query for the complete displayed range.
    const queriedRanges: EditorSyntaxRange[] = []
    const preparedProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-p',
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: async (range) => {
          queriedRanges.push(range)
          return makeRangeResult(range, '#33cc33', { colorKey: 'theme-p', theme: themeA })
        },
      })),
    }
    const text = 'const longLine = 123456;'
    const prepHarness = createHarness({
      text,
      languageId: 'ts',
      provider: preparedProvider,
      visibleRange: { startIndex: 0, endIndex: text.length },
      documentId: 'prepared-small-strip.ts',
    })
    const prepared = createEditorPreparedDocument({
      analysis: prepHarness.analysis,
      buffer: prepHarness.buffer,
      documentId: 'prepared-small-strip.ts',
      languageId: 'ts',
      configuredTabSize: 2,
      tabSizePolicy: 'fixed',
      documentConfigurationTag: [],
    })
    const abort = new AbortController()
    try {
      const outcome = await prepared.startStage({
        family: 'structural',
        provider: preparedProvider,
        configuration: { includeCaptures: false, includeHighlights: true, syntaxMode: 'range' },
        configurationTag: [],
        range: { startIndex: 0, endIndex: 5 },
        abortSignal: abort.signal,
      })
      expect(outcome).toBe('ready')
      const match = prepHarness.syntax.preparedDocumentMatch(
        {
          documentId: 'prepared-small-strip.ts',
          languageId: 'ts',
          snapshot: prepHarness.session.getSnapshot(),
          textSnapshot: prepHarness.session.getTextSnapshot(),
          analysis: prepHarness.analysis,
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
      expect(borrowed?.structural).not.toBeNull()
      prepHarness.start(borrowed)
      const staged = prepHarness.syntax.stagePreparedReadyTokens(borrowed)
      // Must NOT stage themed tokens before chrome commit!
      expect(staged.length).toBe(0)
      expect(prepHarness.syntax.theme).toBeNull()

      prepHarness.syntax.adoptPreparedReadyResults(borrowed)
      // Must automatically request the complete displayed viewport [0, text.length).
      await vi.waitFor(() => expect(prepHarness.syntax.theme).toEqual(themeA))
      expect(queriedRanges).toContainEqual({ startIndex: 0, endIndex: text.length })
    } finally {
      abort.abort()
      prepared.dispose()
      prepHarness.dispose()
    }
  })

  it('skips the discarded first-rows RPC while a color replacement commit is required', async () => {
    const themeA: EditorTheme = { backgroundColor: '#181818' }
    const queriedRanges: EditorSyntaxRange[] = []
    const text = 'const line = 1;\n'.repeat(200)
    const visibleRange = { startIndex: 0, endIndex: text.length }
    const mountedRange = { startIndex: 0, endIndex: 16 }

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-a',
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: (range) => {
          queriedRanges.push(range)
          if (range.endIndex === mountedRange.endIndex) {
            // If firstRows were sent, holding it forever would deadlock initial paint!
            return deferred<EditorSyntaxResult>().promise
          }
          return Promise.resolve(
            makeRangeResult(range, '#00dd88', { colorKey: 'theme-a', theme: themeA }),
          )
        },
      })),
    }

    const harness = createHarness({
      text,
      languageId: 'ts',
      provider,
      visibleRange,
      mountedRange,
    })
    try {
      harness.start()
      harness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(harness.syntax.theme).toEqual(themeA)
      expect(queriedRanges).toEqual([visibleRange])
    } finally {
      harness.dispose()
    }
  })

  it('keeps explicit full-mode lease reads consistent regardless of borrow order with default leases', async () => {
    const buffer = createEditorTextBuffer('const shared = 1;\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'borrow-order.ts' })
    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-a',
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: async (range) => makeRangeResult(range, '#ff0000', { colorKey: 'theme-a' }),
        recolorFull: async () =>
          makeRangeResult({ startIndex: 0, endIndex: 18 }, '#00ff00', { colorKey: 'theme-a' }),
      })),
    }

    try {
      // Order 1: default lease first, then explicit full lease.
      const defaultFirst = analysis.borrowStructural({
        provider,
        languageId: 'ts',
        includeHighlights: true,
      })!
      const explicitSecond = analysis.borrowStructural({
        provider,
        languageId: 'ts',
        includeHighlights: true,
        syntaxMode: 'full',
      })!
      await explicitSecond.recolor()
      const explicitRead = explicitSecond.read({ startIndex: 0, endIndex: 10 })
      expect(explicitRead.kind).toBe('ready')
      if (explicitRead.kind === 'ready') {
        expect(explicitRead.result.tokens).not.toBeNull()
      }
      // Default lease still checks range cache when given a range.
      expect(defaultFirst.read({ startIndex: 0, endIndex: 10 }).kind).toBe('pending')

      defaultFirst.dispose()
      explicitSecond.dispose()

      // Order 2: explicit full lease first, then default lease.
      const explicitFirst = analysis.borrowStructural({
        provider,
        languageId: 'ts',
        includeHighlights: true,
        syntaxMode: 'full',
      })!
      const defaultSecond = analysis.borrowStructural({
        provider,
        languageId: 'ts',
        includeHighlights: true,
      })!
      await explicitFirst.recolor()
      expect(explicitFirst.read({ startIndex: 0, endIndex: 10 }).kind).toBe('ready')
      expect(defaultSecond.read({ startIndex: 0, endIndex: 10 }).kind).toBe('pending')

      explicitFirst.dispose()
      defaultSecond.dispose()
    } finally {
      analysis.dispose()
    }
  })

  it('loads provider chrome on an empty language-tagged document and attaches structural analysis on first edit', async () => {
    const themeA: EditorTheme = { backgroundColor: '#141414', foregroundColor: '#eeeeee' }
    let loadThemeCalls = 0
    let analyzeCalls = 0

    const provider: EditorSyntaxProvider = {
      colorKey: () => 'theme-a',
      themeId: () => 'theme-a',
      loadTheme: async () => {
        loadThemeCalls += 1
        return themeA
      },
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-a',
        canQueryRange: () => true,
        analyze: async () => {
          analyzeCalls += 1
          return { ...createEmptySyntaxResult(), colorKey: null }
        },
        queryRange: async (range) =>
          makeRangeResult(range, '#44ccff', {
            colorKey: 'theme-a',
            theme: themeA,
            themeId: 'theme-a',
          }),
      })),
    }

    const harness = createHarness({
      text: '',
      languageId: 'ts',
      provider,
      visibleRange: { startIndex: 0, endIndex: 0 },
    })

    try {
      harness.start()
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('plain'))
      expect(loadThemeCalls).toBe(1)
      expect(analyzeCalls).toBe(0)
      expect(harness.syntax.providerTheme).toEqual(themeA)
      expect(harness.committedThemes).toContainEqual({
        theme: themeA,
        colorKey: 'theme-a',
        themeId: 'theme-a',
      })

      // Empty-to-nonempty edit must attach structural analysis and paint tokens.
      const change = harness.session.applyEdits([{ from: 0, to: 0, text: 'const x = 1;' }])
      harness.setVisibleRange({ startIndex: 0, endIndex: 12 })
      harness.syntax.acceptChange(change)
      harness.syntax.refresh(1, change)

      await vi.waitFor(() => expect(harness.syntax.tokens.styles[0]?.color).toBe('#44ccff'))
      expect(analyzeCalls).toBe(1)
    } finally {
      harness.dispose()
    }

    // Prepared empty open with a themed provider must still skip the empty structural stage,
    // load provider chrome via loadTheme(), settle 'plain', and attach on first non-empty edit.
    const preparedHarness = createHarness({
      text: '',
      languageId: 'ts',
      provider,
      visibleRange: { startIndex: 0, endIndex: 0 },
      documentId: 'prepared-empty.ts',
    })
    const prepared = createEditorPreparedDocument({
      analysis: preparedHarness.analysis,
      buffer: preparedHarness.buffer,
      documentId: 'prepared-empty.ts',
      languageId: 'ts',
      configuredTabSize: 2,
      tabSizePolicy: 'fixed',
      documentConfigurationTag: [],
    })
    const abort = new AbortController()
    try {
      const outcome = await prepared.startStage({
        family: 'structural',
        provider,
        configuration: { includeCaptures: false, includeHighlights: true, syntaxMode: 'range' },
        configurationTag: [],
        range: { startIndex: 0, endIndex: 0 },
        abortSignal: abort.signal,
      })
      expect(outcome).toBe('ready')
      // Simulate both preparedDocumentMatch (returns null structuralConfiguration) AND a caller
      // handing a manually borrowed empty structural stage into startDocument.
      const match = preparedHarness.syntax.preparedDocumentMatch(
        {
          documentId: 'prepared-empty.ts',
          languageId: 'ts',
          snapshot: preparedHarness.session.getSnapshot(),
          textSnapshot: preparedHarness.session.getTextSnapshot(),
          analysis: preparedHarness.analysis,
        },
        {
          configuredTabSize: 2,
          tabSizePolicy: 'fixed',
          documentConfigurationTag: [],
          structuralConfigurationTag: [],
          highlighterConfigurationTag: [],
        },
      )
      expect(match.structuralConfiguration).toBeNull()
      const manualBorrow = prepared.borrow({
        ...match,
        structuralConfiguration: {
          includeCaptures: false,
          includeHighlights: true,
          syntaxMode: 'range',
        },
      })
      expect(manualBorrow?.structural).not.toBeNull()
      const loadCallsBefore = loadThemeCalls
      preparedHarness.start(manualBorrow)
      preparedHarness.syntax.adoptPreparedReadyResults(manualBorrow)
      await vi.waitFor(() => expect(preparedHarness.syntax.initialHighlightStatus).toBe('plain'))
      expect(loadThemeCalls).toBe(loadCallsBefore + 1)
      expect(preparedHarness.syntax.providerTheme).toEqual(themeA)

      const change = preparedHarness.session.applyEdits([{ from: 0, to: 0, text: 'const z = 9;' }])
      preparedHarness.setVisibleRange({ startIndex: 0, endIndex: 12 })
      preparedHarness.syntax.acceptChange(change)
      preparedHarness.syntax.refresh(1, change)
      await vi.waitFor(() => expect(preparedHarness.syntax.tokens.styles[0]?.color).toBe('#44ccff'))
    } finally {
      abort.abort()
      prepared.dispose()
      preparedHarness.dispose()
    }
  })

  it('requires complete coverage on queryStructuralRange, preserves authoritative records across later empty color paint, and handles color-before-records order', async () => {
    const themeA: EditorTheme = { backgroundColor: '#121212' }
    const themeGate = deferred<EditorSyntaxResult>()
    const recordsCalls: Array<{
      readonly range: EditorSyntaxRange
      readonly gate: Deferred<EditorSyntaxResult>
    }> = []

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-a',
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: () => themeGate.promise,
        queryStructuralRange: (range, _signal?: PortableAbortSignal) => {
          const gate = deferred<EditorSyntaxResult>()
          recordsCalls.push({ range, gate })
          return gate.promise
        },
      })),
    }

    const harness = createHarness({
      text: '# First\n\n# Second\n',
      languageId: 'markdown',
      provider,
      visibleRange: { startIndex: 0, endIndex: 8 },
      needsCaptures: true,
    })

    try {
      harness.start()
      harness.syntax.refresh(1, null)

      // Theme query is held, yet queryStructuralRange must still be asked for [0, 8).
      await vi.waitFor(() => expect(recordsCalls).toHaveLength(1))
      expect(recordsCalls[0]!.range).toEqual({ startIndex: 0, endIndex: 8 })

      // Duplicate refresh for the same range must NOT restart the identical in-flight records query.
      harness.syntax.refreshVisibleRange(1, { delayMs: 0, range: { startIndex: 0, endIndex: 8 } })
      await Promise.resolve()
      expect(recordsCalls).toHaveLength(1)

      // Scroll viewport to [9, 18) BEFORE the first records reply arrives.
      harness.setVisibleRange({ startIndex: 9, endIndex: 18 })
      harness.syntax.refreshVisibleRange(1, { delayMs: 0, range: { startIndex: 9, endIndex: 18 } })
      await vi.waitFor(() => expect(recordsCalls).toHaveLength(2))
      expect(recordsCalls[1]!.range).toEqual({ startIndex: 9, endIndex: 18 })

      // Resolve older [0, 8) records reply first: must be discarded!
      recordsCalls[0]!.gate.resolve(
        makeRangeResult({ startIndex: 0, endIndex: 8 }, '#ffffff', {
          captures: [{ captureName: 'markup.heading', startIndex: 0, endIndex: 7 }],
        }),
      )
      await Promise.resolve()
      await Promise.resolve()
      expect(harness.capturePublications).toHaveLength(0)

      // Resolve [9, 18) with only PARTIAL coverage [9, 11): must NOT publish or mark authoritative!
      recordsCalls[1]!.gate.resolve(
        makeRangeResult({ startIndex: 9, endIndex: 18 }, '#ffffff', {
          partial: true,
          coveredRange: { startIndex: 9, endIndex: 11 },
          captures: [{ captureName: 'markup.heading', startIndex: 9, endIndex: 11 }],
        }),
      )
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(harness.capturePublications).toHaveLength(0)

      // Re-request [9, 18) and resolve with COMPLETE structural coverage: publishes heading.
      harness.syntax.refreshVisibleRange(1, { delayMs: 0, range: { startIndex: 9, endIndex: 18 } })
      await vi.waitFor(() => expect(recordsCalls).toHaveLength(3))
      recordsCalls[2]!.gate.resolve(
        makeRangeResult({ startIndex: 9, endIndex: 18 }, '#ffffff', {
          captures: [{ captureName: 'markup.heading', startIndex: 9, endIndex: 17 }],
        }),
      )
      await vi.waitFor(() => expect(harness.capturePublications).toHaveLength(1))
      expect(harness.capturePublications[0]!.captures).toEqual([
        { captureName: 'markup.heading', startIndex: 9, endIndex: 17 },
      ])
      expect(harness.capturePublications[0]!.publication?.retainedRange).toEqual({
        start: 9,
        end: 18,
      })
      // Theme/paint remained untouched while themeGate is still held.
      expect(harness.syntax.tokens.length).toBe(0)
      expect(harness.syntax.theme).toBeNull()

      // Now release the color query with tokens and NO captures: must paint tokens & chrome
      // WITHOUT overwriting the authoritative heading captures with [].
      themeGate.resolve(
        makeRangeResult({ startIndex: 9, endIndex: 18 }, '#55ddff', {
          colorKey: 'theme-a',
          theme: themeA,
          captures: [],
        }),
      )
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeA))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#55ddff')
      expect(harness.capturePublications).toHaveLength(1)
      expect(harness.capturePublications[0]!.captures).toEqual([
        { captureName: 'markup.heading', startIndex: 9, endIndex: 17 },
      ])
    } finally {
      harness.dispose()
    }

    // Reverse resolution order: color query resolves FIRST with no captures, then records query resolves.
    const reverseRecordsGate = deferred<EditorSyntaxResult>()
    const reverseProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-a',
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: async (range) =>
          makeRangeResult(range, '#88ff44', {
            colorKey: 'theme-a',
            theme: themeA,
            captures: [],
          }),
        queryStructuralRange: () => reverseRecordsGate.promise,
      })),
    }
    const reverseHarness = createHarness({
      text: '# Heading\n',
      languageId: 'markdown',
      provider: reverseProvider,
      visibleRange: { startIndex: 0, endIndex: 10 },
      needsCaptures: true,
      documentId: 'reverse-order.md',
    })
    try {
      reverseHarness.start()
      reverseHarness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(reverseHarness.syntax.theme).toEqual(themeA))
      expect(reverseHarness.syntax.tokens.styles[0]?.color).toBe('#88ff44')

      // Trigger structural records and resolve AFTER color paint has already landed.
      reverseHarness.syntax.refreshVisibleRange(1, {
        delayMs: 0,
        range: { startIndex: 0, endIndex: 10 },
      })
      reverseRecordsGate.resolve(
        makeRangeResult({ startIndex: 0, endIndex: 10 }, '#ffffff', {
          captures: [{ captureName: 'markup.heading', startIndex: 0, endIndex: 9 }],
        }),
      )
      await vi.waitFor(() =>
        expect(reverseHarness.capturePublications.at(-1)?.captures).toEqual([
          { captureName: 'markup.heading', startIndex: 0, endIndex: 9 },
        ]),
      )
    } finally {
      reverseHarness.dispose()
    }
  })

  it('republishes cached authoritative records when returning from another viewport whose records query is held', async () => {
    const themeA: EditorTheme = { backgroundColor: '#121212' }
    const firstRange: EditorSyntaxRange = { startIndex: 0, endIndex: 8 }
    const secondRange: EditorSyntaxRange = { startIndex: 9, endIndex: 18 }
    const firstRecordsGate = deferred<EditorSyntaxResult>()
    const secondRecordsGate = deferred<EditorSyntaxResult>()
    const firstColorGate = deferred<EditorSyntaxResult>()

    const answerColor = (range: EditorSyntaxRange): Promise<EditorSyntaxResult> => {
      if (range.startIndex === 0) return firstColorGate.promise
      return Promise.resolve(
        makeRangeResult(range, '#66ccff', {
          colorKey: 'theme-a',
          theme: themeA,
          captures: [{ captureName: 'markup.heading', startIndex: 9, endIndex: 17 }],
        }),
      )
    }

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-a',
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: answerColor,
        queryStructuralRange: (range) =>
          range.startIndex === 0 ? firstRecordsGate.promise : secondRecordsGate.promise,
      })),
    }

    const harness = createHarness({
      text: '# First\n\n# Second\n',
      languageId: 'markdown',
      provider,
      visibleRange: firstRange,
      needsCaptures: true,
      documentId: 'return-cached-records.md',
    })

    try {
      harness.start()
      harness.syntax.refresh(1, null)

      // 1. Records-only query publishes heading 1 for [0, 8), then color reply arrives.
      firstRecordsGate.resolve(
        makeRangeResult(firstRange, '#ffffff', {
          captures: [{ captureName: 'markup.heading', startIndex: 0, endIndex: 7 }],
        }),
      )
      await vi.waitFor(() =>
        expect(harness.capturePublications.at(-1)?.captures).toEqual([
          { captureName: 'markup.heading', startIndex: 0, endIndex: 7 },
        ]),
      )
      firstColorGate.resolve(
        makeRangeResult(firstRange, '#66ccff', {
          colorKey: 'theme-a',
          theme: themeA,
          captures: [],
        }),
      )
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeA))

      // 2. Scroll to [9, 18): its color reply publishes heading 2 while its records query is held.
      harness.setVisibleRange(secondRange)
      harness.syntax.refreshVisibleRange(1, { delayMs: 0, range: secondRange })
      await vi.waitFor(() =>
        expect(harness.capturePublications.at(-1)?.captures).toEqual([
          { captureName: 'markup.heading', startIndex: 9, endIndex: 17 },
        ]),
      )

      // 3. Scroll back to cached [0, 8) while [9, 18) records query is still held:
      // must republish heading 1 instead of leaving heading 2 on screen.
      harness.setVisibleRange(firstRange)
      harness.syntax.refreshVisibleRange(1, { delayMs: 0, range: firstRange })
      await vi.waitFor(() =>
        expect(harness.capturePublications.at(-1)?.captures).toEqual([
          { captureName: 'markup.heading', startIndex: 0, endIndex: 7 },
        ]),
      )
    } finally {
      harness.dispose()
    }
  })

  it('preserves last good paint on under-covered range theme replies and does not loop on terminal budget results', async () => {
    const themeA: EditorTheme = { backgroundColor: '#101010' }
    const themeB: EditorTheme = { backgroundColor: '#202020' }
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    let bMode: 'partial' | 'unavailable' | 'terminal-partial' = 'partial'
    let bQueryCount = 0

    const answerRange = async (range: EditorSyntaxRange): Promise<EditorSyntaxResult> => {
      if (activeColorKey === 'theme-a') {
        return makeRangeResult(range, '#11aa11', { colorKey: 'theme-a', theme: themeA })
      }
      bQueryCount += 1
      if (bMode === 'unavailable') return makeRangeUnavailableResult(range, 'B unavailable')
      const covered = { startIndex: range.startIndex, endIndex: range.startIndex + 2 }
      if (bMode === 'terminal-partial') {
        return makeTerminalPartialResult(range, covered, '#ff3333', 'theme-b', themeB)
      }
      return makeRangeResult(range, '#ff3333', {
        colorKey: 'theme-b',
        theme: themeB,
        partial: true,
        coveredRange: covered,
      })
    }

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: answerRange,
      })),
    }

    // Probe 1: non-terminal under-covered partial [0, 2) for [0, 12) preserves A's tokens & chrome
    // and settles 'painted' (not 'degraded', no retry loop).
    const harness = createHarness({
      text: 'const a = 1;\nconst b = 2;\n',
      languageId: 'ts',
      provider,
      visibleRange: { startIndex: 0, endIndex: 12 },
    })
    try {
      harness.start()
      harness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#11aa11')
      expect(harness.syntax.theme).toEqual(themeA)

      activeColorKey = 'theme-b'
      bMode = 'partial'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(bQueryCount).toBe(1))
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      await harness.drainScheduledWork()
      expect(bQueryCount).toBe(1)
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#11aa11')
      expect(harness.syntax.theme).toEqual(themeA)

      // Probe 2: B returns range-unavailable -> rollback, then scroll once and B returns
      // terminal budget under-covered partial [4, 6) for [4, 16) -> settles once without looping.
      bQueryCount = 0
      bMode = 'unavailable'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(bQueryCount).toBe(1))
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))

      bMode = 'terminal-partial'
      harness.setVisibleRange({ startIndex: 4, endIndex: 16 })
      harness.syntax.refreshVisibleRange(1, { delayMs: 0, range: { startIndex: 4, endIndex: 16 } })
      await vi.waitFor(() => expect(bQueryCount).toBe(2))
      await vi.waitFor(() => expect(harness.syntax.initialHighlightStatus).toBe('painted'))
      await harness.drainScheduledWork()
      expect(bQueryCount).toBe(2)
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#11aa11')
      expect(harness.syntax.theme).toEqual(themeA)
    } finally {
      harness.dispose()
    }
  })

  it('commits a terminal partial B reply covering a viewport shrunk while the B query was in flight', async () => {
    const themeA: EditorTheme = { backgroundColor: '#101010' }
    const themeB: EditorTheme = { backgroundColor: '#222222' }
    let activeColorKey = 'theme-a'
    const themeListeners = new Set<() => void>()
    const bGate = deferred<EditorSyntaxResult>()
    let bQueries = 0

    const answerRange = (range: EditorSyntaxRange): Promise<EditorSyntaxResult> => {
      if (activeColorKey === 'theme-a') {
        return Promise.resolve(
          makeRangeResult(range, '#11aa11', { colorKey: 'theme-a', theme: themeA }),
        )
      }
      bQueries += 1
      return bGate.promise
    }

    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => activeColorKey,
        onDidChangeTheme: (listener) => {
          themeListeners.add(listener)
          return () => themeListeners.delete(listener)
        },
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: answerRange,
      })),
    }

    const harness = createHarness({
      text: 'const a = 1;\n',
      languageId: 'ts',
      provider,
      visibleRange: { startIndex: 0, endIndex: 12 },
      documentId: 'shrink-during-recolor.ts',
    })

    try {
      harness.start()
      harness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeA))

      // Switch to B while viewport is [0, 12), then shrink viewport to [0, 8) before B replies.
      activeColorKey = 'theme-b'
      for (const listener of themeListeners) listener()
      await vi.waitFor(() => expect(bQueries).toBe(1))

      harness.setVisibleRange({ startIndex: 0, endIndex: 8 })
      harness.syntax.refreshVisibleRange(1, { delayMs: 0, range: { startIndex: 0, endIndex: 8 } })
      bGate.resolve(
        makeTerminalPartialResult(
          { startIndex: 0, endIndex: 12 },
          { startIndex: 0, endIndex: 8 },
          '#33bbff',
          'theme-b',
          themeB,
        ),
      )

      await vi.waitFor(() => expect(harness.syntax.theme).toEqual(themeB))
      expect(harness.syntax.tokens.styles[0]?.color).toBe('#33bbff')
      await harness.drainScheduledWork()
      expect(bQueries).toBe(1)
    } finally {
      harness.dispose()
    }
  })

  it('republishes composed headings across a shared color contributor and restores brackets after a budget cancellation', async () => {
    const themeA: EditorTheme = { backgroundColor: '#121212' }
    const fullRange: EditorSyntaxRange = { startIndex: 0, endIndex: 18 }
    const firstRange: EditorSyntaxRange = { startIndex: 0, endIndex: 8 }
    const secondRange: EditorSyntaxRange = { startIndex: 9, endIndex: 18 }
    const bothHeadings: readonly EditorSyntaxCapture[] = [
      { captureName: 'markup.heading', startIndex: 0, endIndex: 7 },
      { captureName: 'markup.heading', startIndex: 9, endIndex: 17 },
    ]
    const firstHeading: readonly EditorSyntaxCapture[] = [
      { captureName: 'markup.heading', startIndex: 0, endIndex: 7 },
    ]
    const firstRecordsGate = deferred<EditorSyntaxResult>()
    const secondRecordsGate = deferred<EditorSyntaxResult>()
    const fullRecordsGate = deferred<EditorSyntaxResult>()

    const answerRecords = (range: EditorSyntaxRange): Promise<EditorSyntaxResult> => {
      if (range.endIndex === 18 && range.startIndex === 0) return fullRecordsGate.promise
      if (range.startIndex === 0) return firstRecordsGate.promise
      return secondRecordsGate.promise
    }

    const sharedProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-a',
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: async (range) =>
          makeRangeResult(range, '#66ccff', {
            colorKey: 'theme-a',
            theme: themeA,
            captures: bothHeadings,
          }),
        queryStructuralRange: answerRecords,
      })),
    }

    const sharedHarness = createHarness({
      text: '# First\n\n# Second\n',
      languageId: 'markdown',
      provider: sharedProvider,
      visibleRange: fullRange,
      needsCaptures: true,
      documentId: 'shared-contributor.md',
    })
    try {
      sharedHarness.start()
      sharedHarness.syntax.refresh(1, null)
      await vi.waitFor(() =>
        expect(sharedHarness.capturePublications.at(-1)?.captures).toEqual(bothHeadings),
      )

      // Narrow to [0, 8) and let its records-only reply publish only the first heading.
      sharedHarness.setVisibleRange(firstRange)
      sharedHarness.syntax.refreshVisibleRange(1, { delayMs: 0, range: firstRange })
      firstRecordsGate.resolve(makeRangeResult(firstRange, '#ffffff', { captures: firstHeading }))
      await vi.waitFor(() =>
        expect(sharedHarness.capturePublications.at(-1)?.captures).toEqual(firstHeading),
      )

      // Scroll to [9, 18) while its records query is held: same cached [0, 18) color entry must
      // republish bothHeadings rather than leaving [0, 8)'s firstHeading published.
      sharedHarness.setVisibleRange(secondRange)
      sharedHarness.syntax.refreshVisibleRange(1, { delayMs: 0, range: secondRange })
      await vi.waitFor(() =>
        expect(sharedHarness.capturePublications.at(-1)?.captures).toEqual(bothHeadings),
      )
    } finally {
      sharedHarness.dispose()
    }

    // Second case: budget cancellation in viewport 2 clears brackets; returning to viewport 1
    // must restore viewport 1's brackets from its authoritative records entry.
    const bracketOne: readonly BracketInfo[] = [{ index: 2, char: '(', depth: 1 }]
    const cancelColor = async (range: EditorSyntaxRange): Promise<EditorSyntaxResult> => {
      if (range.startIndex === 0) {
        return makeRangeResult(range, '#66ccff', {
          colorKey: 'theme-a',
          theme: themeA,
          brackets: bracketOne,
        })
      }
      return makeBudgetCancelledResult('theme-a')
    }
    const bracketProvider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        colorKey: () => 'theme-a',
        canQueryRange: () => true,
        analyze: async () => ({ ...createEmptySyntaxResult(), colorKey: null }),
        queryRange: cancelColor,
        queryStructuralRange: async (range) =>
          range.startIndex === 0
            ? makeRangeResult(range, '#ffffff', { brackets: bracketOne, captures: firstHeading })
            : deferred<EditorSyntaxResult>().promise,
      })),
    }

    const bracketHarness = createHarness({
      text: 'f(1);   \ng(2);   \n',
      languageId: 'ts',
      provider: bracketProvider,
      visibleRange: firstRange,
      needsCaptures: true,
      documentId: 'bracket-restore.ts',
    })
    try {
      bracketHarness.start()
      bracketHarness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(bracketHarness.syntax.brackets).toEqual(bracketOne))

      // Scroll to [9, 18): budget cancellation clears brackets.
      bracketHarness.setVisibleRange(secondRange)
      bracketHarness.syntax.refreshVisibleRange(1, { delayMs: 0, range: secondRange })
      await vi.waitFor(() => expect(bracketHarness.syntax.brackets).toEqual([]))

      // Return to [0, 8): must restore bracketOne!
      bracketHarness.setVisibleRange(firstRange)
      bracketHarness.syntax.refreshVisibleRange(1, { delayMs: 0, range: firstRange })
      await vi.waitFor(() => expect(bracketHarness.syntax.brackets).toEqual(bracketOne))
    } finally {
      bracketHarness.dispose()
    }
  })

  it('does not publish captures ahead of renderDataReady via queryStructuralRange for unthemed providers', async () => {
    const colorGate = deferred<EditorSyntaxResult>()
    let structuralRangeCalls = 0
    const headingCapture: readonly EditorSyntaxCapture[] = [
      { captureName: 'markup.heading', startIndex: 0, endIndex: 9 },
    ]
    const provider: EditorSyntaxProvider = {
      operation: createEditorStructuralOperation(() => ({
        ...createEmptySyntaxRuntime(),
        canQueryRange: () => true,
        analyze: async () => createEmptySyntaxResult(),
        queryRange: () => colorGate.promise,
        queryStructuralRange: async (range) => {
          structuralRangeCalls += 1
          return makeRangeResult(range, '#ffffff', { captures: headingCapture })
        },
      })),
    }

    const harness = createHarness({
      text: '# Heading\n',
      languageId: 'markdown',
      provider,
      visibleRange: { startIndex: 0, endIndex: 10 },
      needsCaptures: true,
      documentId: 'unthemed-records-order.md',
    })
    try {
      harness.start()
      harness.syntax.refresh(1, null)
      await vi.waitFor(() => expect(harness.syntax.status).toBe('loading'))
      await Promise.resolve()
      await Promise.resolve()

      // Unthemed provider must not race queryStructuralRange ahead of queryRange on initial open.
      expect(structuralRangeCalls).toBe(0)
      expect(harness.capturePublications).toHaveLength(0)
      expect(harness.syntax.renderDataReady).toBe(false)

      // When queryRange resolves, captures and renderDataReady land together atomically.
      colorGate.resolve(
        makeRangeResult({ startIndex: 0, endIndex: 10 }, '#88ff44', {
          captures: headingCapture,
        }),
      )
      await vi.waitFor(() => expect(harness.syntax.renderDataReady).toBe(true))
      expect(harness.capturePublications).toHaveLength(1)
      expect(harness.capturePublications[0]!.captures).toEqual(headingCapture)
    } finally {
      harness.dispose()
    }
  })
})
