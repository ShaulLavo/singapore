import { createEditorTextBuffer, EditorTokenStore, type VscodeTheme } from '@singapore-editor/core'
import { Editor, type EditorPlugin, type EditorViewSnapshot } from '@singapore-editor/dom'
import {
  createHighlightingPlugin,
  createHighlightingService,
  type HighlightingThemeSelection,
} from '@singapore-editor/highlighting'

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

type WorkerProbeApi = {
  readonly resetMetrics: () => void
  readonly snapshotMetrics: () => {
    readonly sentUnits: number
    readonly parseOrEditRpcs: number
    readonly maxRpcMs: number
    readonly maxRpcType: string | null
    readonly maxPhaseMs: number
    readonly maxPhaseName: string | null
    readonly samples: readonly WorkerTimingSample[]
  }
  readonly inspectRetention: () => Promise<WorkerRetentionSummary>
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

declare global {
  interface Window {
    __workerProbe?: WorkerProbeApi
    __bench100k?: {
      run: (options: {
        readonly lines: number
        readonly themeMode: 'vscode' | 'palette'
      }) => Promise<Bench100kRunResult>
    }
  }
}

const GITHUB_DARK_VSCODE: VscodeTheme = {
  name: 'bench-github-dark',
  type: 'dark',
  colors: {
    'editor.background': '#0d1117',
    'editor.foreground': '#e6edf3',
    'editor.lineHighlightBackground': '#161b22',
    'editor.selectionBackground': '#264f78',
    'editorLineNumber.foreground': '#6e7681',
    'editorCursor.foreground': '#58a6ff',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#8b949e' } },
    { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#ff7b72' } },
    { scope: ['entity.name.type', 'support.type'], settings: { foreground: '#ffa657' } },
    { scope: ['entity.name.function', 'support.function'], settings: { foreground: '#d2a8ff' } },
    { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#a5d6ff' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: '#79c0ff' } },
    {
      scope: ['variable', 'variable.other', 'variable.parameter'],
      settings: { foreground: '#e6edf3' },
    },
    { scope: ['keyword.operator', 'punctuation'], settings: { foreground: '#c9d1d9' } },
  ],
}

const GITHUB_LIGHT_VSCODE: VscodeTheme = {
  name: 'bench-github-light',
  type: 'light',
  colors: {
    'editor.background': '#ffffff',
    'editor.foreground': '#1f2328',
    'editor.lineHighlightBackground': '#f6f8fa',
    'editor.selectionBackground': '#b6e3ff',
    'editorLineNumber.foreground': '#8c959f',
    'editorCursor.foreground': '#0969da',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#57606a' } },
    { scope: ['keyword', 'storage', 'storage.type'], settings: { foreground: '#cf222e' } },
    { scope: ['entity.name.type', 'support.type'], settings: { foreground: '#953800' } },
    { scope: ['entity.name.function', 'support.function'], settings: { foreground: '#8250df' } },
    { scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#0a3069' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: '#0550ae' } },
    {
      scope: ['variable', 'variable.other', 'variable.parameter'],
      settings: { foreground: '#1f2328' },
    },
    { scope: ['keyword.operator', 'punctuation'], settings: { foreground: '#24292f' } },
  ],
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

function hasVisibleSharedHighlights(host: HTMLElement): boolean {
  const highlights = (
    globalThis.CSS as { highlights?: Iterable<[string, Iterable<AbstractRange>]> } | undefined
  )?.highlights
  if (!highlights) return false
  for (const [name, ranges] of highlights) {
    if (!name.startsWith('editor-shared-token-')) continue
    for (const range of ranges) {
      if (host.contains(range.startContainer)) return true
    }
  }
  return false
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

type CopyCounter = {
  readonly read: () => number
  readonly reset: () => void
  readonly uninstall: () => void
}

function installPieceTableCopyCounter(): CopyCounter {
  const sample = createEditorTextBuffer('seed\n').getTextSnapshot()
  const proto = Object.getPrototypeOf(sample) as Record<string, unknown>
  let copiedUnits = 0
  const originals = new Map<string, (...args: unknown[]) => unknown>()
  const methods = ['getText', 'readRange', 'getLine'] as const
  for (const method of methods) {
    const fn = proto[method]
    if (typeof fn !== 'function') continue
    const original = fn as (...args: unknown[]) => unknown
    originals.set(method, original)
    proto[method] = function (this: unknown, ...args: unknown[]) {
      const value = original.apply(this, args)
      if (typeof value === 'string') copiedUnits += value.length
      return value
    }
  }
  return {
    read: () => copiedUnits,
    reset: () => {
      copiedUnits = 0
    },
    uninstall: () => {
      for (const [method, original] of originals) proto[method] = original
    },
  }
}

type TokenRetentionSample = {
  readonly tokenCount: number
  readonly tokenBackingBytes: number
}

function createTokenObserverPlugin(): {
  readonly plugin: EditorPlugin
  readonly inspectTokens: () => TokenRetentionSample
} {
  let readSnapshot: (() => EditorViewSnapshot) | null = null
  const plugin: EditorPlugin = {
    name: 'bench-token-observer',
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

function updateLongest(
  longest: { rpcMs: number; rpcType: string | null; phaseMs: number; phaseName: string | null },
  metrics: ReturnType<WorkerProbeApi['snapshotMetrics']>,
): void {
  if (metrics.maxRpcMs > longest.rpcMs) {
    longest.rpcMs = metrics.maxRpcMs
    longest.rpcType = metrics.maxRpcType
  }
  if (metrics.maxPhaseMs > longest.phaseMs) {
    longest.phaseMs = metrics.maxPhaseMs
    longest.phaseName = metrics.maxPhaseName
  }
}

async function settleAndCaptureCheckpoint(input: {
  readonly editor: Editor
  readonly host: HTMLElement
  readonly label: string
  readonly probe: WorkerProbeApi
  readonly copyCounter: CopyCounter
  readonly inspectTokens: () => TokenRetentionSample
  readonly longest: {
    rpcMs: number
    rpcType: string | null
    phaseMs: number
    phaseName: string | null
  }
}): Promise<CheckpointMetrics> {
  const { editor, host, label, probe, copyCounter, inspectTokens, longest } = input
  await probe.inspectRetention()
  await paintedFrames(2)
  await waitForCondition(
    () => editor.getState().syntaxStatus === 'ready' && hasVisibleSharedHighlights(host),
    label,
  )
  const retention = await probe.inspectRetention()
  const workerMetrics = probe.snapshotMetrics()
  updateLongest(longest, workerMetrics)
  const tokens = inspectTokens()
  return {
    retention,
    tokenCount: tokens.tokenCount,
    tokenBackingBytes: tokens.tokenBackingBytes,
    pieceTableCopiedUnits: copyCounter.read(),
    workerSentUnits: workerMetrics.sentUnits,
    maxWorkerRpcMs: workerMetrics.maxRpcMs,
    maxWorkerPhaseMs: workerMetrics.maxPhaseMs,
    maxWorkerPhaseName: workerMetrics.maxPhaseName,
    workerRpcs: workerMetrics.samples,
  }
}

async function openAndWaitFirstThemedPaint(input: {
  readonly host: HTMLElement
  readonly service: ReturnType<typeof createHighlightingService>
  readonly themeSource: ReturnType<typeof createThemeController>['source']
  readonly themeMode: 'vscode' | 'palette'
  readonly text: string
  readonly probe: WorkerProbeApi
  readonly copyCounter: CopyCounter
  readonly longest: {
    rpcMs: number
    rpcType: string | null
    phaseMs: number
    phaseName: string | null
  }
}): Promise<{
  readonly editor: Editor
  readonly observer: ReturnType<typeof createTokenObserverPlugin>
  readonly firstPaintMs: number
  readonly pieceTableCopiedBeforeFirstPaint: number
  readonly workerSentBeforeFirstPaint: number
}> {
  const { host, service, themeSource, themeMode, text, probe, copyCounter, longest } = input
  host.replaceChildren()
  const observer = createTokenObserverPlugin()
  copyCounter.reset()
  probe.resetMetrics()
  const started = performance.now()
  const editor = new Editor(host, {
    plugins: [createHighlightingPlugin({ service, theme: themeSource }), observer.plugin],
    fontSize: 14,
    fontFamily: 'monospace',
    lineHeight: 20,
  })
  editor.setText(text, { languageId: 'typescript' })
  await waitForCondition(() => {
    if (editor.getState().initialHighlightStatus !== 'painted') return false
    if (!hasVisibleSharedHighlights(host)) return false
    if (themeMode !== 'vscode') return true
    const themed = host.querySelector<HTMLElement>('[data-editor-theme-type="dark"]')
    return themed?.style.getPropertyValue('--editor-background').trim().toLowerCase() === '#0d1117'
  }, 'initial themed paint')
  await frame()
  const firstPaintMs = performance.now() - started
  const workerMetrics = probe.snapshotMetrics()
  updateLongest(longest, workerMetrics)
  return {
    editor,
    observer,
    firstPaintMs,
    pieceTableCopiedBeforeFirstPaint: copyCounter.read(),
    workerSentBeforeFirstPaint: workerMetrics.sentUnits,
  }
}

async function runBench100k(options: {
  readonly lines: number
  readonly themeMode: 'vscode' | 'palette'
}): Promise<Bench100kRunResult> {
  const host = document.querySelector<HTMLElement>('#editor')
  if (!host) throw new Error('Missing #editor host element')
  const probe = getWorkerProbe()
  const fixture = buildTypeScriptFixture(options.lines)
  const copyCounter = installPieceTableCopyCounter()
  const themeController = createThemeController(
    options.themeMode === 'vscode' ? { format: 'vscode', id: 'github-dark' } : { format: 'editor' },
  )
  const service = createHighlightingService({
    resolveTheme: async (id: string) =>
      id === 'github-light' ? GITHUB_LIGHT_VSCODE : GITHUB_DARK_VSCODE,
  })
  const longest = {
    rpcMs: 0,
    rpcType: null as string | null,
    phaseMs: 0,
    phaseName: null as string | null,
  }
  let activeEditor: Editor | null = null

  try {
    // 1. Cold open
    const cold = await openAndWaitFirstThemedPaint({
      host,
      service,
      themeSource: themeController.source,
      themeMode: options.themeMode,
      text: fixture.text,
      probe,
      copyCounter,
      longest,
    })
    activeEditor = cold.editor
    await probe.inspectRetention()
    cold.editor.dispose()
    activeEditor = null
    host.replaceChildren()
    await paintedFrames(2)

    // 2. Warm open (same service + live worker + warm TypeScript grammar + compiled theme)
    const warm = await openAndWaitFirstThemedPaint({
      host,
      service,
      themeSource: themeController.source,
      themeMode: options.themeMode,
      text: fixture.text,
      probe,
      copyCounter,
      longest,
    })
    activeEditor = warm.editor
    const capture = (label: string) =>
      settleAndCaptureCheckpoint({
        editor: warm.editor,
        host,
        label,
        probe,
        copyCounter,
        inspectTokens: warm.observer.inspectTokens,
        longest,
      })
    const openCheckpoint = await capture('warm settled syntax')

    // 3. Jump to line 50,000
    const offset50k = fixture.lineStarts[Math.min(49_999, fixture.lineStarts.length - 1)]!
    copyCounter.reset()
    probe.resetMetrics()
    warm.editor.setSelection(offset50k, offset50k, { reveal: true })
    const jump50k = await capture('jump 50k highlights')

    // 4. Jump to line 100,000
    const offset100k = fixture.lineStarts[fixture.lineStarts.length - 1]!
    copyCounter.reset()
    probe.resetMetrics()
    warm.editor.setSelection(offset100k, offset100k, { reveal: true })
    const jump100k = await capture('jump 100k highlights')

    // 5. Steady-state scrolling (30 steps of +3,000px starting from line 10,000)
    const offset10k = fixture.lineStarts[Math.min(9_999, fixture.lineStarts.length - 1)]!
    warm.editor.setSelection(offset10k, offset10k, { reveal: true })
    await capture('scroll start highlights')
    copyCounter.reset()
    probe.resetMetrics()
    const baseTop = warm.editor.getScrollPosition().top
    for (let step = 1; step <= 30; step += 1) {
      warm.editor.setScrollPosition({ top: baseTop + step * 3_000 })
      await paintedFrames(2)
    }
    const scrollCheckpoint = await capture('steady-state scroll highlights')

    // 6. Edit at line 50,000: unfinished statement (hasError === true) then closing tokens
    warm.editor.setSelection(offset50k, offset50k, { reveal: true })
    await capture('pre-edit 50k highlights')
    copyCounter.reset()
    probe.resetMetrics()
    const unfinished = 'const unfinished = '
    warm.editor.edit({ from: offset50k, to: offset50k, text: unfinished })
    const editError = await capture('post-error-edit highlights')

    copyCounter.reset()
    probe.resetMetrics()
    const closing = '42;\n'
    warm.editor.edit({
      from: offset50k + unfinished.length,
      to: offset50k + unfinished.length,
      text: closing,
    })
    const editClosed = await capture('post-close-edit highlights')

    // 7. Theme switch (github-dark -> github-light in vscode mode)
    copyCounter.reset()
    probe.resetMetrics()
    const switchStarted = performance.now()
    if (options.themeMode === 'vscode') {
      themeController.set({ format: 'vscode', id: 'github-light' })
      await waitForCondition(() => {
        const themed = host.querySelector<HTMLElement>('[data-editor-theme-type="light"]')
        return (
          themed?.style.getPropertyValue('--editor-background').trim().toLowerCase() ===
            '#ffffff' && hasVisibleSharedHighlights(host)
        )
      }, 'github-light theme switch')
    }
    await frame()
    const themeSwitchMs = performance.now() - switchStarted
    const switchWorkerMetrics = probe.snapshotMetrics()
    const themeSwitch = await capture('theme-switch settled highlights')

    // 8. Disposal retention check
    warm.editor.dispose()
    activeEditor = null
    host.replaceChildren()
    await paintedFrames(2)
    const afterDispose = await probe.inspectRetention()

    return {
      lines: options.lines,
      length: fixture.text.length,
      themeMode: options.themeMode,
      coldFirstPaintMs: cold.firstPaintMs,
      warmFirstPaintMs: warm.firstPaintMs,
      coldPieceTableCopiedBeforeFirstPaint: cold.pieceTableCopiedBeforeFirstPaint,
      coldWorkerSentBeforeFirstPaint: cold.workerSentBeforeFirstPaint,
      warmPieceTableCopiedBeforeFirstPaint: warm.pieceTableCopiedBeforeFirstPaint,
      warmWorkerSentBeforeFirstPaint: warm.workerSentBeforeFirstPaint,
      steadyStateScrollPieceTableCopiedUnits: scrollCheckpoint.pieceTableCopiedUnits,
      steadyStateScrollWorkerSentUnits: scrollCheckpoint.workerSentUnits,
      longestWorkerRpcMs: longest.rpcMs,
      longestWorkerRpcType: longest.rpcType,
      longestWorkerPhaseMs: longest.phaseMs,
      longestWorkerPhaseName: longest.phaseName,
      themeSwitchMs,
      themeSwitchParseOrEditRpcs: switchWorkerMetrics.parseOrEditRpcs,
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
