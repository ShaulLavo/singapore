import type { EditorSyntaxRecords } from '@singapore-editor/core/internals'
import type {
  EditorSyntaxCapture,
  EditorDisposable,
  TextEdit,
  TextReadSnapshot,
} from '@singapore-editor/core'
import type { EditorKeymapNodeOptions } from '../hotkeys'
import type { InputSelectionController } from '../input/inputSelectionController'
import type { EditorDocumentController } from '../documentController'
import {
  createInlineMap,
  inlineSpecsAfterRewrite,
  inlineSpecsAtSnapshot,
  type InlineMap,
  type InlineReplacementSpec,
} from '../../text/inlineMap'
import type { PieceTableSnapshot } from '@singapore-editor/textbuffer'
import type {
  EditorInlineReplacementContext,
  EditorInlineReplacementProvider,
  EditorInlineReplacementProviderOptions,
  EditorInlineReplacementSource,
  EditorPluginHost,
} from '../../plugins'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'

export class EditorInlinePresentation {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly pluginHost: EditorPluginHost,
    private readonly getInput: () => InputSelectionController,
    private readonly syncCaptureRequirement: () => void,
    private readonly bindKeymapNode: (options: EditorKeymapNodeOptions) => EditorDisposable,
    private readonly tokensChanged: () => void,
  ) {}

  private inlineReplacementProvider: EditorInlineReplacementSource | null = null

  private syntaxInlineMap: InlineMap | null = null

  /** What edit-triggered providers that need syntax derived from the last current records. */
  private recordsInlineMap: InlineMap | null = null

  private recordsSource: TextReadSnapshot | null = null

  private syntaxCaptures: readonly EditorSyntaxCapture[] = []

  private syntaxRecords: EditorSyntaxRecords | undefined

  private syntaxCaptureDemand = 0

  // The text version whose parse supplied the requested captures.
  private syntaxCapturesVersion: number | null = null

  /**
   * Registers a provider that turns the document's syntax captures into inline replacements. The map
   * is rebuilt whenever fresh captures land, so a markdown view stays in step with the parse without
   * the host scheduling anything itself. Passing null removes the transform.
   */
  setInlineReplacementProvider(
    provider: EditorInlineReplacementProvider | null,
    options: EditorInlineReplacementProviderOptions = {},
  ): void {
    this.inlineReplacementProvider = provider
      ? {
          provide: provider,
          trigger: options.trigger ?? 'syntax',
          requiresSyntax: options.requiresSyntax,
        }
      : null
    this.handleInlineReplacementProvidersChanged()
  }

  /**
   * The first provider turns raw captures on, and the last one to go turns them off again. The
   * reparse is what hands a provider the captures its map is derived from, so it has to come first.
   */
  handleInlineReplacementProvidersChanged(): void {
    this.syncCaptureRequirement()
    this.refreshInlineMap('rerun')
  }

  /** Parsed records for this exact text revision; absent while analysis catches up. */
  getSyntaxRecords(): EditorSyntaxRecords | null {
    return this.syntaxCapturesVersion === this.document.textVersion
      ? (this.syntaxRecords ?? null)
      : null
  }

  setSyntaxCaptures(captures: readonly EditorSyntaxCapture[], records?: EditorSyntaxRecords): void {
    this.syntaxCaptures = captures
    this.syntaxRecords = records
    this.syntaxCapturesVersion = this.document.textVersion
    this.refreshInlineMap('rerun')
    if (this.syntaxCaptureDemand === 0) return
    // With a highlighter attached, no token adoption follows a structural parse to say it landed.
    this.tokensChanged()
  }

  requestSyntaxCaptures(): EditorDisposable {
    // A parse from before the first request carried none, whatever it left in `syntaxCaptures`.
    if (this.syntaxCaptureDemand === 0) this.syntaxCapturesVersion = null
    this.syntaxCaptureDemand += 1
    this.syncCaptureRequirement()
    let released = false
    return {
      dispose: () => {
        if (released) return
        released = true
        this.syntaxCaptureDemand -= 1
        this.syncCaptureRequirement()
      },
    }
  }

  /**
   * Offers an inline suggestion, drawn in front of the reader as the part of it the document does
   * not already hold. Passing null takes back whatever is showing.
   */
  setInlineSuggestion(edit: TextEdit | null): boolean {
    const shown = this.getInput().setInlineSuggestion(edit)
    this.refreshInlineMap()
    return shown
  }

  /**
   * Syntax-triggered providers read captures, which describe the text of the last parse: they run
   * only when captures land or providers change (`'rerun'`), and between parses their map is carried
   * to the current text by its anchors (`'carry'`). A new document drops it (`'drop'`). Edit-triggered
   * providers run every time, except that one needing syntax is carried the same way while the
   * records trail the text: rerun without them, it would show the document unrendered until the
   * parse lands.
   */
  refreshInlineMap(syntax: 'rerun' | 'carry' | 'drop' = 'carry'): void {
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot) {
      this.syntaxInlineMap = null
      this.recordsInlineMap = null
      this.view.setInlineMap(null)
      return
    }

    const providers = this.inlineReplacementProviders()
    const context = this.inlineReplacementContext()
    if (syntax === 'drop') {
      this.syntaxInlineMap = null
      this.recordsInlineMap = null
    }
    if (syntax === 'rerun') this.syntaxInlineMap = this.syntaxDerivedInlineMap(providers, context)
    const carried = this.syntaxInlineMap
      ? inlineSpecsAtSnapshot(this.syntaxInlineMap, snapshot)
      : []
    const editSources = providers.filter((source) => source.trigger === 'edit')
    const derived = editSources
      .filter((source) => !source.requiresSyntax)
      .flatMap((source) => source.provide(context))
      .concat(
        this.recordsDerivedSpecs(
          editSources.filter((source) => source.requiresSyntax),
          context,
          snapshot,
        ),
      )
    // The suggestion joins the same map rather than one of its own: a document rendering itself
    // through replacements is still that document, and ghost text has to take its columns from what
    // is on screen rather than from text the reader cannot see.
    const specs = carried.concat(derived, this.getInput().inlineSuggestionSpecs())
    this.view.setInlineMap(specs.length === 0 ? null : createInlineMap(snapshot, specs))
  }

  private recordsDerivedSpecs(
    sources: readonly EditorInlineReplacementSource[],
    context: EditorInlineReplacementContext,
    snapshot: PieceTableSnapshot,
  ): readonly InlineReplacementSpec[] {
    if (sources.length === 0) {
      this.recordsInlineMap = null
      return []
    }
    if (!context.records) {
      const map = this.recordsInlineMap
      const source = this.recordsSource
      if (!map || !source) return []
      return inlineSpecsAfterRewrite(map, source, snapshot, context.textSnapshot)
    }
    const specs = sources.flatMap((source) => source.provide(context))
    this.recordsInlineMap = specs.length > 0 ? createInlineMap(snapshot, specs) : null
    this.recordsSource = context.textSnapshot
    return specs
  }

  private syntaxDerivedInlineMap(
    providers: readonly EditorInlineReplacementSource[],
    context: EditorInlineReplacementContext,
  ): InlineMap | null {
    const snapshot = this.document.session?.getSnapshot()
    const specs = providers
      .filter((source) => source.trigger === 'syntax')
      .flatMap((source) => source.provide(context))
    return snapshot && specs.length > 0 ? createInlineMap(snapshot, specs) : null
  }

  private inlineReplacementContext(): EditorInlineReplacementContext {
    return {
      registerKeymapNode: (options) => this.bindKeymapNode(options),
      textSnapshot: this.document.liveTextSnapshot,
      languageId: this.document.languageId,
      captures: this.syntaxCaptures,
      records:
        this.syntaxCapturesVersion === this.document.textVersion ? this.syntaxRecords : undefined,
      selections: this.getInput().resolveViewSelections(),
    }
  }

  acceptOperation(snapshot: PieceTableSnapshot, changes: readonly unknown[]): void {
    const suggestionMoved = this.getInput().syncInlineSuggestion(snapshot)
    if (suggestionMoved || this.editRederivesInlineMap(changes)) this.refreshInlineMap()
  }

  private editRederivesInlineMap(changes: readonly unknown[]): boolean {
    if (changes.length === 0) return false
    return this.inlineReplacementProviders().some((source) => source.trigger === 'edit')
  }

  private inlineReplacementProviders(): readonly EditorInlineReplacementSource[] {
    const registered = this.pluginHost.getInlineReplacementProviders()
    const direct = this.inlineReplacementProvider
    if (!direct) return registered
    return [direct].concat(registered)
  }

  getCurrentCaptures(): readonly EditorSyntaxCapture[] | null {
    return this.syntaxCapturesVersion === this.document.textVersion ? this.syntaxCaptures : null
  }

  needsCaptures(): boolean {
    return (
      this.syntaxCaptureDemand > 0 ||
      this.inlineReplacementProviders().some(
        (source) => source.trigger === 'syntax' || source.requiresSyntax,
      )
    )
  }

  invalidateCaptures(): void {
    this.syntaxCapturesVersion = null
  }
}
