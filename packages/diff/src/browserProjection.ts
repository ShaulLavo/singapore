import type { EditorInjectedTextRow, VirtualizedTextRowDecoration } from '@singapore-editor/dom'
import type { EditorToken } from '@singapore-editor/core'
import type {
  DiffPaneProjection,
  DiffPaneSide,
  DiffRowMapping,
  DiffSourceLocation,
} from './browserTypes'
import { diffGutterDigits, type DiffGutterDigits } from './gutters'
import { diffDisplayRowCount } from './lines'
import type { DiffFile, DiffRenderRow } from './types'

type BufferMapping = DiffRowMapping & { readonly buffer: NonNullable<DiffRowMapping['buffer']> }
type DiffSourceSpan = NonNullable<DiffRowMapping['original']>

export type DiffPaneRows = Omit<DiffPaneProjection, 'tokens' | 'syntaxReady'> & {
  readonly expandable: boolean
  readonly contentRows: readonly DiffRenderRow[]
  readonly injectedRows: readonly EditorInjectedTextRow[]
  readonly decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>
  readonly digits: DiffGutterDigits
  readonly inlineRanges: readonly { start: number; end: number }[]
  bufferRow(index: number): DiffRowMapping | undefined
  injectedRow(id: string): DiffRowMapping | undefined
}

export type DiffSourceOffsets = Readonly<Record<DiffPaneSide, readonly number[] | null>>

export function diffSourceOffsets(
  file: DiffFile,
  provided?: { readonly originalText?: string; readonly modifiedText?: string },
): DiffSourceOffsets {
  return {
    original:
      !file.isPartial || provided?.originalText !== undefined ? sourceOffsets(file.oldLines) : null,
    modified:
      !file.isPartial || provided?.modifiedText !== undefined ? sourceOffsets(file.newLines) : null,
  }
}

function sourceOffsets(lines: readonly string[]): readonly number[] {
  if (lines.length === 0) return [0]
  let offset = 0
  return lines.map((line) => {
    const start = offset
    offset += line.length + 1
    return start
  })
}

export function createDiffPaneRows(
  file: DiffFile,
  offsets: DiffSourceOffsets,
  rows: readonly DiffRenderRow[],
  live: boolean,
  text?: string,
): DiffPaneRows {
  return new PaneRowsBuilder(file, offsets, rows, live).build(text)
}

class PaneRowsBuilder {
  private readonly mappings: DiffRowMapping[] = []
  private readonly byBufferRow: BufferMapping[] = []
  private readonly byInjectedId = new Map<string, DiffRowMapping>()
  private readonly bySource = {
    original: new Map<number, BufferMapping>(),
    modified: new Map<number, BufferMapping>(),
  }
  private readonly content: BufferMapping[] = []
  private readonly injectedRows: EditorInjectedTextRow[] = []
  private readonly decorations = new Map<number, VirtualizedTextRowDecoration>()
  private readonly inlineRanges: { start: number; end: number }[] = []
  private pending: DiffRowMapping[] = []
  private bufferRow = 0
  private offset = 0

  constructor(
    private readonly file: DiffFile,
    private readonly offsets: DiffSourceOffsets,
    private readonly rows: readonly DiffRenderRow[],
    private readonly live: boolean,
  ) {}

  build(text?: string): DiffPaneRows {
    for (const row of this.rows) this.append(row)
    this.flushChrome(Math.max(0, this.bufferRow - 1), this.bufferRow === 0 ? 'before' : 'after')
    const contentRows = this.content.map(({ row }) => row)
    return {
      expandable: this.rows.some((row) => row.expandable === true),
      rows: this.rows,
      mappings: this.mappings,
      text: text ?? contentRows.map((row) => row.text).join('\n'),
      contentRows,
      injectedRows: this.injectedRows,
      decorations: this.decorations,
      digits: diffGutterDigits(this.rows),
      inlineRanges: this.inlineRanges,
      bufferRow: (index) => this.byBufferRow[index],
      injectedRow: (id) => this.byInjectedId.get(id),
      sourceAtOffset: (offset, side) => this.sourceAtOffset(offset, side),
      offsetAtSource: ({ side, line, column }) => this.offsetAtSource(side, line, column),
    }
  }

  private append(row: DiffRenderRow): void {
    const original = this.sourceSpan('original', row.oldLineNumber, row.text)
    const modified = this.sourceSpan('modified', row.newLineNumber, row.text)
    const source = { index: this.mappings.length, row, original, modified }
    if ((!original && !modified) || (this.live && !modified)) {
      const mapping = { ...source, buffer: null }
      this.pending.push(mapping)
      this.mappings.push(mapping)
      return
    }

    this.flushChrome(this.bufferRow, 'before')
    const buffer = { row: this.bufferRow, start: this.offset, end: this.offset + row.text.length }
    const mapping = { ...source, buffer }
    this.mappings.push(mapping)
    this.content.push(mapping)
    if (original) this.bySource.original.set(original.line, mapping)
    if (modified) this.bySource.modified.set(modified.line, mapping)
    const decoration = diffRowDecoration(row, this.live)
    const count = diffDisplayRowCount(row.text)
    for (let index = 0; index < count; index++) {
      this.byBufferRow.push(mapping)
      if (decoration) this.decorations.set(this.bufferRow + index, decoration)
    }
    for (const range of row.inlineRanges ?? []) {
      if (range.end <= range.start) continue
      this.inlineRanges.push({ start: this.offset + range.start, end: this.offset + range.end })
    }
    this.bufferRow += count
    this.offset = buffer.end + 1
  }

  private flushChrome(anchorBufferRow: number, placement: 'before' | 'after'): void {
    for (const mapping of this.pending) {
      const { row } = mapping
      const decoration = diffRowDecoration(row, this.live)
      const parts = row.text.split('\n')
      for (const [part, text] of parts.entries())
        this.appendChrome(mapping, part, text, anchorBufferRow, placement, decoration)
    }
    this.pending = []
  }

  private appendChrome(
    mapping: DiffRowMapping,
    part: number,
    text: string,
    anchorBufferRow: number,
    placement: 'before' | 'after',
    decoration: VirtualizedTextRowDecoration | null,
  ): void {
    const order = this.injectedRows.length
    const id = chromeId(mapping.row, part, order)
    this.byInjectedId.set(id, mapping)
    this.injectedRows.push({
      id,
      anchorBufferRow,
      placement,
      order,
      text,
      className: decoration?.className,
      gutterClassName: decoration?.gutterClassName,
    })
  }

  private sourceSpan(
    side: DiffPaneSide,
    line: number | undefined,
    text: string,
  ): DiffSourceSpan | null {
    if (line === undefined) return null
    const original = side === 'original'
    const path = original ? (this.file.oldPath ?? this.file.path) : this.file.newPath
    const offset = this.offsets[side]?.[line - 1] ?? null
    const sourceText =
      offset === null
        ? text
        : ((original ? this.file.oldLines : this.file.newLines)[line - 1] ?? '')
    return {
      side,
      path,
      line,
      offset,
      length: sourceText.length,
      columnDelta: bomColumnDelta(sourceText, text),
    }
  }

  private sourceAtOffset(offset: number, side?: DiffPaneSide): DiffSourceLocation | null {
    if (!Number.isInteger(offset) || offset < 0) return null
    const mapping = this.content[contentIndexAt(this.content, offset)]
    if (!mapping || offset > mapping.buffer.end) return null
    const source = side ? mapping[side] : (mapping.modified ?? mapping.original)
    if (!source) return null
    const column = offset - mapping.buffer.start + source.columnDelta
    if (column < 0 || column > source.length) return null
    return {
      side: source.side,
      line: source.line,
      path: source.path,
      column,
      offset: source.offset === null ? null : source.offset + column,
    }
  }

  private offsetAtSource(side: DiffPaneSide, line: number, column: number): number | null {
    const mapping = this.bySource[side].get(line)
    const source = mapping?.[side]
    if (!mapping || !source || !Number.isInteger(column) || column < 0 || column > source.length)
      return null
    const paneColumn = column - source.columnDelta
    if (paneColumn < 0 || paneColumn > mapping.row.text.length) return null
    return mapping.buffer.start + paneColumn
  }
}

function chromeId(row: DiffRenderRow, part: number, order: number): string {
  if (row.expandKey) return `singapore.diff:region:${row.expandKey}:${part}`
  if (row.type === 'deletion' && row.oldLineNumber !== undefined)
    return `singapore.diff:deletion:${row.oldLineNumber}:${part}`
  return `singapore.diff:chrome:${order}`
}

function bomColumnDelta(source: string, displayed: string): number {
  if (source.length === displayed.length) return 0
  if (source.startsWith('\uFEFF') && source.slice(1) === displayed) return 1
  if (displayed.startsWith('\uFEFF') && displayed.slice(1) === source) return -1
  return 0
}

function contentIndexAt(rows: readonly BufferMapping[], offset: number): number {
  let start = 0
  let end = rows.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (rows[mid]!.buffer.start <= offset) start = mid + 1
    else end = mid
  }
  return start - 1
}

export function publishDiffPane(
  rows: DiffPaneRows,
  tokens: readonly EditorToken[],
  syntaxReady: boolean,
): DiffPaneProjection {
  return {
    get text() {
      return rows.text
    },
    get rows() {
      return rows.rows
    },
    get mappings() {
      return rows.mappings
    },
    sourceAtOffset: rows.sourceAtOffset,
    offsetAtSource: rows.offsetAtSource,
    tokens,
    syntaxReady,
  }
}

function diffRowDecoration(row: DiffRenderRow, live: boolean): VirtualizedTextRowDecoration | null {
  if (row.type === 'context') return null

  const expandable = row.expandable ? ' editor-diff-row-expandable' : ''
  return {
    snapshotStyle: 'colors',
    className: `editor-diff-row editor-diff-row-${row.type}${expandable}`,
    gutterClassName: live
      ? undefined
      : `editor-diff-gutter-row editor-diff-gutter-band-${row.type}`,
  }
}
