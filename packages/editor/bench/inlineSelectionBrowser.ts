import { createEmptySyntaxResult, createPieceTableSnapshot } from '@singapore-editor/core'
import { createEditorStructuralOperation } from '@singapore-editor/core/internals'
import {
  createEditorSyntaxController,
  createInlineMap,
  Editor,
  inlineReplacementsForBufferRow,
  type EditorPlugin,
  type InlineMap,
  type InlineReplacement,
  type InlineReplacementSpec,
} from '@singapore-editor/dom'
import { createMarkdownPlugin, createMarkdownPreviewPlugin } from '@singapore-editor/markdown'

type SyntaxModule = {
  readonly mountMarkdownSyntax: (
    context: Parameters<EditorPlugin['activate']>[0],
  ) => ReturnType<EditorPlugin['activate']>
}

async function loadMarkdownSyntax(): Promise<SyntaxModule['mountMarkdownSyntax']> {
  const syntaxUrl = '/packages/markdown/dist/syntax.js'
  const syntaxMod = (await import(/* @vite-ignore */ syntaxUrl)) as SyntaxModule
  return syntaxMod.mountMarkdownSyntax
}

type MarkdownPluginMode = 'canonical' | 'legacy'
type ScenarioKind = 'plain' | 'markdown-live-worker' | 'markdown-fulldoc' | 'synthetic'

export type BenchmarkScenario = {
  readonly id: string
  readonly kind: ScenarioKind
  readonly lines: number
  readonly movement: 'prose' | 'selection'
  readonly pluginMode?: MarkdownPluginMode
  readonly mountMarkdownOnPlain?: boolean
}

export type DomStyleVerification = {
  readonly headingText: string | null
  readonly headingFontWeight: string | null
  readonly headingFontSizePx: number | null
  readonly proseFontSizePx: number | null
  readonly boldCount: number
  readonly boldFontWeight: string | null
  readonly italicFontStyle: string | null
  readonly strikeTextDecoration: string | null
  readonly codeFontFamily: string | null
  readonly codeBackground: string | null
  readonly linkCount: number
  readonly linkFormattedBoldText: string | null
  readonly linkFormattedCodeText: string | null
  readonly outerBoldLinkFontWeight: string | null
  readonly revealedLinkRow4Text: string | null
  readonly revealedLinkRow5Text: string | null
  readonly revealedLinkAnchorRemoved: boolean
  readonly revealedLinkInnerBoldWeight: string | null
  readonly revealedOuterRow6Text: string | null
  readonly revealedOuterRow7Text: string | null
}

export type ScenarioResult = {
  readonly id: string
  readonly kind: ScenarioKind
  readonly lines: number
  readonly chars: number
  readonly movement: 'prose' | 'selection'
  readonly pluginMode: MarkdownPluginMode | 'none'
  readonly ticks: number
  readonly warmupTicks: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly p99Ms: number
  readonly meanMs: number
  readonly maxMs: number
  readonly wrapSummaries: number
  readonly projectionEntries: number
  readonly materializedRows: number
  readonly sourceBytesRead: number
  readonly inlineMapBaseNull: boolean
  readonly recordsQuadCount: number
  readonly candidatesCount: number
  readonly acceptedRangesCount: number
  readonly suppressedCandidatesCount: number
  readonly passthroughRunsCount: number
  readonly rowsWithCandidates: number
  readonly rowsWithReplacements: number
  readonly sameBaseRefTicks: number
  readonly mapChangeTicks: number
  readonly affectedRowsTotal: number
  readonly affectedRowsMax: number
  readonly affectedCandidatesVisitedTotal: number
  readonly verification?: DomStyleVerification
}

type TickTarget = { readonly anchor: number; readonly head: number }

type InternalViewState = {
  readonly inlineMapBase: InlineMap | null
  readonly model: { readonly inlineMap: InlineMap | null }
}

type EditorWithInternals = Editor & {
  readonly view: {
    readonly view: InternalViewState
    getProjectionDiagnostics(): {
      readonly summaryLinesMeasured: number
      readonly indexEntriesTouched: number
      readonly materializedRows: number
      readonly sourceBytesRead: number
    }
    setScrollMetrics(top: number, height: number, width: number, left: number): void
  }
}

export const MARKDOWN_BLOCK =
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

const MARKDOWN_BLOCK_LINES = 8
const PLAIN_TS_UNIT = 'export const plainLine = 42\n'
const SYNTHETIC_RICH = 'plain line\n**bold** wrap [first\nsecond] then [third\nfourth] tail\n'
const WARMUP_TICKS = 20
const MEASURED_TICKS = 500

const OFFSETS = {
  plainA: MARKDOWN_BLOCK.indexOf('Plain prose') + 4,
  plainB: MARKDOWN_BLOCK.indexOf('Another plain') + 5,
  boldStart: MARKDOWN_BLOCK.indexOf('**bold**') + 2,
  boldEnd: MARKDOWN_BLOCK.indexOf('**bold**') + 6,
  nestedStart: MARKDOWN_BLOCK.indexOf('nested'),
  multilineEnd: MARKDOWN_BLOCK.indexOf('multiline') + 5,
  firstStart: MARKDOWN_BLOCK.indexOf('first'),
  secondEnd: MARKDOWN_BLOCK.indexOf('second') + 4,
} as const

function buildMarkdownDocument(lines: number): string {
  const blocks = Math.floor(lines / MARKDOWN_BLOCK_LINES)
  return MARKDOWN_BLOCK.repeat(blocks)
}

function buildMarkdownTicks(movement: 'prose' | 'selection'): readonly TickTarget[] {
  const unit = MARKDOWN_BLOCK.length
  const total = WARMUP_TICKS + MEASURED_TICKS
  return Array.from({ length: total }, (_, tick) => {
    const block = tick % 4
    const base = block * unit
    if (movement === 'prose') {
      const offset = base + (tick % 2 === 0 ? OFFSETS.plainA : OFFSETS.plainB)
      return { anchor: offset, head: offset }
    }
    const variant = Math.floor(tick / 4) % 4
    if (variant === 0) return { anchor: base + OFFSETS.boldStart, head: base + OFFSETS.boldEnd }
    if (variant === 1)
      return { anchor: base + OFFSETS.nestedStart, head: base + OFFSETS.multilineEnd }
    if (variant === 2) return { anchor: base + OFFSETS.firstStart, head: base + OFFSETS.secondEnd }
    return { anchor: base + OFFSETS.boldStart, head: base + OFFSETS.firstStart + 3 }
  })
}

function buildPlainTicks(): readonly TickTarget[] {
  const unit = PLAIN_TS_UNIT.length
  const total = WARMUP_TICKS + MEASURED_TICKS
  return Array.from({ length: total }, (_, tick) => {
    const offset = (tick % 16) * unit + 1 + (tick % 8)
    return { anchor: offset, head: offset }
  })
}

function buildSyntheticTicks(movement: 'prose' | 'selection'): readonly TickTarget[] {
  const linkMarker = SYNTHETIC_RICH.indexOf('[first')
  const bold = SYNTHETIC_RICH.indexOf('**bold**') + 2
  const unit = SYNTHETIC_RICH.length
  const total = WARMUP_TICKS + MEASURED_TICKS
  return Array.from({ length: total }, (_, tick) => {
    const block = tick % 16
    const target = tick % 2 ? linkMarker : bold
    const offset = block * unit + (movement === 'selection' ? target : 1)
    return { anchor: offset, head: offset + (movement === 'selection' ? 3 : 0) }
  })
}

function syntheticCandidates(count: number, passthrough: boolean): InlineReplacementSpec[] {
  const linkMarker = SYNTHETIC_RICH.indexOf('[first')
  const competing = SYNTHETIC_RICH.indexOf('second')
  const third = SYNTHETIC_RICH.indexOf('[third')
  const fourth = SYNTHETIC_RICH.indexOf('fourth')
  const bold = SYNTHETIC_RICH.indexOf('**bold**') + 2
  const specs: InlineReplacementSpec[] = []
  for (let block = 0; block < count; block += 1) {
    const start = block * SYNTHETIC_RICH.length
    const span = (
      id: string,
      from: number,
      to: number,
      extra: Partial<InlineReplacementSpec> = {},
    ): InlineReplacementSpec => ({
      id: `${block}:${id}`,
      startIndex: start + from,
      endIndex: start + to,
      text: '',
      ...extra,
    })
    specs.push(
      span('open', bold - 2, bold, { groupId: `${block}:bold` }),
      span('close', bold + 4, bold + 6, { groupId: `${block}:bold` }),
      span('style', bold, bold + 4, {
        className: 'bench-box',
        wrap: 'text',
        reveal: 'never',
        passthrough,
        text: passthrough ? '' : 'bold',
      }),
      span('reveal', linkMarker, linkMarker + 2, { priority: 10 }),
      span('first', linkMarker + 1, linkMarker + 3, {
        groupId: `${block}:first`,
        priority: 5,
        reveal: 'never',
      }),
      span('second', competing, competing + 2, {
        groupId: `${block}:first`,
        priority: 5,
        reveal: 'never',
      }),
      span('competing', competing + 1, competing + 3, {
        groupId: `${block}:second`,
        reveal: 'never',
      }),
      span('third', third, third + 2, { groupId: `${block}:second`, reveal: 'never' }),
      span('fourth', fourth, fourth + 2, { groupId: `${block}:second`, reveal: 'never' }),
    )
  }
  return specs
}

function fullDocSyntaxPlugin(records: Uint32Array): EditorPlugin {
  return {
    name: 'bench-fulldoc-markdown-syntax',
    activate: (context) =>
      context.registerSyntaxProvider(
        {
          operation: createEditorStructuralOperation(() => {
            const result = {
              ...createEmptySyntaxResult(),
              records: { languageId: 'markdown', data: records },
            }
            return {
              foldingSupport: 'supported',
              analyze: async () => result,
              getResult: () => result,
              getTokens: () => [],
              getSnapshotVersion: () => 0,
              dispose: () => {},
            }
          }),
        },
        createEditorSyntaxController,
      ),
  }
}

function legacyWorkerSyntaxPlugin(
  mountMarkdownSyntax: SyntaxModule['mountMarkdownSyntax'],
): EditorPlugin {
  return {
    name: 'bench-legacy-markdown-syntax',
    activate: (context) => mountMarkdownSyntax(context),
  }
}

async function waitForCondition(
  predicate: () => boolean,
  label: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    if (predicate()) return
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function nextFrames(count = 2): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
}

function queryRow(host: HTMLElement, rowIndex: number): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[data-editor-virtual-row="${rowIndex}"]`)
}

function verifyMarkdownDom(editor: Editor, host: HTMLElement): DomStyleVerification {
  editor.setSelection(OFFSETS.plainA, OFFSETS.plainA, { reveal: false })
  const row0 = queryRow(host, 0)
  const row2 = queryRow(host, 2)
  const row4 = queryRow(host, 4)
  const row6 = queryRow(host, 6)
  const boldEl = row4?.querySelector<HTMLElement>('.editor-markdown-strong') ?? null
  const italicEl = row4?.querySelector<HTMLElement>('.editor-markdown-emphasis') ?? null
  const strikeEl = row4?.querySelector<HTMLElement>('.editor-markdown-strikethrough') ?? null
  const codeEl = row4?.querySelector<HTMLElement>('.editor-markdown-code') ?? null
  const links = host.querySelectorAll<HTMLAnchorElement>('a.editor-markdown-link')
  const row4Link = row4?.querySelector<HTMLAnchorElement>('a.editor-markdown-link') ?? null
  const row5Link =
    queryRow(host, 5)?.querySelector<HTMLAnchorElement>('a.editor-markdown-link') ?? null
  const row6Link = row6?.querySelector<HTMLAnchorElement>('a.editor-markdown-link') ?? null

  const headingText = row0?.textContent ?? null
  const headingFontWeight = row0 ? getComputedStyle(row0).fontWeight : null
  const headingFontSizePx = row0 ? parseFloat(getComputedStyle(row0).fontSize) : null
  const proseFontSizePx = row2 ? parseFloat(getComputedStyle(row2).fontSize) : null
  const boldCount = host.querySelectorAll('.editor-markdown-strong').length
  const boldFontWeight = boldEl ? getComputedStyle(boldEl).fontWeight : null
  const italicFontStyle = italicEl ? getComputedStyle(italicEl).fontStyle : null
  const strikeTextDecoration = strikeEl ? getComputedStyle(strikeEl).textDecorationLine : null
  const codeFontFamily = codeEl ? getComputedStyle(codeEl).fontFamily : null
  const codeBackground = codeEl ? getComputedStyle(codeEl).backgroundColor : null
  const linkFormattedBoldText =
    row4Link?.querySelector('.editor-markdown-strong')?.textContent ?? null
  const linkFormattedCodeText =
    row5Link?.querySelector('.editor-markdown-code')?.textContent ?? null
  const outerBoldLinkFontWeight = row6Link ? getComputedStyle(row6Link).fontWeight : null

  editor.setSelection(OFFSETS.nestedStart, OFFSETS.multilineEnd, { reveal: false })
  const revealedRow4 = queryRow(host, 4)
  const revealedRow5 = queryRow(host, 5)
  const revealedLinkRow4Text = revealedRow4?.textContent ?? null
  const revealedLinkRow5Text = revealedRow5?.textContent ?? null
  const revealedLinkAnchorRemoved =
    revealedRow4?.querySelector('a') === null && revealedRow5?.querySelector('a') === null
  const revealedBoldSpan =
    revealedRow4?.querySelector<HTMLElement>('.editor-markdown-strong') ?? null
  const revealedLinkInnerBoldWeight = revealedBoldSpan
    ? getComputedStyle(revealedBoldSpan).fontWeight
    : null

  editor.setSelection(OFFSETS.firstStart, OFFSETS.secondEnd, { reveal: false })
  const revealedOuterRow6Text = queryRow(host, 6)?.textContent ?? null
  const revealedOuterRow7Text = queryRow(host, 7)?.textContent ?? null

  editor.setSelection(OFFSETS.plainA, OFFSETS.plainA, { reveal: false })

  return {
    headingText,
    headingFontWeight,
    headingFontSizePx,
    proseFontSizePx,
    boldCount,
    boldFontWeight,
    italicFontStyle,
    strikeTextDecoration,
    codeFontFamily,
    codeBackground,
    linkCount: links.length,
    linkFormattedBoldText,
    linkFormattedCodeText,
    outerBoldLinkFontWeight,
    revealedLinkRow4Text,
    revealedLinkRow5Text,
    revealedLinkAnchorRemoved,
    revealedLinkInnerBoldWeight,
    revealedOuterRow6Text,
    revealedOuterRow7Text,
  }
}

function summarizeBaseMap(base: InlineMap | null) {
  if (!base) {
    return {
      inlineMapBaseNull: true,
      candidatesCount: 0,
      acceptedRangesCount: 0,
      suppressedCandidatesCount: 0,
      passthroughRunsCount: 0,
      rowsWithCandidates: 0,
      rowsWithReplacements: 0,
      candidatesByRow: new Map<number, number>(),
    }
  }
  const candidatesByRow = new Map<number, number>()
  for (const candidate of base.candidates) {
    const row = candidate.startPoint.row
    candidatesByRow.set(row, (candidatesByRow.get(row) ?? 0) + 1)
  }
  let passthroughRunsCount = 0
  for (const range of base.ranges) {
    if (range.passthrough) passthroughRunsCount += 1
  }
  return {
    inlineMapBaseNull: false,
    candidatesCount: base.candidates.length,
    acceptedRangesCount: base.ranges.length,
    suppressedCandidatesCount: base.candidates.length - base.ranges.length,
    passthroughRunsCount,
    rowsWithCandidates: candidatesByRow.size,
    rowsWithReplacements: base.rowReplacements.size,
    candidatesByRow,
  }
}

function percentile(sorted: readonly number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))
  return sorted[index]!
}

function sameRowReplacements(
  left: readonly InlineReplacement[],
  right: readonly InlineReplacement[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!
    const b = right[index]!
    if (
      a.id !== b.id ||
      a.startColumn !== b.startColumn ||
      a.endColumn !== b.endColumn ||
      a.text !== b.text ||
      a.passthrough !== b.passthrough ||
      a.className !== b.className
    ) {
      return false
    }
  }
  return true
}

function diffChangedRows(
  previousMap: InlineMap | null,
  currentMap: InlineMap | null,
  candidatesByRow: ReadonlyMap<number, number>,
): { readonly rows: number; readonly candidates: number } {
  if (!previousMap || !currentMap) return { rows: 0, candidates: 0 }
  let rows = 0
  let candidates = 0
  for (const [row, count] of candidatesByRow) {
    const before = inlineReplacementsForBufferRow(previousMap, row)
    const after = inlineReplacementsForBufferRow(currentMap, row)
    if (sameRowReplacements(before, after)) continue
    rows += 1
    candidates += count
  }
  return { rows, candidates }
}

function measureTicks(
  editor: EditorWithInternals,
  ticks: readonly TickTarget[],
  baseSummary: ReturnType<typeof summarizeBaseMap>,
) {
  const view = editor.view
  const samples: number[] = []
  let before = view.getProjectionDiagnostics()
  for (let index = 0; index < ticks.length; index += 1) {
    if (index === WARMUP_TICKS) before = view.getProjectionDiagnostics()
    const target = ticks[index]!
    const start = performance.now()
    editor.setSelection(target.anchor, target.head, { reveal: false })
    const elapsed = performance.now() - start
    if (index >= WARMUP_TICKS) samples.push(elapsed)
  }
  const after = view.getProjectionDiagnostics()
  const sorted = samples.toSorted((left, right) => left - right)
  const meanMs = samples.reduce((sum, value) => sum + value, 0) / samples.length

  // Deterministic counter pass over the exact same measured ticks (outside latency loop).
  const initialTarget = ticks[WARMUP_TICKS - 1]!
  editor.setSelection(initialTarget.anchor, initialTarget.head, { reveal: false })
  let previousMap = view.view.model.inlineMap
  let sameBaseRefTicks = 0
  let mapChangeTicks = 0
  let affectedRowsTotal = 0
  let affectedRowsMax = 0
  let affectedCandidatesVisitedTotal = 0

  for (let index = WARMUP_TICKS; index < ticks.length; index += 1) {
    const target = ticks[index]!
    editor.setSelection(target.anchor, target.head, { reveal: false })
    const currentMap = view.view.model.inlineMap
    const baseMap = view.view.inlineMapBase
    if (baseMap !== null && currentMap === baseMap) sameBaseRefTicks += 1
    if (currentMap === previousMap) continue
    mapChangeTicks += 1
    const diff = diffChangedRows(previousMap, currentMap, baseSummary.candidatesByRow)
    affectedRowsTotal += diff.rows
    if (diff.rows > affectedRowsMax) affectedRowsMax = diff.rows
    affectedCandidatesVisitedTotal += diff.candidates
    previousMap = currentMap
  }

  return {
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    meanMs,
    maxMs: sorted.at(-1)!,
    wrapSummaries: after.summaryLinesMeasured - before.summaryLinesMeasured,
    projectionEntries: after.indexEntriesTouched - before.indexEntriesTouched,
    materializedRows: after.materializedRows - before.materializedRows,
    sourceBytesRead: after.sourceBytesRead - before.sourceBytesRead,
    sameBaseRefTicks,
    mapChangeTicks,
    affectedRowsTotal,
    affectedRowsMax,
    affectedCandidatesVisitedTotal,
  }
}

async function fetchFullRecords(lines: number): Promise<Uint32Array> {
  const response = await fetch(`/__bench__/records/${lines}`)
  if (!response.ok)
    throw new Error(`Failed to fetch records for ${lines} lines: ${response.status}`)
  return new Uint32Array(await response.arrayBuffer())
}

function createPluginsForScenario(
  scenario: BenchmarkScenario,
  fullRecords: Uint32Array | null,
  mountMarkdownSyntax: SyntaxModule['mountMarkdownSyntax'],
): readonly EditorPlugin[] {
  const mode = scenario.pluginMode ?? 'canonical'
  if (scenario.kind === 'plain') {
    if (!scenario.mountMarkdownOnPlain) return []
    return mode === 'legacy'
      ? [legacyWorkerSyntaxPlugin(mountMarkdownSyntax), createMarkdownPreviewPlugin()]
      : [createMarkdownPlugin({ mode: 'reveal' })]
  }
  if (scenario.kind === 'synthetic') return []
  if (scenario.kind === 'markdown-fulldoc') {
    const syntax = fullDocSyntaxPlugin(fullRecords!)
    return mode === 'legacy'
      ? [syntax, createMarkdownPreviewPlugin()]
      : [syntax, createMarkdownPlugin({ mode: 'reveal' })]
  }
  return mode === 'legacy'
    ? [legacyWorkerSyntaxPlugin(mountMarkdownSyntax), createMarkdownPreviewPlugin()]
    : [createMarkdownPlugin({ mode: 'reveal' })]
}

async function waitForMarkdownReady(
  editor: EditorWithInternals,
  host: HTMLElement,
  mode: MarkdownPluginMode,
): Promise<void> {
  await waitForCondition(
    () => editor.getSyntaxRecords()?.languageId === 'markdown',
    'syntax records',
  )
  await waitForCondition(() => {
    const base = editor.view.view.inlineMapBase
    return base !== null && base.ranges.length > 0
  }, 'inlineMapBase populated')
  await waitForCondition(() => queryRow(host, 0)?.textContent === 'Release notes', 'heading reveal')
  await waitForCondition(() => host.querySelector('a.editor-markdown-link') !== null, 'link mount')
  if (mode === 'canonical') {
    await waitForCondition(
      () => host.querySelector('.editor-markdown-strong') !== null,
      'canonical bold span mount',
    )
  }
  await nextFrames(2)
}

export async function runLiveScenario(scenario: BenchmarkScenario): Promise<ScenarioResult> {
  const mountMarkdownSyntax = await loadMarkdownSyntax()
  const host = document.querySelector<HTMLElement>('#host')!
  const fullRecords =
    scenario.kind === 'markdown-fulldoc' ? await fetchFullRecords(scenario.lines) : null
  const plugins = createPluginsForScenario(scenario, fullRecords, mountMarkdownSyntax)
  const editor = new Editor(host, {
    wordWrap: true,
    wordWrapBreak: 'word',
    plugins,
  }) as EditorWithInternals

  try {
    let source: string
    let ticks: readonly TickTarget[]
    let verification: DomStyleVerification | undefined

    if (scenario.kind === 'plain') {
      source = PLAIN_TS_UNIT.repeat(scenario.lines)
      editor.setText(source, { languageId: 'typescript' })
      editor.setSelection(1, 1, { reveal: false })
      await nextFrames(3)
      ticks = buildPlainTicks()
    } else if (scenario.kind === 'synthetic') {
      const count = scenario.lines / 4
      source = SYNTHETIC_RICH.repeat(count)
      editor.setText(source)
      editor.setInlineMap(
        createInlineMap(createPieceTableSnapshot(source), syntheticCandidates(count, true)),
      )
      editor.setSelection(1, 1, { reveal: false })
      await nextFrames(1)
      ticks = buildSyntheticTicks(scenario.movement)
    } else {
      source = buildMarkdownDocument(scenario.lines)
      editor.setText(source, { languageId: 'markdown' })
      editor.setSelection(OFFSETS.plainA, OFFSETS.plainA, { reveal: false })
      await waitForMarkdownReady(editor, host, scenario.pluginMode ?? 'canonical')
      verification = verifyMarkdownDom(editor, host)
      await nextFrames(1)
      ticks = buildMarkdownTicks(scenario.movement)
    }

    const baseSummary = summarizeBaseMap(editor.view.view.inlineMapBase)
    const recordsQuadCount = (editor.getSyntaxRecords()?.data.length ?? 0) / 4
    const measured = measureTicks(editor, ticks, baseSummary)

    return {
      id: scenario.id,
      kind: scenario.kind,
      lines: scenario.lines,
      chars: source.length,
      movement: scenario.movement,
      pluginMode:
        scenario.kind === 'synthetic' ||
        (scenario.kind === 'plain' && !scenario.mountMarkdownOnPlain)
          ? 'none'
          : (scenario.pluginMode ?? 'canonical'),
      ticks: MEASURED_TICKS,
      warmupTicks: WARMUP_TICKS,
      ...measured,
      inlineMapBaseNull: baseSummary.inlineMapBaseNull,
      recordsQuadCount,
      candidatesCount: baseSummary.candidatesCount,
      acceptedRangesCount: baseSummary.acceptedRangesCount,
      suppressedCandidatesCount: baseSummary.suppressedCandidatesCount,
      passthroughRunsCount: baseSummary.passthroughRunsCount,
      rowsWithCandidates: baseSummary.rowsWithCandidates,
      rowsWithReplacements: baseSummary.rowsWithReplacements,
      ...(verification ? { verification } : {}),
    }
  } finally {
    editor.dispose()
  }
}

export async function runHorizontalBench(passthrough: boolean) {
  const host = document.querySelector<HTMLElement>('#host')!
  const editor = new Editor(host, { fontFamily: 'Arial', wordWrap: false }) as EditorWithInternals
  try {
    const source = 'AV and fi tabs\t'.repeat(1_000)
    editor.setText(source)
    const start = 400
    const end = source.length - 400
    editor.setInlineMap(
      createInlineMap(createPieceTableSnapshot(source), [
        {
          id: 'styled',
          startIndex: start,
          endIndex: end,
          className: 'bench-box',
          wrap: 'text',
          reveal: 'never',
          passthrough,
          text: passthrough ? '' : source.slice(start, end),
        },
      ]),
    )
    const view = editor.view
    view.setScrollMetrics(0, 480, 700, 36_000)
    const previous = view.getProjectionDiagnostics()
    const samples = Array.from({ length: 160 }, (_, tick) => {
      const begin = performance.now()
      view.setScrollMetrics(0, 480, 700, 30_000 + (tick % 40) * 146)
      return performance.now() - begin
    }).sort((a, b) => a - b)
    const after = view.getProjectionDiagnostics()
    return [
      {
        units: source.length,
        mode: 'horizontal',
        p50Ms: samples[79],
        p95Ms: samples[151],
        sourceBytesRead: after.sourceBytesRead - previous.sourceBytesRead,
      },
    ]
  } finally {
    editor.dispose()
  }
}
