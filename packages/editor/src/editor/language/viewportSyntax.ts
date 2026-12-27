import type { EditorPresentation } from '../view/presentation'
import type {
  EditorSyntaxRange,
  EditorTokenStore,
  PortableAbortSignal,
} from '@singapore-editor/core'
import type { EditorAnalysisDisplayDemand } from '@singapore-editor/core/internals'
import type { EditorSyntaxInstallation } from './syntaxPipeline'
import { type EditorDocumentController, editorBufferSession } from '../documentController'
import type { EditorLifecycleLogger } from '../lifecycleLogger'
import { clamp } from '../../style-utils'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import type { VirtualizedTextViewState } from '../../virtualization/virtualizedTextViewTypes'
import type { FixedRowVisibleRange } from '../../virtualization/viewport/fixedRowVirtualizer'

const VISIBLE_SYNTAX_OVERSCAN_CHARS = 20_000

// The look-ahead is asked for whole on each viewport change, so its size is per-step worker work.
// 64,000 characters ahead (about a thousand lines) asked a 50,000-line file for about 5.5 million
// characters over a 60-step scroll, against 9 to 12 million with 250,000.
const VISIBLE_SYNTAX_TRAILING_CHARS = 32_000

const VISIBLE_SYNTAX_LEAD_CHARS = 64_000

const VISIBLE_SYNTAX_MAX_LEAD_CHARS = 192_000

const VISIBLE_SYNTAX_SCROLL_DELAY_MS = 16

const REVEAL_OVERSCAN_DELAY_MS = 48

const MAX_REVEAL_UNITS = 8_192

const BACKGROUND_SYNTAX_WARM_DELAY_MS = 80

type SyntaxScrollDirection = -1 | 0 | 1

function syntaxScrollDirection(delta: number): SyntaxScrollDirection {
  if (delta > 0) return 1
  if (delta < 0) return -1
  return 0
}

function mountedRanges(
  rows: VirtualizedTextViewState['mountedRows'],
  visible?: FixedRowVisibleRange,
): EditorSyntaxRange[] {
  const ranges: EditorSyntaxRange[] = []
  for (const row of rows) {
    if (row.source !== 'document') continue
    if (visible && (row.index < visible.start || row.index >= visible.end)) continue
    const start = row.chunks[0]?.startOffset ?? row.startOffset
    const end = row.chunks.at(-1)?.endOffset ?? row.endOffset
    if (end <= start) continue
    const last = ranges.at(-1)
    if (last && start <= last.endIndex + 2) {
      ranges[ranges.length - 1] = {
        startIndex: last.startIndex,
        endIndex: Math.max(end, last.endIndex),
      }
      continue
    }
    ranges.push({ startIndex: start, endIndex: end })
  }
  return ranges
}

export class EditorViewportSyntax {
  private viewportPainted = false
  private viewportPaintPending = false
  private hasShownViewport = false
  private limitedRows: FixedRowVisibleRange | null = null

  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly presentation: EditorPresentation,
    private readonly getInstallation: () => EditorSyntaxInstallation,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly viewportChanged: (width: number, height: number) => void,
  ) {}

  private lastSyntaxScrollTop: number | null = null

  private syntaxScrollDeltaPx = 0

  private syntaxScrollDirection: SyntaxScrollDirection = 0

  private preparedReveal: { row: number; textVersion: number; signal: PortableAbortSignal } | null =
    null

  private deferredRevealTop: number | null = null

  private consumePreparedReveal(scrollRow: number): boolean {
    const reveal = this.preparedReveal
    this.preparedReveal = null
    return (
      reveal !== null &&
      !reveal.signal.aborted &&
      reveal.textVersion === this.document.textVersion &&
      reveal.row === scrollRow
    )
  }

  handleViewportScroll(): void {
    this.refreshLimitedRows()
    this.publishSyntaxDisplayDemand()
    // Within the mounted window the virtualizer reports only scroll position.
    // The first move beyond a prepared screen needs its deferred colors now.
    if (this.deferredRevealTop === null && !this.preparedReveal) return
    const { scrollTop, scrollRow } = this.view.getViewport('unclipped')
    if (scrollTop === this.deferredRevealTop) return
    if (this.consumePreparedReveal(scrollRow)) {
      this.deferredRevealTop = scrollTop
      return
    }
    this.deferredRevealTop = null
    this.getInstallation().pipeline.refreshVisibleRange(this.document.documentVersion, {
      delayMs: 0,
    })
  }

  readonly handleViewportChange = (prepared = false): void => {
    // A round trip in a single update can leave the row key unchanged.
    // A deferred palette or ownership change still needs its first scan.
    if (this.viewportPaintPending && this.view.canPaintViewportTokens(this.document.textSnapshot))
      this.adoptTokens(this.getInstallation().baseTokens)
    this.refreshLimitedRows()
    if (!prepared) this.publishSyntaxDisplayDemand()
    const { scrollTop, scrollRow, viewportWidth, viewportHeight } = this.view.getState()
    if (viewportHeight > 0) this.hasShownViewport = true
    this.updateSyntaxScrollTracking(scrollTop)
    const visibleRange = this.visibleSyntaxRange()
    const preparedReveal = this.consumePreparedReveal(scrollRow)
    this.deferredRevealTop = preparedReveal ? scrollTop : null
    this.getInstallation().pipeline.refreshVisibleRange(this.document.documentVersion, {
      delayMs: preparedReveal ? REVEAL_OVERSCAN_DELAY_MS : 0,
      replacePending: preparedReveal,
      range: visibleRange,
    })
    this.getInstallation().pipeline.prefetchVisibleRange(
      this.document.documentVersion,
      this.visibleSyntaxPrefetchRange(),
      {
        delayMs: preparedReveal ? REVEAL_OVERSCAN_DELAY_MS : VISIBLE_SYNTAX_SCROLL_DELAY_MS,
      },
    )
    this.getInstallation().pipeline.warmSyntaxAroundRange(
      this.document.documentVersion,
      visibleRange,
      {
        delayMs: BACKGROUND_SYNTAX_WARM_DELAY_MS,
      },
    )
    this.viewportChanged(viewportWidth, viewportHeight)
    this.telemetry.log({
      action: 'editor.viewport.changed',
      level: 'debug',
      syntax: {
        visibleRange,
      },
      viewport: this.viewportLogContext(),
    })
  }

  visibleSyntaxRange(): EditorSyntaxRange | null {
    return this.syntaxRangeAroundMountedRows(
      VISIBLE_SYNTAX_OVERSCAN_CHARS,
      VISIBLE_SYNTAX_OVERSCAN_CHARS,
    )
  }

  prepareLineReveal(row: number, signal: PortableAbortSignal): Promise<boolean> | undefined {
    const installation = this.getInstallation()
    if (
      !installation.installed ||
      this.view.rowsSuspended ||
      this.view.isProvisional ||
      this.view.isRenderingAtomically
    )
      return
    const { viewportHeight, metrics, wrapActive, foldMapActive } = this.view.getState()
    if (viewportHeight <= 0 || wrapActive || foldMapActive) return
    const count = Math.ceil(viewportHeight / metrics.rowHeight)
    const lines = this.view.getLineStartsView()
    const first = clamp(Math.floor(row), 0, Math.max(0, lines.length - count))
    const startIndex = lines.at(first) ?? 0
    const endIndex = lines.at(first + count) ?? this.document.textSnapshot.length
    if (endIndex <= startIndex || endIndex - startIndex > MAX_REVEAL_UNITS) return
    const textVersion = this.document.textVersion
    return installation.pipeline
      .prepareReveal?.({ startIndex, endIndex }, signal)
      ?.then((ready) => {
        if (!ready || signal.aborted || this.document.textVersion !== textVersion) return false
        this.preparedReveal = { row: first, textVersion, signal }
        return true
      })
  }

  prepareMountedTokens(): { tokens?: EditorTokenStore } | undefined {
    const installation = this.getInstallation()
    if (!installation) return
    const demand = installation.installed ? this.frameDemand() : null
    const provider = installation.viewportHighlighter
    if (!demand && !provider) return
    const prepared: { tokens?: EditorTokenStore } = {}
    const previous = installation.pipeline.tokens
    if (demand) {
      installation.pipeline.setDisplayDemand(demand, (tokens) => {
        prepared.tokens = tokens
      })
    }
    if (provider) {
      const paint = this.tokensForPaint(installation.baseTokens)
      if (paint !== previous || prepared.tokens) prepared.tokens = paint
    }
    return prepared
  }

  /** Withdrawing the previous preview can change rows on either side of an edit. */
  adoptTokens(base: EditorTokenStore): void {
    const previous = this.viewportPainted
    const tokens = this.tokensForPaint(base)
    this.view.adoptTokens(tokens, previous || this.viewportPainted)
  }

  // The virtualizer keeps its mounted rows during small scrolls. Only a
  // highlighter that skipped overscan needs a new scan inside that window.
  private refreshLimitedRows(): void {
    const painted = this.limitedRows
    if (!painted || !this.view.canPaintViewportTokens(this.document.textSnapshot)) return
    const { start, end } = this.view.getViewport().visibleRange
    // The previous scan may have exhausted its budget on leading rows.
    // Even a smaller window can expose an unpainted tail near EOF.
    if (start === painted.start && end === painted.end) return
    this.getInstallation().refreshViewportHighlighter()
  }

  /** Same-line edits publish without remounting rows. A queued remount prepares its own colors. */
  private tokensForPaint(base: EditorTokenStore): EditorTokenStore {
    this.viewportPainted = false
    this.limitedRows = null
    const installation = this.getInstallation()
    const provider = installation.viewportHighlighter
    const snapshot = this.document.textSnapshot
    this.viewportPaintPending = provider !== null && !this.view.canPaintViewportTokens(snapshot)
    if (!provider || this.viewportPaintPending) return base
    const mounted = this.view.getState().mountedRows
    let ranges = mountedRanges(mounted)
    const limit = provider.maxInputLength
    if (limit !== undefined && ranges.reduce((n, r) => n + r.endIndex - r.startIndex, 0) > limit) {
      this.limitedRows = this.view.getViewport().visibleRange
      ranges = mountedRanges(mounted, this.limitedRows)
    }
    // Before first layout a plain editor may have no geometry yet. After
    // a real viewport has been shown, hiding it must leave no rows to copy.
    if (!mounted.length && !this.hasShownViewport)
      ranges.push({ startIndex: 0, endIndex: snapshot.length })
    const id = this.document.documentId?.split(/[?#]/, 1)[0]
    const source = this.document.viewportHighlight ?? this.document
    const tokens = installation.paintViewport(provider, {
      textSnapshot: snapshot,
      languageId: source.languageId,
      filename: source.filename ?? (id?.includes('.') ? id : undefined),
      ranges,
    })
    this.viewportPainted = installation.viewportHighlightMode !== undefined
    return tokens
  }

  publishSyntaxDisplayDemand(): void {
    this.getInstallation()?.pipeline.setDisplayDemand(this.frameDemand() ?? { kind: 'unknown' })
  }

  private frameDemand(): EditorAnalysisDisplayDemand | null {
    const session = editorBufferSession(this.document.session)
    if (
      !session ||
      this.presentation.preparing ||
      this.presentation.committing ||
      this.view.isProvisional ||
      this.view.isRenderingAtomically ||
      this.document.textSnapshot !== session.buffer.getTextSnapshot()
    )
      return null
    const range = this.syntaxRangeAroundMountedRows(0, 0)
    if (!range) return null
    return {
      kind: 'frame',
      snapshot: session.buffer.getTextSnapshot(),
      ranges: [range],
    }
  }

  visibleSyntaxPrefetchRange(): EditorSyntaxRange | null {
    if (this.view.rowsSuspended) return null
    const viewState = this.view.getState()
    const rows = viewState.mountedRows
    const first = rows[0]
    const last = rows.at(-1)
    if (!first || !last) return null

    const lead = this.visibleSyntaxLeadChars(first, last)
    const before = this.syntaxScrollDirection <= 0 ? lead : VISIBLE_SYNTAX_TRAILING_CHARS
    const after = this.syntaxScrollDirection >= 0 ? lead : VISIBLE_SYNTAX_TRAILING_CHARS

    return this.syntaxRangeAroundMountedRows(before, after)
  }

  syntaxRangeAroundMountedRows(before: number, after: number): EditorSyntaxRange | null {
    if (this.view.rowsSuspended) {
      return { startIndex: 0, endIndex: Math.min(this.document.textSnapshot.length, 1) }
    }
    if (this.view.isProvisional || this.view.isRenderingAtomically) {
      const range = this.view.preparedVisibleRange()
      return {
        startIndex: Math.max(0, range.startIndex - before),
        endIndex: Math.min(this.document.textSnapshot.length, range.endIndex + after),
      }
    }
    const rows = this.view.getState().mountedRows
    const first = rows[0]
    const last = rows.at(-1)
    if (!first || !last) return null

    return {
      startIndex: Math.max(0, first.startOffset - before),
      endIndex: Math.min(this.document.textSnapshot.length, last.endOffset + after),
    }
  }

  private updateSyntaxScrollTracking(scrollTop: number): void {
    const previousScrollTop = this.lastSyntaxScrollTop
    this.lastSyntaxScrollTop = scrollTop
    if (previousScrollTop === null) {
      this.syntaxScrollDeltaPx = 0
      this.syntaxScrollDirection = 0
      return
    }

    const delta = scrollTop - previousScrollTop
    this.syntaxScrollDeltaPx = Math.abs(delta)
    this.syntaxScrollDirection = syntaxScrollDirection(delta)
  }

  private visibleSyntaxLeadChars(
    first: { readonly startOffset: number; readonly top: number },
    last: {
      readonly endOffset: number
      readonly top: number
      readonly height: number
    },
  ): number {
    const textSpan = Math.max(1, last.endOffset - first.startOffset)
    const pixelSpan = Math.max(1, last.top + last.height - first.top)
    const velocityLead = Math.ceil(this.syntaxScrollDeltaPx * (textSpan / pixelSpan) * 2)
    return clamp(
      Math.max(VISIBLE_SYNTAX_LEAD_CHARS, velocityLead),
      VISIBLE_SYNTAX_LEAD_CHARS,
      Math.min(VISIBLE_SYNTAX_MAX_LEAD_CHARS, this.document.textSnapshot.length),
    )
  }

  private viewportLogContext(): Record<string, unknown> {
    const viewState = this.view.getState()
    return {
      clientHeight: viewState.viewportHeight,
      clientWidth: viewState.viewportWidth,
      contentWidth: viewState.contentWidth,
      lineCount: viewState.lineCount,
      mountedRowCount: viewState.mountedRows.length,
      scrollHeight: viewState.scrollHeight,
      scrollLeft: viewState.scrollLeft,
      scrollTop: viewState.scrollTop,
      scrollWidth: viewState.scrollWidth,
      totalHeight: viewState.totalHeight,
      visibleRange: viewState.visibleRange,
    }
  }
}
