import type { EditorSyntaxRecords } from '@singapore-editor/core/internals'
import type {
  EditorSyntaxCapture,
  EditorDisposable,
  TextEdit,
  TextOffsetRange,
  TextReadSnapshot,
} from '@singapore-editor/core'
import type { EditorKeymapNodeOptions } from '../hotkeys'
import type { InputSelectionController } from '../input/inputSelectionController'
import type { EditorDocumentController } from '../documentController'
import {
  anchorInlineCandidates,
  inlineMapFromRanges,
  inlineSpecsAfterRewrite,
  inlineSpecsAtSnapshot,
  type InlineReplacementRange,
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
import type { EditorSyntaxCapturePublication } from '../language/syntaxControllerTypes'
import type { EditorOperationFlush } from '../operation'
import { EditorInlineReplacementTrigger } from '../../runtime/extensionInputs'

type InlineCandidateCache = {
  readonly candidates: readonly InlineReplacementRange[]
  readonly snapshot: PieceTableSnapshot
  readonly text: TextReadSnapshot
}

const InlineRefresh = {
  syntax: 'syntax',
  carry: 'carry',
  drop: 'drop',
  providers: 'providers',
} as const
type InlineRefresh = (typeof InlineRefresh)[keyof typeof InlineRefresh]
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

  private readonly candidateCache = new Map<EditorInlineReplacementSource, InlineCandidateCache>()

  private syntaxCaptures: readonly EditorSyntaxCapture[] = []

  private syntaxRecords: EditorSyntaxRecords | undefined
  private capturePublication: EditorSyntaxCapturePublication | null = null
  private structuralBindingId = 0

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
          order: 0,
          priority: options.priority ?? 0,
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
  handleInlineReplacementProvidersChanged(source?: EditorInlineReplacementSource): void {
    if (source) this.candidateCache.delete(source)
    this.syncCaptureRequirement()
    this.refreshInlineMap('providers')
    this.tokensChanged()
  }

  /** Parsed records for this exact text revision; absent while analysis catches up. */
  getSyntaxRecords(): EditorSyntaxRecords | null {
    return this.syntaxCapturesVersion === this.document.textVersion
      ? (this.syntaxRecords ?? null)
      : null
  }

  setSyntaxCaptures(
    captures: readonly EditorSyntaxCapture[],
    records?: EditorSyntaxRecords,
    publication: Omit<EditorSyntaxCapturePublication, 'structuralBindingId'> = {
      reason: 'structural',
    },
  ): void {
    if (publication.reason === 'structural-rebind') {
      this.invalidateCaptures()
      this.refreshInlineMap('providers')
      this.tokensChanged()
      return
    }
    if (
      publication.reason === 'theme-recolor' &&
      publication.colorReceiptStatus === 'failed' &&
      this.capturePublication?.structuralBindingId === this.structuralBindingId &&
      this.syntaxCapturesVersion === this.document.textVersion
    )
      return
    this.syntaxCaptures = captures
    this.syntaxRecords = records
    this.capturePublication = { ...publication, structuralBindingId: this.structuralBindingId }
    this.syntaxCapturesVersion = this.document.textVersion
    const previousInlineVersion = this.view.baseInlineMapVersion
    this.refreshInlineMap('syntax')
    if (this.syntaxCaptureDemand === 0 && this.view.baseInlineMapVersion === previousInlineVersion)
      return
    // With a highlighter attached, no token adoption follows a structural parse to say it landed.
    this.tokensChanged()
  }

  requestSyntaxCaptures(): EditorDisposable {
    // A parse from before the first request carried none, whatever it left in `syntaxCaptures`.
    if (!this.needsCaptures()) this.syntaxCapturesVersion = null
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
    if (edit && !this.document.session) return false
    const shown = this.getInput().setInlineSuggestion(edit)
    this.refreshInlineMap()
    return shown
  }

  refreshInlineMap(reason: InlineRefresh = 'carry'): void {
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot || reason === InlineRefresh.drop) this.candidateCache.clear()
    if (!snapshot) {
      this.view.setInlineMap(null)
      return
    }
    const providers = this.inlineReplacementProviders()
    if (reason === InlineRefresh.providers) {
      for (const source of this.candidateCache.keys()) {
        if (!providers.includes(source)) this.candidateCache.delete(source)
      }
    }
    const suggestion = this.getInput().inlineSuggestionSpecs()
    if (providers.length === 0 && suggestion.length === 0) {
      this.view.setInlineMap(null)
      return
    }

    const context = this.inlineReplacementContext()
    const candidates = providers
      .flatMap((source) => this.candidatesForSource(source, context, snapshot, reason))
      .concat(anchorInlineCandidates(snapshot, suggestion))
    this.view.setInlineMap(candidates.length > 0 ? inlineMapFromRanges(snapshot, candidates) : null)
  }

  private candidatesForSource(
    source: EditorInlineReplacementSource,
    context: EditorInlineReplacementContext,
    snapshot: PieceTableSnapshot,
    reason: InlineRefresh,
  ): readonly InlineReplacementRange[] {
    const cached = this.candidateCache.get(source)
    const candidates = this.providerCandidates(source, cached, context, snapshot, reason)
    if (candidates !== cached?.candidates) {
      this.candidateCache.set(source, { candidates, snapshot, text: context.textSnapshot })
    }
    return candidates
  }

  private providerCandidates(
    source: EditorInlineReplacementSource,
    cached: InlineCandidateCache | undefined,
    context: EditorInlineReplacementContext,
    snapshot: PieceTableSnapshot,
    reason: InlineRefresh,
  ): readonly InlineReplacementRange[] {
    if (source.requiresSyntax && !context.records && reason !== InlineRefresh.syntax) {
      return cached ? this.carryCandidates(source, cached, context, snapshot) : []
    }
    if (
      !cached ||
      reason === InlineRefresh.syntax ||
      (source.trigger === EditorInlineReplacementTrigger.edit &&
        reason !== InlineRefresh.providers &&
        cached.snapshot !== snapshot)
    ) {
      return anchorInlineCandidates(snapshot, source.provide(context), source)
    }
    return this.carryCandidates(source, cached, context, snapshot)
  }

  private carryCandidates(
    source: EditorInlineReplacementSource,
    cached: InlineCandidateCache,
    context: EditorInlineReplacementContext,
    snapshot: PieceTableSnapshot,
  ): readonly InlineReplacementRange[] {
    if (cached.snapshot === snapshot) return cached.candidates
    const specs =
      source.trigger === EditorInlineReplacementTrigger.edit && source.requiresSyntax
        ? inlineSpecsAfterRewrite(cached, cached.text, snapshot, context.textSnapshot)
        : inlineSpecsAtSnapshot(cached, snapshot)
    return anchorInlineCandidates(snapshot, specs, source, true)
  }

  private inlineReplacementContext(): EditorInlineReplacementContext {
    return {
      registerKeymapNode: (options) => this.bindKeymapNode(options),
      textSnapshot: this.document.liveTextSnapshot,
      languageId: this.document.languageId,
      captures: this.syntaxCaptures,
      records:
        this.syntaxCapturesVersion === this.document.textVersion ? this.syntaxRecords : undefined,
      recordsRange: this.currentRecordsRange(),
      selections: this.getInput().resolveViewSelections(),
    }
  }

  private currentRecordsRange(): TextOffsetRange | undefined {
    if (this.syntaxCapturesVersion !== this.document.textVersion) return undefined
    if (this.capturePublication?.degraded) return undefined
    if (this.capturePublication?.retainedRange) return this.capturePublication.retainedRange
    if (this.syntaxRecords !== undefined) {
      return { start: 0, end: this.document.liveTextSnapshot.length }
    }
    return undefined
  }

  acceptOperation(snapshot: PieceTableSnapshot, changes: EditorOperationFlush['changes']): void {
    const suggestionMoved = this.getInput().syncInlineSuggestion(snapshot)
    if (suggestionMoved || this.editRederivesInlineMap(changes)) this.refreshInlineMap()
  }

  private editRederivesInlineMap(changes: EditorOperationFlush['changes']): boolean {
    if (!changes.some(({ change }) => change.edits.length > 0)) return false
    return this.inlineReplacementProviders().some(
      (source) => source.trigger === EditorInlineReplacementTrigger.edit,
    )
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
        (source) =>
          source.trigger === EditorInlineReplacementTrigger.syntax || source.requiresSyntax,
      )
    )
  }

  invalidateCaptures(): void {
    this.syntaxCapturesVersion = null
    this.syntaxCaptures = []
    this.syntaxRecords = undefined
    this.capturePublication = null
    this.structuralBindingId += 1
    for (const source of this.candidateCache.keys()) {
      if (source.requiresSyntax || source.trigger === EditorInlineReplacementTrigger.syntax)
        this.candidateCache.delete(source)
    }
  }

  rebindSyntax(): void {
    this.setSyntaxCaptures([], undefined, { reason: 'structural-rebind' })
  }
}
