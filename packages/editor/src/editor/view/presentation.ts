import { recordEditorPerformanceDiagnostic } from '@singapore-editor/core'
import type { DocumentPaintCapture } from '../../paint/documentPaint'
import type { EditorPaintCapture, EditorViewportPaintCapture } from './paintCapture'
import type { EditorSyntaxPipeline } from '../language/syntaxPipeline'
import type { SettledHighlightStatus } from '../language/syntaxPublication'
import { type EditorDocumentController, editorBufferSession } from '../documentController'
import type { EditorOptions, EditorScrollPosition } from '../types'
import type { EditorViewContributionController } from './viewContributions'
import type { EditorLogInput } from '../../plugins'
import { preservedScrollPosition } from '../../scroll'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import type { EditorPaintSnapshotSupport } from './paintSnapshotSupport'

type PresentationOptions = Pick<
  EditorOptions,
  'presentationReady' | 'onPresentationChange' | 'onInitialPaint'
>

type PresentationHooks = {
  readonly isDisposed: () => boolean
  readonly paintSupport: () => EditorPaintSnapshotSupport | null
  readonly syntax: () => Pick<
    EditorSyntaxPipeline,
    'renderDataReady' | 'notifyBaseTextPainted' | 'tokens'
  >
  readonly capture: (support: EditorPaintSnapshotSupport) => EditorPaintCapture
  readonly contributions: () => Pick<
    EditorViewContributionController,
    'notify' | 'finishRestoration'
  >
  readonly syncViewEditability: () => void
  readonly publishSyntaxDisplayDemand: () => void
  readonly flushFallbackFoldProjection: () => void
  readonly applyScrollPosition: (scroll: EditorScrollPosition) => void
  readonly syncDomSelection: () => void
  readonly remeasureTextMetrics: () => void
  readonly log: (event: EditorLogInput) => void
}

export class EditorPresentation {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly options: PresentationOptions,
    private readonly hooks: PresentationHooks,
  ) {
    this.presentationReady = options.presentationReady !== false
  }

  private snapshotAppearanceObserver: MutationObserver | null = null

  private snapshotDocumentKey: string | null = null

  private lastSnapshot: string | null = null

  private snapshotGeneration: number | null = null

  private presentationReady = true

  private pendingSyntaxUpdate = false

  private snapshotSettled = false

  private pendingDocumentScroll: Required<EditorScrollPosition> | null = null

  private preparingDocument = false

  private committingPresentation = false

  getPresentationState(): 'provisional' | 'live' | 'empty' {
    if (this.view.isProvisional) return 'provisional'
    return this.document.session ? 'live' : 'empty'
  }

  setPresentationReady(ready: boolean): void {
    if (this.hooks.isDisposed()) return
    const revealed = ready && !this.presentationReady
    this.presentationReady = ready
    if (revealed) this.view.restorePresentationHighlights()
    if (ready) this.commitSnapshotIfReady()
  }

  setSnapshot(snapshot: string | null, documentKey: string | null): void {
    if (this.hooks.isDisposed()) return
    const changedTarget = documentKey !== this.snapshotDocumentKey
    if (changedTarget) {
      this.withdrawSnapshot()
      this.snapshotDocumentKey = documentKey
      this.snapshotSettled = false
      this.lastSnapshot = null
    }
    if (snapshot === this.lastSnapshot) return
    if (snapshot === null) {
      this.lastSnapshot = null
      this.withdrawSnapshot()
      return
    }
    if (
      this.snapshotSettled ||
      (this.document.session && this.hooks.syntax().renderDataReady && this.presentationReady)
    ) {
      this.recordSnapshotAdmission('generation-live')
      return
    }
    // Before recording the offer: one refused for want of the plugin must stay offerable again
    // once the plugin is installed.
    const support = this.hooks.paintSupport()
    if (!support) {
      this.recordSnapshotAdmission('no-paint-snapshot-plugin')
      return
    }
    this.lastSnapshot = snapshot
    const paint = support.decode(snapshot)
    if (!paint) {
      this.recordSnapshotAdmission('invalid-paint')
      return
    }
    this.view.measureInitialViewport()
    const appearance = this.hooks
      .capture(support)
      .appearance('allow', paint.format === 6 ? 'document' : 'viewport')
    if (paint.appearance !== appearance) {
      // The appearance strings hold font and theme settings: the log names what differs, and
      // only the performance mark keeps the values.
      this.recordSnapshotAdmission(
        'appearance',
        { differs: support.appearanceDifference(paint.appearance, appearance) },
        { savedAppearance: paint.appearance, appearance },
      )
      return
    }
    // The outer box, not the viewport: an empty editor has no scrollbar yet, so its viewport is
    // wider than the one the paint was saved under, by exactly the scrollbar.
    const state = this.view.getState()
    if (
      paint.format === 5 &&
      (Math.abs(paint.boxWidth - state.borderBoxWidth) > 1 ||
        Math.abs(paint.boxHeight - state.borderBoxHeight) > 1)
    ) {
      this.recordSnapshotAdmission('viewport', {
        savedWidth: paint.boxWidth,
        savedHeight: paint.boxHeight,
        width: state.borderBoxWidth,
        height: state.borderBoxHeight,
      })
      return
    }
    this.snapshotGeneration = this.document.session ? this.document.documentVersion : null
    if (!this.view.restorePaint(paint, support)) {
      this.recordSnapshotAdmission('gutter-paint')
      return
    }
    this.hooks.syncViewEditability()
    this.hooks.publishSyntaxDisplayDemand()
    this.options.onPresentationChange?.('provisional')
    this.observeSnapshotAppearance()
    this.recordSnapshotAdmission('admitted')
    this.recordPresentation('editor.cached_visible_paint')
  }

  captureDocumentSnapshot(): DocumentPaintCapture {
    const support = this.hooks.paintSupport()
    if (!support) return { status: 'unsupported', reason: 'no-paint-snapshot-plugin' } as const
    if (
      this.hooks.isDisposed() ||
      !this.document.session ||
      this.view.isProvisional ||
      this.preparingDocument
    )
      return { status: 'unsupported', reason: 'document-not-ready' } as const
    if (!this.hooks.syntax().renderDataReady || !this.presentationReady)
      return { status: 'unsupported', reason: 'presentation-not-ready' } as const
    const capture = this.hooks.capture(support)
    const appearance = capture.appearance('refuse', 'document')
    if (appearance === null)
      return { status: 'unsupported', reason: 'appearance-not-ready' } as const
    return capture.captureDocument(
      support,
      appearance,
      this.document.textSnapshot,
      this.document.languageId,
    )
  }

  captureViewportSnapshot(): EditorViewportPaintCapture | null {
    const support = this.hooks.paintSupport()
    if (!support) return null
    if (
      this.hooks.isDisposed() ||
      !this.document.session ||
      this.view.isProvisional ||
      this.preparingDocument
    )
      return null
    if (!this.hooks.syntax().renderDataReady || !this.presentationReady) return null
    const capture = this.hooks.capture(support)
    const appearance = capture.appearance('refuse')
    if (appearance === null) return null
    const paint = capture.captureViewport(support, appearance, this.document)
    if (!paint) return null
    const buffer = editorBufferSession(this.document.session)?.buffer ?? null
    return {
      paint,
      documentKey: this.snapshotDocumentKey,
      documentId: this.document.documentId,
      textVersion: this.document.textVersion,
      buffer,
      bufferRevision: buffer?.getRevision() ?? null,
    }
  }

  private withdrawSnapshot(): void {
    this.disconnectSnapshotAppearanceObserver()
    this.lastSnapshot = null
    this.snapshotGeneration = null
    this.pendingDocumentScroll = null
    if (!this.view.isProvisional) return
    this.snapshotSettled = true
    this.view.commitProvisionalPaint()
    this.hooks.syncViewEditability()
    this.hooks.publishSyntaxDisplayDemand()
    if (this.document.session) this.hooks.contributions().notify('document', null)
    if (this.document.session) this.hooks.syntax().notifyBaseTextPainted()
    this.options.onPresentationChange?.(this.getPresentationState())
  }

  commitSnapshotIfReady(): boolean {
    if (!this.view.isProvisional || this.preparingDocument || this.committingPresentation)
      return false
    if (this.snapshotGeneration !== this.document.documentVersion || !this.document.session)
      return false
    if (!this.hooks.syntax().renderDataReady || !this.presentationReady) return false
    this.committingPresentation = true
    const saved = this.view.savedPaint
    const pendingReveal = this.view.hasPendingReveal
    try {
      this.hooks.flushFallbackFoldProjection()
      this.disconnectSnapshotAppearanceObserver()
      this.view.commitProvisionalPaint()
      if (this.pendingDocumentScroll && !pendingReveal)
        this.hooks.applyScrollPosition(this.pendingDocumentScroll)
      this.pendingDocumentScroll = null
      this.hooks.syncDomSelection()
      this.hooks.contributions().notify('document', null)
      this.hooks.contributions().finishRestoration()
      this.snapshotGeneration = null
      this.lastSnapshot = null
      this.snapshotSettled = true
      this.hooks.syncViewEditability()
      this.hooks.syntax().notifyBaseTextPainted()
      this.options.onPresentationChange?.('live')
      return true
    } catch (error) {
      this.snapshotGeneration = null
      this.snapshotSettled = true
      const support = this.hooks.paintSupport()
      if (saved && support && this.view.restorePaint(saved, support))
        this.observeSnapshotAppearance()
      this.hooks.syncViewEditability()
      this.view.scrollElement.dataset.editorPresentationError = 'authoritative-commit'
      this.hooks.log({
        action: 'editor.presentation.commit_failed',
        level: 'error',
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      })
      return false
    } finally {
      this.committingPresentation = false
      this.hooks.publishSyntaxDisplayDemand()
    }
  }

  private observeSnapshotAppearance(): void {
    this.disconnectSnapshotAppearanceObserver()
    const Observer = this.view.scrollElement.ownerDocument.defaultView?.MutationObserver
    if (!Observer) return
    const observer = new Observer(() => {
      if (this.invalidateIncompatibleSnapshot()) this.hooks.remeasureTextMetrics()
    })
    for (
      let element: HTMLElement | null = this.view.scrollElement;
      element;
      element = element.parentElement
    ) {
      observer.observe(element, {
        attributes: true,
        attributeFilter: ['class', 'style'],
      })
    }
    this.snapshotAppearanceObserver = observer
  }

  private disconnectSnapshotAppearanceObserver(): void {
    this.snapshotAppearanceObserver?.disconnect()
    this.snapshotAppearanceObserver = null
  }

  invalidateIncompatibleSnapshot(): boolean {
    const paint = this.view.savedPaint
    if (!paint || this.preparingDocument || this.committingPresentation) return false
    const state = this.view.getState()
    const support = this.hooks.paintSupport()
    const matches =
      support !== null &&
      (paint.format === 6 ||
        (Math.abs(state.borderBoxWidth - paint.boxWidth) <= 1 &&
          Math.abs(state.borderBoxHeight - paint.boxHeight) <= 1)) &&
      this.hooks
        .capture(support)
        .appearance('allow', paint.format === 6 ? 'document' : 'viewport') === paint.appearance
    if (matches) return false
    this.withdrawSnapshot()
    return true
  }

  private recordSnapshotAdmission(
    reason: string,
    fields: Readonly<Record<string, unknown>> = {},
    markOnly: Readonly<Record<string, unknown>> = {},
  ): void {
    const detail = {
      reason,
      documentKey: this.snapshotDocumentKey,
      documentId: this.document.documentId,
      generation: this.document.documentVersion,
      hasSession: this.document.session !== null,
      ...fields,
    }
    // Once per offered snapshot, so info: a rejected one is otherwise invisible after the fact.
    this.hooks.log({
      action: 'editor.snapshot.admission',
      level: 'info',
      snapshot: detail,
    })
    recordEditorPerformanceDiagnostic('editor.snapshot.admission', detail)
    this.view.scrollElement.ownerDocument.defaultView?.performance.mark(
      'editor.snapshot.admission',
      {
        detail: { ...detail, ...markOnly },
      },
    )
  }

  private recordPresentation(name: string, status?: SettledHighlightStatus): void {
    const detail = {
      documentKey: this.snapshotDocumentKey,
      documentId: this.document.documentId,
      documentGeneration: this.document.documentVersion,
      textVersion: this.document.textVersion,
      ...(status && { status }),
    }
    recordEditorPerformanceDiagnostic(name, detail)
    this.view.scrollElement.ownerDocument.defaultView?.performance.mark(name, { detail })
  }

  get preparing(): boolean {
    return this.preparingDocument
  }

  get committing(): boolean {
    return this.committingPresentation
  }

  prepareReplacement(): Required<EditorScrollPosition> | null {
    this.preparingDocument = true
    return this.pendingDocumentScroll ?? this.view.provisionalScrollPosition
  }

  adoptDocument(documentVersion: number): void {
    if (this.view.isProvisional) this.snapshotGeneration = documentVersion
  }

  finishReplacement(): void {
    this.preparingDocument = false
    this.finishSyntaxUpdate()
  }

  /** Only the outer pass sees the mounted rows and final viewport colors. */
  runUpdate<T>(update: () => T): T {
    if (this.view.isRenderingAtomically) return this.view.runAtomicRender(update)
    const documentVersion = this.document.documentVersion
    const textVersion = this.document.textVersion
    const tokens = this.hooks.syntax().tokens
    try {
      return this.view.runAtomicRender(update)
    } finally {
      this.finishUpdate(documentVersion, textVersion, tokens !== this.hooks.syntax().tokens)
    }
  }

  private finishUpdate(documentVersion: number, textVersion: number, tokensChanged: boolean): void {
    if (this.hooks.isDisposed()) return
    // Changes to text already carry their token notification on the content pass.
    if (documentVersion !== this.document.documentVersion)
      this.hooks.contributions().notify(this.document.session ? 'document' : 'clear')
    else if (tokensChanged && textVersion === this.document.textVersion)
      this.hooks.contributions().notify('tokens')
    if (this.pendingSyntaxUpdate) this.finishSyntaxUpdate()
  }

  // Even on unchanged text a provider can settle while a new viewport is
  // queued. Resolve its status once the final rows have their colors.
  deferInitialPaint(): boolean {
    if (!this.view.isRenderingAtomically) return false
    this.pendingSyntaxUpdate = true
    return true
  }

  finishSyntaxUpdate(): void {
    if (this.deferInitialPaint()) return
    this.pendingSyntaxUpdate = false
    if (!this.commitSnapshotIfReady() && !this.view.isProvisional)
      this.hooks.syntax().notifyBaseTextPainted()
  }

  deferScroll(position: EditorScrollPosition): boolean {
    if (!this.view.isProvisional) return false
    const current = this.pendingDocumentScroll ?? this.view.getScrollPosition()
    this.pendingDocumentScroll = preservedScrollPosition(current, position)
    return true
  }

  onInitialPaint(event: Parameters<NonNullable<EditorOptions['onInitialPaint']>>[0]): void {
    if (event.phase === 'highlight-settled') {
      this.snapshotSettled = true
      this.lastSnapshot = null
    }
    const name =
      event.phase === 'text'
        ? 'editor.authoritative_text_paint'
        : 'editor.authoritative_highlight_paint'
    this.recordPresentation(name, event.phase === 'highlight-settled' ? event.status : undefined)
    this.options.onInitialPaint?.(event)
  }

  clear(): void {
    this.withdrawSnapshot()
    this.snapshotSettled = true
  }

  dispose(): void {
    this.lastSnapshot = null
    this.disconnectSnapshotAppearanceObserver()
  }
}
