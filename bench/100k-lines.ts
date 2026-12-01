import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { build, type Alias } from 'vite'

const benchDir = dirname(fileURLToPath(import.meta.url))
const defaultRepoRoot = resolve(benchDir, '..')

type BrowserName = 'chromium' | 'webkit'

type WorkerRetentionSummary = {
  readonly workerCount: number
  readonly structuralTrees: number
  readonly highlightTrees: number
  readonly totalTrees: number
  readonly documentCount: number
  readonly snapshotCount: number
  readonly highlightDocumentCount: number
}

type WorkerTimingSample = {
  readonly requestType: string
  readonly rpcDurationMs: number
  readonly maxPhaseMs: number
  readonly maxPhaseName: string | null
  readonly rangeStart?: number
  readonly rangeEnd?: number
}

type CheckpointMetrics = {
  readonly retention: WorkerRetentionSummary
  readonly tokenCount: number
  readonly tokenBackingBytes: number
  readonly pieceTableCopiedUnits: number
  readonly workerSentUnits: number
  readonly maxWorkerRpcMs: number
  readonly maxWorkerPhaseMs: number
  readonly maxWorkerPhaseName: string | null
  readonly workerRpcs: readonly WorkerTimingSample[]
}

type Bench100kRunResult = {
  readonly lines: number
  readonly length: number
  readonly themeMode: 'vscode' | 'palette'
  readonly coldFirstPaintMs: number
  readonly warmFirstPaintMs: number
  readonly coldPieceTableCopiedBeforeFirstPaint: number
  readonly coldWorkerSentBeforeFirstPaint: number
  readonly warmPieceTableCopiedBeforeFirstPaint: number
  readonly warmWorkerSentBeforeFirstPaint: number
  readonly steadyStateScrollPieceTableCopiedUnits: number
  readonly steadyStateScrollWorkerSentUnits: number
  readonly longestWorkerRpcMs: number
  readonly longestWorkerRpcType: string | null
  readonly longestWorkerPhaseMs: number
  readonly longestWorkerPhaseName: string | null
  readonly themeSwitchMs: number
  readonly themeSwitchParseOrEditRpcs: number
  readonly checkpoints: {
    readonly open: CheckpointMetrics
    readonly jump50k: CheckpointMetrics
    readonly jump100k: CheckpointMetrics
    readonly scroll: CheckpointMetrics
    readonly editError: CheckpointMetrics
    readonly editClosed: CheckpointMetrics
    readonly themeSwitch: CheckpointMetrics
  }
  readonly afterDispose: WorkerRetentionSummary
}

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

async function resolvePackageAliases(repoRoot: string): Promise<Alias[]> {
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
      const replacement = resolve(pkgDir, targetFile.replace('*', '$1'))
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
  const aliases = await resolvePackageAliases(repoRoot)
  await build({
    root: benchDir,
    configFile: false,
    logLevel: 'warn',
    base: './',
    publicDir: false,
    resolve: { alias: aliases },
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
    worker: { format: 'es' },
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
  <title>Singapore 100k-line VS Code Theme Benchmark</title>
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
  const NativeWorker = globalThis.Worker
  const liveWorkers = new Set<{
    readonly worker: Worker
    readonly pending: Map<
      number,
      {
        readonly type: string
        readonly sentAt: number
        readonly rangeStart?: number
        readonly rangeEnd?: number
      }
    >
    readonly retentionWaiters: Map<number, (retention: Record<string, unknown> | null) => void>
    terminated: boolean
  }>()
  let nextProbeId = -100_000
  let sentUnits = 0
  let parseOrEditRpcs = 0
  let maxRpcMs = 0
  let maxRpcType: string | null = null
  let maxPhaseMs = 0
  let maxPhaseName: string | null = null
  const samples: {
    readonly requestType: string
    readonly rpcDurationMs: number
    readonly maxPhaseMs: number
    readonly maxPhaseName: string | null
    readonly rangeStart?: number
    readonly rangeEnd?: number
  }[] = []

  const countTextUnitsInValue = (value: unknown): number => {
    if (!value || typeof value !== 'object') return 0
    const record = value as Record<string, unknown>
    let units = 0
    if (typeof record.text === 'string') units += record.text.length
    if (typeof record.insertedText === 'string') units += record.insertedText.length
    if (typeof record.previousText === 'string') units += record.previousText.length
    if (Array.isArray(record.chunks)) {
      for (const chunk of record.chunks) {
        if (typeof chunk === 'string') units += chunk.length
        else units += countTextUnitsInValue(chunk)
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

  const handleWorkerMessage = (
    entry: {
      readonly pending: Map<
        number,
        {
          readonly type: string
          readonly sentAt: number
          readonly rangeStart?: number
          readonly rangeEnd?: number
        }
      >
      readonly retentionWaiters: Map<number, (retention: Record<string, unknown> | null) => void>
    },
    event: MessageEvent,
  ) => {
    const data = event.data as {
      readonly id?: number
      readonly ok?: boolean
      readonly result?: {
        readonly timings?: readonly { readonly name?: string; readonly durationMs?: number }[]
        readonly retention?: Record<string, unknown>
      }
    } | null
    if (!data || typeof data.id !== 'number') return
    const waiter = entry.retentionWaiters.get(data.id)
    if (waiter) {
      entry.retentionWaiters.delete(data.id)
      waiter(data.ok ? (data.result?.retention ?? null) : null)
      return
    }
    const inflight = entry.pending.get(data.id)
    if (!inflight) return
    entry.pending.delete(data.id)
    const rpcDurationMs = performance.now() - inflight.sentAt
    const { phaseMs, phaseName } = extractMaxPhase(inflight.type, data.result?.timings)
    if (rpcDurationMs > maxRpcMs) {
      maxRpcMs = rpcDurationMs
      maxRpcType = inflight.type
    }
    if (phaseMs > maxPhaseMs) {
      maxPhaseMs = phaseMs
      maxPhaseName = phaseName
    }
    samples.push({
      requestType: inflight.type,
      rpcDurationMs,
      maxPhaseMs: phaseMs,
      maxPhaseName: phaseName,
      ...(inflight.rangeStart !== undefined ? { rangeStart: inflight.rangeStart } : {}),
      ...(inflight.rangeEnd !== undefined ? { rangeEnd: inflight.rangeEnd } : {}),
    })
  }

  class ProbedWorker extends NativeWorker {
    readonly #entry: {
      readonly worker: Worker
      readonly pending: Map<
        number,
        {
          readonly type: string
          readonly sentAt: number
          readonly rangeStart?: number
          readonly rangeEnd?: number
        }
      >
      readonly retentionWaiters: Map<number, (retention: Record<string, unknown> | null) => void>
      terminated: boolean
    }

    constructor(scriptURL: string | URL, options?: WorkerOptions) {
      super(scriptURL, options)
      const entry = {
        worker: this,
        pending: new Map<
          number,
          {
            readonly type: string
            readonly sentAt: number
            readonly rangeStart?: number
            readonly rangeEnd?: number
          }
        >(),
        retentionWaiters: new Map<number, (retention: Record<string, unknown> | null) => void>(),
        terminated: false,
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
            readonly range?: { readonly startIndex?: number; readonly endIndex?: number }
          }
        }
        if (typeof record.id === 'number' && record.id > 0 && record.payload?.type) {
          const type = record.payload.type
          sentUnits += countTextUnitsInValue(record.payload)
          if (type === 'parse' || type === 'edit' || type === 'highlight') {
            parseOrEditRpcs += 1
          }
          const range = record.payload.range
          this.#entry.pending.set(record.id, {
            type,
            sentAt: performance.now(),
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
      this.#entry.terminated = true
      liveWorkers.delete(this.#entry)
      for (const resolve of this.#entry.retentionWaiters.values()) resolve(null)
      this.#entry.retentionWaiters.clear()
      super.terminate()
    }
  }

  globalThis.Worker = ProbedWorker as typeof Worker
  ;(globalThis as unknown as { __workerProbe: unknown }).__workerProbe = {
    resetMetrics() {
      sentUnits = 0
      parseOrEditRpcs = 0
      maxRpcMs = 0
      maxRpcType = null
      maxPhaseMs = 0
      maxPhaseName = null
      samples.length = 0
    },
    snapshotMetrics() {
      return {
        sentUnits,
        parseOrEditRpcs,
        maxRpcMs,
        maxRpcType,
        maxPhaseMs,
        maxPhaseName,
        samples: samples.slice(),
      }
    },
    async inspectRetention() {
      let workerCount = 0
      let structuralTrees = 0
      let highlightTrees = 0
      let documentCount = 0
      let snapshotCount = 0
      let highlightDocumentCount = 0
      const active = Array.from(liveWorkers).filter((entry) => !entry.terminated)
      for (const entry of active) {
        const id = --nextProbeId
        const retention = await new Promise<Record<string, unknown> | null>((resolve) => {
          const timer = setTimeout(() => {
            entry.retentionWaiters.delete(id)
            resolve(null)
          }, 15_000)
          entry.retentionWaiters.set(id, (value) => {
            clearTimeout(timer)
            resolve(value)
          })
          try {
            entry.worker.postMessage({
              id,
              payload: { type: 'idleFence', includeRetention: true },
            })
          } catch {
            clearTimeout(timer)
            entry.retentionWaiters.delete(id)
            resolve(null)
          }
        })
        if (!retention) continue
        workerCount += 1
        structuralTrees += Number(retention.treeCount ?? 0)
        documentCount += Number(retention.documentCount ?? 0)
        snapshotCount += Number(retention.snapshotCount ?? 0)
        const highlight = retention.highlight as Record<string, unknown> | undefined
        if (highlight) {
          const highlightDocs = Number(highlight.documentCount ?? 0)
          // Pre-cutover ScopeHighlightSession holds one full-document tree per highlight document.
          highlightTrees += Number(highlight.treeCount ?? highlightDocs)
          highlightDocumentCount += highlightDocs
        }
      }
      return {
        workerCount,
        structuralTrees,
        highlightTrees,
        totalTrees: structuralTrees + highlightTrees,
        documentCount,
        snapshotCount,
        highlightDocumentCount,
      }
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
    pieceTableCopiedUnits: pick((run) => run.checkpoints[key].pieceTableCopiedUnits),
    workerSentUnits: pick((run) => run.checkpoints[key].workerSentUnits),
    maxWorkerRpcMs: pick((run) => run.checkpoints[key].maxWorkerRpcMs),
    maxWorkerPhaseMs: pick((run) => run.checkpoints[key].maxWorkerPhaseMs),
  })
  return {
    repetitions: runs.length,
    coldFirstPaintMs: pick((run) => run.coldFirstPaintMs),
    warmFirstPaintMs: pick((run) => run.warmFirstPaintMs),
    coldPieceTableCopiedBeforeFirstPaint: pick((run) => run.coldPieceTableCopiedBeforeFirstPaint),
    coldWorkerSentBeforeFirstPaint: pick((run) => run.coldWorkerSentBeforeFirstPaint),
    warmPieceTableCopiedBeforeFirstPaint: pick((run) => run.warmPieceTableCopiedBeforeFirstPaint),
    warmWorkerSentBeforeFirstPaint: pick((run) => run.warmWorkerSentBeforeFirstPaint),
    steadyStateScrollPieceTableCopiedUnits: pick(
      (run) => run.steadyStateScrollPieceTableCopiedUnits,
    ),
    steadyStateScrollWorkerSentUnits: pick((run) => run.steadyStateScrollWorkerSentUnits),
    longestWorkerRpcMs: pick((run) => run.longestWorkerRpcMs),
    longestWorkerPhaseMs: pick((run) => run.longestWorkerPhaseMs),
    themeSwitchMs: pick((run) => run.themeSwitchMs),
    themeSwitchParseOrEditRpcs: pick((run) => run.themeSwitchParseOrEditRpcs),
    checkpoints: {
      open: checkpoint('open'),
      jump50k: checkpoint('jump50k'),
      jump100k: checkpoint('jump100k'),
      scroll: checkpoint('scroll'),
      editError: checkpoint('editError'),
      editClosed: checkpoint('editClosed'),
      themeSwitch: checkpoint('themeSwitch'),
    },
    afterDisposeTotalTrees: pick((run) => run.afterDispose.totalTrees),
  }
}

type PlaywrightBrowserHandle = {
  version: () => string
  newContext: (options: Record<string, unknown>) => Promise<{
    newPage: () => Promise<{
      setDefaultTimeout: (ms: number) => void
      addInitScript: (fn: () => void) => Promise<void>
      on: (event: string, listener: (arg: unknown) => void) => void
      goto: (url: string) => Promise<void>
      waitForFunction: (fn: () => unknown) => Promise<void>
      evaluate: <T, Arg>(fn: (arg: Arg) => Promise<T>, arg: Arg) => Promise<T>
    }>
    close: () => Promise<void>
  }>
  close: () => Promise<void>
}

async function runSingleRepetition(
  browser: PlaywrightBrowserHandle,
  input: {
    readonly browserName: BrowserName
    readonly port: number
    readonly lines: number
    readonly themeMode: 'vscode' | 'palette'
    readonly timeoutMs: number
    readonly rep: number
  },
): Promise<Bench100kRunResult> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(input.timeoutMs)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(String(error)))
  try {
    await page.addInitScript(installWorkerProbeScript)
    await page.goto(`http://127.0.0.1:${input.port}/`)
    await page.waitForFunction(() => Boolean(window.__bench100k))
    const result = await page.evaluate((args) => window.__bench100k!.run(args), {
      lines: input.lines,
      themeMode: input.themeMode,
    })
    if (errors.length > 0) {
      throw new Error(`Page errors in ${input.browserName} rep ${input.rep}: ${errors.join('; ')}`)
    }
    return result
  } finally {
    await context.close()
  }
}

async function runBrowserSuite(input: {
  readonly browserName: BrowserName
  readonly port: number
  readonly lines: number
  readonly repetitions: number
  readonly themeMode: 'vscode' | 'palette'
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
    await browser.close()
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
      theme: { type: 'string', default: 'vscode' },
      timeout: { type: 'string', default: '90000' },
      output: { type: 'string' },
    },
  })
  const repoRoot = resolve(values.repo)
  const browsers = values.browsers.split(',').filter(Boolean) as BrowserName[]
  const lines = Number(values.lines)
  const repetitions = Number(values.repetitions)
  const timeoutMs = Number(values.timeout)
  const themeMode = values.theme === 'palette' ? 'palette' : 'vscode'
  if (
    browsers.length === 0 ||
    browsers.some((name) => name !== 'chromium' && name !== 'webkit') ||
    !Number.isSafeInteger(lines) ||
    lines < 100 ||
    !Number.isSafeInteger(repetitions) ||
    repetitions < 1
  ) {
    throw new RangeError(
      'Invalid arguments: use --browsers chromium,webkit --lines >=100 --repetitions >=1',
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
    await buildBenchBundle(repoRoot, buildDir)
    server = await startStaticServer(buildDir)
    const results = []
    for (const browserName of browsers) {
      const suite = await runBrowserSuite({
        browserName,
        port: server.port,
        lines,
        repetitions,
        themeMode,
        timeoutMs,
      })
      results.push(suite)
    }
    const report = {
      commit,
      repoRoot,
      date: new Date().toISOString(),
      lines,
      repetitions,
      themeMode,
      results,
    }
    if (values.output) {
      await writeFile(resolve(values.output), `${JSON.stringify(report, null, 2)}\n`)
    }
    console.log(
      `\n# 100k-line TypeScript Benchmark (${themeMode}, commit ${commit.slice(0, 9)}, n=${repetitions})\n`,
    )
    console.log(
      '| Browser | Cold 1st Paint | Warm 1st Paint | Cold PT Copied (UTF-16) | Scroll PT Copied (30 steps) | Max Worker RPC | Edit(hasError) RPC | Edit(close) RPC | Theme Switch (parse RPCs) | Open Trees / Tokens | Jump 50k Trees / Tokens | Jump 100k Trees / Tokens | Edit(hasError) Trees / Tokens | Dispose Trees |',
    )
    console.log(
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    )
    for (const entry of results) {
      const m = entry.median
      console.log(
        `| ${entry.browser} (${entry.version}) | ${formatMs(m.coldFirstPaintMs)} | ${formatMs(m.warmFirstPaintMs)} | ${formatInt(m.coldPieceTableCopiedBeforeFirstPaint)} | ${formatInt(m.steadyStateScrollPieceTableCopiedUnits)} | ${formatMs(m.longestWorkerRpcMs)} | ${formatMs(m.checkpoints.editError.maxWorkerRpcMs)} | ${formatMs(m.checkpoints.editClosed.maxWorkerRpcMs)} | ${formatMs(m.themeSwitchMs)} (${m.themeSwitchParseOrEditRpcs}) | ${m.checkpoints.open.totalTrees} / ${formatInt(m.checkpoints.open.tokenCount)} | ${m.checkpoints.jump50k.totalTrees} / ${formatInt(m.checkpoints.jump50k.tokenCount)} | ${m.checkpoints.jump100k.totalTrees} / ${formatInt(m.checkpoints.jump100k.tokenCount)} | ${m.checkpoints.editError.totalTrees} / ${formatInt(m.checkpoints.editError.tokenCount)} | ${m.afterDisposeTotalTrees} |`,
      )
    }
  } finally {
    if (server) await server.close()
    await rm(buildDir, { recursive: true, force: true })
  }
}

await main()
