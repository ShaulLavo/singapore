import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { arch, release, platform } from 'node:os'

function instrument(message) {
  window.__messageCancel = message
  window.__paints = []
  window.trace = { pending: new Set(), calls: [] }
  const original = Worker.prototype.postMessage
  const workers = new WeakMap()
  function observe(worker) {
    const queries = new Map()
    workers.set(worker, queries)
    worker.addEventListener('message', ({ data }) => {
      const item = queries.get(data.id)
      if (!item) return
      item.reply = performance.now()
      item.outcome = data.result?.analysis?.reason ?? data.result?.analysis?.kind ?? 'other'
      queries.delete(data.id)
      window.trace.pending.delete(item)
    })
    return queries
  }
  Worker.prototype.postMessage = function (...args) {
    const { id, payload } = args[0]
    if (payload?.documentId === 'bench/100k-lines.ts' && payload.type === 'queryRange') {
      const queries = workers.get(this) ?? observe(this)
      const item = {
        time: performance.now(),
        size: payload.range.endIndex - payload.range.startIndex,
        queued: window.trace.pending.size,
        flag: Boolean(payload.cancellationBuffer),
      }
      queries.set(id, item)
      window.trace.pending.add(item)
      window.trace.calls.push(item)
    }
    if (payload?.type === 'supersedeRange' || payload?.type === 'supersedeDocument') {
      const item = workers.get(this)?.get(payload.requestId)
      if (item) item.cancel = performance.now()
    }
    return original.apply(this, args)
  }
}

async function sequence() {
  const sc = document.querySelector('[data-demo-large] .editor-virtualized')
  const { calls, pending } = window.trace
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const frame = () => new Promise(requestAnimationFrame)
  function countGroup(ranges, row) {
    let n = 0
    for (const r of ranges) {
      const i = Number(r.startContainer.parentElement?.dataset.editorVirtualRow)
      if (i >= row && i < row + 30 && sc.contains(r.startContainer)) n++
    }
    return n
  }
  function count(row) {
    let n = 0
    for (const [key, ranges] of CSS.highlights) {
      if (!key.includes('-token-')) continue
      n += countGroup(ranges, row)
    }
    return n
  }
  async function burst(start, step, n, delay) {
    const from = calls.length
    for (let i = 1; i <= n; i++) {
      sc.scrollTop = (start + i * step) * 21
      await frame()
      await sleep(delay)
    }
    const sent = calls.slice(from)
    return { sent, pending: pending.size }
  }
  function summarize({ sent, pending }) {
    return {
      posted: sent.length,
      pending,
      large: sent.filter((q) => q.size > 64000).length,
      peak: Math.max(0, ...sent.map((q) => q.queued + 1)),
      messages: sent.filter((q) => q.cancel).length,
      superseded: sent.filter((q) => q.outcome === 'superseded').length,
      completed: sent.filter((q) => q.outcome === 'full').length,
    }
  }
  async function jump(row) {
    const from = calls.length,
      queued = pending.size,
      firstPass = window.__paints.length
    const start = performance.now()
    sc.scrollTop = row * 21
    let mount, firstColors, color, full, units
    while (performance.now() - start < 12000) {
      await frame()
      if (!sc.querySelector('[data-editor-virtual-row="' + (row + 6) + '"]')) continue
      const dt = Math.round(performance.now() - start)
      mount ??= dt
      const colors = count(row)
      firstColors ??= colors
      if (colors > 460) color ??= dt
      const c = window.__coverage()
      units = c.endIndex - c.startIndex
      if (c.full) full ??= dt
      if (color !== undefined && full !== undefined) break
    }
    const pass = window.__paints[firstPass]
    const sent = calls[from]
    return {
      row,
      queued,
      mount,
      firstColors,
      color: color ?? null,
      full: full ?? null,
      units,
      post: sent ? Math.round(sent.time - start) : null,
      reply: sent?.reply ? Math.round(sent.reply - start) : null,
      firstMs: pass?.first,
      extraMs: pass?.extra,
      extraCalls: pass?.calls,
    }
  }
  const warm = await jump(5000)
  await sleep(900)
  const back = await jump(0)
  await sleep(550)
  const short = await burst(0, 60, 45, 30)
  const small = await jump(30000)
  const top = await jump(0)
  await sleep(1000)
  const long = await burst(30000, 700, 34, 18)
  const large = await jump(87000)
  const revisit = await jump(5000)
  await sleep(1500)
  const idle = await jump(97000)
  await sleep(650)
  const last = await jump(0)
  return {
    isolated: crossOriginIsolated,
    shared: typeof SharedArrayBuffer !== 'undefined',
    flagged: calls.filter((q) => q.flag).length,
    requests: calls.length,
    short: summarize(short),
    long: summarize(long),
    warm,
    back,
    small,
    top,
    large,
    revisit,
    idle,
    last,
  }
}

function redirect(aliases, build) {
  for (const a of aliases)
    a.replacement = a.replacement.replace(
      '/packages/editor/dist/',
      '/packages/editor/' + build + '-dist/',
    )
}
async function run(browser, build, mode, round) {
  const headers =
    mode === 'isolated'
      ? {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
        }
      : {}
  const vite = await createServer({
    server: { host: '127.0.0.1', port: 5199, headers },
    logLevel: 'error',
    cacheDir: 'node_modules/.vite-trace-' + build,
    plugins: [
      {
        name: 'trace-editor',
        config(config) {
          redirect(config.resolve.alias, build)
        },
      },
    ],
  })
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } })
  const loaded = []
  page.on('request', (request) => loaded.push(request.url()))
  page.on('pageerror', (e) => console.error(e.message))
  try {
    await vite.listen()
    await page.addInitScript(instrument, mode === 'message')
    await page.goto(vite.resolvedUrls.local[0])
    await page.getByRole('tab', { name: '100k-lines.ts' }).click({ timeout: 12000 })
    await page.waitForFunction(() => window.__coverage?.()?.full && window.trace.calls.length > 0)
    await page.waitForTimeout(3500)
    const active = loaded.filter((url) => url.includes('syntaxViewport.js'))
    if (active.length !== 1 || !active[0].includes('/' + build + '-dist/'))
      throw Error('Unexpected build ' + JSON.stringify(active))
    const stats = await page.evaluate(sequence)
    const isolated = mode === 'isolated'
    if (stats.isolated !== isolated || stats.flagged !== (isolated ? stats.requests : 0))
      throw Error('Isolation mismatch')
    console.log(
      JSON.stringify({
        build,
        mode,
        round,
        chromium: browser.version(),
        os: platform() + ' ' + release() + ' ' + arch(),
        ...stats,
      }),
    )
  } finally {
    await page.close()
    await vite.close()
  }
}
const browser = await chromium.launch()
const arms = [
  'history:default',
  'base:isolated',
  'history:message',
  'base:default',
  'history:isolated',
  'base:message',
]
const selected = process.argv.slice(3)
const order = selected.length ? selected : arms
try {
  for (let i = 0; i < Number(process.argv[2] ?? 1); i++) {
    for (const arm of i % 2 ? order.toReversed() : order) {
      const [build, mode] = arm.split(':')
      await run(browser, build, mode, i + 1)
    }
  }
} finally {
  await browser.close()
}
