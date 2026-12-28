import {
  createPlugin,
  EDITOR_SNIPPET_TOKENS_FEATURE,
  type EditorInput,
  type EditorDecorationContributionContext,
  type EditorGutterRowContext,
  type EditorPlugin,
  type EditorPluginContext,
  type EditorPointHit,
  type EditorViewScope,
  type EditorViewContributionContext,
  type EditorViewSnapshot,
  type EditorVisiblePaintCapture,
} from '@singapore-editor/dom'
import type {
  EditorDisposable,
  EditorTokenStore,
  EditorToken,
  TextReadSnapshot,
} from '@singapore-editor/core'

import { publishDiffPane, type DiffPaneRows } from './browserProjection'
import type { DiffOptions, DiffPaneProjection, DiffRowMapping } from './browserTypes'
import { createDiffGutterContribution } from './diffGutter'
import { DiffSyntaxController, diffSyntaxLanguageId } from './diffSyntax'
import type { DiffGutterSide } from './gutters'
import { joinRenderLines } from './lines'
import type { DiffFile, DiffRenderRow } from './types'
import { DiffRenderRowType, DiffSide } from './types'

const INLINE_STYLE = { backgroundColor: 'rgba(255, 255, 255, 0.18)' }
const ROW_SOURCE = 'singapore.diff'

// A preview can be visible while the pane waits for its own syntax source.
// Only a standalone paint can supply tokens in the absence of that source.
const standalonePaint: EditorInput<EditorTokenStore | undefined> = {
  id: 'diff.standalone',
  kinds: ['tokens', 'content'],
  read: (snapshot) =>
    snapshot.viewportHighlightMode === 'standalone' ? snapshot.tokens : undefined,
}

export type DiffRowHit = {
  readonly side: DiffGutterSide
  readonly rowIndex: number
  readonly rows: readonly DiffRenderRow[]
  readonly mapping: DiffRowMapping
}

const panes = new WeakMap<Element, DiffPane>()

export function diffRowAtEvent(event: MouseEvent): DiffRowHit | null {
  const target = event.target
  if (!(target instanceof Element)) return null
  const scroll = target.closest('[data-editor-diff-side]')
  return scroll ? (panes.get(scroll)?.rowHit(event) ?? null) : null
}

export class DiffPane {
  private scope: EditorViewScope | null = null
  private context: EditorPluginContext | null = null
  private decorationContext: EditorDecorationContributionContext | null = null
  private injectedChanged: (() => void) | null = null
  private setDecorations: ((rows: DiffPaneRows) => void) | null = null
  private gutter: EditorDisposable | null = null
  private snippet: EditorDisposable | null = null
  private syntax: DiffSyntaxController | null = null
  private standaloneTokens: EditorTokenStore | undefined
  private syntaxFile: DiffFile | null = null
  private rows: DiffPaneRows | null = null
  private live = false
  private side: DiffGutterSide = DiffSide.stacked
  private applied: { readonly text: string; readonly snapshot: TextReadSnapshot } | null = null
  private syntaxOptions: Pick<
    DiffOptions,
    'syntaxBackend' | 'syntaxHighlight' | 'borrowPreparedSyntax'
  > = {}
  private current: {
    readonly rows: DiffPaneRows
    readonly tokens: EditorTokenStore | readonly EditorToken[] | undefined
    readonly projection: DiffPaneProjection
  } | null = null
  private expandable = false

  constructor(
    private readonly toggle: (key: string) => void,
    private readonly tokensChanged: () => void,
  ) {}

  plugin(name: string, mount?: (scope: EditorViewScope) => void): EditorPlugin {
    const plugin = createPlugin({
      name,
      view: (scope) => {
        this.attach(scope)
        mount?.(scope)
      },
    })
    return {
      ...plugin,
      activate: (context) => {
        if (this.context) throw new Error('Create one diff plugin per editor')
        this.context = context
        try {
          this.registerContributions(context)
          return plugin.activate(context)
        } catch (error) {
          this.context = null
          throw error
        }
      },
      deactivate: (context) => {
        if (this.context === context) this.context = null
      },
    }
  }

  private registerContributions(context: EditorPluginContext): void {
    context.registerInjectedTextRowProvider({
      getInjectedTextRows: () => this.rows?.injectedRows ?? [],
      onDidChangeInjectedTextRows: (listener) => {
        this.injectedChanged = listener
        return {
          dispose: () => {
            this.injectedChanged = null
          },
        }
      },
    })
    context.registerDecorationContribution({
      createContribution: (decoration) => {
        this.decorationContext = decoration
        this.setDecorations = (rows) => decoration.setRowDecorations(ROW_SOURCE, rows.decorations)
        return {
          dispose: () => {
            if (this.decorationContext === decoration) this.decorationContext = null
            this.setDecorations = null
            decoration.clearRowDecorations(ROW_SOURCE)
          },
        }
      },
    })
    context.registerViewContribution({
      createContribution: (view) => ({
        inputs: [],
        snapshotKey: 'diff-inline-v2',
        captureVisiblePaint: (snapshot) => this.captureInlinePaint(view, snapshot),
        update() {},
        dispose() {},
      }),
    })
  }

  getDecorationContext(): EditorDecorationContributionContext | null {
    return this.decorationContext
  }

  hasRenderedText(snapshot: TextReadSnapshot): boolean {
    return snapshot === this.applied?.snapshot
  }

  setRows(
    rows: DiffPaneRows,
    file: DiffFile,
    side: DiffGutterSide,
    live: boolean,
    options: DiffOptions,
  ): void {
    const scope = this.scope
    if (!scope) return

    const changedSide = this.side !== side || this.live !== live
    const backendChanged =
      options.syntaxBackend?.kind !== this.syntaxOptions.syntaxBackend?.kind ||
      options.syntaxBackend?.provider !== this.syntaxOptions.syntaxBackend?.provider
    const refreshSyntax =
      backendChanged ||
      changedSide ||
      options.syntaxHighlight !== this.syntaxOptions.syntaxHighlight ||
      options.borrowPreparedSyntax !== this.syntaxOptions.borrowPreparedSyntax
    this.rows = rows
    this.side = side
    this.live = live
    this.expandable = rows.expandable
    if (!this.expandable) this.clearPointerCursor()
    this.syntaxOptions = options
    this.ensureSyntax(refreshSyntax)
    const staticTextUnchanged =
      !live &&
      this.applied !== null &&
      this.applied.text === rows.text &&
      this.hasRenderedText(scope.editor.getTextSnapshot())
    this.applySyntax(file, staticTextUnchanged)

    scope.editor.runInPresentationUpdate(() => {
      this.ensureGutter(changedSide)
      if (!this.snippet || backendChanged) this.registerSnippet(scope)
      if (!live) this.applyStaticRows(scope, file, rows.text, staticTextUnchanged)
      this.setDecorations?.(rows)
      this.injectedChanged?.()
      scope.view.setRangeHighlight(this.highlightName(scope), rows.inlineRanges, INLINE_STYLE)
    })
  }

  private applyStaticRows(
    scope: EditorViewScope,
    file: DiffFile,
    text: string,
    unchanged: boolean,
  ) {
    const { editor } = scope
    const configuration = {
      documentMode: 'static',
      // The pane interleaves or omits rows. Only the viewport highlighter
      // should scan it. Structural syntax uses the source files.
      languageId: null,
      viewportHighlight: { languageId: diffSyntaxLanguageId(file), filename: file.path },
    } as const
    const tokens = this.staticTokens()
    if (!unchanged) {
      editor.setText(joinRenderLines([{ text }]), { ...configuration, tokens })
      this.applied = { text, snapshot: editor.getTextSnapshot() }
      return
    }
    editor.configureDocument(configuration)
    if (tokens === undefined) editor.releaseHostTokens()
    else editor.setTokens(tokens)
  }

  // No provider and a pending answer both leave room for a viewport
  // highlighter. A completed empty answer or an explicit opt-out is final.
  private staticTokens() {
    if (this.syntaxOptions.syntaxHighlight === false) return []
    if (!this.syntax?.isReady()) return undefined
    return this.syntax.getTokens()
  }

  projection(tokens?: EditorTokenStore): DiffPaneProjection | null {
    if (!this.rows) return null
    if (!this.live && !this.syntax && this.syntaxOptions.syntaxHighlight !== false)
      tokens = this.standaloneTokens
    const tokenSource = tokens ?? this.syntax?.getTokens()
    const ready = this.syntax?.isReady() ?? true
    if (
      this.current?.rows === this.rows &&
      this.current.tokens === tokenSource &&
      this.current.projection.syntaxReady === ready
    )
      return this.current.projection

    const projected = tokens?.toTokens() ?? this.syntax?.getTokens() ?? []
    const projection = publishDiffPane(this.rows, projected, ready)
    this.current = { rows: this.rows, tokens: tokenSource, projection }
    return projection
  }

  rowHit(event: MouseEvent | TouchEvent): DiffRowHit | null {
    const rows = this.rows
    const mapping = this.mappingAtEvent(event)
    if (!rows || !mapping) return null
    return {
      side: this.side,
      rowIndex: mapping.index,
      get rows() {
        return rows.rows
      },
      mapping,
    }
  }

  private mappingAtEvent(event: MouseEvent | TouchEvent): DiffRowMapping | null {
    const point = 'touches' in event ? event.touches[0] : event
    if (!point || !this.rows) return null
    const hit = this.scope?.view.rowAtPoint(point.clientX, point.clientY)
    return (hit && this.mappingAt(hit)) ?? null
  }

  private attach(scope: EditorViewScope): void {
    this.scope = scope
    scope.watch(standalonePaint, (tokens) => {
      this.standaloneTokens = tokens
      if (this.rows && !this.live && !this.syntax) this.tokensChanged()
    })
    const { scrollElement } = scope.view
    panes.set(scrollElement, this)
    scope.own(
      scope.view.registerPressParticipant(
        (event) =>
          !this.live &&
          (!('button' in event) || event.button === 0) &&
          this.mappingAtEvent(event)?.row.type === DiffRenderRowType.hunk,
      ),
    )
    scrollElement.addEventListener('click', this.handleClick)
    scrollElement.addEventListener('mousemove', this.handlePointerMove)
    scrollElement.addEventListener('mouseleave', this.clearPointerCursor)
    scope.onDispose(() => {
      scrollElement.removeEventListener('click', this.handleClick)
      scrollElement.removeEventListener('mousemove', this.handlePointerMove)
      scrollElement.removeEventListener('mouseleave', this.clearPointerCursor)
      this.clearPointerCursor()
      delete scrollElement.dataset.editorDiffSide
      scrollElement.classList.remove('editor-diff-view')
      scrollElement.style.removeProperty('--editor-diff-gutter-columns')
      scrollElement.style.removeProperty('--editor-diff-gutter-total-width')
      panes.delete(scrollElement)
      scope.view.clearRangeHighlight(this.highlightName(scope))
      this.scope = null
      this.applied = null
      this.rows = null
      this.syntax?.dispose()
      this.syntax = null
      this.standaloneTokens = undefined
      this.syntaxFile = null
      this.gutter?.dispose()
      this.gutter = null
      this.current = null
      this.snippet?.dispose()
      this.snippet = null
    })
  }

  private ensureGutter(changedSide: boolean): void {
    const scope = this.scope
    const context = this.context
    if (!scope || !context || (this.gutter && !changedSide)) return
    this.gutter?.dispose()
    const { scrollElement } = scope.view
    scrollElement.dataset.editorDiffSide = this.side
    scrollElement.classList.toggle('editor-diff-view', !this.live)
    this.gutter = context.registerGutterContribution(
      createDiffGutterContribution({
        side: this.side,
        tint: this.live ? 'cell' : 'row',
        resolveRow: (row: EditorGutterRowContext) => this.mappingAt(row)?.row ?? null,
        getDigits: () => this.rows?.digits ?? { old: 0, new: 0 },
        onLayout: (layout) => {
          const columns = layout.lanes.map((lane) => `${lane.width}px`).join(' ')
          scrollElement.style.setProperty('--editor-diff-gutter-columns', columns)
          scrollElement.style.setProperty('--editor-diff-gutter-total-width', `${layout.width}px`)
        },
      }),
    )
  }

  private captureInlinePaint(
    view: EditorViewContributionContext,
    snapshot: EditorViewSnapshot,
  ): EditorVisiblePaintCapture {
    const viewport = view.scrollElement.getBoundingClientRect()
    // Native scrolling can move a mounted row before the next viewport notification.
    // Measure the paint origin once, in the same coordinate space as the inline ranges.
    const first = snapshot.visibleRows[0]
    const anchor = first && view.getRowPresentation(first.index)
    const origin = anchor
      ? anchor.element.getBoundingClientRect().top - first.top
      : viewport.top - snapshot.viewport.scrollTop
    anchor?.dispose()
    const rectangles = snapshot.visibleRows.flatMap((visible) => {
      if (visible.source !== 'document') return []
      const mapping = this.rows?.bufferRow(visible.bufferRow)
      if (!mapping?.buffer) return []
      const lineStart = mapping.buffer.start
      return (mapping.row.inlineRanges ?? []).flatMap((range) => {
        const start = Math.max(visible.startOffset, lineStart + range.start)
        const end = Math.min(visible.endOffset, lineStart + range.end)
        if (end <= start) return []
        const rect = view.getRangeClientRect(start, end)
        if (!rect || rect.width <= 0 || rect.height <= 0) return []
        return [
          {
            left: rect.left - viewport.left + snapshot.viewport.scrollLeft,
            top: rect.top - origin,
            width: rect.width,
            height: rect.height,
            backgroundColor: INLINE_STYLE.backgroundColor,
          },
        ]
      })
    })
    return { status: 'ready', id: `diff-inline-${this.side}`, rectangles }
  }

  private mappingAt(hit: Pick<EditorPointHit, 'bufferRow' | 'source' | 'injectedTextRowId'>) {
    if (hit.source === 'document') return this.rows?.bufferRow(hit.bufferRow)
    return hit.injectedTextRowId ? this.rows?.injectedRow(hit.injectedTextRowId) : undefined
  }

  private registerSnippet(scope: EditorViewScope): void {
    this.snippet?.dispose()
    const backend = this.syntaxOptions.syntaxBackend
    if (!backend) return
    this.snippet =
      scope.view
        .getFeature(EDITOR_SNIPPET_TOKENS_FEATURE)
        ?.addSource(
          backend.kind === 'highlighter'
            ? { highlighter: backend.provider }
            : { syntax: backend.provider },
        ) ?? null
  }

  private ensureSyntax(refresh: boolean): void {
    if (this.syntax && !refresh) return

    this.syntax?.dispose()
    this.syntax = null
    this.syntaxFile = null
    if (
      this.live ||
      (!this.syntaxOptions.syntaxBackend?.provider && !this.syntaxOptions.borrowPreparedSyntax)
    )
      return

    this.syntax = new DiffSyntaxController({
      side: this.side,
      backend: this.syntaxOptions.syntaxBackend,
      enabled: this.syntaxOptions.syntaxHighlight !== false,
      onDidChangeTokens: () => {
        this.scope?.editor.setTokens(this.syntax?.getTokens() ?? [])
        this.tokensChanged()
      },
    })
  }

  private applySyntax(file: DiffFile, staticTextUnchanged = false): void {
    if (!this.syntax || !this.rows) return
    if (file === this.syntaxFile) {
      if (!staticTextUnchanged) this.syntax.setRows(this.rows.contentRows)
      return
    }

    this.syntaxFile = file
    const borrow = this.syntaxOptions.borrowPreparedSyntax
    this.syntax.setFile(
      file,
      this.rows.contentRows,
      borrow && ((signal) => borrow({ file, side: this.side, signal })),
    )
  }

  private highlightName(scope: EditorViewScope): string {
    return `${scope.view.highlightPrefix}-diff-inline`
  }

  private readonly handlePointerMove = (event: MouseEvent): void => {
    if (!this.expandable || !this.scope) return
    const scroll = this.scope.view.scrollElement
    const cursor = this.mappingAtEvent(event)?.row.expandable ? 'pointer' : ''
    if (scroll.style.cursor !== cursor) scroll.style.cursor = cursor
  }

  private readonly clearPointerCursor = (): void => {
    const scroll = this.scope?.view.scrollElement
    if (scroll?.style.cursor === 'pointer') scroll.style.cursor = ''
  }

  private readonly handleClick = (event: MouseEvent): void => {
    if (!this.expandable || event.button !== 0) return
    const row = this.mappingAtEvent(event)?.row
    if (!row?.expandable || !row.expandKey) return

    event.preventDefault()
    this.toggle(row.expandKey)
  }
}
