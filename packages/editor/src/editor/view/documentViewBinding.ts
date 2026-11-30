import {
  EditorTokenStore,
  toEditorTokenStore,
  type DocumentSession,
  type EditorTokenInput,
  type TextSnapshot,
} from '@singapore-editor/core'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import { editorBufferSession } from '../documentController'
import type { EditorFolds } from '../editorFolds'
import type { InputSelectionController } from '../input/inputSelectionController'
import type { EditorPreparedDocumentPayload } from '../preparedDocument'
import type { EditorScrollPosition } from '../types'
import type { EditorDecorationStore } from './decorationStore'
import type { EditorDisplayProjections } from './displayProjections'
import type { EditorDocumentRenderer } from './documentRenderer'
import type { EditorInlinePresentation } from './inlinePresentation'
import { DOCUMENT_START_SCROLL_POSITION } from './scroll'
import type { EditorViewConfiguration } from '../viewConfiguration'

export class EditorDocumentViewBinding {
  constructor(
    private readonly view: VirtualizedTextView,
    private readonly input: InputSelectionController,
    private readonly configuration: EditorViewConfiguration,
    private readonly renderer: EditorDocumentRenderer,
    private readonly folds: EditorFolds,
    private readonly inline: EditorInlinePresentation,
    private readonly projections: EditorDisplayProjections,
    private readonly decorations: EditorDecorationStore,
    private readonly applyScrollPosition: (position: EditorScrollPosition) => void,
    private readonly notify: (kind: 'document' | 'content' | 'clear' | 'layout') => void,
  ) {}

  get provisional(): boolean {
    return this.view.isProvisional
  }

  get tabSizePolicy() {
    return this.configuration.tabSizePolicy
  }

  useExternalWrap(): void {
    this.configuration.restoreViewWordWrap()
  }

  useHostWrap(session?: DocumentSession): void {
    this.configuration.resetWordWrapOwner()
    if (session)
      editorBufferSession(session)?.view.setWordWrap(this.configuration.isWordWrapEnabled())
  }

  invalidateCaptures(): void {
    this.inline.invalidateCaptures()
  }

  restartSyntax(start: () => void, adoptReadySyntax: () => void): void {
    this.view.runAtomicRender(() => {
      this.invalidateCaptures()
      this.view.adoptTokens(EditorTokenStore.empty())
      start()
      this.folds.clearSyntaxFolds()
      adoptReadySyntax()
    })
  }

  notifyConfigurationChanged(): void {
    this.notify('layout')
  }

  runWhenCompositionEnds(run: () => void): void {
    this.input.runWhenCompositionEnds(run)
  }

  clearPendingDocumentSync(): void {
    this.input.clearPendingDocumentSync()
  }

  renderAttached(
    text: TextSnapshot,
    scroll: EditorScrollPosition | undefined,
    prepared: EditorPreparedDocumentPayload | null,
    adoptReadySyntax: () => void,
  ): void {
    if (prepared) this.configuration.adoptPreparedDocumentTabSize(prepared.tabSize)
    else this.configuration.adoptDocumentTabSize(text)
    this.requestInitialScroll(scroll)
    this.view.runAtomicRender(() => {
      if (prepared) this.renderer.renderPreparedDocument(text, prepared)
      else this.renderer.renderContent(text)
      adoptReadySyntax()
    })
  }

  renderOwned(
    text: TextSnapshot,
    scroll: EditorScrollPosition | undefined,
    tokens: EditorTokenInput | undefined,
  ): void {
    this.configuration.adoptDocumentTabSize(text)
    this.requestInitialScroll(scroll)
    this.renderer.renderContent(text, tokens !== undefined ? toEditorTokenStore(tokens) : undefined)
  }

  private requestInitialScroll(scroll?: EditorScrollPosition): void {
    // Request the restored viewport before the text lands so the outgoing offset is never rendered.
    this.view.requestScrollTop(scroll?.top ?? DOCUMENT_START_SCROLL_POSITION.top)
  }

  publishReplacement(
    source: 'prepared' | 'attached' | 'owned',
    replacingDocument: boolean,
    scroll?: EditorScrollPosition,
  ): void {
    if (replacingDocument) this.forgetOutgoingDocumentProjections()
    if (source === 'owned') this.projections.applyRangeDecorations()
    // Settle the horizontal offset and clamp the requested top against the mounted rows.
    this.applyDocumentScrollPosition(scroll)
    this.input.syncDomSelection()
    if (source === 'prepared') this.notify('content')
    this.notify('document')
  }

  applyDocumentScrollPosition(scroll?: EditorScrollPosition): void {
    this.applyScrollPosition({
      top: scroll?.top ?? DOCUMENT_START_SCROLL_POSITION.top,
      left: scroll?.left ?? DOCUMENT_START_SCROLL_POSITION.left,
    })
  }

  resetFolds(): void {
    this.folds.reset()
  }

  closeView(): void {
    this.input.clearSelectionHighlight()
    this.view.setEditable(false)
  }

  clearView(): void {
    this.input.clearSelectionHighlight()
    this.forgetOutgoingDocumentProjections()
    this.view.setEditable(false)
    this.renderer.renderContent('')
    this.applyDocumentScrollPosition()
    this.notify('clear')
  }

  syncEditability(editable: boolean): void {
    this.view.setEditable(editable)
    this.input.syncNativeInputHandlers(editable)
  }

  private forgetOutgoingDocumentProjections(): void {
    // Document replacement gives these offsets and suggestions a different meaning.
    // Owners can restate what applies when they receive the new document.
    this.decorations.clear()
    this.inline.setInlineSuggestion(null)
  }
}
