import { EditorTokenStore, type VscodeTheme } from '@singapore-editor/core'
import { Editor, type EditorPlugin, type EditorViewSnapshot } from '@singapore-editor/dom'
import {
  createHighlightingPlugin,
  createHighlightingService,
  type HighlightingThemeSelection,
} from '@singapore-editor/highlighting'
import type {
  Bench100kRunResult,
  CheckpointMetrics,
  QueryRangeReplyEvidence,
  SourceCopyCounts,
  WorkerProbeApi,
} from './100k-lines-types'
import {
  DARK_IMPORTED_TOKEN_HEXES,
  GITHUB_STYLE_DARK_THEME,
  GITHUB_STYLE_LIGHT_THEME,
  LIGHT_IMPORTED_TOKEN_HEXES,
  hasVisibleHighlightColor,
} from './vscode-theme-fixture.mjs'

type ReadKind = 'range' | 'line' | 'stream' | 'retained'

declare global {
  interface Window {
    __benchPieceTableRead?: (units: number, kind: ReadKind) => void
    __workerProbe?: WorkerProbeApi
    __bench100k?: {
      run: (options: { readonly lines: number }) => Promise<Bench100kRunResult>
    }
  }
}

function buildTypeScriptFixture(lineCount: number): {
  readonly text: string
  readonly lineStarts: readonly number[]
} {
  const blocks: string[] = []
  const lineStarts: number[] = []
  let offset = 0
  for (let line = 0; line < lineCount; line += 1) {
    lineStarts.push(offset)
    const mod = line % 8
    let content: string
    if (mod === 0) content = `// Compute metric bucket ${line} for viewport benchmark.`
    else if (mod === 1)
      content = `export interface MetricRecord${line} { readonly id: number; readonly label: string }`
    else if (mod === 2)
      content = `export function computeMetric${line}(input: MetricRecord${line - 1}, scale = ${line % 97}): number {`
    else if (mod === 3) content = `  const label = "bucket-${line}";`
    else if (mod === 4)
      content = `  const total = input.id * scale + label.length + ${(line % 13) + 1};`
    else if (mod === 5) content = `  if (total > 1024) return total - ${line % 31};`
    else if (mod === 6) content = `  return total + input.label.length;`
    else content = `}`
    const row = `${content}\n`
    blocks.push(row)
    offset += row.length
  }
  return { text: blocks.join(''), lineStarts }
}

function frame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

async function paintedFrames(count = 2): Promise<void> {
  for (let i = 0; i < count; i += 1) await frame()
}

function findVisibleTargetRow(host: HTMLElement, expectedRowText: string): HTMLElement | null {
  const hostRect = host.getBoundingClientRect()
  const rows = host.querySelectorAll<HTMLElement>('.editor-virtualized-row:not([hidden])')
  for (const row of rows) {
    if (!row.textContent?.includes(expectedRowText)) continue
    const rect = row.getBoundingClientRect()
    if (rect.bottom > hostRect.top && rect.top < hostRect.bottom) return row
  }
  return null
}

function isTargetRowThemePainted(
  host: HTMLElement,
  mode: 'dark' | 'light',
  expectedRowText: string,
): boolean {
  const expectedBg = mode === 'dark' ? '#0d1117' : '#ffffff'
  const expectedHexes = mode === 'dark' ? DARK_IMPORTED_TOKEN_HEXES : LIGHT_IMPORTED_TOKEN_HEXES
  const themed = host.querySelector<HTMLElement>(`[data-editor-theme-type="${mode}"]`)
  if (!themed) return false
  if (themed.style.getPropertyValue('--editor-background').trim().toLowerCase() !== expectedBg) {
    return false
  }
  const targetRow = findVisibleTargetRow(host, expectedRowText)
  if (!targetRow) return false
  return hasVisibleHighlightColor(targetRow, expectedHexes)
}

async function waitForCondition(
  predicate: () => boolean,
  label: string,
  timeoutMs = 45_000,
): Promise<void> {
  const started = performance.now()
  while (!predicate()) {
    if (performance.now() - started > timeoutMs) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`)
    }
    await frame()
  }
}

type MainCopyCounter = {
  readonly read: () => SourceCopyCounts
  readonly reset: () => void
  readonly uninstall: () => void
}

function installMainPieceTableReadCounter(): MainCopyCounter {
  let materializedUnits = 0
  let streamedUnits = 0
  let retainedUnits = 0
  const previous = window.__benchPieceTableRead
  window.__benchPieceTableRead = (units: number, kind: ReadKind) => {
    if (kind === 'stream') streamedUnits += units
    else if (kind === 'retained') retainedUnits += units
    else materializedUnits += units
  }
  return {
    read: () => ({ materializedUnits, streamedUnits, retainedUnits }),
    reset: () => {
      materializedUnits = 0
      streamedUnits = 0
      retainedUnits = 0
    },
    uninstall: () => {
      window.__benchPieceTableRead = previous
    },
  }
}

type ViewObserver = {
  readonly plugin: EditorPlugin
  readonly inspectTokens: () => { readonly tokenCount: number; readonly tokenBackingBytes: number }
  readonly textVersion: () => number
}

function createViewObserverPlugin(): ViewObserver {
  let readSnapshot: (() => EditorViewSnapshot) | null = null
  const plugin: EditorPlugin = {
    name: 'bench-view-observer',
    activate(context) {
      return context.registerViewContribution({
        createContribution(viewContext) {
          readSnapshot = () => viewContext.getSnapshot()
          return {
            update: () => undefined,
            dispose: () => {
              readSnapshot = null
            },
          }
        },
      })
    },
  }
  return {
    plugin,
    inspectTokens: () => {
      const store = readSnapshot?.().tokens
      if (!store) return { tokenCount: 0, tokenBackingBytes: 0 }
      const retention = EditorTokenStore.inspectRetention([store])
      return { tokenCount: retention.tokenCount, tokenBackingBytes: retention.backingBytes }
    },
    textVersion: () => readSnapshot?.().textVersion ?? -1,
  }
}

function createThemeController(initial: HighlightingThemeSelection) {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    source: {
      current: () => current,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    },
    set(next: HighlightingThemeSelection) {
      current = next
      for (const listener of listeners) listener()
    },
  }
}

function getWorkerProbe(): WorkerProbeApi {
  if (!window.__workerProbe) {
    throw new Error('Missing window.__workerProbe init script')
  }
  return window.__workerProbe
}

type RunPeaks = {
  rpcMs: number
  rpcType: string | null
  uninterruptedMs: number
  uninterruptedTrigger: string | null
}

function updatePeaks(
  peaks: RunPeaks,
  metrics: Awaited<ReturnType<WorkerProbeApi['snapshotMetrics']>>,
): void {
  if (metrics.maxRpcMs > peaks.rpcMs) {
    peaks.rpcMs = metrics.maxRpcMs
    peaks.rpcType = metrics.maxRpcType
  }
  if (metrics.maxUninterruptedWorkerMs > peaks.uninterruptedMs) {
    peaks.uninterruptedMs = metrics.maxUninterruptedWorkerMs
    peaks.uninterruptedTrigger = metrics.maxUninterruptedWorkerTrigger
  }
}

function matchRangeReply(
  replies: readonly QueryRangeReplyEvidence[],
  targetOffset: number | undefined,
  minSnapshotVersion: number | undefined,
): QueryRangeReplyEvidence | null {
  let matched: QueryRangeReplyEvidence | null = null
  for (const reply of replies) {
    if (
      targetOffset !== undefined &&
      (reply.rangeStart > targetOffset || reply.rangeEnd <= targetOffset)
    ) {
      continue
    }
    if (minSnapshotVersion !== undefined && reply.snapshotVersion < minSnapshotVersion) {
      continue
    }
    if (!matched || reply.snapshotVersion >= matched.snapshotVersion) {
      matched = reply
    }
  }
  return matched
}

async function settleAndCaptureCheckpoint(input: {
  readonly editor: Editor
  readonly host: HTMLElement
  readonly observer: ViewObserver
  readonly label: string
  readonly themeMode: 'dark' | 'light'
  readonly expectedRowText: string
  readonly targetOffset?: number
  readonly minTextVersion?: number
  readonly minSnapshotVersion?: number
  readonly expectedSyntaxError?: 'none' | 'error'
  readonly probe: WorkerProbeApi
  readonly copyCounter: MainCopyCounter
  readonly peaks: RunPeaks
}): Promise<CheckpointMetrics> {
  const {
    editor,
    host,
    observer,
    label,
    themeMode,
    expectedRowText,
    targetOffset,
    minTextVersion,
    minSnapshotVersion,
    expectedSyntaxError,
    probe,
    copyCounter,
    peaks,
  } = input
  await probe.inspectRetention({ requireLiveWorker: true })
  await paintedFrames(2)
  await waitForCondition(
    () =>
      editor.getState().syntaxStatus === 'ready' &&
      isTargetRowThemePainted(host, themeMode, expectedRowText) &&
      (minTextVersion === undefined || observer.textVersion() >= minTextVersion),
    label,
  )
  const retention = await probe.inspectRetention({ requireLiveWorker: true })
  const workerMetrics = await probe.snapshotMetrics()
  updatePeaks(peaks, workerMetrics)
  const matched = matchRangeReply(workerMetrics.queryRangeReplies, targetOffset, minSnapshotVersion)
  if (expectedSyntaxError !== undefined && !matched) {
    throw new Error(
      `Checkpoint "${label}" found no matching queryRange reply for offset=${String(targetOffset)} minSnapshotVersion=${String(minSnapshotVersion)}`,
    )
  }
  if (expectedSyntaxError === 'none' && matched!.errorCount !== 0) {
    throw new Error(
      `Checkpoint "${label}" expected 0 syntax errors on snapshot ${matched!.snapshotVersion}, got ${matched!.errorCount}`,
    )
  }
  if (expectedSyntaxError === 'error' && matched!.errorCount <= 0) {
    throw new Error(
      `Checkpoint "${label}" expected >0 syntax errors on snapshot ${matched!.snapshotVersion}, got ${matched!.errorCount}`,
    )
  }
  const tokens = observer.inspectTokens()
  if (tokens.tokenCount <= 0) {
    throw new Error(`Checkpoint "${label}" retained 0 main-thread tokens`)
  }
  return {
    retention,
    tokenCount: tokens.tokenCount,
    tokenBackingBytes: tokens.tokenBackingBytes,
    mainSourceReads: copyCounter.read(),
    workerSourceReads: workerMetrics.workerSourceReads,
    wireSentUnits: workerMetrics.sentUnits,
    maxWorkerRpcMs: workerMetrics.maxRpcMs,
    maxUninterruptedWorkerMs: workerMetrics.maxUninterruptedWorkerMs,
    maxUninterruptedWorkerTrigger: workerMetrics.maxUninterruptedWorkerTrigger,
    matchedSnapshotVersion: matched?.snapshotVersion ?? null,
    matchedRange: matched ? [matched.rangeStart, matched.rangeEnd] : null,
    syntaxErrorCount: matched?.errorCount ?? null,
    workerRpcs: workerMetrics.samples,
  }
}

async function openAndWaitFirstThemedPaint(input: {
  readonly host: HTMLElement
  readonly service: ReturnType<typeof createHighlightingService>
  readonly themeSource: ReturnType<typeof createThemeController>['source']
  readonly text: string
  readonly probe: WorkerProbeApi
  readonly copyCounter: MainCopyCounter
  readonly peaks: RunPeaks
}): Promise<{
  readonly editor: Editor
  readonly observer: ViewObserver
  readonly firstPaintMs: number
  readonly mainReads: SourceCopyCounts
  readonly workerReads: SourceCopyCounts
  readonly wireSentUnits: number
}> {
  const { host, service, themeSource, text, probe, copyCounter, peaks } = input
  host.replaceChildren()
  const observer = createViewObserverPlugin()
  copyCounter.reset()
  await probe.resetMetrics()
  const started = performance.now()
  const editor = new Editor(host, {
    plugins: [createHighlightingPlugin({ service, theme: themeSource }), observer.plugin],
    fontSize: 14,
    fontFamily: 'monospace',
    lineHeight: 20,
  })
  editor.setText(text, { languageId: 'typescript' })
  await waitForCondition(
    () =>
      editor.getState().initialHighlightStatus === 'painted' &&
      isTargetRowThemePainted(host, 'dark', 'export interface MetricRecord1'),
    'initial themed paint',
  )
  await frame()
  const firstPaintMs = performance.now() - started
  const cutoffEpochMs = performance.timeOrigin + performance.now()
  const mainReads = copyCounter.read()
  const workerMetrics = await probe.snapshotMetrics({ cutoffEpochMs })
  updatePeaks(peaks, workerMetrics)
  return {
    editor,
    observer,
    firstPaintMs,
    mainReads,
    workerReads: workerMetrics.workerSourceReads,
    wireSentUnits: workerMetrics.sentUnits,
  }
}

async function runSteadyStateScroll(input: {
  readonly editor: Editor
  readonly host: HTMLElement
  readonly observer: ViewObserver
  readonly startOffset: number
  readonly probe: WorkerProbeApi
  readonly copyCounter: MainCopyCounter
  readonly peaks: RunPeaks
}): Promise<CheckpointMetrics> {
  const { editor, host, observer, startOffset, probe, copyCounter, peaks } = input
  editor.setSelection(startOffset, startOffset, { reveal: true })
  await settleAndCaptureCheckpoint({
    editor,
    host,
    observer,
    label: 'scroll start highlights',
    themeMode: 'dark',
    expectedRowText: 'export function computeMetric9994',
    targetOffset: startOffset,
    probe,
    copyCounter,
    peaks,
  })
  copyCounter.reset()
  await probe.resetMetrics()
  const baseTop = editor.getScrollPosition().top
  let previousTop = baseTop
  for (let step = 1; step <= 30; step += 1) {
    const targetTop = baseTop + step * 3_000
    editor.setScrollPosition({ top: targetTop })
    await paintedFrames(2)
    const currentTop = editor.getScrollPosition().top
    if (currentTop <= previousTop) {
      throw new Error(
        `Steady-state scroll stalled at step ${step}: previousTop=${previousTop}, currentTop=${currentTop}`,
      )
    }
    previousTop = currentTop
  }
  if (previousTop - baseTop < 30 * 2_000) {
    throw new Error(`Steady-state scroll moved too little: ${previousTop - baseTop}px`)
  }
  return settleAndCaptureCheckpoint({
    editor,
    host,
    observer,
    label: 'steady-state scroll highlights',
    themeMode: 'dark',
    expectedRowText: 'export function computeMetric',
    probe,
    copyCounter,
    peaks,
  })
}

async function runBench100k(options: { readonly lines: number }): Promise<Bench100kRunResult> {
  const host = document.querySelector<HTMLElement>('#editor')
  if (!host) throw new Error('Missing #editor host element')
  if (options.lines < 100_000) {
    throw new RangeError('Benchmark workload requires at least 100,000 lines')
  }
  const probe = getWorkerProbe()
  const fixture = buildTypeScriptFixture(options.lines)
  const copyCounter = installMainPieceTableReadCounter()
  const themeController = createThemeController({ format: 'vscode', id: 'github-style-dark' })
  const service = createHighlightingService({
    resolveTheme: async (id: string): Promise<VscodeTheme> =>
      id === 'github-style-light'
        ? (GITHUB_STYLE_LIGHT_THEME as VscodeTheme)
        : (GITHUB_STYLE_DARK_THEME as VscodeTheme),
  })
  const peaks: RunPeaks = {
    rpcMs: 0,
    rpcType: null,
    uninterruptedMs: 0,
    uninterruptedTrigger: null,
  }
  let activeEditor: Editor | null = null

  try {
    // 1. Cold open
    const cold = await openAndWaitFirstThemedPaint({
      host,
      service,
      themeSource: themeController.source,
      text: fixture.text,
      probe,
      copyCounter,
      peaks,
    })
    activeEditor = cold.editor
    await probe.inspectRetention({ requireLiveWorker: true })
    cold.editor.dispose()
    activeEditor = null
    host.replaceChildren()
    await paintedFrames(2)

    // 2. Warm open (same service + live worker + warm TypeScript grammar + compiled theme)
    const warm = await openAndWaitFirstThemedPaint({
      host,
      service,
      themeSource: themeController.source,
      text: fixture.text,
      probe,
      copyCounter,
      peaks,
    })
    activeEditor = warm.editor
    const capture = (
      label: string,
      expectedRowText: string,
      extra?: {
        readonly themeMode?: 'dark' | 'light'
        readonly targetOffset?: number
        readonly minTextVersion?: number
        readonly minSnapshotVersion?: number
        readonly expectedSyntaxError?: 'none' | 'error'
      },
    ) =>
      settleAndCaptureCheckpoint({
        editor: warm.editor,
        host,
        observer: warm.observer,
        label,
        themeMode: extra?.themeMode ?? 'dark',
        expectedRowText,
        targetOffset: extra?.targetOffset,
        minTextVersion: extra?.minTextVersion,
        minSnapshotVersion: extra?.minSnapshotVersion,
        expectedSyntaxError: extra?.expectedSyntaxError,
        probe,
        copyCounter,
        peaks,
      })
    const openCheckpoint = await capture('warm settled syntax', 'export interface MetricRecord1', {
      targetOffset: 0,
    })

    // 3. Jump to line ~50,000 (0-based line 49,994: export function computeMetric49994)
    const offset50k = fixture.lineStarts[49_994]!
    copyCounter.reset()
    await probe.resetMetrics()
    warm.editor.setSelection(offset50k, offset50k, { reveal: true })
    const jump50k = await capture('jump 50k highlights', 'export function computeMetric49994', {
      targetOffset: offset50k,
    })

    // 4. Jump to last block (~line 100,000: export function computeMetric{lastBlockLine + 2})
    const lastBlockLine = Math.floor((options.lines - 1) / 8) * 8
    const offsetEnd = fixture.lineStarts[lastBlockLine + 2]!
    copyCounter.reset()
    await probe.resetMetrics()
    warm.editor.setSelection(offsetEnd, offsetEnd, { reveal: true })
    const jump100k = await capture(
      'jump 100k highlights',
      `export function computeMetric${lastBlockLine + 2}`,
      { targetOffset: offsetEnd },
    )

    // 5. Steady-state scrolling (30 steps of +3,000px starting from line ~10,000)
    const scrollCheckpoint = await runSteadyStateScroll({
      editor: warm.editor,
      host,
      observer: warm.observer,
      startOffset: fixture.lineStarts[9_994]!,
      probe,
      copyCounter,
      peaks,
    })

    // 6. Edit at line 50,000: clean -> unfinished statement (hasError) -> closing tokens (clean)
    copyCounter.reset()
    await probe.resetMetrics()
    warm.editor.setSelection(offset50k, offset50k, { reveal: true })
    const preEdit = await capture('pre-edit 50k clean', 'export function computeMetric49994', {
      targetOffset: offset50k,
      expectedSyntaxError: 'none',
    })
    const versionBeforeError = warm.observer.textVersion()
    const preEditSnapshot = preEdit.matchedSnapshotVersion!
    copyCounter.reset()
    await probe.resetMetrics()
    const unfinished = 'const unfinished = '
    warm.editor.edit({ from: offset50k, to: offset50k, text: unfinished })
    const editError = await capture('post-error-edit highlights', 'const unfinished =', {
      targetOffset: offset50k,
      minTextVersion: versionBeforeError + 1,
      minSnapshotVersion: preEditSnapshot + 1,
      expectedSyntaxError: 'error',
    })

    const versionBeforeClose = warm.observer.textVersion()
    const errorSnapshot = editError.matchedSnapshotVersion!
    copyCounter.reset()
    await probe.resetMetrics()
    const closing = '42;\n'
    warm.editor.edit({
      from: offset50k + unfinished.length,
      to: offset50k + unfinished.length,
      text: closing,
    })
    const editClosed = await capture('post-close-edit highlights', 'const unfinished = 42;', {
      targetOffset: offset50k,
      minTextVersion: versionBeforeClose + 1,
      minSnapshotVersion: errorSnapshot + 1,
      expectedSyntaxError: 'none',
    })

    // 7. Theme switch (github-style-dark -> github-style-light; enforce light token colors + 0 parse/edit RPCs)
    copyCounter.reset()
    await probe.resetMetrics()
    const switchStarted = performance.now()
    themeController.set({ format: 'vscode', id: 'github-style-light' })
    await waitForCondition(
      () => isTargetRowThemePainted(host, 'light', 'const unfinished = 42;'),
      'github-style-light token and chrome paint',
    )
    await frame()
    const themeSwitchMs = performance.now() - switchStarted
    const themeSwitch = await capture('theme-switch settled highlights', 'const unfinished = 42;', {
      themeMode: 'light',
      targetOffset: offset50k,
    })
    const settledSwitchMetrics = await probe.snapshotMetrics()
    if (settledSwitchMetrics.parseOrEditRpcs !== 0) {
      throw new Error(
        `Theme switch triggered ${settledSwitchMetrics.parseOrEditRpcs} parse/edit RPCs; expected 0`,
      )
    }

    // 8. Disposal retention check (service worker stays alive, document trees/snapshots must drop to 0)
    warm.editor.dispose()
    activeEditor = null
    host.replaceChildren()
    await paintedFrames(2)
    const afterDispose = await probe.inspectRetention({ requireLiveWorker: true })
    if (
      afterDispose.totalTrees !== 0 ||
      afterDispose.documentCount !== 0 ||
      afterDispose.snapshotCount !== 0
    ) {
      throw new Error(`Leaked worker retention after dispose: ${JSON.stringify(afterDispose)}`)
    }

    return {
      lines: options.lines,
      length: fixture.text.length,
      coldFirstPaintMs: cold.firstPaintMs,
      warmFirstPaintMs: warm.firstPaintMs,
      coldMainMaterializedBeforeFirstPaint: cold.mainReads.materializedUnits,
      coldMainStreamedOrRetainedBeforeFirstPaint:
        cold.mainReads.streamedUnits + cold.mainReads.retainedUnits,
      coldWorkerMaterializedBeforeFirstPaint: cold.workerReads.materializedUnits,
      coldWireSentBeforeFirstPaint: cold.wireSentUnits,
      warmMainMaterializedBeforeFirstPaint: warm.mainReads.materializedUnits,
      warmMainStreamedOrRetainedBeforeFirstPaint:
        warm.mainReads.streamedUnits + warm.mainReads.retainedUnits,
      warmWorkerMaterializedBeforeFirstPaint: warm.workerReads.materializedUnits,
      warmWireSentBeforeFirstPaint: warm.wireSentUnits,
      steadyStateScrollMainMaterializedUnits: scrollCheckpoint.mainSourceReads.materializedUnits,
      steadyStateScrollWorkerMaterializedUnits:
        scrollCheckpoint.workerSourceReads.materializedUnits,
      steadyStateScrollWireSentUnits: scrollCheckpoint.wireSentUnits,
      longestWorkerRpcMs: peaks.rpcMs,
      longestWorkerRpcType: peaks.rpcType,
      longestUninterruptedWorkerMs: peaks.uninterruptedMs,
      longestUninterruptedWorkerTrigger: peaks.uninterruptedTrigger,
      themeSwitchMs,
      themeSwitchParseOrEditRpcs: settledSwitchMetrics.parseOrEditRpcs,
      checkpoints: {
        open: openCheckpoint,
        jump50k,
        jump100k,
        scroll: scrollCheckpoint,
        editError,
        editClosed,
        themeSwitch,
      },
      afterDispose,
    }
  } finally {
    activeEditor?.dispose()
    await service.dispose()
    copyCounter.uninstall()
  }
}

window.__bench100k = { run: runBench100k }
