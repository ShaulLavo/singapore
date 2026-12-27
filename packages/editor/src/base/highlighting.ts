import type { DocumentTextSnapshot, EditorToken, TextOffsetRange } from '@singapore-editor/core'
import { serializeTokenStyle } from '../style-utils'
import {
  getSharedTokenHighlights,
  type SharedTokenHighlights,
} from '../virtualization/sharedTokenHighlights'
import { scheduleHighlightRepaintNudge } from '../virtualization/geckoHighlightRepaint'
import { firstTextRow } from './rows'
import type { EditorPlugin, EditorPluginContext, EditorRow } from './types'

export type HighlightRequest = {
  readonly snapshot: DocumentTextSnapshot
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

function mountedRanges(rows: readonly EditorRow[]): TextOffsetRange[] {
  const ranges: { start: number; end: number }[] = []
  for (const row of rows) {
    const previous = ranges.at(-1)
    if (previous && previous.end + 1 === row.start) previous.end = row.end
    else ranges.push({ start: row.start, end: row.end })
  }
  return ranges
}

type Mark = { readonly row: number; readonly text: string | null; readonly range: AbstractRange }
type Group = { readonly highlight: Highlight; marks: Mark[] }

class Paint {
  private readonly groups = new Map<string, Group>()
  constructor(private readonly shared: SharedTokenHighlights) {}

  retain(rows?: readonly EditorRow[]): void {
    const nodes = rows && new Map(rows.map((line) => [line.row, line.element.firstChild]))
    for (const group of this.groups.values()) {
      group.marks = group.marks.filter(({ row, text, range }) => {
        const node = nodes?.get(row)
        if (node === range.startContainer && node.nodeValue === text) return true
        group.highlight.delete(range)
        return false
      })
    }
  }

  replace(rows: readonly EditorRow[], tokens: readonly EditorToken[]): void {
    this.retain()
    for (const token of tokens) this.paintToken(rows, token)
    for (const [key, group] of this.groups) {
      if (group.marks.length) continue
      this.shared.release(key)
      this.groups.delete(key)
    }
    this.shared.flush()
  }

  private paintToken(rows: readonly EditorRow[], token: EditorToken): void {
    if (!Number.isInteger(token.start) || !Number.isInteger(token.end) || token.end <= token.start)
      return
    const low = firstTextRow(rows, token.start)
    const key = 'base:' + serializeTokenStyle(token.style)
    for (let index = low; index < rows.length; index++) {
      const line = rows[index]!
      if (line.start >= token.end) break
      if (line.start === line.end) continue
      const group = this.groups.get(key) ?? this.createGroup(key, token)
      const node = line.element.firstChild!
      const range = new StaticRange({
        startContainer: node,
        startOffset: Math.max(0, token.start - line.start),
        endContainer: node,
        endOffset: Math.min(line.end, token.end) - line.start,
      })
      group.highlight.add(range)
      group.marks.push({ row: line.row, text: node.nodeValue, range })
    }
  }

  private createGroup(key: string, token: EditorToken): Group {
    const { highlight } = this.shared.acquire(key, token.style, '.sg-base-line')
    const group: Group = { highlight, marks: [] }
    this.groups.set(key, group)
    return group
  }
}

class ViewHighlighter {
  private previous: readonly EditorRow[] = []
  private snapshot?: DocumentTextSnapshot
  private request?: AbortController
  private disposed = false

  constructor(
    private readonly editor: EditorPluginContext,
    private readonly source: HighlightSource,
    private readonly paint: Paint,
  ) {}

  update(): void {
    const snapshot = this.editor.getTextSnapshot()
    const rows = this.editor.visibleRows
    if (
      this.disposed ||
      (snapshot === this.snapshot &&
        rows.length === this.previous.length &&
        rows.every((row, i) => row === this.previous[i]))
    )
      return
    const sameDocument =
      snapshot.snapshot.buffers.identity === this.snapshot?.snapshot.buffers.identity
    this.previous = rows
    this.snapshot = snapshot
    this.request?.abort()
    const ranges = mountedRanges(rows)
    if (!ranges.length || snapshot.length === 0) return this.paint.replace([], [])
    this.paint.retain(sameDocument ? rows : undefined)
    this.request = new AbortController()
    void this.requestTokens({ snapshot, ranges, signal: this.request.signal }, rows)
  }

  private async requestTokens(
    request: HighlightRequest,
    rows: readonly EditorRow[],
  ): Promise<void> {
    try {
      const tokens = await this.source.highlight(request)
      if (request.signal.aborted || request.snapshot !== this.editor.getTextSnapshot()) return
      this.paint.replace(rows, tokens)
      scheduleHighlightRepaintNudge(
        this.editor.content.ownerDocument.defaultView?.CSS.highlights ?? null,
      )
    } catch (error) {
      if (request.signal.aborted) return
      this.paint.replace([], [])
      if (this.source.onError) this.source.onError(error)
      else globalThis.reportError(error)
    }
  }

  dispose(): void {
    this.disposed = true
    this.request?.abort()
    this.paint.replace([], [])
    this.source.dispose?.()
  }
}

export function syntaxHighlighting(
  source: HighlightingOptions | ((editor: EditorPluginContext) => HighlightSource),
): EditorPlugin {
  return {
    name: 'syntaxHighlighting',
    activate(editor) {
      const document = editor.content.ownerDocument
      const shared = getSharedTokenHighlights(
        document,
        document.defaultView?.CSS.highlights ?? null,
      )
      if (!shared) return {}
      const provider = typeof source === 'function' ? source(editor) : snippets(source)
      return new ViewHighlighter(editor, provider, new Paint(shared))
    },
  }
}
