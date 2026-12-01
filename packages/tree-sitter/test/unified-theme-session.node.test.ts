import { afterEach, describe, expect, it, vi } from 'vitest'
import { importVscodeTheme, type EditorToken, type VscodeTheme } from '@singapore-editor/core'
import {
  DocumentWorkerReader,
  type DocumentSourceConnection,
  type DocumentSourceEndpoint,
} from '@singapore-editor/core/internals'

import {
  computeVscodeThemeRevision,
  createTreeSitterSyntaxProvider,
  type TreeSitterThemeOptions,
} from '../src/index'
import { createTreeSitterThemeController } from '../src/treeSitter/themeController'
import type {
  TreeSitterMissingThemeResult,
  TreeSitterParseAckResult,
  TreeSitterParseResult,
  TreeSitterRangeResult,
} from '../src/treeSitter/types'
import type {
  TreeSitterBackend,
  TreeSitterBackendEditPayload,
  TreeSitterBackendParsePayload,
  TreeSitterRangePayload,
} from '../src/treeSitter/workerClient'
import { createTreeDocument, disposeTreeDocuments } from './factories/document'

afterEach(disposeTreeDocuments)

type Deferred<T> = {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createGenerationSourceEndpoint(getGeneration: () => number): DocumentSourceEndpoint {
  const connections = new Map<number, DocumentSourceConnection>()
  return {
    connect: async (): Promise<DocumentSourceConnection> => {
      const generation = getGeneration()
      const existing = connections.get(generation)
      if (existing) return existing
      const reader = new DocumentWorkerReader()
      let registration = 0
      const created: DocumentSourceConnection = {
        generation,
        nextRegistration: () => ++registration,
        send: async (command) => reader.apply(command),
        release: (identity) => {
          reader.apply({ kind: 'release', identity })
        },
      }
      connections.set(generation, created)
      return created
    },
  }
}

function makeTheme(name: string, keywordColor: string, background = '#101010'): VscodeTheme {
  return {
    name,
    type: 'dark',
    colors: { 'editor.background': background, 'editor.foreground': '#eeeeee' },
    tokenColors: [{ scope: ['keyword'], settings: { foreground: keywordColor } }],
  }
}

function makeAck(
  payload: TreeSitterBackendParsePayload | TreeSitterBackendEditPayload,
  analysis?: Extract<TreeSitterParseAckResult, { status: 'parsed' }>['analysis'],
): TreeSitterParseAckResult {
  return {
    status: 'parsed',
    documentId: payload.documentId,
    snapshotVersion: payload.snapshotVersion,
    languageId: payload.languageId,
    changedRanges: [],
    timings: [],
    ...(analysis ? { analysis } : {}),
  }
}

function makeCancelledAck(
  payload: TreeSitterBackendParsePayload | TreeSitterBackendEditPayload,
  reason: 'budget' | 'superseded',
  coveredEnd = 0,
): TreeSitterParseAckResult {
  return {
    status: 'cancelled',
    documentId: payload.documentId,
    snapshotVersion: payload.snapshotVersion,
    languageId: payload.languageId,
    changedRanges: [],
    timings: [],
    analysis: {
      kind: 'cancelled',
      coveredRange: { startIndex: 0, endIndex: coveredEnd },
      reason,
      elapsedMs: 10,
      budgetMs: 20_000,
    },
  }
}

function makeParseResult(
  payload: TreeSitterBackendParsePayload | TreeSitterBackendEditPayload,
  overrides: Partial<TreeSitterParseResult> = {},
): TreeSitterParseResult {
  const theme = 'theme' in payload ? payload.theme : undefined
  const color = theme?.themeName === 'blue' ? '#0000ff' : '#ff0000'
  const tokens: EditorToken[] = theme
    ? [{ start: 0, end: 5, style: { color } }]
    : [{ start: 0, end: 5, style: { color: 'var(--editor-syntax-keyword)' } }]
  return {
    documentId: payload.documentId,
    snapshotVersion: payload.snapshotVersion,
    languageId: payload.languageId,
    captures: [],
    folds: [],
    brackets: [],
    errors: [],
    injections: [],
    timings: [],
    tokens,
    ...(theme
      ? {
          theme: theme.themeRegistration
            ? importVscodeTheme(theme.themeRegistration)
            : { backgroundColor: '#101010' },
          colorReceipt: { themeRevision: theme.themeRevision, status: 'colored' as const },
        }
      : {}),
    ...overrides,
  }
}

function makeRangeResult(
  payload: TreeSitterRangePayload,
  overrides: Partial<TreeSitterRangeResult> = {},
): TreeSitterRangeResult {
  const theme = payload.theme
  const color = theme?.themeName === 'blue' ? '#0000ff' : '#ff0000'
  const end = Math.min(payload.range.endIndex, payload.range.startIndex + 5)
  const tokens: EditorToken[] = theme
    ? [{ start: payload.range.startIndex, end, style: { color } }]
    : [{ start: payload.range.startIndex, end, style: { color: 'var(--editor-syntax-keyword)' } }]
  return {
    documentId: payload.documentId,
    snapshotVersion: payload.snapshotVersion,
    languageId: payload.languageId,
    range: payload.range,
    captures: [],
    folds: [],
    brackets: [],
    errors: [],
    injections: [],
    timings: [],
    tokens,
    ...(theme
      ? {
          theme: theme.themeRegistration
            ? importVscodeTheme(theme.themeRegistration)
            : { backgroundColor: '#101010' },
          colorReceipt: { themeRevision: theme.themeRevision, status: 'colored' as const },
        }
      : {}),
    ...overrides,
  }
}

describe('computeVscodeThemeRevision', () => {
  it('produces distinct 128-bit digests for distinct themes sharing the same name and ignores key order', () => {
    const a = makeTheme('github-dark', '#ff0000')
    const b = makeTheme('github-dark', '#0000ff')
    const reordered: VscodeTheme = {
      tokenColors: [{ settings: { foreground: '#ff0000' }, scope: ['keyword'] }],
      colors: { 'editor.foreground': '#eeeeee', 'editor.background': '#101010' },
      type: 'dark',
      name: 'github-dark',
    }
    expect(computeVscodeThemeRevision(a)).not.toBe(computeVscodeThemeRevision(b))
    expect(computeVscodeThemeRevision(a)).toBe(computeVscodeThemeRevision(reordered))
    expect(computeVscodeThemeRevision(a)).toMatch(/^[0-9a-f]{32}$/)
  })
})

describe('TreeSitterSyntaxSession unified theme, recovery, and PR #227 seam invariants', () => {
  it('admits cold full-mode analyze() via parseOnly without awaiting stalled resolveTheme()', async () => {
    const stalledTheme = createDeferred<VscodeTheme>()
    const parseModes: (string | undefined)[] = []
    const generation = 1
    const backend: TreeSitterBackend = {
      get generation() {
        return generation
      },
      sourceEndpoint: createGenerationSourceEndpoint(() => generation),
      registerLanguages: async () => undefined,
      parse: async (payload): Promise<TreeSitterParseAckResult> => {
        parseModes.push(payload.resultMode)
        expect('theme' in payload ? payload.theme : undefined).toBeUndefined()
        return makeAck(payload)
      },
      edit: async () => undefined,
      queryRange: async (payload) => makeRangeResult(payload),
      select: async () => undefined,
      disposeDocument: () => undefined,
    }
    const themeController = createTreeSitterThemeController(
      {
        current: () => ({ format: 'vscode', theme: 'stalled' }),
        resolveTheme: () => stalledTheme.promise,
      },
      () => 20_000,
    )

    const doc = createTreeDocument({
      backend,
      documentId: 'cold.ts',
      languageId: 'typescript',
      syntaxMode: 'full',
      themeController,
      text: 'const answer = 42\n',
    })

    // analyze() completes immediately via parseOnly while resolveTheme() stays stalled forever.
    const analyzed = await doc.run()
    expect(parseModes).toEqual(['parseOnly'])
    expect(analyzed.colorKey).toBeNull()
    expect(doc.runtime.canQueryRange()).toBe(true)

    // Records-only queryStructuralRange completes immediately without awaiting stalled resolveTheme().
    const structural = await doc.runtime.queryStructuralRange({ startIndex: 0, endIndex: 10 })
    expect(structural.projection.requestedRanges).toEqual([{ startIndex: 0, endIndex: 10 }])
    // And does not overwrite the session's colored result state.
    expect(doc.runtime.getResult()).toBe(analyzed)

    // Releasing stalledTheme allows recolorFull() to color the resident snapshot via queryRange with 0 extra parses.
    stalledTheme.resolve(makeTheme('stalled', '#ff0000'))
    const colored = await doc.runtime.recolorFull()
    expect(parseModes).toEqual(['parseOnly'])
    expect(colored.colorKey).toBe(doc.runtime.colorKey())
    expect(colored.themeId).toBe('stalled')
  })

  it('retries once with forceThemeRegistration on missing-theme replies across range queries', async () => {
    const generation = 1
    const rangeForces: boolean[] = []
    let failFirstRange = true
    const backend: TreeSitterBackend = {
      get generation() {
        return generation
      },
      sourceEndpoint: createGenerationSourceEndpoint(() => generation),
      registerLanguages: async () => undefined,
      parse: async (payload): Promise<TreeSitterParseAckResult> => makeAck(payload),
      edit: async () => undefined,
      queryRange: async (
        payload,
      ): Promise<TreeSitterRangeResult | TreeSitterMissingThemeResult> => {
        rangeForces.push(Boolean(payload.forceThemeRegistration))
        if (failFirstRange && payload.theme && !payload.forceThemeRegistration) {
          failFirstRange = false
          return { status: 'missing-theme', missingTheme: payload.theme.themeRevision }
        }
        return makeRangeResult(payload)
      },
      select: async () => undefined,
      disposeDocument: () => undefined,
    }
    const red = makeTheme('red', '#ff0000')
    const themeController = createTreeSitterThemeController(
      {
        current: () => ({ format: 'vscode', theme: 'red' }),
        peekTheme: () => red,
        resolveTheme: async () => red,
      },
      () => 20_000,
    )
    const doc = createTreeDocument({
      backend,
      documentId: 'retry.ts',
      languageId: 'typescript',
      syntaxMode: 'range',
      themeController,
      text: 'const answer = 42\n',
    })
    await doc.run()
    const range = await doc.runtime.queryRange({ startIndex: 0, endIndex: 18 })
    expect(rangeForces).toEqual([false, true])
    expect(range.colorKey).toBe(doc.runtime.colorKey())
    expect(range.themeId).toBe('red')
  })

  it('sets invalidationPolicy to all on range-mode parseOnly edits under VS Code themes and narrow under editor palette', async () => {
    let activeFormat: 'vscode' | 'editor' = 'vscode'
    const listeners = new Set<() => void>()
    const policies: (string | undefined)[] = []
    const generation = 1
    const backend: TreeSitterBackend = {
      get generation() {
        return generation
      },
      sourceEndpoint: createGenerationSourceEndpoint(() => generation),
      registerLanguages: async () => undefined,
      parse: async (payload): Promise<TreeSitterParseAckResult> => makeAck(payload),
      edit: async (payload): Promise<TreeSitterParseAckResult> => {
        policies.push(payload.invalidationPolicy)
        expect('theme' in payload ? payload.theme : undefined).toBeUndefined()
        return makeAck(payload)
      },
      queryRange: async (payload) => makeRangeResult(payload),
      select: async () => undefined,
      disposeDocument: () => undefined,
    }
    const themeController = createTreeSitterThemeController(
      {
        current: () =>
          activeFormat === 'vscode' ? { format: 'vscode', theme: 'red' } : { format: 'editor' },
        resolveTheme: async () => makeTheme('red', '#ff0000'),
        onThemeChanged: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      () => 20_000,
    )
    const doc = createTreeDocument({
      backend,
      documentId: 'policy.ts',
      languageId: 'typescript',
      syntaxMode: 'range',
      themeController,
      text: 'const a = 1\n',
    })
    await doc.run()
    await doc.edit([{ from: 10, to: 11, text: '2' }])
    activeFormat = 'editor'
    for (const listener of listeners) listener()
    await doc.edit([{ from: 10, to: 11, text: '3' }])
    expect(policies).toEqual(['all', 'narrow'])
  })

  it('commits structural parse on full-mode colorReceipt failure and recovers on recolorFull', async () => {
    const generation = 1
    let shouldFailColor = true
    const backend: TreeSitterBackend = {
      get generation() {
        return generation
      },
      sourceEndpoint: createGenerationSourceEndpoint(() => generation),
      registerLanguages: async () => undefined,
      parse: async (payload) =>
        makeParseResult(payload, {
          theme: null,
          colorReceipt: {
            themeRevision: ('theme' in payload ? payload.theme?.themeRevision : '') ?? '',
            status: 'failed',
            error: 'compileTheme exploded',
          },
        }),
      edit: async () => undefined,
      queryRange: async (payload) => {
        if (shouldFailColor && payload.theme) {
          return makeRangeResult(payload, {
            theme: null,
            colorReceipt: {
              themeRevision: payload.theme.themeRevision,
              status: 'failed',
              error: 'compileTheme exploded',
            },
          })
        }
        return makeRangeResult(payload)
      },
      select: async () => undefined,
      disposeDocument: () => undefined,
    }
    const red = makeTheme('red', '#ff0000')
    const themeController = createTreeSitterThemeController(
      {
        current: () => ({ format: 'vscode', theme: 'red' }),
        peekTheme: () => red,
        resolveTheme: async () => red,
      },
      () => 20_000,
    )
    const doc = createTreeDocument({
      backend,
      documentId: 'fail.ts',
      languageId: 'typescript',
      syntaxMode: 'full',
      themeController,
      text: 'const a = 1\n',
    })

    // Full-mode analyze commits structural snapshot even when coloring failed.
    const analyzed = await doc.run()
    expect(analyzed.colorKey).toBeNull()
    expect(analyzed.theme).toBeNull()
    expect(doc.runtime.canQueryRange()).toBe(true)

    // Explicit recolorFull rejects while colorReceipt fails.
    await expect(doc.runtime.recolorFull()).rejects.toThrow('compileTheme exploded')

    // Once coloring succeeds, recolorFull colors the already-committed snapshot cleanly.
    shouldFailColor = false
    const recovered = await doc.runtime.recolorFull()
    expect(recovered.colorKey).toBe(doc.runtime.colorKey())
    expect(recovered.themeId).toBe('red')
  })

  it('keeps canQueryRange() open when post-worker-restart recovery is aborted or receives cancelled ack, then succeeds on retry', async () => {
    let generation = 1
    let holdRegister: Deferred<void> | null = null
    let returnCancelledAck = false
    let parseCount = 0
    const backend: TreeSitterBackend = {
      get generation() {
        return generation
      },
      sourceEndpoint: createGenerationSourceEndpoint(() => generation),
      registerLanguages: async () => {
        if (holdRegister) await holdRegister.promise
      },
      parse: async (payload): Promise<TreeSitterParseAckResult> => {
        parseCount += 1
        if (returnCancelledAck) {
          returnCancelledAck = false
          return makeCancelledAck(payload, 'superseded', 0)
        }
        return makeAck(payload)
      },
      edit: async () => undefined,
      queryRange: async (payload) => makeRangeResult(payload),
      select: async () => undefined,
      disposeDocument: () => undefined,
    }
    const doc = createTreeDocument({
      backend,
      documentId: 'restart.ts',
      languageId: 'typescript',
      languageResolver: {
        resolveTreeSitterLanguage: async () => ({
          id: 'typescript',
          wasmUrl: '/ts.wasm',
          highlightQuerySource: '(identifier) @variable',
          extensions: ['.ts'],
          filenames: [],
          aliases: ['ts'],
        }),
      },
      syntaxMode: 'range',
      text: 'const a = 1\n',
    })
    await doc.run()
    expect(doc.runtime.canQueryRange()).toBe(true)

    // Simulate worker crash & restart (generation 1 -> 2).
    generation = 2

    // (c) Abort recovery mid-flight during ensureLanguageRegistered().
    holdRegister = createDeferred<void>()
    const abortController = new AbortController()
    const abortedQuery = doc.runtime
      .queryRange({ startIndex: 0, endIndex: 12 }, abortController.signal)
      .catch((error: unknown) => error)
    await Promise.resolve()
    abortController.abort()
    expect((await abortedQuery) instanceof DOMException).toBe(true)
    holdRegister.resolve()
    holdRegister = null
    // Committed session state stayed intact -> canQueryRange() is still true!
    expect(doc.runtime.canQueryRange()).toBe(true)

    // (d) Next recovery gets a fulfilled status: 'cancelled' ack (e.g. grammar replacement).
    returnCancelledAck = true
    const cancelledResult = await doc.runtime.queryRange({ startIndex: 0, endIndex: 12 })
    expect(cancelledResult.degraded?.kind).toBe('range-unavailable')
    // baseResult was NOT replaced with cancelled -> canQueryRange() stays open for retry!
    expect(doc.runtime.canQueryRange()).toBe(true)

    // Next editor-facing range retry succeeds cleanly on generation 2.
    const recovered = await doc.runtime.queryRange({ startIndex: 0, endIndex: 12 })
    expect(recovered.degraded).toBeNull()
    expect(parseCount).toBe(3)
    expect(doc.runtime.canQueryRange()).toBe(true)
  })

  it('recovers from same-generation snapshot eviction in range mode', async () => {
    const generation = 1
    let evicted = true
    let parseCount = 0
    const backend: TreeSitterBackend = {
      get generation() {
        return generation
      },
      sourceEndpoint: createGenerationSourceEndpoint(() => generation),
      registerLanguages: async () => undefined,
      parse: async (payload): Promise<TreeSitterParseAckResult> => {
        parseCount += 1
        evicted = false
        return makeAck(payload)
      },
      edit: async () => undefined,
      queryRange: async (payload) => {
        if (evicted) return undefined
        return makeRangeResult(payload)
      },
      select: async () => undefined,
      disposeDocument: () => undefined,
    }
    const doc = createTreeDocument({
      backend,
      documentId: 'evict.ts',
      languageId: 'typescript',
      syntaxMode: 'range',
      text: 'const a = 1\n',
    })
    await doc.run()
    expect(parseCount).toBe(1)

    // Evict snapshot in the SAME worker generation.
    evicted = true
    const result = await doc.runtime.queryRange({ startIndex: 0, endIndex: 12 })
    expect(result.degraded).toBeNull()
    expect(parseCount).toBe(2)
  })

  it('updates analysedSourceGeneration when bootstrap completeAnalysis() finishes on a replacement worker', async () => {
    let generation = 1
    const completeGate = createDeferred<void>()
    let parseCount = 0
    const largeText = 'const line = 1\n'.repeat(5_000)

    const backend: TreeSitterBackend = {
      get generation() {
        return generation
      },
      sourceEndpoint: createGenerationSourceEndpoint(() => generation),
      registerLanguages: async () => undefined,
      parse: async (payload): Promise<TreeSitterParseAckResult> => {
        parseCount += 1
        if (payload.resultMode === 'bootstrap') {
          return makeAck(payload, {
            kind: 'partial',
            coveredRange: { startIndex: 0, endIndex: 16_384 },
          })
        }
        await completeGate.promise
        return makeAck(payload, {
          kind: 'full',
          coveredRange: { startIndex: 0, endIndex: largeText.length },
        })
      },
      edit: async () => undefined,
      queryRange: async (payload) =>
        makeRangeResult(payload, {
          analysis:
            parseCount === 1
              ? { kind: 'partial', coveredRange: { startIndex: 0, endIndex: 16_384 } }
              : { kind: 'full', coveredRange: { startIndex: 0, endIndex: largeText.length } },
        }),
      select: async () => undefined,
      disposeDocument: () => undefined,
    }

    const doc = createTreeDocument({
      backend,
      documentId: 'boot.ts',
      languageId: 'typescript',
      syntaxMode: 'range',
      text: largeText,
    })
    const settled = createDeferred<void>()
    doc.runtime.subscribeResults(() => settled.resolve())
    await doc.run()
    await doc.runtime.queryRange({ startIndex: 0, endIndex: 200 })
    // Simulate worker restart before background completeAnalysis prepares its reader.
    generation = 2
    completeGate.resolve()
    await settled.promise
    const parsesBeforeRange = parseCount
    const afterComplete = await doc.runtime.queryRange({ startIndex: 500, endIndex: 800 })
    expect(afterComplete.degraded).toBeNull()
    expect(parseCount).toBe(parsesBeforeRange)
  })

  it('distinguishes background budget cancellation from grammar-replacement superseding cancellation', async () => {
    const runCase = async (reason: 'budget' | 'superseded') => {
      const generation = 1
      const largeText = 'const line = 1\n'.repeat(5_000)
      let parseCount = 0
      const notified: string[] = []
      const backend: TreeSitterBackend = {
        get generation() {
          return generation
        },
        sourceEndpoint: createGenerationSourceEndpoint(() => generation),
        registerLanguages: async () => undefined,
        parse: async (payload): Promise<TreeSitterParseAckResult> => {
          parseCount += 1
          if (payload.resultMode === 'bootstrap') {
            return makeAck(payload, {
              kind: 'partial',
              coveredRange: { startIndex: 0, endIndex: 16_384 },
            })
          }
          return makeCancelledAck(payload, reason, 16_384)
        },
        edit: async () => undefined,
        queryRange: async (payload) =>
          makeRangeResult(payload, {
            analysis: { kind: 'partial', coveredRange: { startIndex: 0, endIndex: 16_384 } },
          }),
        select: async () => undefined,
        disposeDocument: () => undefined,
      }
      const doc = createTreeDocument({
        backend,
        documentId: `boot-${reason}.ts`,
        languageId: 'typescript',
        syntaxMode: 'range',
        text: largeText,
      })
      doc.runtime.subscribeResults((_, res) => {
        notified.push(
          res.projection.analysis?.kind === 'partial'
            ? (res.projection.analysis.background?.reason ?? 'none')
            : (res.projection.analysis?.kind ?? 'none'),
        )
      })
      await doc.run()
      await doc.runtime.queryRange({ startIndex: 0, endIndex: 100 })
      await vi.waitFor(() => expect(parseCount).toBe(2))
      // Allow microtask settlement after background promise resolves.
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { notified, result: doc.runtime.getResult() }
    }

    const budgetOutcome = await runCase('budget')
    expect(budgetOutcome.notified).toEqual(['budget'])
    expect(budgetOutcome.result.projection.analysis).toMatchObject({
      kind: 'partial',
      background: { kind: 'cancelled', reason: 'budget' },
    })

    const supersededOutcome = await runCase('superseded')
    expect(supersededOutcome.notified).toEqual([])
    expect(supersededOutcome.result.projection.analysis).toEqual({
      kind: 'partial',
      coveredRange: { startIndex: 0, endIndex: 16_384 },
    })
  })

  it('detaches only view-local listeners on withTheme().dispose() without disposing parent resources', async () => {
    const parent = createTreeSitterSyntaxProvider()
    let subscribed = 0
    let unsubscribed = 0
    const themeOptions: TreeSitterThemeOptions = {
      current: () => ({ format: 'vscode', theme: 'red' }),
      resolveTheme: async () => makeTheme('red', '#ff0000'),
      onThemeChanged: () => {
        subscribed += 1
        return () => {
          unsubscribed += 1
        }
      },
    }
    const view = parent.withTheme(themeOptions)
    expect(parent.loadTheme).toBeUndefined()
    expect(parent.onDidChangeTheme).toBeUndefined()
    expect(view.loadTheme).toBeTypeOf('function')
    expect(view.onDidChangeTheme).toBeTypeOf('function')

    const sub = view.onDidChangeTheme!(() => undefined)
    expect(subscribed).toBe(1)
    await view.dispose()
    expect(unsubscribed).toBe(1)
    sub.dispose()

    // Parent remains completely live after view disposal.
    const lease = parent.acquireWorker()
    expect(lease).not.toBeNull()
    lease?.dispose()
    await parent.dispose()
  })
})
