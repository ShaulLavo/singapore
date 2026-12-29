import { type InlineReplacementRender } from '../../../text/displayTransforms'
import {
  type InlineMap,
  inlineReplacementsForBufferRow,
  inlineRowsAffectedByReveal,
} from '../../../text/inlineMap'
import { createRowResizeObserver, elementMeasuredSize } from '../../virtualizedTextViewHelpers'
import { resetContentWidthScan, updateVirtualizerRows } from '../../virtualizedTextViewLayout'
import type {
  ReadonlyVirtualizedView,
  VirtualizedTextViewInternal,
} from '../../virtualizedTextViewInternals'
import {
  type InlineWidgetPlacement,
  clearRowGeometryCaches,
  setInlineWidgetMeasuredWidth,
} from '../../virtualizedTextViewGeometry'
import { disposeResourceSnapshot } from './rowPool'

const INLINE_WIDGET_CLASS = 'editor-inline-widget'

const inlineWidgetsByView = new WeakMap<ReadonlyVirtualizedView, InlineWidgets>()

const pendingInlineWidgetRepaints = new WeakMap<VirtualizedTextViewInternal, () => void>()

/** Fills the span an inline replacement renders into; the return value tears that content down. */
type InlineWidgets = {
  readonly hosts: Map<string, InlineWidgetHost>
  /** The map the live ids were last taken from; a different one is what retires a mount. */
  inlineMap: InlineMap | null
  wrapAdvance: VirtualizedTextViewInternal['viewport']['wrapAdvance']
  wrapColumn: number | null | undefined
  widthVersion: number
}

type InlineWidgetHost = {
  readonly replacementId: string
  readonly fragment: boolean
  measuredWidth: number | null
  readonly element: HTMLSpanElement
  readonly mountDisposable: { dispose(): void } | null
  readonly observer: ResizeObserver | null
}

type InlineWidgetCleanup = Pick<InlineWidgetHost, 'element' | 'observer'> & {
  readonly release: (() => void) | null
}

export type InlineWidgetRun = {
  readonly replacementId: string
  readonly fragment: boolean
  readonly displayText: string
  readonly displayStart: number
  /** The mount's key: the replacement's `key`, else its id. */
  readonly id: string
  readonly localStart: number
  readonly localEnd: number
  readonly render: InlineReplacementRender
  readonly className?: string
}

export function inlineWidgetMeasuredWidth(
  view: ReadonlyVirtualizedView,
  id: string,
): number | null {
  return inlineWidgetsByView.get(view)?.hosts.get(id)?.measuredWidth ?? null
}

export function inlineWidgetWidthVersion(view: ReadonlyVirtualizedView): number {
  return inlineWidgetsByView.get(view)?.widthVersion ?? 0
}

export function measureUnobservedInlineWidgets(
  view: VirtualizedTextViewInternal,
  widgets: readonly InlineWidgetRun[],
): void {
  const hosts = inlineWidgetsByView.get(view)?.hosts
  if (!hosts) return
  for (const widget of widgets) {
    measureUnobservedWidget(view, hosts.get(widget.id))
  }
}

export function measureUnobservedWidgetsInRow(
  view: VirtualizedTextViewInternal,
  row: HTMLElement,
): void {
  const hosts = inlineWidgetsByView.get(view)?.hosts
  if (!hosts?.size) return
  for (const widget of row.querySelectorAll<HTMLElement>('[data-editor-inline-widget]')) {
    const id = widget.dataset.editorInlineWidget
    if (id !== undefined) measureUnobservedWidget(view, hosts.get(id))
  }
}

function measureUnobservedWidget(view: VirtualizedTextViewInternal, host?: InlineWidgetHost): void {
  if (!host || host.measuredWidth !== null || !host.element.isConnected) return
  measureInlineWidget(view, host.element)
}

/**
 * A replacement id owns its mount for as long as the replacement lives, across every row the run is
 * painted into. Re-rendering per row would tear the node down and build it again on every scroll
 * frame that recycles the row under it, which for anything stateful — a loading image, a spinner,
 * an input — is visible.
 */
export function inlineWidgetPlacement(
  view: VirtualizedTextViewInternal,
  run: InlineWidgetRun,
): InlineWidgetPlacement | null {
  if (view.disposed) return null
  const widgets = inlineWidgets(view)
  const host = widgets.hosts.get(run.id) ?? mountInlineWidget(view, widgets, run)
  if (!host) return null
  applyInlineWidgetClass(host.element, run.className)
  return { localStart: run.localStart, localEnd: run.localEnd, element: host.element }
}

/** The run's own class rides alongside the mount's, and is re-read because the mount outlives it. */
function applyInlineWidgetClass(element: HTMLSpanElement, className: string | undefined): void {
  const next = className === undefined ? INLINE_WIDGET_CLASS : `${INLINE_WIDGET_CLASS} ${className}`
  if (element.className !== next) element.className = next
}

function inlineWidgets(view: VirtualizedTextViewInternal): InlineWidgets {
  const existing = inlineWidgetsByView.get(view)
  if (existing) return existing

  const widgets = {
    hosts: new Map<string, InlineWidgetHost>(),
    inlineMap: view.rows.model.inlineMap,
    wrapAdvance: view.viewport.wrapAdvance,
    wrapColumn: view.rows.model.wrapColumn,
    widthVersion: 0,
  }
  inlineWidgetsByView.set(view, widgets)
  return widgets
}

function mountInlineWidget(
  view: VirtualizedTextViewInternal,
  widgets: InlineWidgets,
  run: InlineWidgetRun,
): InlineWidgetHost | null {
  const element = view.scrollElement.ownerDocument.createElement('span')
  applyInlineWidgetClass(element, run.className)
  element.dataset.editorInlineWidget = run.id
  // Nothing in the row is editable, but a browser still finds caret positions inside any node it can
  // descend into, and the replacement is one indivisible stop.
  element.setAttribute('contenteditable', 'false')

  const mountDisposable = run.render(element, run.displayText, run.displayStart) ?? null
  if (view.disposed) {
    try {
      mountDisposable?.dispose()
    } finally {
      element.remove()
    }
    return null
  }
  // The callback is only the signal that something moved: re-reading the element keeps a resize and
  // the measurement below on the same box, rather than the content box without its border. It is
  // also the first real width, since nothing has laid this node out until a row paints it in.
  const observer = createRowResizeObserver(() => measureInlineWidget(view, element))
  observer?.observe(element)

  const host: InlineWidgetHost = {
    replacementId: run.replacementId,
    fragment: run.fragment,
    element,
    mountDisposable,
    observer,
    measuredWidth: null,
  }
  widgets.hosts.set(run.id, host)
  measureInlineWidget(view, element)
  return host
}

function measureInlineWidget(view: VirtualizedTextViewInternal, element: HTMLSpanElement): void {
  applyInlineWidgetWidth(view, element, elementMeasuredSize(element, 'width'))
}

function applyInlineWidgetWidth(
  view: VirtualizedTextViewInternal,
  element: HTMLSpanElement,
  width: number,
): void {
  // A node that measures nothing has not been laid out yet — off-screen, or a host that answers no
  // rects at all. The columns it stands on are a better guess than collapsing it to nothing.
  if (!Number.isFinite(width) || width <= 0) return
  const id = element.dataset.editorInlineWidget
  const widgets = inlineWidgetsByView.get(view)
  const host = id === undefined ? undefined : widgets?.hosts.get(id)
  if (widgets && host && host.measuredWidth !== width) {
    host.measuredWidth = width
    widgets.widthVersion += 1
  }
  if (!setInlineWidgetMeasuredWidth(element, width)) return

  // Row geometry is cached against the row's text and classes, none of which move when the node a
  // replacement rendered does. An image that finished loading would otherwise keep the columns
  // after it where they were laid out at its placeholder size.
  clearRowGeometryCaches(view)
  // Dropping the caches is only half of it. Every other place that drops them is inside a pass that
  // goes on to repaint; this one is reached from a resize delivery with nothing behind it, so the
  // caret and the horizontal extent would keep the numbers they were last painted with until the
  // next keystroke happened to ask for them again.
  scheduleInlineWidgetRepaint(view)
}

/**
 * Coalesced and deferred, because the width arrives either inside a resize delivery — where
 * repainting immediately re-enters the observer that is still running — or inside the row paint
 * that mounted the node, which would re-enter the render pass writing that row. A burst of
 * replacements settling together is one pass either way.
 */
function scheduleInlineWidgetRepaint(view: VirtualizedTextViewInternal): void {
  if (pendingInlineWidgetRepaints.has(view)) return

  const win = view.scrollElement.ownerDocument.defaultView
  if (!win) return

  /**
   * @justification Leaving the current frame is the entire content of this delay: it is what keeps
   * the repaint out of the resize delivery and out of the row paint that ask for it. The one
   * outstanding handle per view makes a second request in the same frame a no-op, and
   * `cancelInlineWidgetRepaint` withdraws it when the view goes away.
   */
  const handle = win.setTimeout(() => {
    pendingInlineWidgetRepaints.delete(view)
    resetContentWidthScan(view)
    view.rows.lastRenderedRowsKey = ''
    updateVirtualizerRows(view)
  }, 0)
  pendingInlineWidgetRepaints.set(view, () => win.clearTimeout(handle))
}

function cancelInlineWidgetRepaint(view: VirtualizedTextViewInternal): void {
  pendingInlineWidgetRepaints.get(view)?.()
  pendingInlineWidgetRepaints.delete(view)
}

/** Unchanged fragment keys retain their DOM across a width change, including keyboard focus. */
export function retireInlineWidgets(
  view: VirtualizedTextViewInternal,
): ((completed: boolean) => void) | undefined {
  const widgets = inlineWidgetsByView.get(view)
  if (!widgets) return
  const before = widgets.inlineMap
  const after = view.rows.model.inlineMap
  const wrapChanged =
    widgets.wrapAdvance !== view.viewport.wrapAdvance ||
    widgets.wrapColumn !== view.rows.model.wrapColumn
  if (before === after && !wrapChanged) return

  widgets.inlineMap = view.rows.model.inlineMap
  widgets.wrapAdvance = view.viewport.wrapAdvance
  widgets.wrapColumn = view.rows.model.wrapColumn
  if (before === after) {
    // A fragment key includes its display bounds. Let the new rows claim the same
    // fragments before releasing those left detached or in the hidden row pool.
    return (completed) => {
      // An interrupted pass can leave later rows on the old layout.
      if (!completed) widgets.wrapColumn = undefined
      const unused = Array.from(widgets.hosts).filter(
        ([, host]) =>
          host.fragment && !host.element.parentElement?.hasAttribute('data-editor-virtual-row'),
      )
      releaseInlineWidgets(widgets, unused)
    }
  }
  const affected = !wrapChanged ? inlineRowsAffectedByReveal(before, after) : undefined
  const pending =
    affected && before && after
      ? widgetsChangedByReveal(widgets.hosts, before, after, affected)
      : widgetsChangedByLayout(widgets.hosts, after)
  if (pending.some(([, host]) => host.fragment)) {
    for (const row of view.rows.rowElements.values()) Object.assign(row, { chunkKey: '' })
    clearRowGeometryCaches(view)
  }
  releaseInlineWidgets(widgets, pending)
}

function releaseInlineWidgets(
  widgets: InlineWidgets,
  pending: readonly [string, InlineWidgetHost][],
): void {
  if (!pending.length) return
  widgets.widthVersion += 1
  for (const [id] of pending) widgets.hosts.delete(id)
  const cleanup = pending.map(([, host]) => captureInlineWidgetCleanup(host))
  disposeResourceSnapshot(cleanup, disposeInlineWidget)
}

function widgetsChangedByReveal(
  hosts: ReadonlyMap<string, InlineWidgetHost>,
  before: InlineMap,
  after: InlineMap,
  rows: ReadonlySet<number>,
): readonly [string, InlineWidgetHost][] {
  const affected = new Set<string>()
  const live = new Set<string>()
  for (const row of rows) {
    for (const run of inlineReplacementsForBufferRow(before, row))
      if (run.render) affected.add(run.key ?? run.id)
    for (const run of inlineReplacementsForBufferRow(after, row))
      if (run.render) live.add(run.key ?? run.id)
  }
  return Array.from(hosts).filter(
    ([, host]) =>
      affected.has(host.replacementId) && (host.fragment || !live.has(host.replacementId)),
  )
}

function widgetsChangedByLayout(
  hosts: ReadonlyMap<string, InlineWidgetHost>,
  map: InlineMap | null,
): readonly [string, InlineWidgetHost][] {
  const live = new Set<string>()
  for (const replacements of map?.rowReplacements.values() ?? []) {
    for (const replacement of replacements)
      if (replacement.render) live.add(replacement.key ?? replacement.id)
  }
  return Array.from(hosts).filter(([, host]) => host.fragment || !live.has(host.replacementId))
}

export function takeInlineWidgets(view: VirtualizedTextViewInternal): () => void {
  cancelInlineWidgetRepaint(view)
  const widgets = inlineWidgetsByView.get(view)
  if (!widgets) return () => undefined

  const pending = Array.from(widgets.hosts.values(), captureInlineWidgetCleanup)
  widgets.hosts.clear()
  inlineWidgetsByView.delete(view)
  return () => disposeResourceSnapshot(pending, disposeInlineWidget)
}

function captureInlineWidgetCleanup(host: InlineWidgetHost): InlineWidgetCleanup {
  return {
    element: host.element,
    observer: host.observer,
    release: host.mountDisposable?.dispose.bind(host.mountDisposable) ?? null,
  }
}

function disposeInlineWidget(host: InlineWidgetCleanup): void {
  host.observer?.disconnect()
  try {
    host.release?.()
  } finally {
    host.element.remove()
  }
}
