import { chromium, type Browser } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { cpus, hostname, platform, release, totalmem } from 'node:os'
import { resolve } from 'node:path'
import { init, MarkdownDocument } from 'tree-sitter-md'
import { createServer, type ViteDevServer } from 'vite'
import type { BenchmarkScenario, ScenarioResult } from './inlineSelectionBrowser'

const MARKDOWN_BLOCK =
  [
    '## Release notes',
    '',
    'Plain prose line with ordinary words and zero inline formatting markers here.',
    'Another plain prose line for caret movement without touching any markdown syntax.',
    '**bold** *italic* ~~strike~~ `code` and [**nested',
    'multiline** with `code`](https://example.com) tail',
    '**outer [first',
    'second](https://example.com) bold** after',
  ].join('\n') + '\n'

type TargetLabel = 'base' | 'candidate'
type TargetConfig = {
  readonly label: TargetLabel
  readonly root: string
  readonly commit: string
  readonly pluginMode: 'canonical' | 'legacy'
}

type TargetServer = {
  readonly config: TargetConfig
  readonly server: ViteDevServer
  readonly url: string
}

type RoundRecord = {
  readonly round: number
  readonly order: readonly TargetLabel[]
  readonly base: readonly ScenarioResult[]
  readonly candidate: readonly ScenarioResult[]
}

const candidateRoot = resolve(import.meta.dir, '../../..')
const browserRunnerPath = resolve(import.meta.dir, 'inlineSelectionBrowser.ts')

function parseArgValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag)
  if (index >= 0 && index + 1 < process.argv.length) return process.argv[index + 1]
  const prefix = `${flag}=`
  const inline = process.argv.find((arg) => arg.startsWith(prefix))
  return inline ? inline.slice(prefix.length) : undefined
}

function gitHead(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

async function buildMarkdownRecordsCache(): Promise<ReadonlyMap<number, Uint8Array>> {
  await init()
  const cache = new Map<number, Uint8Array>()
  for (const lines of [1_000, 5_000]) {
    const blocks = Math.floor(lines / 8)
    const source = MARKDOWN_BLOCK.repeat(blocks)
    const doc = new MarkdownDocument()
    try {
      doc.setText(source)
      const data = doc.decorations(0, source.length)
      cache.set(lines, new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice())
    } finally {
      doc.dispose()
    }
  }
  return cache
}

function htmlPage(includeMarkdownCss: boolean): string {
  const markdownLink = includeMarkdownCss
    ? '<link rel="stylesheet" href="/packages/markdown/dist/style.css">'
    : ''
  return [
    '<!doctype html>',
    '<meta charset="utf-8">',
    '<link rel="stylesheet" href="/packages/editor/dist/style.css">',
    markdownLink,
    '<style>.bench-box{font:italic 0.9em serif;padding:0 0.3em}</style>',
    '<div id="host" style="display:flex;width:700px;height:480px"></div>',
  ].join('')
}

async function startTargetServer(
  config: TargetConfig,
  recordsCache: ReadonlyMap<number, Uint8Array>,
): Promise<TargetServer> {
  const domEntry =
    config.label === 'candidate' && process.env.SINGAPORE_DOM_ENTRY
      ? resolve(import.meta.dir, process.env.SINGAPORE_DOM_ENTRY)
      : resolve(config.root, 'packages/editor/dist/index.js')

  const server = await createServer({
    configFile: false,
    logLevel: 'silent',
    root: config.root,
    cacheDir: resolve(config.root, 'node_modules/.vite-inline-selection-bench'),
    optimizeDeps: { entries: [] },
    resolve: {
      alias: [
        {
          find: /^@singapore-editor\/core\/internals$/,
          replacement: resolve(config.root, 'packages/core/dist/internals.js'),
        },
        {
          find: /^@singapore-editor\/core$/,
          replacement: resolve(config.root, 'packages/core/dist/index.js'),
        },
        {
          find: /^@singapore-editor\/textbuffer$/,
          replacement: resolve(config.root, 'packages/textbuffer/dist/index.js'),
        },
        { find: /^@singapore-editor\/dom$/, replacement: domEntry },
        {
          find: /^@singapore-editor\/tree-sitter$/,
          replacement: resolve(config.root, 'packages/tree-sitter/dist/index.js'),
        },
        {
          find: /^@singapore-editor\/markdown$/,
          replacement: resolve(config.root, 'packages/markdown/dist/index.js'),
        },
        { find: /^\/__bench__\/browser$/, replacement: browserRunnerPath },
      ],
    },
    server: {
      port: 0,
      host: '127.0.0.1',
      fs: { allow: [config.root, candidateRoot] },
    },
    plugins: [
      {
        name: 'inline-selection-fixture',
        configureServer({ middlewares }) {
          middlewares.use((_request, response, next) => {
            response.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
            response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
            response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
            next()
          })
          middlewares.use('/inline-selection', (_request, response) => {
            response.setHeader('Content-Type', 'text/html')
            response.end(htmlPage(false))
          })
          middlewares.use('/bench-live', (_request, response) => {
            response.setHeader('Content-Type', 'text/html')
            response.end(htmlPage(true))
          })
          middlewares.use('/__bench__/records/', (request, response, next) => {
            const lines = Number(request.url?.replace(/^\//, ''))
            const bytes = recordsCache.get(lines)
            if (!bytes) {
              next()
              return
            }
            response.setHeader('Content-Type', 'application/octet-stream')
            response.end(bytes)
          })
        },
      },
    ],
  })
  await server.listen()
  return { config, server, url: server.resolvedUrls!.local[0]! }
}

function buildLiveScenarios(pluginMode: 'canonical' | 'legacy'): readonly BenchmarkScenario[] {
  return [
    { id: 'plain-ts-100k', kind: 'plain', lines: 100_000, movement: 'prose' },
    {
      id: 'plain-ts-100k-md-plugin',
      kind: 'plain',
      lines: 100_000,
      movement: 'prose',
      pluginMode,
      mountMarkdownOnPlain: true,
    },
    {
      id: 'markdown-live-worker-1k-prose',
      kind: 'markdown-live-worker',
      lines: 1_000,
      movement: 'prose',
      pluginMode,
    },
    {
      id: 'markdown-live-worker-5k-prose',
      kind: 'markdown-live-worker',
      lines: 5_000,
      movement: 'prose',
      pluginMode,
    },
    {
      id: 'markdown-live-worker-1k-selection',
      kind: 'markdown-live-worker',
      lines: 1_000,
      movement: 'selection',
      pluginMode,
    },
    {
      id: 'markdown-live-worker-5k-selection',
      kind: 'markdown-live-worker',
      lines: 5_000,
      movement: 'selection',
      pluginMode,
    },
    {
      id: 'markdown-fulldoc-1k-prose',
      kind: 'markdown-fulldoc',
      lines: 1_000,
      movement: 'prose',
      pluginMode,
    },
    {
      id: 'markdown-fulldoc-5k-prose',
      kind: 'markdown-fulldoc',
      lines: 5_000,
      movement: 'prose',
      pluginMode,
    },
    {
      id: 'markdown-fulldoc-1k-selection',
      kind: 'markdown-fulldoc',
      lines: 1_000,
      movement: 'selection',
      pluginMode,
    },
    {
      id: 'markdown-fulldoc-5k-selection',
      kind: 'markdown-fulldoc',
      lines: 5_000,
      movement: 'selection',
      pluginMode,
    },
    { id: 'synthetic-overlap-1k-prose', kind: 'synthetic', lines: 1_000, movement: 'prose' },
    { id: 'synthetic-overlap-5k-prose', kind: 'synthetic', lines: 5_000, movement: 'prose' },
    {
      id: 'synthetic-overlap-1k-selection',
      kind: 'synthetic',
      lines: 1_000,
      movement: 'selection',
    },
    {
      id: 'synthetic-overlap-5k-selection',
      kind: 'synthetic',
      lines: 5_000,
      movement: 'selection',
    },
  ]
}

function buildSyntheticScenarios(): readonly BenchmarkScenario[] {
  return [
    { id: 'plain-100k', kind: 'plain', lines: 100_000, movement: 'prose' },
    { id: 'synthetic-1k-prose', kind: 'synthetic', lines: 1_000, movement: 'prose' },
    { id: 'synthetic-5k-prose', kind: 'synthetic', lines: 5_000, movement: 'prose' },
    { id: 'synthetic-1k-selection', kind: 'synthetic', lines: 1_000, movement: 'selection' },
    { id: 'synthetic-5k-selection', kind: 'synthetic', lines: 5_000, movement: 'selection' },
  ]
}

async function runTargetScenarios(
  browser: Browser,
  target: TargetServer,
  route: '/bench-live' | '/inline-selection',
  scenarios: readonly BenchmarkScenario[],
): Promise<readonly ScenarioResult[]> {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } })
  try {
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await page.goto(new URL(route, target.url).href)
    await page.evaluate(() => document.fonts.ready)
    const results: ScenarioResult[] = []
    for (const scenario of scenarios) {
      const result = await page.evaluate(async (input) => {
        const runner = (await import('/__bench__/browser')) as {
          runLiveScenario: (scenario: BenchmarkScenario) => Promise<ScenarioResult>
        }
        return runner.runLiveScenario(input)
      }, scenario)
      results.push(result)
    }
    if (errors.length > 0) {
      throw new Error(`Browser errors on ${target.config.label}: ${errors.join(' | ')}`)
    }
    return results
  } finally {
    await context.close()
  }
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((left, right) => left - right)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function pctDelta(baseValue: number, candidateValue: number): number | null {
  if (baseValue === 0) return null
  return Number((((candidateValue - baseValue) / baseValue) * 100).toFixed(2))
}

function summarizeComparison(rounds: readonly RoundRecord[]) {
  const ids = rounds[0]!.candidate.map((entry) => entry.id)
  return ids.map((id) => {
    const baseSamples = rounds.map((round) => round.base.find((entry) => entry.id === id)!)
    const candSamples = rounds.map((round) => round.candidate.find((entry) => entry.id === id)!)
    const baseP50 = median(baseSamples.map((entry) => entry.p50Ms))
    const candP50 = median(candSamples.map((entry) => entry.p50Ms))
    const baseP95 = median(baseSamples.map((entry) => entry.p95Ms))
    const candP95 = median(candSamples.map((entry) => entry.p95Ms))
    const baseP99 = median(baseSamples.map((entry) => entry.p99Ms))
    const candP99 = median(candSamples.map((entry) => entry.p99Ms))
    const baseMean = median(baseSamples.map((entry) => entry.meanMs))
    const candMean = median(candSamples.map((entry) => entry.meanMs))
    const lastBase = baseSamples.at(-1)!
    const lastCand = candSamples.at(-1)!
    return {
      id,
      lines: lastCand.lines,
      chars: lastCand.chars,
      movement: lastCand.movement,
      base: {
        pluginMode: lastBase.pluginMode,
        p50Ms: Number(baseP50.toFixed(4)),
        p95Ms: Number(baseP95.toFixed(4)),
        p99Ms: Number(baseP99.toFixed(4)),
        meanMs: Number(baseMean.toFixed(4)),
        maxMs: Number(median(baseSamples.map((entry) => entry.maxMs)).toFixed(4)),
        wrapSummaries: lastBase.wrapSummaries,
        projectionEntries: lastBase.projectionEntries,
        materializedRows: lastBase.materializedRows,
        inlineMapBaseNull: lastBase.inlineMapBaseNull,
        recordsQuadCount: lastBase.recordsQuadCount,
        candidatesCount: lastBase.candidatesCount,
        acceptedRangesCount: lastBase.acceptedRangesCount,
        suppressedCandidatesCount: lastBase.suppressedCandidatesCount,
        passthroughRunsCount: lastBase.passthroughRunsCount,
        rowsWithCandidates: lastBase.rowsWithCandidates,
        sameBaseRefTicks: lastBase.sameBaseRefTicks,
        mapChangeTicks: lastBase.mapChangeTicks,
        affectedRowsTotal: lastBase.affectedRowsTotal,
        affectedRowsMax: lastBase.affectedRowsMax,
        affectedCandidatesVisitedTotal: lastBase.affectedCandidatesVisitedTotal,
      },
      candidate: {
        pluginMode: lastCand.pluginMode,
        p50Ms: Number(candP50.toFixed(4)),
        p95Ms: Number(candP95.toFixed(4)),
        p99Ms: Number(candP99.toFixed(4)),
        meanMs: Number(candMean.toFixed(4)),
        maxMs: Number(median(candSamples.map((entry) => entry.maxMs)).toFixed(4)),
        wrapSummaries: lastCand.wrapSummaries,
        projectionEntries: lastCand.projectionEntries,
        materializedRows: lastCand.materializedRows,
        inlineMapBaseNull: lastCand.inlineMapBaseNull,
        recordsQuadCount: lastCand.recordsQuadCount,
        candidatesCount: lastCand.candidatesCount,
        acceptedRangesCount: lastCand.acceptedRangesCount,
        suppressedCandidatesCount: lastCand.suppressedCandidatesCount,
        passthroughRunsCount: lastCand.passthroughRunsCount,
        rowsWithCandidates: lastCand.rowsWithCandidates,
        sameBaseRefTicks: lastCand.sameBaseRefTicks,
        mapChangeTicks: lastCand.mapChangeTicks,
        affectedRowsTotal: lastCand.affectedRowsTotal,
        affectedRowsMax: lastCand.affectedRowsMax,
        affectedCandidatesVisitedTotal: lastCand.affectedCandidatesVisitedTotal,
      },
      deltaP50Pct: pctDelta(baseP50, candP50),
      deltaP95Pct: pctDelta(baseP95, candP95),
      deltaMeanPct: pctDelta(baseMean, candMean),
      baseVerification: lastBase.verification,
      candidateVerification: lastCand.verification,
    }
  })
}

async function runAlternatingRound(
  browser: Browser,
  round: number,
  baseTarget: TargetServer,
  candidateTarget: TargetServer,
  baseScenarios: readonly BenchmarkScenario[],
  candidateScenarios: readonly BenchmarkScenario[],
): Promise<RoundRecord> {
  const order: readonly TargetLabel[] =
    round % 2 === 0 ? ['base', 'candidate'] : ['candidate', 'base']
  let baseResults: readonly ScenarioResult[] = []
  let candidateResults: readonly ScenarioResult[] = []
  for (const label of order) {
    if (label === 'base') {
      baseResults = await runTargetScenarios(browser, baseTarget, '/bench-live', baseScenarios)
      continue
    }
    candidateResults = await runTargetScenarios(
      browser,
      candidateTarget,
      '/bench-live',
      candidateScenarios,
    )
  }
  return { round, order, base: baseResults, candidate: candidateResults }
}

async function runCompareMode(baseRootArg: string): Promise<void> {
  const baseRoot = resolve(baseRootArg)
  const roundCount = Number(parseArgValue('--rounds') ?? '4')
  const warmupCount = Number(parseArgValue('--warmup') ?? '1')
  const recordsCache = await buildMarkdownRecordsCache()
  const baseTarget = await startTargetServer(
    {
      label: 'base',
      root: baseRoot,
      commit: gitHead(baseRoot),
      pluginMode: 'legacy',
    },
    recordsCache,
  )
  const candidateTarget = await startTargetServer(
    {
      label: 'candidate',
      root: candidateRoot,
      commit: gitHead(candidateRoot),
      pluginMode: 'canonical',
    },
    recordsCache,
  )

  try {
    const browser = await chromium.launch()
    try {
      const browserVersion = browser.version()
      const baseScenarios = buildLiveScenarios('legacy')
      const candidateScenarios = buildLiveScenarios('canonical')

      for (let warmup = 0; warmup < warmupCount; warmup += 1) {
        await runTargetScenarios(browser, baseTarget, '/bench-live', baseScenarios)
        await runTargetScenarios(browser, candidateTarget, '/bench-live', candidateScenarios)
      }

      const rounds: RoundRecord[] = []
      for (let round = 0; round < roundCount; round += 1) {
        rounds.push(
          await runAlternatingRound(
            browser,
            round,
            baseTarget,
            candidateTarget,
            baseScenarios,
            candidateScenarios,
          ),
        )
      }

      console.log(
        JSON.stringify(
          {
            experiment: 'Singapore §6.2 live selection-latency paired comparison',
            date: new Date().toISOString(),
            host: {
              hostname: hostname(),
              platform: platform(),
              release: release(),
              cpu: cpus()[0]?.model ?? 'unknown',
              cpuCount: cpus().length,
              totalMemGiB: Number((totalmem() / 1024 ** 3).toFixed(2)),
              bun: process.versions.bun ?? null,
              node: process.versions.node ?? null,
              chromium: browserVersion,
            },
            base: baseTarget.config,
            candidate: candidateTarget.config,
            warmupPairs: warmupCount,
            measuredPairs: roundCount,
            markdownBlockLines: 8,
            markdownBlockChars: MARKDOWN_BLOCK.length,
            summary: summarizeComparison(rounds),
            rounds,
          },
          null,
          2,
        ),
      )
    } finally {
      await browser.close()
    }
  } finally {
    await Promise.all([baseTarget.server.close(), candidateTarget.server.close()])
  }
}

async function runHorizontalOnBrowser(browser: Browser, target: TargetServer): Promise<void> {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(new URL('/inline-selection', target.url).href)
    await page.evaluate(() => document.fonts.ready)
    const passthrough =
      process.env.SINGAPORE_DOM_ENTRY === undefined || process.argv.includes('--passthrough')
    const runs = await page.evaluate(async (flag) => {
      const runner = (await import('/__bench__/browser')) as {
        runHorizontalBench: (passthrough: boolean) => Promise<unknown[]>
      }
      return runner.runHorizontalBench(flag)
    }, passthrough)
    for (const run of runs) console.log(JSON.stringify(run))
  } finally {
    await context.close()
  }
}

async function runSingleMode(): Promise<void> {
  const isHorizontal = process.argv.includes('--horizontal')
  const isLive = process.argv.includes('--live')
  const pluginMode = parseArgValue('--plugin') === 'legacy' ? 'legacy' : 'canonical'
  const recordsCache = isLive ? await buildMarkdownRecordsCache() : new Map<number, Uint8Array>()
  const target = await startTargetServer(
    {
      label: 'candidate',
      root: candidateRoot,
      commit: gitHead(candidateRoot),
      pluginMode,
    },
    recordsCache,
  )

  try {
    const browser = await chromium.launch()
    try {
      if (isHorizontal) {
        await runHorizontalOnBrowser(browser, target)
        return
      }
      const route = isLive ? '/bench-live' : '/inline-selection'
      const scenarios = isLive ? buildLiveScenarios(pluginMode) : buildSyntheticScenarios()
      const results = await runTargetScenarios(browser, target, route, scenarios)
      for (const result of results) console.log(JSON.stringify(result))
    } finally {
      await browser.close()
    }
  } finally {
    await target.server.close()
  }
}

const compareBase = parseArgValue('--compare-base')
if (compareBase) {
  await runCompareMode(compareBase)
} else {
  await runSingleMode()
}
