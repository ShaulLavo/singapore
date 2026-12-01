import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { access, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { build, type Alias, type Plugin } from 'vite'
import type {
  Bench100kRunResult,
  QueryRangeReplyEvidence,
  SourceCopyCounts,
  WorkerProbeStats,
  WorkerRetentionSummary,
  WorkerTimingSample,
} from './100k-lines-types'

const benchDir = dirname(fileURLToPath(import.meta.url))
const defaultRepoRoot = resolve(benchDir, '..')
const workerTurnProbePath = resolve(benchDir, 'worker-turn-probe.mjs')
const MAX_TIMEOUT_MS = 2_147_483_647

type BrowserName = 'chromium' | 'webkit'

type PackageExportTarget =
  | string
  | { readonly import?: string; readonly default?: string; readonly types?: string }

type PackageManifest = {
  readonly name: string
  readonly exports?: Readonly<Record<string, PackageExportTarget>>
}

const WORKSPACE_PACKAGE_FOLDERS = [
  'core',
  'diff',
  'editor',
  'highlighting',
  'textbuffer',
  'tree-sitter',
  'tree-sitter-languages',
] as const

function exportTargetFile(target: PackageExportTarget): string | null {
  if (typeof target === 'string') return target
  return target.import ?? target.default ?? null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function replaceRequired(code: string, from: string, to: string, label: string): string {
  if (!code.includes(from)) {
    throw new Error(`Benchmark probe target changed (${label}): missing ${JSON.stringify(from)}`)
  }
  return code.replace(from, to)
}

export function benchProbeTransform(code: string, id: string): string | undefined {
  if (id.endsWith('/packages/textbuffer/src/reads.ts')) {
    let next = replaceRequired(
      code,
      "return chunks.join('')",
      "const __benchRange = chunks.join(''); (globalThis as { __benchPieceTableRead?: (n: number, k: string) => void }).__benchPieceTableRead?.(__benchRange.length, 'range'); return __benchRange",
      'textbuffer reads.ts readPieceTableTextRange',
    )
    next = replaceRequired(
      next,
      'return readBufferRange(snapshot.buffers, piece.buffer, from + range.start, from + range.end)',
      "const __benchLine = readBufferRange(snapshot.buffers, piece.buffer, from + range.start, from + range.end); (globalThis as { __benchPieceTableRead?: (n: number, k: string) => void }).__benchPieceTableRead?.(__benchLine.length, 'line'); return __benchLine",
      'textbuffer reads.ts readPieceTableLine',
    )
    return replaceRequired(
      next,
      'const text = buffer.slice(from, to)',
      "const text = buffer.slice(from, to); (globalThis as { __benchPieceTableRead?: (n: number, k: string) => void }).__benchPieceTableRead?.(text.length, 'stream')",
      'textbuffer reads.ts streamPieceTableTextChunks',
    )
  }
  if (id.endsWith('/packages/core/src/document/model/documentTextSnapshot.ts')) {
    let next = replaceRequired(
      code,
      "recordFullTextSnapshotRead('textSnapshot.materializeFullText', this.length, true)\n      return retainedText",
      "recordFullTextSnapshotRead('textSnapshot.materializeFullText', this.length, true); (globalThis as { __benchPieceTableRead?: (n: number, k: string) => void }).__benchPieceTableRead?.(retainedText.length, 'retained'); return retainedText",
      'documentTextSnapshot.ts materializeFullText retained',
    )
    next = replaceRequired(
      next,
      "recordFullTextSnapshotRead('textSnapshot.readRange', this.length, true)\n      return retainedText",
      "recordFullTextSnapshotRead('textSnapshot.readRange', this.length, true); (globalThis as { __benchPieceTableRead?: (n: number, k: string) => void }).__benchPieceTableRead?.(retainedText.length, 'retained'); return retainedText",
      'documentTextSnapshot.ts readRange retained',
    )
    return replaceRequired(
      next,
      'if (retainedText.length > 0) visit(retainedText, 0, retainedText.length)',
      "if (retainedText.length > 0) { (globalThis as { __benchPieceTableRead?: (n: number, k: string) => void }).__benchPieceTableRead?.(retainedText.length, 'retained'); visit(retainedText, 0, retainedText.length) }",
      'documentTextSnapshot.ts forEachTextChunk retained',
    )
  }
  if (id.endsWith('/packages/tree-sitter/src/treeSitter/workerCancellation.ts')) {
    return replaceRequired(
      code,
      '    pendingYields.push(resolve)',
      '    const __benchTurn = (globalThis as { __benchWorkerTurn?: { onYield: (fn: () => void) => () => void } }).__benchWorkerTurn\n    pendingYields.push(__benchTurn ? __benchTurn.onYield(resolve) : resolve)',
      'workerCancellation.ts yieldWorker',
    )
  }
  if (id.endsWith('/packages/tree-sitter/src/treeSitter/scopeCompat.ts')) {
    const postCutoverRetention = `export const inspectScopeCompatRetention = () => ({
  packCount: compiledPacks.size,
  themeCount: compiledThemes.size,
})`
    const preCutoverRetention = `export const inspectScopeCompatRetention = () => ({
  documentCount: scopeDocuments.size,
  packCount: compiledPacks.size,
  themeCount: compiledThemes.size,
})`
    if (code.includes(postCutoverRetention)) {
      return code.replace(
        postCutoverRetention,
        `export const inspectScopeCompatRetention = () => ({
  documentCount: 0,
  packCount: compiledPacks.size,
  themeCount: compiledThemes.size,
})`,
      )
    }
    if (!code.includes(preCutoverRetention)) {
      throw new Error(
        'Bench probe transform target missing in scopeCompat.ts inspectScopeCompatRetention',
      )
    }
    return undefined
  }
  if (id.endsWith('/packages/tree-sitter/src/treeSitter/treeSitterWorkerMain.ts')) {
    let next = replaceRequired(
      code,
      `const awaitRuntimeTasks = (runtimeSessionId: string): Promise<TreeSitterWorkerResult> => {
  const tasks = [...(activeRuntimeTasks.get(runtimeSessionId) ?? [])]
  return Promise.allSettled(tasks).then(() => undefined)
}`,
      `const awaitRuntimeTasks = (runtimeSessionId: string): Promise<TreeSitterWorkerResult> => {
  const tasks = [...(activeRuntimeTasks.get(runtimeSessionId) ?? [])]
  if (tasks.length === 0) return Promise.resolve(undefined)
  const __benchTurn = (globalThis as { __benchWorkerTurn?: { wrapPendingWait: <T>(tasks: readonly Promise<unknown>[], run: () => Promise<T>) => Promise<T> } }).__benchWorkerTurn
  const wait = () => Promise.allSettled(tasks).then(() => undefined)
  return __benchTurn ? __benchTurn.wrapPendingWait(tasks, wait) : wait()
}`,
      'treeSitterWorkerMain.ts awaitRuntimeTasks',
    )
    next = replaceRequired(
      next,
      `const awaitAllWorkerTasks = (): Promise<TreeSitterWorkerResult> =>
  Promise.allSettled(Array.from(activeWorkerTasks)).then(() => undefined)`,
      `const awaitAllWorkerTasks = (): Promise<TreeSitterWorkerResult> => {
  const tasks = Array.from(activeWorkerTasks)
  if (tasks.length === 0) return Promise.resolve(undefined)
  const __benchTurn = (globalThis as { __benchWorkerTurn?: { wrapPendingWait: <T>(tasks: readonly Promise<unknown>[], run: () => Promise<T>) => Promise<T> } }).__benchWorkerTurn
  const wait = () => Promise.allSettled(tasks).then(() => undefined)
  return __benchTurn ? __benchTurn.wrapPendingWait(tasks, wait) : wait()
}`,
      'treeSitterWorkerMain.ts awaitAllWorkerTasks',
    )
    return replaceRequired(
      next,
      `export const handleTreeSitterWorkerMessage = (
  event: MessageEvent<TreeSitterWorkerRequest>,
): void => {
  const request = event.data
  void executeRequest(request)
    .then((result) => postResponse({ id: request.id, ok: true, result }))
    .catch((error) => {
      postResponse({ id: request.id, ok: false, error: createErrorMessage(error) })
    })
}`,
      `export const handleTreeSitterWorkerMessage = (
  event: MessageEvent<TreeSitterWorkerRequest>,
): void => {
  const request = event.data
  const __benchTurn = (globalThis as { __benchWorkerTurn?: { onRequestStart: (type: string) => void; onRequestSyncReturn: () => void; onRequestEnd: () => void } }).__benchWorkerTurn
  __benchTurn?.onRequestStart(request.payload.type)
  let __benchPromise: ReturnType<typeof executeRequest>
  try {
    __benchPromise = executeRequest(request)
  } catch (error) {
    postResponse({ id: request.id, ok: false, error: createErrorMessage(error) })
    __benchTurn?.onRequestEnd()
    return
  }
  __benchTurn?.onRequestSyncReturn()
  void __benchPromise
    .then((result) => {
      postResponse({ id: request.id, ok: true, result })
      __benchTurn?.onRequestEnd()
    })
    .catch((error) => {
      postResponse({ id: request.id, ok: false, error: createErrorMessage(error) })
      __benchTurn?.onRequestEnd()
    })
}`,
      'treeSitterWorkerMain.ts handleTreeSitterWorkerMessage',
    )
  }
  if (id.endsWith('/packages/tree-sitter/src/treeSitter/treeSitter.worker.ts')) {
    let next = replaceRequired(
      code,
      'const shouldInstallWorkerHandler = (): boolean => {',
      `import { installWorkerBenchProbe } from ${JSON.stringify(workerTurnProbePath)}\nconst __benchWrapWorkerMessageHandler = installWorkerBenchProbe()\nconst shouldInstallWorkerHandler = (): boolean => {`,
      'treeSitter.worker.ts preamble',
    )
    next = replaceRequired(
      next,
      'workerScope.onmessage = (event: MessageEvent<TreeSitterWorkerRequest>): void => {',
      'workerScope.onmessage = __benchWrapWorkerMessageHandler((event: MessageEvent<TreeSitterWorkerRequest>): void => {',
      'treeSitter.worker.ts initial onmessage',
    )
    next = replaceRequired(
      next,
      '    pendingEvents.push(event)\n  }',
      '    pendingEvents.push(event)\n  })',
      'treeSitter.worker.ts initial onmessage close',
    )
    return replaceRequired(
      next,
      'workerScope.onmessage = handleTreeSitterWorkerMessage',
      'workerScope.onmessage = __benchWrapWorkerMessageHandler(handleTreeSitterWorkerMessage)',
      'treeSitter.worker.ts ready onmessage',
    )
  }
  return undefined
}

function createBenchProbePlugin(): Plugin {
  return {
    name: 'bench-100k-source-and-worker-probe',
    enforce: 'pre',
    transform(code, id) {
      return benchProbeTransform(code, id)
    },
  }
}

async function resolveSourceTarget(pkgDir: string, distTarget: string): Promise<string> {
  if (!distTarget.startsWith('./dist/') || !distTarget.endsWith('.js')) {
    throw new Error(`Unsupported package export target in ${pkgDir}: ${distTarget}`)
  }
  let source = distTarget.replace('./dist/', './src/').replace(/\.js$/, '.ts')
  if (!source.includes('*')) {
    const candidate = resolve(pkgDir, source)
    const exists = await access(candidate)
      .then(() => true)
      .catch(() => false)
    if (!exists) {
      source = `${source}x`
      await access(resolve(pkgDir, source))
    }
  }
  return resolve(pkgDir, source.replace('*', '$1'))
}

async function resolveSourceAliases(repoRoot: string): Promise<Alias[]> {
  const aliases: Alias[] = []
  for (const folder of WORKSPACE_PACKAGE_FOLDERS) {
    const pkgDir = resolve(repoRoot, 'packages', folder)
    const manifestPath = resolve(pkgDir, 'package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as PackageManifest
    for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
      const targetFile = exportTargetFile(target)
      if (!targetFile) continue
      const specifier = subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`
      const pattern = `^${escapeRegExp(specifier).replace(/\\\*/g, '(.*)')}$`
      const replacement = await resolveSourceTarget(pkgDir, targetFile)
      aliases.push({ find: new RegExp(pattern), replacement })
    }
  }
  return aliases.toSorted((left, right) => {
    const leftLen = left.find instanceof RegExp ? left.find.source.length : left.find.length
    const rightLen = right.find instanceof RegExp ? right.find.source.length : right.find.length
    return rightLen - leftLen
  })
}

async function buildBenchBundle(repoRoot: string, outDir: string): Promise<void> {
  const aliases = await resolveSourceAliases(repoRoot)
  await build({
    root: benchDir,
    configFile: false,
    logLevel: 'warn',
    base: './',
    publicDir: false,
    resolve: { alias: aliases },
    plugins: [createBenchProbePlugin()],
    build: {
      outDir,
      emptyOutDir: true,
      assetsInlineLimit: 0,
      target: 'es2023',
      rollupOptions: {
        input: resolve(benchDir, '100k-lines-page.ts'),
        output: { entryFileNames: 'entry.js' },
      },
    },
    worker: {
      format: 'es',
      plugins: () => [createBenchProbePlugin()],
    },
  })
  const files = await readdir(outDir, { recursive: true })
  const cssLinks = files
    .filter((file) => file.endsWith('.css'))
    .map((file) => `<link rel="stylesheet" href="./${file}">`)
    .join('\n')
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Singapore 100k-line Imported VS Code Theme Benchmark</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    #editor { width: 1280px; height: 720px; display: flex; flex-direction: column; }
  </style>
  ${cssLinks}
</head>
<body>
  <div id="editor"></div>
  <script type="module" src="./entry.js"></script>
</body>
</html>`
  await writeFile(resolve(outDir, 'index.html'), html)
}

function installWorkerProbeScript(): void {
  type PendingRequest = {
    readonly type: string
    readonly sentAt: number
    readonly resetGeneration: number
    readonly snapshotVersion?: number
    readonly rangeStart?: number
    readonly rangeEnd?: number
  }
  type ControlWaiter = {
    readonly resolve: (value: unknown) => void
    readonly reject: (error: Error) => void
  }
  type LiveWorkerEntry = {
    readonly worker: Worker
    readonly pending: Map<number, PendingRequest>
    readonly controlWaiters: Map<number, ControlWaiter>
  }

  const NativeWorker = globalThis.Worker
  const liveWorkers = new Set<LiveWorkerEntry>()
  const PARSE_OR_EDIT_TYPES = new Set([
    'parse',
    'edit',
    'highlight',
    'highlightOpen',
    'highlightEdit',
  ])
  let nextProbeId = -100_000
  let resetGeneration = 0
  let sentUnits = 0
  let parseOrEditRpcs = 0
  let maxRpcMs = 0
  let maxRpcType: string | null = null
  let runMaxRpcMs = 0
  let runMaxRpcType: string | null = null
  const queryRangeReplies: QueryRangeReplyEvidence[] = []
  const samples: WorkerTimingSample[] = []

  const countTextUnitsInValue = (value: unknown): number => {
    if (!value || typeof value !== 'object') return 0
    const record = value as Record<string, unknown>
    let units = 0
    if (typeof record.text === 'string') units += record.text.length
    if (typeof record.insertedText === 'string') units += record.insertedText.length
    if (typeof record.previousText === 'string') units += record.previousText.length
    if (Array.isArray(record.chunks)) {
      for (const chunk of record.chunks) {
        units += typeof chunk === 'string' ? chunk.length : countTextUnitsInValue(chunk)
      }
    }
    if (Array.isArray(record.edits)) {
      for (const edit of record.edits) units += countTextUnitsInValue(edit)
    }
    if (record.command && typeof record.command === 'object') {
      units += countTextUnitsInValue(record.command)
    }
    return units
  }

  const extractMaxPhase = (
    requestType: string,
    timings: readonly { readonly name?: string; readonly durationMs?: number }[] | undefined,
  ) => {
    let phaseMs = 0
    let phaseName: string | null = null
    if (!Array.isArray(timings)) return { phaseMs, phaseName }
    for (const timing of timings) {
      if (typeof timing.durationMs !== 'number' || timing.durationMs <= phaseMs) continue
      phaseMs = timing.durationMs
      phaseName = `${requestType}:${timing.name ?? 'phase'}`
    }
    return { phaseMs, phaseName }
  }

  const requireFiniteNonNegativeInt = (
    record: Record<string, unknown>,
    field: string,
    label: string,
  ): number => {
    const value = record[field]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Worker ${label} missing valid integer "${field}": ${String(value)}`)
    }
    return value
  }

  const handleWorkerMessage = (entry: LiveWorkerEntry, event: MessageEvent): void => {
    const data = event.data as {
      readonly id?: number
      readonly ok?: boolean
      readonly error?: string
      readonly __benchProbeReply?: boolean
      readonly stats?: WorkerProbeStats
      readonly result?: {
        readonly timings?: readonly { readonly name?: string; readonly durationMs?: number }[]
        readonly retention?: Record<string, unknown>
        readonly snapshotVersion?: number
        readonly analysis?: { readonly kind?: string }
        readonly statistics?: { readonly rangeStart?: number; readonly rangeEnd?: number }
        readonly errors?: readonly unknown[]
      }
    } | null
    if (!data || typeof data.id !== 'number') return
    const waiter = entry.controlWaiters.get(data.id)
    if (waiter) {
      entry.controlWaiters.delete(data.id)
      if (!data.ok) {
        waiter.reject(new Error(data.error ?? `Worker control request ${data.id} failed`))
        return
      }
      waiter.resolve(data.__benchProbeReply ? data.stats : (data.result?.retention ?? null))
      return
    }
    const inflight = entry.pending.get(data.id)
    if (!inflight) return
    entry.pending.delete(data.id)
    const rpcDurationMs = performance.now() - inflight.sentAt
    if (rpcDurationMs > runMaxRpcMs) {
      runMaxRpcMs = rpcDurationMs
      runMaxRpcType = inflight.type
    }
    if (inflight.resetGeneration !== resetGeneration) return
    const analysisKind = data.result?.analysis?.kind
    const returnedSnapshot = data.result?.snapshotVersion
    const returnedStart = data.result?.statistics?.rangeStart
    const returnedEnd = data.result?.statistics?.rangeEnd
    if (
      inflight.type === 'queryRange' &&
      data.ok &&
      analysisKind !== 'cancelled' &&
      analysisKind !== 'partial' &&
      Array.isArray(data.result?.errors) &&
      typeof returnedSnapshot === 'number' &&
      typeof returnedStart === 'number' &&
      typeof returnedEnd === 'number'
    ) {
      queryRangeReplies.push({
        snapshotVersion: returnedSnapshot,
        rangeStart: returnedStart,
        rangeEnd: returnedEnd,
        errorCount: data.result.errors.length,
      })
    }
    const { phaseMs, phaseName } = extractMaxPhase(inflight.type, data.result?.timings)
    if (rpcDurationMs > maxRpcMs) {
      maxRpcMs = rpcDurationMs
      maxRpcType = inflight.type
    }
    samples.push({
      requestType: inflight.type,
      rpcDurationMs,
      maxPhaseMs: phaseMs,
      maxPhaseName: phaseName,
      ...(inflight.snapshotVersion !== undefined
        ? { snapshotVersion: inflight.snapshotVersion }
        : {}),
      ...(inflight.rangeStart !== undefined ? { rangeStart: inflight.rangeStart } : {}),
      ...(inflight.rangeEnd !== undefined ? { rangeEnd: inflight.rangeEnd } : {}),
    })
  }

  const sendWorkerControl = <T>(
    entry: LiveWorkerEntry,
    message: Record<string, unknown>,
    label: string,
  ): Promise<T> => {
    const id = --nextProbeId
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        entry.controlWaiters.delete(id)
        rejectPromise(new Error(`Timed out waiting for worker ${label}`))
      }, 15_000)
      entry.controlWaiters.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolvePromise(value as T)
        },
        reject: (error) => {
          clearTimeout(timer)
          rejectPromise(error)
        },
      })
      try {
        entry.worker.postMessage({ id, ...message })
      } catch (error) {
        clearTimeout(timer)
        entry.controlWaiters.delete(id)
        rejectPromise(
          error instanceof Error ? error : new Error(`Failed posting worker ${label}: ${error}`),
        )
      }
    })
  }

  class ProbedWorker extends NativeWorker {
    readonly #entry: LiveWorkerEntry

    constructor(scriptURL: string | URL, options?: WorkerOptions) {
      super(scriptURL, options)
      const entry: LiveWorkerEntry = {
        worker: this,
        pending: new Map<number, PendingRequest>(),
        controlWaiters: new Map<number, ControlWaiter>(),
      }
      this.#entry = entry
      liveWorkers.add(entry)
      this.addEventListener('message', (event: MessageEvent) => handleWorkerMessage(entry, event))
    }

    override postMessage(
      message: unknown,
      transfer?: Transferable[] | StructuredSerializeOptions,
    ): void {
      if (message && typeof message === 'object') {
        const record = message as {
          readonly id?: number
          readonly payload?: {
            readonly type?: string
            readonly snapshotVersion?: number
            readonly range?: { readonly startIndex?: number; readonly endIndex?: number }
          }
        }
        if (typeof record.id === 'number' && record.id > 0 && record.payload?.type) {
          const type = record.payload.type
          sentUnits += countTextUnitsInValue(record.payload)
          if (PARSE_OR_EDIT_TYPES.has(type)) parseOrEditRpcs += 1
          const range = record.payload.range
          this.#entry.pending.set(record.id, {
            type,
            sentAt: performance.now(),
            resetGeneration,
            ...(typeof record.payload.snapshotVersion === 'number'
              ? { snapshotVersion: record.payload.snapshotVersion }
              : {}),
            ...(typeof range?.startIndex === 'number' ? { rangeStart: range.startIndex } : {}),
            ...(typeof range?.endIndex === 'number' ? { rangeEnd: range.endIndex } : {}),
          })
        }
      }
      if (transfer === undefined) {
        super.postMessage(message)
        return
      }
      super.postMessage(message, transfer as Transferable[])
    }

    override terminate(): void {
      liveWorkers.delete(this.#entry)
      for (const waiter of this.#entry.controlWaiters.values()) {
        waiter.reject(new Error('Worker terminated while control request was pending'))
      }
      this.#entry.controlWaiters.clear()
      super.terminate()
    }
  }

  globalThis.Worker = ProbedWorker as typeof Worker
  ;(globalThis as unknown as { __workerProbe: unknown }).__workerProbe = {
    async resetMetrics(options?: { readonly includeRunPeaks?: boolean }) {
      resetGeneration += 1
      sentUnits = 0
      parseOrEditRpcs = 0
      maxRpcMs = 0
      maxRpcType = null
      if (options?.includeRunPeaks) {
        runMaxRpcMs = 0
        runMaxRpcType = null
      }
      queryRangeReplies.length = 0
      samples.length = 0
      for (const entry of Array.from(liveWorkers)) {
        await sendWorkerControl<unknown>(
          entry,
          { __benchProbe: 'reset', includeRunPeaks: Boolean(options?.includeRunPeaks) },
          'probe reset',
        )
      }
    },
    async snapshotMetrics(options?: { readonly cutoffEpochMs?: number }) {
      // Capture main-thread wire and RPC counters synchronously at the caller's cutoff
      // before awaiting any worker snapshot round trip.
      const capturedSentUnits = sentUnits
      const capturedParseOrEditRpcs = parseOrEditRpcs
      const capturedMaxRpcMs = maxRpcMs
      const capturedMaxRpcType = maxRpcType
      const capturedRunMaxRpcMs = runMaxRpcMs
      const capturedRunMaxRpcType = runMaxRpcType
      const capturedQueryRangeReplies = queryRangeReplies.slice()
      const capturedSamples = samples.slice()
      let maxUninterruptedWorkerMs = 0
      let maxUninterruptedWorkerTrigger: string | null = null
      let runMaxUninterruptedWorkerMs = 0
      let runMaxUninterruptedWorkerTrigger: string | null = null
      const workerSourceReads = { materializedUnits: 0, streamedUnits: 0, retainedUnits: 0 }
      for (const entry of Array.from(liveWorkers)) {
        const stats = await sendWorkerControl<WorkerProbeStats | null>(
          entry,
          {
            __benchProbe: 'snapshot',
            ...(options?.cutoffEpochMs !== undefined
              ? { cutoffEpochMs: options.cutoffEpochMs }
              : {}),
          },
          'probe snapshot',
        )
        if (!stats) throw new Error('Worker returned empty probe stats')
        if (stats.maxUninterruptedMs > maxUninterruptedWorkerMs) {
          maxUninterruptedWorkerMs = stats.maxUninterruptedMs
          maxUninterruptedWorkerTrigger = stats.maxUninterruptedTrigger
        }
        if (stats.runMaxUninterruptedMs > runMaxUninterruptedWorkerMs) {
          runMaxUninterruptedWorkerMs = stats.runMaxUninterruptedMs
          runMaxUninterruptedWorkerTrigger = stats.runMaxUninterruptedTrigger
        }
        workerSourceReads.materializedUnits += stats.sourceReads.materializedUnits
        workerSourceReads.streamedUnits += stats.sourceReads.streamedUnits
        workerSourceReads.retainedUnits += stats.sourceReads.retainedUnits
      }
      return {
        sentUnits: capturedSentUnits,
        parseOrEditRpcs: capturedParseOrEditRpcs,
        maxRpcMs: capturedMaxRpcMs,
        maxRpcType: capturedMaxRpcType,
        runMaxRpcMs: capturedRunMaxRpcMs,
        runMaxRpcType: capturedRunMaxRpcType,
        maxUninterruptedWorkerMs,
        maxUninterruptedWorkerTrigger,
        runMaxUninterruptedWorkerMs,
        runMaxUninterruptedWorkerTrigger,
        workerSourceReads: workerSourceReads as SourceCopyCounts,
        queryRangeReplies: capturedQueryRangeReplies,
        samples: capturedSamples,
      }
    },
    async inspectRetention(options?: { readonly requireLiveWorker?: boolean }) {
      const active = Array.from(liveWorkers)
      if (options?.requireLiveWorker && active.length === 0) {
        throw new Error('Expected at least one live Tree-sitter worker for retention check')
      }
      let workerCount = 0
      let structuralTrees = 0
      let highlightTrees = 0
      let documentCount = 0
      let snapshotCount = 0
      let highlightDocumentCount = 0
      for (const entry of active) {
        const retention = await sendWorkerControl<Record<string, unknown> | null>(
          entry,
          { payload: { type: 'idleFence', includeRetention: true } },
          'retention inspection',
        )
        if (!retention || typeof retention !== 'object') {
          throw new Error('Live Tree-sitter worker replied without retention payload')
        }
        workerCount += 1
        structuralTrees += requireFiniteNonNegativeInt(retention, 'treeCount', 'retention')
        documentCount += requireFiniteNonNegativeInt(retention, 'documentCount', 'retention')
        snapshotCount += requireFiniteNonNegativeInt(retention, 'snapshotCount', 'retention')
        const highlight = retention.highlight as Record<string, unknown> | undefined
        if (!highlight || typeof highlight !== 'object') {
          throw new Error('Live Tree-sitter worker replied without highlight retention payload')
        }
        requireFiniteNonNegativeInt(highlight, 'packCount', 'highlight retention')
        requireFiniteNonNegativeInt(highlight, 'themeCount', 'highlight retention')
        const highlightDocs = requireFiniteNonNegativeInt(
          highlight,
          'documentCount',
          'highlight retention',
        )
        // Pre-cutover ScopeHighlightSession holds one full-document tree per highlight document.
        highlightTrees +=
          highlight.treeCount !== undefined
            ? requireFiniteNonNegativeInt(highlight, 'treeCount', 'highlight retention')
            : highlightDocs
        highlightDocumentCount += highlightDocs
      }
      return {
        workerCount,
        structuralTrees,
        highlightTrees,
        totalTrees: structuralTrees + highlightTrees,
        documentCount,
        snapshotCount,
        highlightDocumentCount,
      } satisfies WorkerRetentionSummary
    },
  }
}

async function startStaticServer(directory: string): Promise<{
  readonly port: number
  readonly close: () => Promise<void>
}> {
  const mimeTypes: Readonly<Record<string, string>> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.wasm': 'application/wasm',
  }
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const target = resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`)
    if (!target.startsWith(`${directory}/`)) {
      res.writeHead(403).end()
      return
    }
    const content = await readFile(target).catch(() => null)
    if (!content) {
      res.writeHead(404).end()
      return
    }
    res.setHeader('Content-Type', mimeTypes[extname(target)] ?? 'application/octet-stream')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    res.end(content)
  })
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind local benchmark server')
  }
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolvePromise, reject) =>
        server.close((error) => (error ? reject(error) : resolvePromise())),
      ),
  }
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((left, right) => left - right)
  if (sorted.length === 0) return 0
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function summarizeRuns(runs: readonly Bench100kRunResult[]) {
  const pick = (fn: (run: Bench100kRunResult) => number) => median(runs.map(fn))
  const checkpoint = (key: keyof Bench100kRunResult['checkpoints']) => ({
    totalTrees: pick((run) => run.checkpoints[key].retention.totalTrees),
    structuralTrees: pick((run) => run.checkpoints[key].retention.structuralTrees),
    highlightTrees: pick((run) => run.checkpoints[key].retention.highlightTrees),
    highlightDocumentCount: pick((run) => run.checkpoints[key].retention.highlightDocumentCount),
    tokenCount: pick((run) => run.checkpoints[key].tokenCount),
    tokenBackingBytes: pick((run) => run.checkpoints[key].tokenBackingBytes),
    mainMaterializedUnits: pick((run) => run.checkpoints[key].mainSourceReads.materializedUnits),
    mainStreamedOrRetainedUnits: pick(
      (run) =>
        run.checkpoints[key].mainSourceReads.streamedUnits +
        run.checkpoints[key].mainSourceReads.retainedUnits,
    ),
    workerMaterializedUnits: pick(
      (run) => run.checkpoints[key].workerSourceReads.materializedUnits,
    ),
    wireSentUnits: pick((run) => run.checkpoints[key].wireSentUnits),
    maxWorkerRpcMs: pick((run) => run.checkpoints[key].maxWorkerRpcMs),
    maxUninterruptedWorkerMs: pick((run) => run.checkpoints[key].maxUninterruptedWorkerMs),
  })
  return {
    repetitions: runs.length,
    coldFirstPaintMs: pick((run) => run.coldFirstPaintMs),
    warmFirstPaintMs: pick((run) => run.warmFirstPaintMs),
    coldMainMaterializedBeforeFirstPaint: pick((run) => run.coldMainMaterializedBeforeFirstPaint),
    coldMainStreamedOrRetainedBeforeFirstPaint: pick(
      (run) => run.coldMainStreamedOrRetainedBeforeFirstPaint,
    ),
    coldWorkerMaterializedBeforeFirstPaint: pick(
      (run) => run.coldWorkerMaterializedBeforeFirstPaint,
    ),
    coldWireSentBeforeFirstPaint: pick((run) => run.coldWireSentBeforeFirstPaint),
    warmMainMaterializedBeforeFirstPaint: pick((run) => run.warmMainMaterializedBeforeFirstPaint),
    warmMainStreamedOrRetainedBeforeFirstPaint: pick(
      (run) => run.warmMainStreamedOrRetainedBeforeFirstPaint,
    ),
    warmWorkerMaterializedBeforeFirstPaint: pick(
      (run) => run.warmWorkerMaterializedBeforeFirstPaint,
    ),
    warmWireSentBeforeFirstPaint: pick((run) => run.warmWireSentBeforeFirstPaint),
    steadyStateScrollMainMaterializedUnits: pick(
      (run) => run.steadyStateScrollMainMaterializedUnits,
    ),
    steadyStateScrollWorkerMaterializedUnits: pick(
      (run) => run.steadyStateScrollWorkerMaterializedUnits,
    ),
    steadyStateScrollWireSentUnits: pick((run) => run.steadyStateScrollWireSentUnits),
    longestWorkerRpcMs: pick((run) => run.longestWorkerRpcMs),
    longestUninterruptedWorkerMs: pick((run) => run.longestUninterruptedWorkerMs),
    themeSwitchMs: pick((run) => run.themeSwitchMs),
    themeSwitchParseOrEditRpcs: pick((run) => run.themeSwitchParseOrEditRpcs),
    checkpoints: {
      open: checkpoint('open'),
      jump50k: checkpoint('jump50k'),
      jump100k: checkpoint('jump100k'),
      scroll: checkpoint('scroll'),
      preEdit: checkpoint('preEdit'),
      editError: checkpoint('editError'),
      editClosed: checkpoint('editClosed'),
      themeSwitch: checkpoint('themeSwitch'),
    },
    afterDisposeTotalTrees: pick((run) => run.afterDispose.totalTrees),
  }
}

type PlaywrightContextHandle = {
  newPage: () => Promise<{
    setDefaultTimeout: (ms: number) => void
    addInitScript: (fn: () => void) => Promise<void>
    on: (event: string, listener: (arg: unknown) => void) => void
    goto: (url: string) => Promise<void>
    waitForFunction: (fn: () => unknown) => Promise<void>
    evaluate: <T, Arg>(fn: (arg: Arg) => Promise<T>, arg: Arg) => Promise<T>
  }>
  close: () => Promise<void>
}

type PlaywrightBrowserHandle = {
  version: () => string
  newContext: (options: Record<string, unknown>) => Promise<PlaywrightContextHandle>
  close: () => Promise<void>
}

async function closeWithCap(close: () => Promise<void>, capMs = 5_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const cap = new Promise<void>((resolvePromise) => {
    timer = setTimeout(resolvePromise, capMs)
  })
  try {
    await Promise.race([close().catch(() => undefined), cap])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

async function runWithRepetitionDeadline<T>(
  work: Promise<T>,
  timeoutMs: number,
  label: string,
  onTimeout: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout()
      reject(new Error(`Repetition "${label}" exceeded ${timeoutMs}ms deadline`))
    }, timeoutMs)
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

async function runSingleRepetition(
  browser: PlaywrightBrowserHandle,
  input: {
    readonly browserName: BrowserName
    readonly port: number
    readonly lines: number
    readonly timeoutMs: number
    readonly rep: number
  },
): Promise<Bench100kRunResult> {
  const label = `${input.browserName} rep ${input.rep}`
  let activeContext: PlaywrightContextHandle | null = null
  let timedOut = false
  const closeContext = () => {
    const target = activeContext
    activeContext = null
    return target ? closeWithCap(() => target.close()) : Promise.resolve()
  }
  const work = (async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    })
    if (timedOut) {
      await closeWithCap(() => context.close())
      throw new Error(`Repetition "${label}" timed out before context ready`)
    }
    activeContext = context
    const page = await context.newPage()
    page.setDefaultTimeout(input.timeoutMs)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.addInitScript(installWorkerProbeScript)
    await page.goto(`http://127.0.0.1:${input.port}/`)
    await page.waitForFunction(() => Boolean(window.__bench100k))
    const result = await page.evaluate((args) => window.__bench100k!.run(args), {
      lines: input.lines,
    })
    if (errors.length > 0) {
      throw new Error(`Page errors in ${label}: ${errors.join('; ')}`)
    }
    return result
  })()
  work.catch(() => undefined)
  try {
    return await runWithRepetitionDeadline(work, input.timeoutMs, label, () => {
      timedOut = true
      void closeContext()
    })
  } finally {
    await closeContext()
  }
}

async function runBrowserSuite(input: {
  readonly browserName: BrowserName
  readonly port: number
  readonly lines: number
  readonly repetitions: number
  readonly timeoutMs: number
}): Promise<{
  readonly browser: BrowserName
  readonly version: string
  readonly runs: readonly Bench100kRunResult[]
  readonly median: ReturnType<typeof summarizeRuns>
}> {
  const requireFromCompare = createRequire(resolve(benchDir, 'compare/package.json'))
  const playwright = requireFromCompare('playwright') as {
    readonly chromium: { launch: (options?: Record<string, unknown>) => Promise<unknown> }
    readonly webkit: { launch: (options?: Record<string, unknown>) => Promise<unknown> }
  }
  const browser = (await playwright[input.browserName].launch({
    headless: true,
  })) as PlaywrightBrowserHandle
  const version = browser.version()
  const runs: Bench100kRunResult[] = []
  try {
    for (let rep = 0; rep < input.repetitions; rep += 1) {
      runs.push(await runSingleRepetition(browser, { ...input, rep }))
    }
  } finally {
    await closeWithCap(() => browser.close())
  }
  return { browser: input.browserName, version, runs, median: summarizeRuns(runs) }
}

function formatMs(value: number): string {
  return `${value.toFixed(1)} ms`
}

function formatInt(value: number): string {
  return Math.round(value).toLocaleString('en-US')
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string', default: defaultRepoRoot },
      browsers: { type: 'string', default: 'chromium,webkit' },
      lines: { type: 'string', default: '100000' },
      repetitions: { type: 'string', default: '3' },
      timeout: { type: 'string', default: '180000' },
      output: { type: 'string' },
    },
  })
  const repoRoot = resolve(values.repo)
  const browsers = values.browsers.split(',').filter(Boolean) as BrowserName[]
  const lines = Number(values.lines)
  const repetitions = Number(values.repetitions)
  const timeoutMs = Number(values.timeout)
  if (
    browsers.length === 0 ||
    browsers.some((name) => name !== 'chromium' && name !== 'webkit') ||
    !Number.isSafeInteger(lines) ||
    lines < 100_000 ||
    lines % 8 !== 0 ||
    !Number.isSafeInteger(repetitions) ||
    repetitions < 1 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 5_000 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new RangeError(
      `Invalid arguments: use --browsers chromium,webkit --lines <multiple of 8 >= 100000> --repetitions >=1 --timeout 5000..${MAX_TIMEOUT_MS}`,
    )
  }

  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  }).trim()
  const baseTmp = await stat('/work/tmp')
    .then(() => '/work/tmp')
    .catch(() => tmpdir())
  const buildDir = await mkdtemp(resolve(baseTmp, 'singapore-bench-100k-'))
  let server: { readonly port: number; readonly close: () => Promise<void> } | null = null
  try {
    try {
      await buildBenchBundle(repoRoot, buildDir)
      server = await startStaticServer(buildDir)
      const results = []
      for (const browserName of browsers) {
        results.push(
          await runBrowserSuite({
            browserName,
            port: server.port,
            lines,
            repetitions,
            timeoutMs,
          }),
        )
      }
      const report = {
        commit,
        repoRoot,
        date: new Date().toISOString(),
        lines,
        repetitions,
        results,
      }
      if (values.output) {
        await writeFile(resolve(values.output), `${JSON.stringify(report, null, 2)}\n`)
      }
      console.log(
        `\n# 100k-line TypeScript Imported VS Code Theme Benchmark (commit ${commit.slice(0, 9)}, n=${repetitions})\n`,
      )
      console.log(
        '| Browser | Cold 1st Paint | Warm 1st Paint | Cold Main / Worker Copied | Scroll Main / Worker Copied | Max Uninterrupted Worker | Max Worker RPC | Edit(hasError) RPC | Edit(close) RPC | Theme Switch (parse RPCs) | Open Trees / Tokens | Jump 50k Trees / Tokens | Jump 100k Trees / Tokens | Edit(hasError) Trees / Tokens | Dispose Trees |',
      )
      console.log(
        '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      )
      for (const entry of results) {
        const m = entry.median
        console.log(
          `| ${entry.browser} (${entry.version}) | ${formatMs(m.coldFirstPaintMs)} | ${formatMs(m.warmFirstPaintMs)} | ${formatInt(m.coldMainMaterializedBeforeFirstPaint)} / ${formatInt(m.coldWorkerMaterializedBeforeFirstPaint)} | ${formatInt(m.steadyStateScrollMainMaterializedUnits)} / ${formatInt(m.steadyStateScrollWorkerMaterializedUnits)} | ${formatMs(m.longestUninterruptedWorkerMs)} | ${formatMs(m.longestWorkerRpcMs)} | ${formatMs(m.checkpoints.editError.maxWorkerRpcMs)} | ${formatMs(m.checkpoints.editClosed.maxWorkerRpcMs)} | ${formatMs(m.themeSwitchMs)} (${m.themeSwitchParseOrEditRpcs}) | ${m.checkpoints.open.totalTrees} / ${formatInt(m.checkpoints.open.tokenCount)} | ${m.checkpoints.jump50k.totalTrees} / ${formatInt(m.checkpoints.jump50k.tokenCount)} | ${m.checkpoints.jump100k.totalTrees} / ${formatInt(m.checkpoints.jump100k.tokenCount)} | ${m.checkpoints.editError.totalTrees} / ${formatInt(m.checkpoints.editError.tokenCount)} | ${m.afterDisposeTotalTrees} |`,
        )
      }
    } finally {
      if (server) await server.close()
    }
  } finally {
    await rm(buildDir, { recursive: true, force: true })
  }
}

await main()
