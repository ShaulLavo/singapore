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
import type { ParsedDocument, ParsedLayer } from '../src/treeSitter/parsedDocument'
import { buildLayerRangeIndex, queryLayerRangeIndex } from '../src/treeSitter/scopeCompatSweep'
import { createTreeSitterThemeController } from '../src/treeSitter/themeController'
import { __treeSitterWorkerInternalsForTests } from '../src/treeSitter/treeSitterWorkerMain'
import { SyntaxRequestCancelled } from '../src/treeSitter/workerCancellation'
import type {
  TreeSitterParseAckResult,
  TreeSitterParseResult,
  TreeSitterRangeResult,
  TreeSitterWorkerRequest,
  TreeSitterWorkerResponse,
  TreeSitterWorkerResult,
} from '../src/treeSitter/types'
import {
  TreeSitterWorkerClient,
  type TreeSitterBackend,
  type TreeSitterBackendEditPayload,
  type TreeSitterBackendParsePayload,
  type TreeSitterRangePayload,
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

  it('retries once inline with themeRegistration at the TreeSitterWorkerClient boundary on missing-theme replies', async () => {
    const red = makeTheme('red', '#ff0000')
    const revision = computeVscodeThemeRevision(red)
    const rangeSentRegistration: boolean[] = []
    let evictNextRange = false

    class MissingThemeWorker extends EventTarget implements Worker {
      onmessage: Worker['onmessage'] = null
      onerror: Worker['onerror'] = null
      onmessageerror: Worker['onmessageerror'] = null
      postMessage(request: TreeSitterWorkerRequest): void {
        let result: TreeSitterWorkerResult = undefined
        if (request.payload.type === 'queryRange') {
          const hasReg = Boolean(request.payload.theme?.themeRegistration)
          rangeSentRegistration.push(hasReg)
          if (evictNextRange && !hasReg && request.payload.theme) {
            evictNextRange = false
            result = { status: 'missing-theme', missingTheme: request.payload.theme.themeRevision }
          } else {
            result = {
              documentId: request.payload.documentId,
              languageId: request.payload.languageId,
              snapshotVersion: request.payload.snapshotVersion,
              range: request.payload.range,
              captures: [],
              folds: [],
              brackets: [],
              errors: [],
              injections: [],
              tokens: [],
              theme: importVscodeTheme(red),
              colorReceipt: { themeRevision: revision, status: 'colored' },
              timings: [],
            }
          }
        }
        const response: TreeSitterWorkerResponse = { id: request.id, ok: true, result }
        queueMicrotask(() => {
          this.onmessage?.call(this, new MessageEvent('message', { data: response }))
        })
      }
      terminate(): void {}
    }

    const client = new TreeSitterWorkerClient({ workerFactory: () => new MissingThemeWorker() })
    try {
      const payload: TreeSitterRangePayload = {
        documentId: 'retry.ts',
        runtimeSessionId: 'rt-retry',
        snapshotVersion: 1,
        languageId: 'typescript',
        includeHighlights: true,
        theme: {
          themeRevision: revision,
          themeName: 'red',
          themeRegistration: red,
          maxLineLength: 20_000,
        },
        range: { startIndex: 0, endIndex: 18 },
      }
      // First query sends registration and caches the revision in workerClient.
      const first = await client.queryRange(payload)
      expect(first?.colorReceipt).toEqual({ themeRevision: revision, status: 'colored' })

      // Second query starts ID-only; worker replies missing-theme -> client retries once inline with registration!
      evictNextRange = true
      const second = await client.queryRange(payload)
      expect(second?.colorReceipt).toEqual({ themeRevision: revision, status: 'colored' })
      expect(rangeSentRegistration).toEqual([true, false, true])
    } finally {
      await client.dispose()
    }
  })

  it('admits full-mode structural parse via parseOnly when warm peekTheme returns a nameless theme or throws', async () => {
    const parseModes: (string | undefined)[] = []
    let activeTheme: 'nameless' | 'throwing' | 'valid' = 'nameless'
    const listeners = new Set<() => void>()
    const generation = 1
    const backend: TreeSitterBackend = {
      get generation() {
        return generation
      },
      sourceEndpoint: createGenerationSourceEndpoint(() => generation),
      registerLanguages: async () => undefined,
      parse: async (payload): Promise<TreeSitterParseResult | TreeSitterParseAckResult> => {
        parseModes.push(payload.resultMode)
        if (payload.resultMode === 'parseOnly') return makeAck(payload)
        return makeParseResult(payload)
      },
      edit: async () => undefined,
      queryRange: async (payload) => makeRangeResult(payload),
      select: async () => undefined,
      disposeDocument: () => undefined,
    }
    const namelessTheme: VscodeTheme = {
      type: 'dark',
      colors: { 'editor.background': '#101010', 'editor.foreground': '#eeeeee' },
      tokenColors: [{ scope: 'keyword', settings: { foreground: '#ff0000' } }],
    }
    const validTheme = makeTheme('valid', '#00aa55')
    const themeController = createTreeSitterThemeController(
      {
        current: () => ({ format: 'vscode', theme: activeTheme }),
        peekTheme: (id) => {
          if (id === 'throwing') throw new Error('peek boom')
          if (id === 'nameless') return namelessTheme
          return validTheme
        },
        resolveTheme: async (id) => {
          if (id === 'throwing') throw new Error('resolve boom')
          if (id === 'nameless') return namelessTheme
          return validTheme
        },
        onThemeChanged: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      () => 20_000,
    )

    const doc = createTreeDocument({
      backend,
      documentId: 'nameless-peek.ts',
      languageId: 'typescript',
      syntaxMode: 'full',
      themeController,
      text: 'const x = 1\n',
    })
    // Full-mode analyze() MUST NOT throw on nameless peekTheme; it admits structure via parseOnly!
    const structural = await doc.run()
    expect(parseModes).toEqual(['parseOnly'])
    expect(structural.degraded).toBeNull()
    expect(doc.runtime.canQueryRange()).toBe(true)

    // Recoloring surfaces the normalization error cleanly without corrupting the resident snapshot.
    await expect(doc.runtime.recolorFull()).rejects.toThrow(/non-empty name/)

    // A throwing peekTheme during a fresh edit/analyze also stays non-fatal on structural admission.
    activeTheme = 'throwing'
    for (const listener of listeners) listener()
    await expect(doc.runtime.recolorFull()).rejects.toThrow(/resolve boom/)

    // Switching to a valid theme recolors the resident snapshot with zero extra parse RPCs.
    activeTheme = 'valid'
    for (const listener of listeners) listener()
    const recovered = await doc.runtime.recolorFull()
    expect(parseModes).toEqual(['parseOnly'])
    expect(recovered.themeId).toBe('valid')
    expect(recovered.colorKey).toBe(doc.runtime.colorKey())
  })

  it('indexes layer ranges so per-slice queries stay logarithmic as offscreen injections grow and preserve layer order', () => {
    const point = { row: 0, column: 0 }
    const makeLayer = (
      id: string,
      kind: ParsedLayer['kind'],
      ranges: readonly { readonly startIndex: number; readonly endIndex: number }[],
    ): ParsedLayer => ({
      id,
      key: id,
      kind,
      parentId: kind === 'root' ? null : 'root',
      parentLanguageId: kind === 'root' ? null : 'markdown',
      languageId: kind === 'root' ? 'markdown' : 'typescript',
      depth: kind === 'root' ? 0 : 1,
      tree: {} as ParsedLayer['tree'],
      ranges: ranges.map((r) => ({
        startIndex: r.startIndex,
        endIndex: r.endIndex,
        startPosition: point,
        endPosition: point,
      })),
    })

    const measure = (offscreenCount: number) => {
      const viewport = { startIndex: 500_000, endIndex: 504_096 }
      const layers: ParsedLayer[] = [
        makeLayer('root', 'root', [{ startIndex: 0, endIndex: 2_000_000 }]),
      ]
      // Giant enclosing layer spanning the whole file (must not degenerate query to O(N)!).
      layers.push(makeLayer('enclosing', 'injection', [{ startIndex: 0, endIndex: 2_000_000 }]))
      // Combined injection layer with many offscreen ranges and 2 visible ranges.
      const combinedRanges: { startIndex: number; endIndex: number }[] = []
      for (let i = 0; i < offscreenCount; i += 1) {
        const base = i < offscreenCount / 2 ? i * 100 : 700_000 + i * 100
        combinedRanges.push({ startIndex: base, endIndex: base + 40 })
        layers.push(
          makeLayer(`fence-${i}`, 'injection', [{ startIndex: base + 50, endIndex: base + 90 }]),
        )
      }
      combinedRanges.push({ startIndex: 500_200, endIndex: 500_500 })
      combinedRanges.push({ startIndex: 503_800, endIndex: 504_500 })
      layers.push(makeLayer('combined', 'combined-injection', combinedRanges))
      layers.push(
        makeLayer('visible-tail', 'injection', [{ startIndex: 501_000, endIndex: 502_000 }]),
      )

      const index = buildLayerRangeIndex(layers)
      const stats = { visited: 0 }
      const matched = queryLayerRangeIndex(index, viewport, stats)
      return { matched, visited: stats.visited }
    }

    const small = measure(16)
    const medium = measure(512)
    const large = measure(2_048)

    for (const run of [small, medium, large]) {
      expect(run.matched.map((m) => m.layer.id)).toEqual([
        'root',
        'enclosing',
        'combined',
        'visible-tail',
      ])
      expect(run.matched[2]!.activeRanges).toEqual([
        { startIndex: 500_200, endIndex: 500_500 },
        { startIndex: 503_800, endIndex: 504_096 },
      ])
      expect(run.matched[3]!.activeRanges).toEqual([{ startIndex: 501_000, endIndex: 502_000 }])
    }
    // Total entries at 2,048 offscreen fences = 4,100+; logarithmic traversal visits < 80 nodes!
    expect(large.visited).toBeLessThan(80)
    expect(large.visited - small.visited).toBeLessThan(60)
  })

  it('walks combined-injection ranges and capture gaps linearly in O(R + G) with zero quadratic rescans', async () => {
    const point = { row: 0, column: 0 }
    const count = 2_048
    const activeRanges: { startIndex: number; endIndex: number }[] = []
    const reusedSlices: {
      readonly slice: { readonly startIndex: number; readonly endIndex: number }
      readonly captures: []
    }[] = []
    for (let i = 0; i < count; i += 1) {
      const start = i * 200
      // Even 100-unit bands are covered by reuse; odd 100-unit bands are gaps containing zero active ranges!
      activeRanges.push({ startIndex: start, endIndex: start + 100 })
      reusedSlices.push({ slice: { startIndex: start, endIndex: start + 100 }, captures: [] })
    }

    let rangeReads = 0
    const trackedActiveRanges = new Proxy(activeRanges, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) rangeReads += 1
        return Reflect.get(target, prop, receiver)
      },
    })
    const layer: ParsedLayer = {
      id: 'combined:0',
      key: 'combined:0',
      kind: 'combined-injection',
      parentId: 'root',
      parentLanguageId: 'html',
      languageId: 'typescript',
      depth: 1,
      tree: {} as ParsedLayer['tree'],
      ranges: activeRanges.map((r) => ({
        startIndex: r.startIndex,
        endIndex: r.endIndex,
        startPosition: point,
        endPosition: point,
      })),
    }
    const result = {
      captures: [],
      folds: [],
      brackets: [],
      errors: [],
      injections: [],
      degraded: [],
      tokens: [],
    }
    await __treeSitterWorkerInternalsForTests.appendLayerCapturesWithReuse({
      layer,
      runtime: {} as Parameters<
        typeof __treeSitterWorkerInternalsForTests.appendLayerCapturesWithReuse
      >[0]['runtime'],
      targetRange: { startIndex: 0, endIndex: count * 200 },
      activeRanges: trackedActiveRanges,
      unfilteredFallbackRange: undefined,
      result,
      context: { flag: null, startedAt: performance.now(), budgetMs: 60_000 },
      theme: undefined,
      reused: { slices: reusedSlices },
    })

    // Previously 2,048 * 2,048 = 4,192,256 visits; two-pointer cursor stays strictly linear!
    expect(rangeReads).toBeLessThan(count * 3)
  })

  it('shares one bounded startup crash retry across concurrent sessions on TreeSitterWorkerClient and preserves disposal, double-crash, and live-error failures', async () => {
    const languageResolver = {
      resolveTreeSitterLanguage: async () => ({
        id: 'typescript',
        wasmUrl: '/ts.wasm',
        highlightQuerySource: '(identifier) @variable',
        extensions: ['.ts'],
        filenames: [],
        aliases: ['ts'],
      }),
    }

    class BootstrapMockWorker extends EventTarget implements Worker {
      onmessage: Worker['onmessage'] = null
      onerror: Worker['onerror'] = null
      onmessageerror: Worker['onmessageerror'] = null
      public constructor(
        private readonly mode: 'crash-init' | 'ready' | 'hold-init' | 'fail-register',
        private readonly reader: DocumentWorkerReader,
        private readonly onInit?: () => void,
      ) {
        super()
      }
      terminate(): void {}
      postMessage(request: TreeSitterWorkerRequest): void {
        queueMicrotask(() => {
          const reply = (response: TreeSitterWorkerResponse): void => {
            this.onmessage?.call(this, new MessageEvent('message', { data: response }))
          }
          if (request.payload.type === 'init') {
            this.onInit?.()
            if (this.mode === 'hold-init') return
            if (this.mode === 'crash-init') {
              this.onerror?.call(this, {
                message: 'TypeError: Importing a module script failed.',
              } as ErrorEvent)
              return
            }
            reply({ id: request.id, ok: true, result: undefined })
            return
          }
          if (request.payload.type === 'registerLanguages') {
            if (this.mode === 'fail-register') {
              reply({ id: request.id, ok: false, error: 'bad grammar' })
              return
            }
            reply({ id: request.id, ok: true, result: undefined })
            return
          }
          if (request.payload.type === 'source') {
            reply({
              id: request.id,
              ok: true,
              result: this.reader.apply(request.payload.command),
            })
            return
          }
          if (request.payload.type === 'parse') {
            reply({
              id: request.id,
              ok: true,
              result: {
                documentId: request.payload.documentId,
                snapshotVersion: request.payload.snapshotVersion,
                languageId: request.payload.languageId,
                captures: [],
                folds: [],
                brackets: [],
                errors: [],
                injections: [],
                timings: [],
              },
            })
            return
          }
          reply({ id: request.id, ok: true, result: undefined })
        })
      }
    }

    const createMockWorker = (
      mode: 'crash-init' | 'ready' | 'hold-init' | 'fail-register',
      reader: DocumentWorkerReader,
      onInit?: () => void,
    ): Worker => new BootstrapMockWorker(mode, reader, onInit)

    // Case 1: Two concurrent sessions share one TreeSitterWorkerClient; Worker #1 crashes on init,
    // Worker #2 succeeds — BOTH sessions recover cleanly and spawn exactly 2 workers!
    let transientWorkers = 0
    const transientClient = new TreeSitterWorkerClient({
      workerFactory: () => {
        transientWorkers += 1
        return createMockWorker(
          transientWorkers === 1 ? 'crash-init' : 'ready',
          new DocumentWorkerReader(),
        )
      },
    })
    const docA = createTreeDocument({
      backend: transientClient,
      documentId: 'shared-a.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const a = 1\n',
    })
    const docB = createTreeDocument({
      backend: transientClient,
      documentId: 'shared-b.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const b = 2\n',
    })
    const [resA, resB] = await Promise.all([docA.run(), docB.run()])
    expect(transientWorkers).toBe(2)
    expect(resA.degraded).toBeNull()
    expect(resB.degraded).toBeNull()
    await transientClient.dispose()

    // Case 2: Double bootstrap crash — both concurrent sessions reject, lifecycle === 'crashed',
    // and only 2 workers are spawned (bounded to 1 shared retry).
    let doubleCrashWorkers = 0
    const doubleCrashClient = new TreeSitterWorkerClient({
      workerFactory: () => {
        doubleCrashWorkers += 1
        return createMockWorker('crash-init', new DocumentWorkerReader())
      },
    })
    const failA = createTreeDocument({
      backend: doubleCrashClient,
      documentId: 'double-a.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const x = 1\n',
    })
    const failB = createTreeDocument({
      backend: doubleCrashClient,
      documentId: 'double-b.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const y = 2\n',
    })
    const doubleSettled = await Promise.allSettled([failA.run(), failB.run()])
    expect(doubleCrashWorkers).toBe(2)
    expect(doubleSettled.map((entry) => entry.status)).toEqual(['rejected', 'rejected'])
    expect(doubleCrashClient.inspect().lifecycle).toBe('crashed')
    await doubleCrashClient.dispose()

    // Case 2b: A late session joining while the replacement worker (gen 2) is still initializing
    // shares its exhausted retry budget when gen 2 crashes (never spawns worker #3), while a later
    // independent session after settlement can start a fresh bootstrap (worker #3).
    let heldWorkers = 0
    let crashReplacement: (() => void) | null = null
    const replacementInitStarted = createDeferred<void>()
    const heldClient = new TreeSitterWorkerClient({
      workerFactory: () => {
        heldWorkers += 1
        if (heldWorkers === 1) return createMockWorker('crash-init', new DocumentWorkerReader())
        if (heldWorkers === 2) {
          const w = createMockWorker('hold-init', new DocumentWorkerReader(), () =>
            replacementInitStarted.resolve(),
          )
          crashReplacement = () => {
            w.onerror?.call(w, { message: 'replacement crash' } as ErrorEvent)
          }
          return w
        }
        return createMockWorker('ready', new DocumentWorkerReader())
      },
    })
    const firstSession = createTreeDocument({
      backend: heldClient,
      documentId: 'late-first.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const first = 1\n',
    })
    const lateJoiner = createTreeDocument({
      backend: heldClient,
      documentId: 'late-second.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const second = 2\n',
    })
    const firstRun = firstSession.run()
    await replacementInitStarted.promise
    const lateRun = lateJoiner.run()
    // Let lateJoiner finish languageResolver and park on Worker #2's held initPromise.
    await new Promise((resolve) => setTimeout(resolve, 0))
    crashReplacement!()
    const lateSettled = await Promise.allSettled([firstRun, lateRun])
    expect(heldWorkers).toBe(2)
    expect(lateSettled.map((entry) => entry.status)).toEqual(['rejected', 'rejected'])
    for (const entry of lateSettled) {
      if (entry.status === 'rejected') expect(String(entry.reason)).toContain('replacement crash')
    }
    const independent = createTreeDocument({
      backend: heldClient,
      documentId: 'late-independent.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const third = 3\n',
    })
    const independentResult = await independent.run()
    expect(heldWorkers).toBe(3)
    expect(independentResult.degraded).toBeNull()
    await heldClient.dispose()

    // Case 3: Owner disposed while bootstrap init is in flight -> rejects with zero retries (1 worker).
    let disposedWorkers = 0
    const initStarted = createDeferred<void>()
    const disposedClient = new TreeSitterWorkerClient({
      workerFactory: () => {
        disposedWorkers += 1
        return createMockWorker('hold-init', new DocumentWorkerReader(), () =>
          initStarted.resolve(),
        )
      },
    })
    const disposedDoc = createTreeDocument({
      backend: disposedClient,
      documentId: 'disposed-reg.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const disposed = 1\n',
    })
    const pendingDisposed = disposedDoc.run()
    await initStarted.promise
    await disposedClient.dispose()
    await expect(pendingDisposed).rejects.toThrow('Tree-sitter worker disposed')
    expect(disposedWorkers).toBe(1)

    // Case 4: Live worker registerLanguages rejection does NOT retry (1 worker).
    let liveWorkers = 0
    const liveClient = new TreeSitterWorkerClient({
      workerFactory: () => {
        liveWorkers += 1
        return createMockWorker('fail-register', new DocumentWorkerReader())
      },
    })
    const liveDoc = createTreeDocument({
      backend: liveClient,
      documentId: 'live-err.ts',
      languageId: 'typescript',
      languageResolver,
      syntaxMode: 'full',
      text: 'const bad = 1\n',
    })
    await expect(liveDoc.run()).rejects.toThrow('bad grammar')
    expect(liveWorkers).toBe(1)
    await liveClient.dispose()
  })

  it('deterministically frees prepared Markdown fence trees, injected MDX handles, and sources on commit-boundary cancellation', async () => {
    const cancelBuffer = new SharedArrayBuffer(4)
    const cancelFlag = new Int32Array(cancelBuffer)
    const context = {
      flag: cancelFlag,
      startedAt: performance.now(),
      budgetMs: 60_000,
    }

    let retainedSourceDisposes = 0
    let ownedMarkdownDisposes = 0
    let fenceTreeDeletes = 0
    let injectedMdxDisposes = 0
    const mockSource: ParsedDocument['source'] = {
      read: {} as ParsedDocument['source']['read'],
      length: 64,
      retain: () => ({
        ...mockSource,
        dispose: () => {
          retainedSourceDisposes += 1
        },
      }),
      dispose: () => undefined,
    }
    const mockMarkdown = {
      dispose: () => {
        ownedMarkdownDisposes += 1
      },
    } as unknown as NonNullable<ParsedDocument['markdown']>
    const injectedMdx = {
      document: {
        dispose: () => {
          injectedMdxDisposes += 1
        },
      } as unknown as NonNullable<ParsedDocument['markdown']>,
      refCount: 1,
    }

    await expect(
      __treeSitterWorkerInternalsForTests.prepareAndCommitMarkdownSnapshot({
        runtimeSessionId: 'md-cancel-commit-1',
        snapshotVersion: 1,
        languageId: 'markdown',
        languageScope: undefined,
        readOnly: false,
        document: mockMarkdown,
        ownedNewMarkdown: mockMarkdown,
        source: mockSource,
        oldDocument: null,
        detachedOldDocument: false,
        inputEdits: [],
        context,
        prepareFences: async (parsed) => {
          const fenceLayer: ParsedLayer = {
            id: 'fence:0',
            key: 'fence:0',
            kind: 'injection',
            parentId: 'markdown',
            parentLanguageId: 'markdown',
            languageId: 'mdx',
            depth: 1,
            tree: {
              delete: () => {
                fenceTreeDeletes += 1
              },
            } as unknown as ParsedLayer['tree'],
            ranges: [],
            injectedMarkdown: injectedMdx,
          }
          // Flip cancellation right before commit boundary after fence + MDX handles are allocated!
          Atomics.store(cancelFlag, 0, 1)
          return { ...parsed, layers: [fenceLayer] }
        },
      }),
    ).rejects.toBeInstanceOf(SyntaxRequestCancelled)

    expect(fenceTreeDeletes).toBe(1)
    expect(injectedMdxDisposes).toBe(1)
    expect(injectedMdx.refCount).toBe(0)
    expect(retainedSourceDisposes).toBe(1)
    expect(ownedMarkdownDisposes).toBe(1)

    // Pre-return preparation failure also releases bare retainedSource and ownedNewMarkdown cleanly.
    let preRetainDisposes = 0
    let preMarkdownDisposes = 0
    const preSource: ParsedDocument['source'] = {
      read: {} as ParsedDocument['source']['read'],
      length: 32,
      retain: () => ({
        ...preSource,
        dispose: () => {
          preRetainDisposes += 1
        },
      }),
      dispose: () => undefined,
    }
    const preMarkdown = {
      dispose: () => {
        preMarkdownDisposes += 1
      },
    } as unknown as NonNullable<ParsedDocument['markdown']>
    Atomics.store(cancelFlag, 0, 0)
    await expect(
      __treeSitterWorkerInternalsForTests.prepareAndCommitMarkdownSnapshot({
        runtimeSessionId: 'md-cancel-commit-2',
        snapshotVersion: 1,
        languageId: 'markdown',
        languageScope: undefined,
        readOnly: false,
        document: preMarkdown,
        ownedNewMarkdown: preMarkdown,
        source: preSource,
        oldDocument: null,
        detachedOldDocument: false,
        inputEdits: [],
        context,
        prepareFences: async () => {
          throw new Error('fence prep failed')
        },
      }),
    ).rejects.toThrow('fence prep failed')

    expect(preRetainDisposes).toBe(1)
    expect(preMarkdownDisposes).toBe(1)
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
