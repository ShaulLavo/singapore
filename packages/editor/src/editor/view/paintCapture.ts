import type {
  EditorSyntaxLanguageId,
  TextReadSnapshot,
  EditorTheme,
  EditorTextBuffer,
} from '@singapore-editor/core'
import type { EditorGutterContribution } from '../../plugins'

import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import type { DocumentPaintCapture } from '../../paint/documentPaint'
import type { EditorDocumentController } from '../documentController'
import type { EditorPaintSnapshotSupport } from '../../virtualization/virtualizedTextViewInternals'
import type { EditorViewContributionController } from './viewContributions'
import { EditorViewContributionUpdateKind } from '../../viewContributionUpdateKind'

export type EditorViewportPaintCapture = {
  paint: string
  documentKey: string | null
  documentId: string | null
  textVersion: number
  buffer: EditorTextBuffer | null
  bufferRevision: number | null
}

export class EditorPaintCapture {
  constructor(
    private readonly view: VirtualizedTextView,
    private readonly viewContributions: EditorViewContributionController,
    private readonly getTheme: () => EditorTheme | null,
    private readonly getGutters: () => readonly EditorGutterContribution[],
  ) {}

  captureDocument(
    support: EditorPaintSnapshotSupport,
    appearance: string,
    text: TextReadSnapshot,
    languageId: EditorSyntaxLanguageId | null,
  ): DocumentPaintCapture {
    const captured = this.viewContributions.captureDocumentHeadings(text, languageId)
    if (captured.status !== 'ready') {
      return { status: 'unsupported', reason: 'incomplete-document-projection' }
    }
    return this.view.captureDocumentPaint(support, appearance, captured.headings)
  }

  captureViewport(
    support: EditorPaintSnapshotSupport,
    appearance: string,
    expected: Pick<EditorDocumentController, 'documentId' | 'textVersion'>,
  ): string | null {
    const snapshot = this.viewContributions.captureSnapshot().toVisibleSnapshot()
    const viewport = this.view.getViewport('unclipped')
    if (!snapshot || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) return null
    if (
      snapshot.documentId !== expected.documentId ||
      snapshot.textVersion !== expected.textVersion
    )
      return null
    const gutters = this.view.captureGutterPaint(support)
    if (!gutters) return null
    const json = snapshot.toJSON()
    const visible = json.rows.flatMap((row, index) =>
      row.top + row.height > viewport.scrollTop &&
      row.top < viewport.scrollTop + viewport.clientHeight
        ? [index]
        : [],
    )
    const backgrounds = this.view.captureRowBackgrounds()
    return support.encodeViewport(
      {
        ...json,
        viewport: {
          ...viewport,
          borderBoxHeight: viewport.borderBoxHeight ?? null,
          borderBoxWidth: viewport.borderBoxWidth ?? null,
        },
        rows: visible.map((index) => json.rows[index]!),
        paintLayers: json.paintLayers.concat([this.view.captureSelectionPaint()]),
      },
      appearance,
      visible.map((index) => gutters[index]!),
      {
        left: this.view.reservedOverlayWidth('left'),
        right: this.view.reservedOverlayWidth('right'),
      },
      visible.map((index) => backgrounds[index]!),
    )
  }

  // A pending face blocks capture, which would save fallback geometry. It must not block showing
  // a paint: the saved one was taken under the loaded face, the very thing still arriving.
  appearance(
    pendingFonts: 'refuse' | 'allow' = 'allow',
    scope: 'viewport' | 'document' = 'viewport',
  ): string | null {
    const el = this.view.scrollElement
    const window = el.ownerDocument.defaultView
    if (!window) return null
    const fonts = el.ownerDocument.fonts
    if (pendingFonts === 'refuse' && fonts && fonts.status !== 'loaded') return null
    const style = window.getComputedStyle(el)
    const state = this.view.getState()
    const layers = this.viewContributions.paintConfiguration()
    if (layers === null) return null
    return JSON.stringify({
      font: [
        scope === EditorViewContributionUpdateKind.document
          ? normalizePaintFontFamily(style.fontFamily)
          : style.fontFamily,
        style.fontSize,
        style.fontWeight,
        style.fontStyle,
        style.letterSpacing,
        style.fontFeatureSettings,
        style.fontVariationSettings,
        style.lineHeight,
        style.zoom,
        style.color,
        style.backgroundColor,
      ],
      ...(scope === EditorViewContributionUpdateKind.viewport
        ? { devicePixelRatio: window.devicePixelRatio }
        : {}),
      // Merged from three sources, so key order depends on which arrived first; values decide.
      theme: withSortedKeys(
        scope === EditorViewContributionUpdateKind.document
          ? normalizePaintTheme(this.getTheme(), el)
          : this.getTheme(),
      ),
      // Row height only. With the font stack equal, a different cell width means a face is still
      // loading, and that must not veto the paint the loaded face is about to match.
      rowHeight: state.metrics.rowHeight,
      wrap: state.wrapActive,
      tabSize: state.tabSize,
      native: this.view.paintConfiguration(),
      gutters: this.getGutters().map((contribution) => [
        contribution.id,
        contribution.snapshotRenderer?.key,
      ]),
      layers,
    })
  }
}

function withSortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withSortedKeys)
  if (value === null || typeof value !== 'object') return value
  const entries = Object.entries(value)
  entries.sort(([left], [right]) => (left < right ? -1 : 1))
  return Object.fromEntries(entries.map(([key, entry]) => [key, withSortedKeys(entry)]))
}

export function appearanceDifference(saved: string, live: string | null): readonly string[] {
  if (live === null) return ['unavailable']
  try {
    const before: Record<string, unknown> = JSON.parse(saved)
    const after: Record<string, unknown> = JSON.parse(live)
    const keys = new Set(Object.keys(before).concat(Object.keys(after)))
    return [...keys].filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
  } catch {
    return ['unreadable']
  }
}

function normalizePaintFontFamily(value: string): string {
  return (value.match(/'[^']*'|"[^"]*"|[^,]+/g) ?? [])
    .map((family) =>
      family
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2')
        .toLowerCase(),
    )
    .join(',')
}

function normalizePaintTheme(theme: EditorTheme | null, host: HTMLElement): unknown {
  if (!theme) return null
  const probe = host.ownerDocument.createElement('span')
  probe.style.cssText = 'position:absolute;visibility:hidden'
  host.append(probe)
  const normalize = (value: string): string => {
    probe.style.color = ''
    probe.style.color = value
    return probe.style.color ? host.ownerDocument.defaultView!.getComputedStyle(probe).color : value
  }
  try {
    return Object.fromEntries(
      Object.entries(theme).map(([key, value]) => {
        if (typeof value === 'string' && key.endsWith('Color')) return [key, normalize(value)]
        if ((key === 'syntax' || key === 'colors') && value && typeof value === 'object')
          return [
            key,
            Object.fromEntries(Object.entries(value).map(([id, color]) => [id, normalize(color)])),
          ]
        return [key, value]
      }),
    )
  } finally {
    probe.remove()
  }
}
