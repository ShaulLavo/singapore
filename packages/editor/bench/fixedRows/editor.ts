import {
  createDocumentSession,
  offsetToPoint,
  pointToOffset,
  resolveSelection,
  type DocumentSession,
  type DocumentSessionApplyEditsOptions,
  type DocumentSessionChange,
  type DocumentSessionSelectionRange,
  type DocumentTextSnapshot,
  type EditorDisposable,
  type TextEdit,
} from '@singapore-editor/core'
import { editorBufferSession } from '../../src/editor/documentController'
import { FixedRowVirtualizer } from '../../src/virtualization/viewport/fixedRowVirtualizer'
import type { EditorScrollPosition } from '../../src/scroll'
import { scheduleFrame, type ScheduledFrame } from '../../src/runtime/scheduleFrame'
import { Rows, caretRect } from './rows'
import { NativeSelection } from './selection'
import { Input } from './input'
import { PluginSet } from './plugins'
import type {
  EditorPluginContext,
  EditorState,
  SelectionOptions,
  EditorOptions,
  EditorPlugin,
  EditorRow,
  EditorSelection,
  EditorUpdate,
} from './types'
import './style.css'

// Fresh text opens at the top. A session supplied by the caller keeps its caret.
function openText(text: string): DocumentSession {
  const session = createDocumentSession(text)
  if (text.length) session.setSelection(0)
  return session
}

export class FixedRowEditor implements EditorPluginContext {
  readonly scrollElement: HTMLDivElement
  readonly content: HTMLDivElement
  readonly lineHeight: number
  readonly tabSize: number
  readonly readOnly: boolean
  private readonly onChange: EditorOptions['onChange']
  private session: DocumentSession
  private readonly viewport: FixedRowVirtualizer
  private readonly rows: Rows
  private readonly selection: NativeSelection
  private readonly input: Input
  private readonly plugins: PluginSet
  private unsubscribe?: () => void
  private rendering = false
  private revealFrame?: ScheduledFrame
  private disposed = false

  constructor(container: HTMLElement, options: EditorOptions = {}) {
    this.readOnly = options.readOnly ?? false
    this.onChange = options.onChange
    this.plugins = new PluginSet(this, options.onPluginError)
    this.lineHeight = positive(options.lineHeight, 20)
    this.tabSize = Math.floor(positive(options.tabSize, 4))
    this.session = options.session ?? openText(options.defaultText ?? '')
    this.scrollElement = container.ownerDocument.createElement('div')
    const root = this.scrollElement
    root.className = 'sg-base'
    root.style.setProperty('--sg-line-height', this.lineHeight + 'px')
    if (options.fontFamily) root.style.fontFamily = options.fontFamily
    if (options.fontSize) root.style.fontSize = options.fontSize + 'px'
    root.style.tabSize = String(this.tabSize)
    this.rows = new Rows(root)
    this.content = this.rows.content
    this.content.contentEditable = options.readOnly ? 'false' : 'plaintext-only'
    this.content.spellcheck = false
    this.content.autocapitalize = 'off'
    this.content.tabIndex = 0
    this.content.setAttribute('role', 'textbox')
    this.content.setAttribute('aria-multiline', 'true')
    this.content.setAttribute('aria-label', options.ariaLabel ?? 'Text editor')
    if (options.readOnly) this.content.setAttribute('aria-readonly', 'true')
    this.selection = new NativeSelection(this.rows)
    this.input = new Input(this, this.rows, this.selection, this.plugins, () =>
      this.refresh('selection', null, true),
    )
    this.viewport = new FixedRowVirtualizer({
      count: this.getTextSnapshot().lineCount,
      rowHeight: this.lineHeight,
      overscan: 32,
      scrollPastEnd: false,
    })
    container.append(root)
    try {
      this.rendering = true
      this.plugins.set(options.plugins ?? [])
      this.subscribe()
      this.viewport.attachScrollElement(root, () => this.draw('viewport'), {
        readInitialScrollPosition: false,
      })
      this.viewport.setScrollMetrics({
        scrollTop: 0,
        viewportWidth: root.clientWidth,
        viewportHeight: root.clientHeight,
      })
      this.rendering = false
      this.refresh('document', null, false)
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  get visibleRows(): readonly EditorRow[] {
    return this.rows.visible
  }

  getTextSnapshot(): DocumentTextSnapshot {
    return this.session.getTextSnapshot()
  }

  getBufferSession() {
    return editorBufferSession(this.session)
  }

  getSelections(): readonly EditorSelection[] {
    const snapshot = this.session.getSnapshot()
    return this.session
      .getSelections()
      .selections.map((selection) => resolveSelection(snapshot, selection))
  }

  getState(): EditorState {
    const snapshot = this.session.getSnapshot()
    const head = this.getSelections()[0]?.headOffset ?? 0
    return {
      length: snapshot.length,
      cursor: offsetToPoint(snapshot, head),
      canUndo: this.session.canUndo(),
      canRedo: this.session.canRedo(),
      isDirty: this.session.isDirty(),
    }
  }

  setText(text: string): void {
    if (!this.disposed) this.attachSession(openText(text))
  }

  attachSession(session: DocumentSession): void {
    if (this.disposed) return
    this.cancelReveal()
    this.unsubscribe?.()
    this.input.documentChanged(true)
    this.session = session
    this.subscribe()
    this.viewport.requestScrollTop(0)
    this.publish(null, false)
  }

  private subscribe(): void {
    const session = this.getBufferSession()
    this.unsubscribe = session?.buffer.subscribe(({ change, sourceViewId, textSnapshotBefore }) => {
      if (this.disposed || session !== this.session) return
      if (textSnapshotBefore === change.textSnapshot) return
      this.changed(change, sourceViewId === session.view.viewId)
    })
  }

  private changed(change: DocumentSessionChange, reveal: boolean): void {
    this.input.documentChanged(reveal)
    this.publish(change, reveal)
  }

  private publish(change: DocumentSessionChange | null, reveal: boolean): void {
    const snapshot = change?.textSnapshot ?? this.getTextSnapshot()
    try {
      this.refresh(change ? 'edit' : 'document', change, reveal)
    } finally {
      this.onChange?.(snapshot, change)
    }
  }

  private apply(run: (session: DocumentSession) => DocumentSessionChange): boolean {
    if (this.disposed || this.readOnly) return false
    const change = run(this.session)
    if (change.kind === 'none') return false
    if (!this.unsubscribe) this.changed(change, true)
    return true
  }

  edit(edits: TextEdit | readonly TextEdit[], options?: DocumentSessionApplyEditsOptions): boolean {
    const batch = 'from' in edits ? [edits] : edits
    return this.apply((session) => session.applyEdits(batch, options))
  }

  insertText(text: string): boolean {
    return this.apply((session) => (text ? session.applyText(text) : session.deleteSelection()))
  }

  deleteBackward(): boolean {
    return this.apply((session) => session.backspace())
  }

  deleteForward(): boolean {
    return this.apply((session) => session.deleteForward())
  }

  undo(): boolean {
    return this.apply((session) => session.undo())
  }

  redo(): boolean {
    return this.apply((session) => session.redo())
  }

  setSelection(anchor: number, head = anchor, options?: SelectionOptions): void {
    this.setSelections([{ anchor, head }], options)
  }

  setSelections(
    selections: readonly DocumentSessionSelectionRange[],
    options?: SelectionOptions,
  ): void {
    if (this.disposed || !selections.length) return
    const ranges = this.plugins.multipleSelections ? selections : [selections[0]!]
    const previous = this.session.getSelections().selections[0]
    const change = this.session.setSelections(ranges)
    this.input.selectionSet(previous, change.selections.selections[0])
    this.refresh('selection', change, options?.reveal ?? true)
  }

  getScrollPosition(): Required<EditorScrollPosition> {
    const viewport = this.viewport.getViewportSnapshot()
    return { top: viewport.scrollTop, left: viewport.scrollLeft }
  }

  setScrollPosition(position: EditorScrollPosition): void {
    if (this.disposed) return
    this.cancelReveal()
    const width = position.left === undefined ? 0 : this.scrollElement.scrollWidth
    this.viewport.setLogicalScrollPosition(position, width)
  }

  focus(): void {
    if (this.disposed) return
    this.content.focus({ preventScroll: true })
    // A copy helper can move the browser selection without moving focus.
    if (this.selection.needsRestore()) this.selection.write(this.getSelections()[0])
  }

  getInputElement(): HTMLElement {
    return this.content
  }

  /** Move by visible lines, skipping the rows hidden by a plugin. */
  offsetByRows(offset: number, distance: number): number {
    const snapshot = this.session.getSnapshot()
    const point = offsetToPoint(snapshot, offset)
    const map = this.plugins.rowMap
    const count = map?.count ?? this.getTextSnapshot().lineCount
    const index = map?.displayRow(point.row) ?? point.row
    const target = Math.max(0, Math.min(count - 1, index + Math.trunc(distance)))
    return pointToOffset(snapshot, {
      row: map?.bufferRow(target) ?? target,
      column: point.column,
    })
  }

  textOffsetFromPoint(x: number, y: number): number | null {
    const doc = this.content.ownerDocument
    const position = doc.caretPositionFromPoint?.(x, y)
    if (position) return this.rows.offset(position.offsetNode, position.offset)
    const range = doc.caretRangeFromPoint?.(x, y)
    if (!range) return null
    return this.rows.offset(range.startContainer, range.startOffset)
  }

  range(from: number, to = from): Range | null {
    return this.rows.range(from, to)
  }

  dispatchCommand(command: string): boolean {
    return !this.disposed && this.plugins.dispatch(command)
  }

  addPlugin(plugin: EditorPlugin): EditorDisposable {
    return this.plugins.add(plugin)
  }

  removePlugin(plugin: EditorPlugin): boolean {
    return this.plugins.remove(plugin)
  }

  setPlugins(plugins: readonly EditorPlugin[]): void {
    this.plugins.set(plugins)
  }

  requestLayout(): void {
    if (this.disposed || this.rendering) return
    this.refresh('plugins', null, false)
  }

  private refresh(
    kind: EditorUpdate['kind'],
    change: DocumentSessionChange | null,
    reveal: boolean,
  ): void {
    if (this.disposed) return
    if (!this.plugins.multipleSelections && this.session.getSelections().selections.length > 1)
      this.session.clearSecondarySelections()
    const snapshot = this.getTextSnapshot()
    const selection = reveal ? this.getSelections()[0] : undefined
    const row = selection ? snapshot.lineAt(selection.headOffset) : null
    const map = this.plugins.rowMap
    this.rendering = true
    let resized = false
    try {
      if (row !== null) map?.reveal?.(row)
      const count = map?.count ?? snapshot.lineCount
      resized = this.viewport.updateOptions({ count })
      if (row !== null) this.revealRow(map?.displayRow(row) ?? row)
    } finally {
      this.rendering = false
    }
    this.draw(kind, change)
    if (resized) this.viewport.restoreNativeScrollTop()
    if (reveal && !this.revealFrame && !this.disposed)
      this.revealFrame = scheduleFrame(
        this.revealHorizontal,
        this.content.ownerDocument.defaultView ?? undefined,
      )
  }

  private cancelReveal(): void {
    this.revealFrame?.cancel()
    this.revealFrame = undefined
  }

  // Read after the input transaction, once per frame. An ordinary line needs no range layout.
  private readonly revealHorizontal = (): void => {
    this.revealFrame = undefined
    const root = this.scrollElement
    if (root.scrollWidth <= root.clientWidth) return
    const head = this.getSelections()[0]?.headOffset
    if (head === undefined) return
    const rect = caretRect(this.range(head))
    if (!rect) return
    const bounds = root.getBoundingClientRect()
    const scale = bounds.width / root.offsetWidth || 1
    const x = (rect.left - bounds.left) / scale
    if (x < 0) this.setScrollPosition({ left: root.scrollLeft + x - 1 })
    if (x >= root.clientWidth)
      this.setScrollPosition({ left: root.scrollLeft + x - root.clientWidth + 1 })
  }

  private revealRow(index: number): void {
    const top = index * this.lineHeight
    const { scrollTop, viewportHeight } = this.viewport.getViewportSnapshot()
    if (top < scrollTop) return this.setScrollPosition({ top })
    const bottom = top + this.lineHeight
    if (bottom > scrollTop + viewportHeight)
      this.setScrollPosition({ top: bottom - viewportHeight })
  }

  private draw(kind: EditorUpdate['kind'], change: DocumentSessionChange | null = null): void {
    if (this.disposed || this.rendering || this.input.composing) return
    this.selection.beforeRender()
    this.rows.render(
      this.getTextSnapshot(),
      this.viewport.getSnapshot(),
      this.plugins.rowMap,
      change,
    )
    this.selection.write(this.getSelections()[0])
    this.plugins.update({ kind, change })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.cancelReveal()
    this.unsubscribe?.()
    this.input.dispose()
    this.viewport.dispose()
    this.scrollElement.remove()
    this.plugins.dispose()
  }
}

function positive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return fallback
  return value
}
