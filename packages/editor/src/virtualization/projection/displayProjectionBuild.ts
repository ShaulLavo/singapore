import { inlineCandidateRows, inlineReplacementsForBufferRow } from '../../text/inlineMap'
import { buildWrappedSpan } from './displayProjectionWrap'
import type { InjectedTextRow } from '../../text/displayTransforms'
import type { TextSnapshot } from '@singapore-editor/core'
import { entryNode, join, runNode, type ProjectionNode } from './displayProjectionIndex'
import { inlineSummary, summarizeDocumentWrap, summarizeReadWrap } from './displayProjectionText'
import type {
  BuildContext,
  DisplayProjectionConfig,
  InjectedSummary,
  ProjectionCounters,
  SourceLineRange,
} from './displayProjectionTypes'
import { InjectedTextRowPlacement } from '../../text/displayTransforms'

export function buildContext(
  snapshot: TextSnapshot,
  config: DisplayProjectionConfig,
  counters: ProjectionCounters,
): BuildContext {
  const injected = indexInjections(config.injectedTextRows)
  const hidden =
    config.foldMap?.ranges
      .map((range) => ({ start: range.startPoint.row + 1, end: range.endPoint.row + 1 }))
      .filter((range) => range.end > range.start) ?? []
  const rows = new Set(
    Array.from(config.inlineMap ? inlineCandidateRows(config.inlineMap) : []).concat(
      Array.from(injected.keys()),
      Array.from(config.rowWrapAdvances?.keys() ?? []),
    ),
  )
  const sparseRows = [...rows]
  sparseRows.sort((a, b) => a - b)
  return { snapshot, config, counters, hidden, injected, sparseRows }
}

function indexInjections(
  inputs: readonly InjectedTextRow[],
): ReadonlyMap<number, readonly InjectedTextRow[]> {
  const map = new Map<number, InjectedTextRow[]>()
  const sorted = inputs.filter((input) => input.id.length > 0 && input.anchorBufferRow >= 0)
  sorted.sort(
    (a, b) =>
      a.anchorBufferRow - b.anchorBufferRow ||
      placement(a) - placement(b) ||
      (a.order ?? 0) - (b.order ?? 0) ||
      a.id.localeCompare(b.id),
  )
  for (const input of sorted) {
    const rows = map.get(input.anchorBufferRow)
    if (rows) rows.push(input)
    else map.set(input.anchorBufferRow, [input])
  }
  return map
}

function placement(input: InjectedTextRow): number {
  return input.placement === InjectedTextRowPlacement.before ? 0 : 1
}

export function buildSpan(context: BuildContext, from: number, to: number): ProjectionNode | null {
  const end = Math.min(context.snapshot.lineCount, to)
  let row = Math.max(0, from)
  let root: ProjectionNode | null = null
  while (row < end) {
    const hidden = hiddenRangeAtOrAfter(context.hidden, row)
    if (hidden && hidden.start <= row) {
      const next = Math.min(end, hidden.end)
      root = join(root, runNode(next - row, true))
      row = next
      continue
    }
    const plainEnd = plainSpanEnd(context, row, end, hidden)
    if (plainEnd > row) {
      const span =
        context.config.wrapColumn && context.config.wrapColumn > 0
          ? buildWrappedSpan(context, row, plainEnd)
          : runNode(plainEnd - row)
      root = join(root, span)
      row = plainEnd
      continue
    }
    root = join(root, buildLine(context, row))
    row += 1
  }
  return root
}

function hiddenRangeAtOrAfter(
  ranges: readonly SourceLineRange[],
  row: number,
): SourceLineRange | undefined {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (ranges[middle]!.end <= row) low = middle + 1
    else high = middle
  }
  return ranges[low]
}

function plainSpanEnd(
  context: BuildContext,
  row: number,
  end: number,
  hidden: SourceLineRange | undefined,
): number {
  const sparse = firstAtOrAfter(context.sparseRows, row)
  return Math.min(end, sparse ?? end, hidden?.start ?? end)
}

function firstAtOrAfter(rows: readonly number[], row: number): number | undefined {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (rows[middle]! < row) low = middle + 1
    else high = middle
  }
  return rows[low]
}

function buildLine(context: BuildContext, row: number): ProjectionNode {
  const { snapshot, config, counters } = context
  const { start, end } = snapshot.lineRange(row)
  const inline = inlineSummary(
    end - start,
    config.inlineMap ? inlineReplacementsForBufferRow(config.inlineMap, row) : [],
  )
  const rowAdvance = config.rowWrapAdvances?.get(row)
  const wrapConfig = rowAdvance ? { ...config, wrapAdvance: rowAdvance } : config
  const wrap = summarizeDocumentWrap(snapshot, start, end, inline, wrapConfig, counters)
  const injections = context.injected.get(row) ?? []
  const before = injections
    .filter((input) => input.placement === InjectedTextRowPlacement.before)
    .map((input) => injectedSummary(input, config))
  const after = injections
    .filter((input) => input.placement === InjectedTextRowPlacement.after)
    .map((input) => injectedSummary(input, config))
  const rows = wrap.rows + injectedRowCount(before) + injectedRowCount(after)
  counters.indexEntriesTouched += 1
  return entryNode({ kind: 'line', sourceLines: 1, rows, inline, wrap, before, after })
}

function injectedSummary(input: InjectedTextRow, config: DisplayProjectionConfig): InjectedSummary {
  return {
    input,
    wrap: summarizeReadWrap(input.text.length, (from, to) => input.text.slice(from, to), config),
  }
}

export function injectedRowCount(rows: readonly InjectedSummary[]): number {
  return rows.reduce((sum, row) => sum + row.wrap.rows, 0)
}

export function mergeLineRanges(ranges: SourceLineRange[]): SourceLineRange[] {
  const merged: SourceLineRange[] = []
  ranges.sort((a, b) => a.start - b.start)
  for (const range of ranges) {
    const previous = merged.at(-1)
    if (previous && range.start <= previous.end) {
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, range.end) }
      continue
    }
    if (range.end > range.start) merged.push(range)
  }
  return merged
}
