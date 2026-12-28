import type { EditorFolds } from './editorFolds'
import { editorSizing, type EditorHeight } from '../virtualization/viewport/editorHeight'
import {
  normalizeTabSize,
  type EditorDisposable,
  type EditorTheme,
  editorThemesEqual,
  mergeEditorThemes,
  type TextSnapshot,
} from '@singapore-editor/core'
import { normalizeSuspiciousCharactersOptions } from '../unicode/unicodeHighlight'
import { normalizeGutterLeadingInset } from '../virtualization/virtualizedTextViewHelpers'
import { guessedTabSize } from './editing/indentationGuess'
import type { EditorSyntaxPipeline } from './language/syntaxPipeline'
import { scheduleFrame, type ScheduledFrame } from '../runtime/scheduleFrame'
import { type EditorDocumentController, editorBufferSession } from './documentController'
import type { EditorLifecycleLogger } from './lifecycleLogger'
import type { EditorPreparedDocumentMatch } from './preparedDocument'
import type { EditorOptions } from './types'
import type { EditorOverlaySide } from '../plugins'
import type {
  VirtualizedTextView,
  HiddenCharactersMode,
} from '../virtualization/virtualizedTextView'
import type { BrowserTextMetrics } from '../virtualization/browserMetrics'
import { disposableOnce, notifyRegistrationAdded } from '../runtime/disposables'

type ViewOptions = Pick<EditorOptions, 'wordWrap' | 'detectIndentation' | 'tabMovesFocus' | 'theme'>

export function initialViewOptions(options: EditorOptions, initialTabSize: number) {
  return {
    gutterLeadingInset: options.gutterLeadingInset,
    gutterScroll: options.gutterScroll,
    cursorLineHighlight: options.cursorLineHighlight,
    hiddenCharacters: options.hiddenCharacters,
    fontSize: options.fontSize,
    fontFamily: options.fontFamily,
    lineHeight: options.lineHeight,
    rowGap: options.rowGap,
    rowPositioning: options.rowPositioning,
    tokenPainting: options.tokenPainting,
    sizing: editorSizing(options.height, options.maxHeight, options.scrollMode),
    tabSize: initialTabSize,
    textMetrics: options.textMetrics,
    theme: options.theme ?? null,
    inputRoute: options.inputRoute,
    inputLabel: options.ariaLabel ?? options.inputLabel,
    inputKind: options.inputKind,
    scrollPastEnd: options.scrollPastEnd,
    wrap: options.wordWrap ?? false,
    wrapBreak: options.wordWrapBreak,
  }
}

export class EditorViewConfiguration {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly folds: () => EditorFolds | null,
    private readonly telemetry: EditorLifecycleLogger,
    initialTabSize: number,
    options: ViewOptions,
    private readonly isDisposed: () => boolean,
    private readonly getSyntax: () => EditorSyntaxPipeline,
    private readonly notify: (kind: 'layout' | 'tokens') => void,
    private readonly invalidateSnapshot: () => void,
  ) {
    this.pendingWordWrapOverride = options.wordWrap
    this.configuredTabSize = initialTabSize
    this.detectIndentation = options.detectIndentation ?? true
    this.tabSize = this.configuredTabSize
    this.tabMovesFocus = options.tabMovesFocus ?? false
    this.configuredTheme = options.theme ?? null
  }

  get effectiveTabSize(): number {
    return this.tabSize
  }

  get tabSizePolicy(): Pick<EditorPreparedDocumentMatch, 'configuredTabSize' | 'tabSizePolicy'> {
    return {
      configuredTabSize: this.configuredTabSize,
      tabSizePolicy: this.detectIndentation ? 'detect-indentation' : 'fixed',
    }
  }

  resetWordWrapOwner(): void {
    this.wordWrapOwner = 'host'
  }

  cancelOverlayReservations(): void {
    this.overlayReservationFrame?.cancel()
    this.overlayReservationFrame = null
    this.pendingOverlayWidths.clear()
  }

  private remeasuringFace = false

  private readonly pendingOverlayWidths = new Map<EditorOverlaySide, number>()

  private overlayReservationFrame: ScheduledFrame | null = null

  private pendingWordWrapOverride: boolean | undefined

  private wordWrapOwner: 'host' | 'external-view' = 'host'

  private wrapSuspensions = 0
  private suspendedWrapPreference: boolean | undefined

  private configuredTheme: EditorTheme | null = null

  /** The width a host named, which no document may contradict. */
  private configuredTabSize: number

  private detectIndentation: boolean

  /** The width in effect: the host's when it named one, otherwise the loaded document's own. */
  private tabSize: number

  private tabMovesFocus: boolean

  /** Turns soft wrap on or off. Returns the state actually in effect afterwards. */
  setWordWrap(enabled: boolean): boolean {
    const preference = this.applyWrapPreference(enabled)
    const logicalView = editorBufferSession(this.document.session)?.view
    logicalView?.setWordWrap(preference)
    if (this.wordWrapOwner === 'host') this.pendingWordWrapOverride = preference
    return this.isWordWrapEnabled()
  }

  setWordWrapBreak(mode: NonNullable<EditorOptions['wordWrapBreak']>): void {
    this.view.setWrapEnabled(this.view.isWrapEnabled(), mode)
  }

  isWordWrapEnabled(): boolean {
    return this.view.isWrapEnabled()
  }

  get wordWrapPreference(): boolean {
    return this.suspendedWrapPreference ?? this.isWordWrapEnabled()
  }

  inspectWordWrap() {
    return {
      requested: this.wordWrapPreference,
      effective: this.isWordWrapEnabled(),
      holds: this.wrapSuspensions,
    }
  }

  suspendWordWrap(): EditorDisposable {
    this.wrapSuspensions += 1
    const release = disposableOnce(() => {
      this.wrapSuspensions -= 1
      if (this.wrapSuspensions !== 0) return
      const preference = this.suspendedWrapPreference
      this.suspendedWrapPreference = undefined
      if (this.isDisposed() || preference === undefined || preference === this.isWordWrapEnabled())
        return
      this.view.setWrapEnabled(preference)
    })
    if (this.wrapSuspensions === 1) {
      this.suspendedWrapPreference = this.isWordWrapEnabled()
      if (this.suspendedWrapPreference)
        notifyRegistrationAdded(release, () => this.view.setWrapEnabled(false))
    }
    return release
  }

  private applyWrapPreference(enabled: boolean): boolean {
    if (this.wrapSuspensions > 0) {
      this.suspendedWrapPreference = enabled
      return enabled
    }
    this.view.setWrapEnabled(enabled)
    return this.isWordWrapEnabled()
  }

  restoreViewWordWrap(): void {
    const logicalView = editorBufferSession(this.document.session)?.view
    if (!logicalView) {
      this.wordWrapOwner = 'host'
      return
    }
    const enabled =
      this.pendingWordWrapOverride ?? logicalView.getWordWrap() ?? this.wordWrapPreference
    logicalView.setWordWrap(this.applyWrapPreference(enabled))
    this.pendingWordWrapOverride = undefined
    this.wordWrapOwner = 'external-view'
  }

  /**
   * Gives Tab back to the page, or takes it for indentation again. Returns the state in effect
   * afterwards. Nothing is announced from here: a host writing its own controls says what it did in
   * its own words, and the key that toggles this from inside the editor speaks for itself.
   */
  setTabMovesFocus(enabled: boolean): boolean {
    this.tabMovesFocus = enabled
    return this.tabMovesFocus
  }

  isTabMovesFocusEnabled(): boolean {
    return this.tabMovesFocus
  }

  setTheme(theme: EditorTheme | null | undefined): void {
    const nextTheme = theme ?? null
    if (editorThemesEqual(this.configuredTheme, nextTheme)) return

    const replacementGeneration = this.getSyntax().beginThemeReplacement()
    this.configuredTheme = nextTheme
    this.applyResolvedTheme()
    const notified = this.getSyntax().completeThemeReplacement(replacementGeneration)
    if (!notified) this.notify('tokens')
    this.telemetry.log({
      action: 'editor.theme.changed',
      level: 'info',
      theme: { configured: nextTheme !== null },
    })
  }

  setHiddenCharacters(mode: HiddenCharactersMode): void {
    this.view.setHiddenCharacters(mode)
    this.telemetry.log({
      action: 'editor.rendering.hidden_characters_changed',
      level: 'info',
      rendering: { hiddenCharacters: mode },
    })
  }

  setSuspiciousCharacters(options: EditorOptions['suspiciousCharacters']): void {
    if (!this.view.setSuspiciousCharacters(normalizeSuspiciousCharactersOptions(options))) return

    this.telemetry.log({
      action: 'editor.rendering.suspicious_characters_changed',
      level: 'info',
      rendering: { suspiciousCharacters: options ?? null },
    })
  }

  setLineHeight(lineHeight: number | undefined): void {
    if (!this.view.setLineHeight(lineHeight)) return

    this.notify('layout')
    this.telemetry.log({
      action: 'editor.layout.line_height_changed',
      level: 'info',
      layout: { lineHeight },
    })
  }

  /** Switch all gutter lanes between the viewport edge and the horizontally scrolling text. */
  setGutterScroll(mode: NonNullable<EditorOptions['gutterScroll']>): void {
    if (!this.view.setGutterScroll(mode)) return
    this.notify('layout')
    this.telemetry.log({
      action: 'editor.layout.gutter_scroll_changed',
      level: 'info',
      layout: { gutterScroll: mode },
    })
  }

  /** Empty pixels before the first gutter lane; row decorations tint them. 0 removes the inset. */
  setGutterLeadingInset(inset: number): void {
    if (!this.view.setGutterLeadingInset(inset)) return

    this.notify('layout')
    this.telemetry.log({
      action: 'editor.layout.gutter_leading_inset_changed',
      level: 'info',
      layout: { gutterLeadingInset: normalizeGutterLeadingInset(inset) },
    })
  }

  setRowGap(rowGap: number): void {
    if (!this.view.setRowGap(rowGap)) return

    this.notify('layout')
    this.telemetry.log({
      action: 'editor.layout.row_gap_changed',
      level: 'info',
      layout: { rowGap },
    })
  }

  /**
   * Columns a tab spans, and the fallback the open document's indentation is guessed against, so a
   * document that gave no sign of its own follows the new width. Undefined is the default, 4.
   */
  setTabSize(tabSize: number | undefined): void {
    const configured = normalizeTabSize(tabSize)
    if (configured === this.configuredTabSize) return

    this.configuredTabSize = configured
    this.view.setTabSize(configured)
    this.tabSize = this.detectIndentation
      ? guessedTabSize(this.document.liveTextSnapshot, configured)
      : configured
    // Indentation folds are measured in the width in effect.
    this.folds()?.scheduleFallbackFoldProjection()
    this.notify('layout')
    this.telemetry.log({
      action: 'editor.layout.tab_size_changed',
      level: 'info',
      layout: { configuredTabSize: configured, tabSize: this.tabSize },
    })
  }

  setDetectIndentation(enabled: boolean): void {
    if (this.detectIndentation === enabled) return
    this.detectIndentation = enabled
    this.tabSize = enabled
      ? guessedTabSize(this.document.liveTextSnapshot, this.configuredTabSize)
      : this.configuredTabSize
    this.folds()?.scheduleFallbackFoldProjection()
    this.notify('layout')
  }

  private fontSizeSource: 'constructor' | 'update' = 'constructor'

  inspectFontSize() {
    const element = this.view.scrollElement
    const style = element.ownerDocument.defaultView?.getComputedStyle(element)
    const effective = Number.parseFloat(style?.fontSize ?? '')
    const requested = Number.parseFloat(element.style.getPropertyValue('--editor-font-size'))
    return {
      requested: Number.isFinite(requested) ? requested : undefined,
      effective: Number.isFinite(effective) ? effective : null,
      source: Number.isFinite(requested) ? this.fontSizeSource : ('stylesheet' as const),
    }
  }

  /** Undefined hands the size back to the stylesheet. */
  setFontSize(fontSize: number | undefined): void {
    this.fontSizeSource = 'update'
    this.announceFontMetrics(this.view.setFontSize(fontSize), 'font_size')
  }

  /** A CSS `font-family` list; undefined hands the face back to the stylesheet. */
  setFontFamily(fontFamily: string | undefined): void {
    this.announceFontMetrics(this.view.setFontFamily(fontFamily), 'font_family')
  }

  remeasureTextMetrics(): void {
    const remeasuring = this.remeasuringFace
    this.remeasuringFace = true
    try {
      this.announceFontMetrics(this.view.remeasureMetrics(), 'face_changed')
    } finally {
      this.remeasuringFace = remeasuring
    }
  }

  private announceFontMetrics(
    metrics: BrowserTextMetrics | null,
    cause: 'font_size' | 'font_family' | 'face_changed',
  ): void {
    if (!metrics) return

    this.notify('layout')
    this.telemetry.log({
      action: 'editor.layout.text_metrics_remeasured',
      level: 'info',
      layout: {
        cause,
        rowHeight: metrics.rowHeight,
        characterWidth: metrics.characterWidth,
      },
    })
  }

  setHeight(height: EditorHeight, maxHeight?: number): void {
    const sizing = editorSizing(height, maxHeight)
    if (!this.view.setHeight(sizing)) return

    this.notify('layout')
    this.telemetry.log({
      action: 'editor.layout.height_changed',
      level: 'info',
      layout: sizing,
    })
  }

  /**
   * Takes the newly loaded document's indentation width as the one in effect.
   *
   * Without detection every editor would measure every file in the configured width, which is wrong
   * for all but the files that happen to use it. The guess reads a bounded sample of lines, so
   * opening a large file does not scan it.
   */
  adoptDocumentTabSize(source: TextSnapshot): void {
    if (!this.detectIndentation) return

    this.tabSize = guessedTabSize(source, this.configuredTabSize)
  }

  adoptPreparedDocumentTabSize(tabSize: number): void {
    if (!this.detectIndentation) return

    this.tabSize = tabSize
  }

  reserveOverlayWidth(side: EditorOverlaySide, width: number): void {
    if (this.isDisposed()) return
    if (this.remeasuringFace) {
      // Font metrics must reach rows before paint. Only the padding that resizes the observed
      // ancestor waits until its descendant font probe's ResizeObserver delivery has finished.
      this.pendingOverlayWidths.set(side, width)
      this.overlayReservationFrame ??= scheduleFrame(
        this.applyOverlayReservations,
        this.view.scrollElement.ownerDocument.defaultView ?? undefined,
      )
      return
    }

    this.pendingOverlayWidths.delete(side)
    if (this.pendingOverlayWidths.size === 0) {
      this.overlayReservationFrame?.cancel()
      this.overlayReservationFrame = null
    }
    if (!this.view.reserveOverlayWidth(side, width)) return

    this.notify('layout')
  }

  private readonly applyOverlayReservations = (): void => {
    this.overlayReservationFrame = null
    for (const [side, width] of Array.from(this.pendingOverlayWidths)) {
      if (!Object.is(this.pendingOverlayWidths.get(side), width)) continue
      this.reserveOverlayWidth(side, width)
    }
  }

  applyResolvedTheme(): void {
    this.view.setTheme(this.resolvedTheme())
    this.invalidateSnapshot()
  }

  resolvedTheme(): EditorTheme | null {
    return mergeEditorThemes(
      this.getSyntax().providerTheme,
      this.getSyntax().theme,
      this.configuredTheme,
    )
  }
}
