import type { EditorToken, TextOffsetRange, TextReadSnapshot } from '@singapore-editor/core'
import { getPieceTreeSnapshot } from '@singapore-editor/core/internals'
import { createPluginFactory } from './editor/configuration/pluginRequests'
import type {
  EditorPlugin,
  EditorViewContribution,
  EditorViewContributionContext,
  EditorViewSnapshot,
} from './plugins'
import { EditorViewContributionUpdateKind } from './viewContributionUpdateKind'
import { serializeTokenStyle } from './style-utils'

export type HighlightRequest = {
  readonly snapshot: TextReadSnapshot
  /** Contiguous mounted spans, excluding any text hidden by a fold. */
  readonly ranges: readonly TextOffsetRange[]
  readonly signal: AbortSignal
}

export type HighlightSource = {
  /** Return half-open UTF-16 token offsets in the supplied snapshot. */
  highlight(request: HighlightRequest): Promise<readonly EditorToken[]>
  onError?(error: unknown): void
  dispose?(): void
}

/** A borrowed snippet highlighter such as @singapore-editor/highlighting's service. */
export type HighlightingOptions = {
  readonly service: {
    highlight(
      text: string,
      options: { language: string; filename?: string; signal: AbortSignal },
    ): Promise<{ readonly tokens: readonly EditorToken[] }>
  }
  readonly language: string
  readonly filename?: string
  readonly onError?: (error: unknown) => void
}

function snippets({ service, language, filename, onError }: HighlightingOptions): HighlightSource {
  return {
    onError,
    async highlight({ snapshot, ranges, signal }) {
      const parts = await Promise.all(
        ranges.map(async ({ start, end }) => {
          if (start === end) return []
          const { tokens } = await service.highlight(snapshot.readRange(start, end), {
            language,
            filename,
            signal,
          })
          if (start === 0) return tokens
          return tokens.map((token) => ({
            ...token,
            start: token.start + start,
            end: token.end + start,
          }))
        }),
      )
      return parts.flat()
    },
  }
}

function firstTextRow(rows: readonly PaintRow[], start: number): number {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (rows[middle]!.end <= start) low = middle + 1
    else high = middle
  }
  return low
}

type SourceFactory = (context: EditorViewContributionContext) => HighlightSource
type PaintRow = {
  readonly start: number
  readonly end: number
  readonly index: number
  tokens: EditorToken[]
}

function visibleText(snapshot: EditorViewSnapshot): PaintRow[] {
  const rows: PaintRow[] = []
  for (const row of snapshot.visibleRows) {
    if (!row.primaryText) continue
    const start = row.chunks[0]?.sourceStartOffset ?? row.startOffset
    const end = row.chunks.at(-1)?.sourceEndOffset ?? row.endOffset
    rows.push({
      start,
      end,
      index: row.index,
      tokens: [],
    })
  }
  return rows
}

function mountedRanges(rows: readonly PaintRow[]): TextOffsetRange[] {
  const ranges: { start: number; end: number }[] = []
  for (const row of rows) {
    const previous = ranges.at(-1)
    if (previous && row.start <= previous.end + 1) previous.end = Math.max(previous.end, row.end)
    else ranges.push({ start: row.start, end: row.end })
  }
  return ranges
}

function distribute(rows: readonly PaintRow[], token: EditorToken): void {
  if (!Number.isInteger(token.start) || !Number.isInteger(token.end) || token.end <= token.start)
    return
  for (let index = firstTextRow(rows, token.start); index < rows.length; index++) {
    const row = rows[index]!
    if (row.start >= token.end) break
    if (row.start === row.end) continue
    row.tokens.push({
      start: Math.max(0, token.start - row.start),
      end: Math.min(row.end, token.end) - row.start,
      style: token.style,
    })
  }
}

function sameWindow(left: readonly PaintRow[], right: readonly PaintRow[]): boolean {
  return (
    left.length === right.length &&
    left.every((row, i) => row.start === right[i]!.start && row.end === right[i]!.end)
  )
}

function retainColors(
  previous: readonly PaintRow[],
  rows: readonly PaintRow[],
  before: TextReadSnapshot,
  after: TextReadSnapshot,
): void {
  if (before !== after) {
    const identity = getPieceTreeSnapshot(before)?.buffers.identity
    if (!identity || identity !== getPieceTreeSnapshot(after)?.buffers.identity) return
  }
  const byIndex = new Map(previous.map((row) => [row.index, row]))
  for (const row of rows) {
    const prior = byIndex.get(row.index)
    if (!prior?.tokens.length || prior.end - prior.start !== row.end - row.start) continue
    const same = before === after && prior.start === row.start
    if (same || before.readRange(prior.start, prior.end) === after.readRange(row.start, row.end))
      row.tokens = prior.tokens
  }
}

type Group = { readonly style: EditorToken['style']; readonly ranges: TextOffsetRange[] }

class ViewportHighlights implements EditorViewContribution {
  readonly inputs = ['content', 'layout', 'viewport'] as const
  private rows: PaintRow[] = []
  private snapshot: TextReadSnapshot | null = null
  private languageId: EditorViewSnapshot['languageId'] = null
  private request: AbortController | null = null
  private readonly names = new Map<string, string>()
  private nextName = 0

  constructor(
    private readonly view: EditorViewContributionContext,
    private readonly source: HighlightSource,
    private readonly language?: string,
  ) {}

  update(snapshot: EditorViewSnapshot, kind: EditorViewContributionUpdateKind): void {
    if (this.languageId !== snapshot.languageId) {
      this.reset()
      this.languageId = snapshot.languageId
    }
    if (this.language !== undefined && this.language !== snapshot.languageId) return
    const rows = visibleText(snapshot)
    if (this.snapshot === snapshot.textSnapshot && sameWindow(rows, this.rows)) return
    this.request?.abort()
    if (
      this.snapshot &&
      kind !== EditorViewContributionUpdateKind.document &&
      kind !== EditorViewContributionUpdateKind.clear
    )
      retainColors(this.rows, rows, this.snapshot, snapshot.textSnapshot)
    this.snapshot = snapshot.textSnapshot
    this.rows = rows
    this.paint()
    if (!this.view.hasDocument() || !this.snapshot.length || !rows.length) return
    this.request = new AbortController()
    void this.query({
      snapshot: this.snapshot,
      ranges: mountedRanges(rows),
      signal: this.request.signal,
    })
  }

  private async query(request: HighlightRequest): Promise<void> {
    try {
      const tokens = await this.source.highlight(request)
      if (request.signal.aborted) return
      const current = this.view.getSnapshot()
      if (request.snapshot !== current.textSnapshot || this.languageId !== current.languageId)
        return
      for (const row of this.rows) row.tokens = []
      for (const token of tokens) distribute(this.rows, token)
      this.paint()
    } catch (error) {
      if (request.signal.aborted) return
      this.clear()
      if (this.source.onError) this.source.onError(error)
      else globalThis.reportError(error)
    }
  }

  private paint(): void {
    const groups = new Map<string, Group>()
    for (const row of this.rows) {
      for (const token of row.tokens) {
        const key = serializeTokenStyle(token.style)
        const group = groups.get(key) ?? { style: token.style, ranges: [] as TextOffsetRange[] }
        group.ranges.push({ start: row.start + token.start, end: row.start + token.end })
        groups.set(key, group)
      }
    }
    for (const [key, name] of this.names) {
      if (groups.has(key)) continue
      this.view.clearRangeHighlight(name)
      this.names.delete(key)
    }
    for (const [key, group] of groups) {
      const name =
        this.names.get(key) ?? this.view.highlightPrefix + 'viewport-syntax-' + this.nextName++
      this.names.set(key, name)
      this.view.setRangeHighlight(name, group.ranges, group.style)
    }
  }

  private clear(): void {
    for (const name of this.names.values()) this.view.clearRangeHighlight(name)
    this.names.clear()
    this.rows = []
  }

  private reset(): void {
    this.request?.abort()
    this.request = null
    this.clear()
    this.snapshot = null
  }

  dispose(): void {
    this.reset()
    this.source.dispose?.()
  }
}

type HighlightingRequest = HighlightingOptions | { readonly createSource: SourceFactory }

const requestHighlighting = createPluginFactory<HighlightingRequest>({
  name: 'syntaxHighlighting',
  create(options, onSetupFailure) {
    const create = 'createSource' in options ? options.createSource : () => snippets(options)
    const language = 'language' in options ? options.language : undefined
    function createContribution(view: EditorViewContributionContext) {
      try {
        return new ViewportHighlights(view, create(view), language)
      } catch (error) {
        onSetupFailure()
        throw error
      }
    }
    return {
      name: 'syntaxHighlighting',
      primaryLanguage: language === undefined ? undefined : { id: language },
      requiresRows: true,
      activate: (context) => context.registerViewContribution({ createContribution }),
    }
  },
})

/** Highlight mounted text. Borrow a snippet service or create a source owned by each view. */
export function syntaxHighlighting(source: HighlightingOptions | SourceFactory): EditorPlugin {
  return requestHighlighting(typeof source === 'function' ? { createSource: source } : source)
}
