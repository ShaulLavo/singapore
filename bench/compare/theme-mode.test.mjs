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

test('worker turn tracker splits yielded turns, excludes idle waits/timers, and keeps lifetime peaks', async () => {
  let clock = 0
  const tracker = createWorkerTurnTracker(() => clock)
  const flushMicrotasks = () => Promise.resolve().then(() => Promise.resolve())

  // Control 1: one uninterrupted 48 ms turn -> 48 ms
  tracker.onRequestStart('parse')
  clock += 48
  tracker.scheduleTurnEnd()
  await flushMicrotasks()
  assert.deepEqual(tracker.snapshot(), {
    maxUninterruptedMs: 48,
    maxUninterruptedTrigger: 'parse',
    runMaxUninterruptedMs: 48,
    runMaxUninterruptedTrigger: 'parse',
  })

  // Control 2: two 24 ms turns separated by yield + 3 ms gap -> 24 ms (not 51 ms)
  tracker.reset(true)
  tracker.onRequestStart('queryRange')
  clock += 24
  let resumed = false
  const resumeYield = tracker.onYield(() => {
    resumed = true
  })
  clock += 3
  resumeYield()
  assert.equal(resumed, true)
  clock += 24
  tracker.scheduleTurnEnd()
  await flushMicrotasks()
  assert.equal(tracker.snapshot().maxUninterruptedMs, 24)

  // Control 3: 100 ms scheduling delay before a 48 ms turn -> 48 ms (not 148 ms)
  tracker.reset(true)
  tracker.onRequestStart('queryRange')
  clock += 10
  const resumeDelayed = tracker.onYield(() => undefined)
  clock += 100
  resumeDelayed()
  clock += 48
  tracker.scheduleTurnEnd()
  await flushMicrotasks()
  assert.equal(tracker.snapshot().maxUninterruptedMs, 48)

  // Control 4: idleFence waiting 100 ms on a yielded parse with a 24 ms continuation -> 24 ms (not 100 ms)
  tracker.reset(true)
  tracker.onRequestStart('parse')
  clock += 8
  const resumeParse = tracker.onYield(() => undefined)
  clock += 2
  tracker.onRequestStart('idleFence')
  let resolveWait
  const pendingWait = tracker.wrapPendingWait(
    () =>
      new Promise((resolve) => {
        resolveWait = resolve
      }),
  )
  tracker.onRequestSyncReturn()
  clock += 100
  resumeParse()
  clock += 24
  resolveWait()
  tracker.scheduleTurnEnd()
  await pendingWait
  tracker.scheduleTurnEnd()
  await flushMicrotasks()
  assert.equal(tracker.snapshot().maxUninterruptedMs, 24)
  assert.equal(tracker.snapshot().maxUninterruptedTrigger, 'parse')

  // Control 5: disposal with 3 ms before a 100 ms timer and 48 ms after -> 48 ms (not 151 ms)
  tracker.reset(true)
  tracker.onRequestStart('disposeDocument')
  clock += 3
  const timerCallback = tracker.wrapTimerCallback(() => {
    clock += 48
  })
  clock += 100
  timerCallback()
  await flushMicrotasks()
  assert.equal(tracker.snapshot().maxUninterruptedMs, 48)
  assert.equal(tracker.snapshot().maxUninterruptedTrigger, 'disposeDocument')

  // Control 6: checkpoint reset clears checkpoint peak while preserving runMaxUninterruptedMs
  tracker.reset(false)
  assert.equal(tracker.snapshot().maxUninterruptedMs, 0)
  assert.equal(tracker.snapshot().runMaxUninterruptedMs, 48)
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
