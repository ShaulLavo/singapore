import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DARK_IMPORTED_TOKEN_HEXES,
  GITHUB_STYLE_DARK_THEME,
  GITHUB_STYLE_LIGHT_THEME,
  LIGHT_IMPORTED_TOKEN_HEXES,
  hasVisibleHighlightColor,
  normalizeColorToHex,
} from '../vscode-theme-fixture.mjs'
import { createTimestampedReadLog, createWorkerTurnTracker } from '../worker-turn-probe.mjs'

const compareDir = dirname(fileURLToPath(import.meta.url))
const runPath = resolve(compareDir, 'run.mjs')

test('run.mjs rejects unknown --theme values and non-singapore --theme vscode', () => {
  const unknown = spawnSync(process.execPath, [runPath, '--theme', 'monokai'], {
    cwd: compareDir,
    encoding: 'utf8',
  })
  assert.notEqual(unknown.status, 0)
  assert.match(unknown.stderr, /RangeError/)

  const multiEditor = spawnSync(
    process.execPath,
    [runPath, '--theme', 'vscode', '--editors', 'singapore,monaco'],
    {
      cwd: compareDir,
      encoding: 'utf8',
    },
  )
  assert.notEqual(multiEditor.status, 0)
  assert.match(multiEditor.stderr, /RangeError/)
})

test('imported highlight color verification distinguishes dark, light, and fallback styles', () => {
  assert.equal(normalizeColorToHex('rgb(255, 123, 114)'), '#ff7b72')
  assert.equal(normalizeColorToHex('#CF222EFF'), '#cf222e')
  assert.equal(normalizeColorToHex('var(--editor-token-keyword)'), null)

  const nodeInHost = {}
  const outsideNode = {}
  const host = { contains: (node) => node === nodeInHost }
  const doc = {
    styleSheets: [
      {
        cssRules: [
          {
            selectorText: '::highlight(editor-shared-token-1)',
            style: { color: 'rgb(255, 123, 114)' },
          },
          {
            selectorText: '::highlight(editor-shared-token-2)',
            style: { color: 'rgb(0, 128, 255)' },
          },
        ],
      },
    ],
    adoptedStyleSheets: [
      {
        cssRules: [
          {
            selectorText: '::highlight(editor-shared-token-3)',
            style: { color: '#cf222e' },
          },
        ],
      },
    ],
  }

  const darkRegistry = new Map([['editor-shared-token-1', [{ startContainer: nodeInHost }]]])
  assert.equal(hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES, doc, darkRegistry), true)
  assert.equal(hasVisibleHighlightColor(host, LIGHT_IMPORTED_TOKEN_HEXES, doc, darkRegistry), false)

  const fallbackRegistry = new Map([['editor-shared-token-2', [{ startContainer: nodeInHost }]]])
  assert.equal(
    hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES, doc, fallbackRegistry),
    false,
  )

  const outsideRegistry = new Map([['editor-shared-token-1', [{ startContainer: outsideNode }]]])
  assert.equal(
    hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES, doc, outsideRegistry),
    false,
  )

  const lightRegistry = new Map([['editor-shared-token-3', [{ startContainer: nodeInHost }]]])
  assert.equal(hasVisibleHighlightColor(host, LIGHT_IMPORTED_TOKEN_HEXES, doc, lightRegistry), true)
  assert.equal(hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES, doc, lightRegistry), false)
  assert.notEqual(GITHUB_STYLE_DARK_THEME.name, GITHUB_STYLE_LIGHT_THEME.name)
})

test('worker turn tracker splits yielded turns, excludes idle waits/timers, and measures full continuations', async () => {
  let clock = 0
  const tracker = createWorkerTurnTracker(() => clock)
  const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  }

  const runMessage = (type, execute) => {
    tracker.onRequestStart(type)
    const promise = execute()
    tracker.onRequestSyncReturn()
    return promise.finally(() => {
      tracker.onRequestEnd()
    })
  }

  // Control 1: one uninterrupted 48 ms turn -> 48 ms
  await runMessage('parse', async () => {
    clock += 48
  })
  assert.deepEqual(tracker.snapshot(), {
    maxUninterruptedMs: 48,
    maxUninterruptedTrigger: 'parse',
    runMaxUninterruptedMs: 48,
    runMaxUninterruptedTrigger: 'parse',
  })

  // Control 2: two 24 ms turns separated by yield + 3 ms gap -> 24 ms (not 51 ms)
  tracker.reset(true)
  let resumeYield
  const yieldReq = runMessage('queryRange', async () => {
    clock += 24
    await new Promise((resolve) => {
      resumeYield = tracker.onYield(resolve)
    })
    clock += 24
  })
  clock += 3
  resumeYield()
  await yieldReq
  assert.equal(tracker.snapshot().maxUninterruptedMs, 24)

  // Control 3: 100 ms scheduling delay before a 48 ms turn -> 48 ms (not 148 ms)
  tracker.reset(true)
  let resumeDelayed
  const delayedReq = runMessage('queryRange', async () => {
    clock += 10
    await new Promise((resolve) => {
      resumeDelayed = tracker.onYield(resolve)
    })
    clock += 48
  })
  clock += 100
  resumeDelayed()
  await delayedReq
  assert.equal(tracker.snapshot().maxUninterruptedMs, 48)

  // Control 4: real disposal chain (releaseDocument -> waitForQuiet -> setTimeout(resolve) -> 48 ms disposeLayer)
  // Must exclude the 100 ms timer wait and measure the full 48 ms continuation across multiple promise hops.
  tracker.reset(true)
  const scheduledTimers = new Map()
  let nextTimerId = 1
  const timers = tracker.createTimerWrappers(
    (fn) => {
      const id = nextTimerId++
      scheduledTimers.set(id, fn)
      return id
    },
    (id) => {
      scheduledTimers.delete(id)
    },
  )
  let requestsReceived = 0
  const releaseQuietRound = () =>
    new Promise((resolve) => {
      timers.setTimeout(resolve, 20)
    })
  const waitForQuiet = async () => {
    for (let waited = 0; waited < 10; waited += 1) {
      const before = requestsReceived
      await releaseQuietRound()
      if (requestsReceived === before) return
    }
  }
  const disposeReq = runMessage('disposeDocument', async () => {
    requestsReceived += 1
    clock += 3
    await waitForQuiet()
    clock += 48
  })
  await flushMicrotasks()
  assert.equal(scheduledTimers.size, 1)
  // A quick source request arrives during round 1 of waitForQuiet, triggering a second quiet round.
  clock += 40
  await runMessage('source', async () => {
    requestsReceived += 1
    clock += 2
  })
  clock += 60
  const [round1Id, round1Fn] = Array.from(scheduledTimers.entries())[0]
  scheduledTimers.delete(round1Id)
  round1Fn()
  await flushMicrotasks()
  assert.equal(scheduledTimers.size, 1)
  clock += 100
  const [round2Id, round2Fn] = Array.from(scheduledTimers.entries())[0]
  scheduledTimers.delete(round2Id)
  round2Fn()
  await disposeReq
  assert.equal(tracker.snapshot().maxUninterruptedMs, 48)
  assert.equal(tracker.snapshot().maxUninterruptedTrigger, 'disposeDocument')

  // Control 5: yielded parse + idleFence (awaitAllWorkerTasks) excludes 100 ms idle wait
  // and measures contiguous 50 ms parse + 26 ms retention/response as one 76 ms turn.
  tracker.reset(true)
  const activeWorkerTasks = new Set()
  let resumeParse
  const parseTask = (async () => {
    clock += 8
    await new Promise((resolve) => {
      resumeParse = tracker.onYield(resolve)
    })
    clock += 50
  })()
  activeWorkerTasks.add(parseTask)
  const parseMsg = runMessage('parse', async () => parseTask)
  clock += 2
  const idleFenceMsg = runMessage('idleFence', async () => {
    const tasks = Array.from(activeWorkerTasks)
    await tracker.wrapPendingWait(tasks, () => Promise.allSettled(tasks).then(() => undefined))
    clock += 26
  })
  await flushMicrotasks()
  clock += 100
  resumeParse()
  await Promise.all([parseMsg, idleFenceMsg])
  assert.equal(tracker.snapshot().maxUninterruptedMs, 76)

  // Control 6: two yielded parses + idleFence waiting on both pauses after parse1 (50 ms)
  // while parse2 stays yielded for 100 ms, then measures parse2 (30 ms) + idleFence (26 ms) = 56 ms.
  tracker.reset(true)
  let resumeP1
  let resumeP2
  const p1Task = (async () => {
    clock += 5
    await new Promise((resolve) => {
      resumeP1 = tracker.onYield(resolve)
    })
    clock += 50
  })()
  const p1Msg = runMessage('parse', async () => p1Task)
  const p2Task = (async () => {
    clock += 5
    await new Promise((resolve) => {
      resumeP2 = tracker.onYield(resolve)
    })
    clock += 30
  })()
  const p2Msg = runMessage('parse', async () => p2Task)
  const fenceBothMsg = runMessage('idleFence', async () => {
    const tasks = [p1Task, p2Task]
    await tracker.wrapPendingWait(tasks, () => Promise.allSettled(tasks).then(() => undefined))
    clock += 26
  })
  await flushMicrotasks()
  clock += 100
  resumeP1()
  await p1Msg
  await flushMicrotasks()
  assert.equal(tracker.snapshot().maxUninterruptedMs, 50)
  clock += 100
  resumeP2()
  await Promise.all([p2Msg, fenceBothMsg])
  assert.equal(tracker.snapshot().maxUninterruptedMs, 56)

  // Control 7: separate runtime barrier unblocks immediately when its own task finishes even while
  // another runtime stays yielded (50 ms parseB + 10 ms disposeB detach = 60 ms, excludes 100 ms wait).
  tracker.reset(true)
  let resumeA
  let resumeB
  const taskA = (async () => {
    await new Promise((resolve) => {
      resumeA = tracker.onYield(resolve)
    })
    clock += 5
  })()
  const msgA = runMessage('parse', async () => taskA)
  const taskB = (async () => {
    await new Promise((resolve) => {
      resumeB = tracker.onYield(resolve)
    })
    clock += 50
  })()
  const msgB = runMessage('parse', async () => taskB)
  const disposeB = runMessage('disposeDocument', async () => {
    await tracker.wrapPendingWait([taskB], () => Promise.allSettled([taskB]).then(() => undefined))
    clock += 10
    await releaseQuietRound()
    clock += 42
  })
  await flushMicrotasks()
  clock += 100
  resumeB()
  await msgB
  await flushMicrotasks()
  assert.equal(tracker.snapshot().maxUninterruptedMs, 60)
  clock += 100
  const [disposeTimerId, disposeTimerFn] = Array.from(scheduledTimers.entries())[0]
  scheduledTimers.delete(disposeTimerId)
  disposeTimerFn()
  await disposeB
  resumeA()
  await msgA
  assert.equal(tracker.snapshot().maxUninterruptedMs, 60)

  // Control 8: clearTimeout cancels tracked timer without leaking wait count, and nested async I/O
  // (e.g. instantiateStreaming(fetch())) stays paused until both complete.
  tracker.reset(true)
  let resolveFetch
  let resolveWasm
  const ioReq = runMessage('parse', async () => {
    const cancelId = timers.setTimeout(() => undefined, 50)
    timers.clearTimeout(cancelId)
    clock += 12
    const fetchP = tracker.wrapAsyncIo(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )
    const wasmP = tracker.wrapAsyncIo(
      () =>
        new Promise((resolve) => {
          resolveWasm = resolve
        }),
    )
    await Promise.all([fetchP, wasmP])
    clock += 18
  })
  clock += 90
  resolveFetch('bytes')
  await flushMicrotasks()
  clock += 90
  resolveWasm('module')
  await ioReq
  assert.equal(tracker.snapshot().maxUninterruptedMs, 18)

  // Control 9: checkpoint reset clears checkpoint peak while preserving runMaxUninterruptedMs
  tracker.reset(false)
  assert.equal(tracker.snapshot().maxUninterruptedMs, 0)
  assert.equal(tracker.snapshot().runMaxUninterruptedMs, 18)
})

test('timestamped read log applies first-paint cutoff accurately', () => {
  let epoch = 1_000
  const log = createTimestampedReadLog(() => epoch)
  log.record(100, 'range')
  epoch = 1_050
  log.record(250, 'line')
  log.record(500, 'stream')
  epoch = 1_100
  log.record(4_000, 'range')
  log.record(200, 'retained')

  assert.deepEqual(log.sumThrough(1_050), {
    materializedUnits: 350,
    streamedUnits: 500,
    retainedUnits: 0,
  })
  assert.deepEqual(log.sumThrough(undefined), {
    materializedUnits: 4_350,
    streamedUnits: 500,
    retainedUnits: 200,
  })
})

test('compare provenance and run freshness hashes include the shared theme fixture', async () => {
  const provenance = await readFile(resolve(compareDir, 'provenance.mjs'), 'utf8')
  const run = await readFile(resolve(compareDir, 'run.mjs'), 'utf8')
  assert.ok(provenance.includes("'../vscode-theme-fixture.mjs'"))
  assert.ok(run.includes("'../vscode-theme-fixture.mjs'"))
})

test('100k-lines normalizes post-cutover scopeCompat retention and requires highlight.documentCount', async () => {
  const harness = await readFile(resolve(compareDir, '..', '100k-lines.ts'), 'utf8')
  assert.ok(harness.includes("id.endsWith('/packages/tree-sitter/src/treeSitter/scopeCompat.ts')"))
  assert.ok(harness.includes('documentCount: 0,'))
  assert.ok(
    harness.includes(
      "requireFiniteNonNegativeInt(\n          highlight,\n          'documentCount',\n          'highlight retention',\n        )",
    ),
  )
  assert.equal(harness.includes('highlight.documentCount !== undefined'), false)
})
