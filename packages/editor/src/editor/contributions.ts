import type { EditorDocumentAnchors } from './document/documentAnchors'
import type { EditorViewInputContributions } from './input/viewInputContributions'
import type { EditorInlinePresentation } from './view/inlinePresentation'
import type { EditorViewportNotifications } from './view/viewportNotifications'
import type { EditorViewConfiguration } from './viewConfiguration'
import type { EditorDocumentBufferBinding } from './document/documentBufferBinding'
import type {
  DocumentSessionChange,
  EditorAnyCommandId,
  EditorDisposable,
} from '@singapore-editor/core'
import type { InputSelectionController } from './input/inputSelectionController'
import type { EditorCommandRouter } from './commandRouter'
import type { EditorDecorationStore } from './view/decorationStore'
import type { EditorLifecycleLogger } from './lifecycleLogger'
import { removeArrayItem } from './editorUtils'
import {
  type EditorContributionLifetime,
  EditorContributionProviders,
} from './contributionLifetime'
import type { EditorViewContributionController } from './view/viewContributions'
import type {
  EditorPluginHost,
  EditorPluginHostEvents,
  EditorCapabilityContributionContext,
  EditorCapabilityContributionProvider,
  EditorCommandContributionContext,
  EditorCommandContributionProvider,
  EditorCommandHandler,
  EditorDecorationContribution,
  EditorDecorationContributionContext,
  EditorDecorationContributionProvider,
  EditorEditContributionContext,
  EditorEditContributionProvider,
  EditorViewContribution,
  EditorInternalViewContributionContext,
  EditorViewContributionProvider,
} from '../plugins'
import type { VirtualizedTextView } from '../virtualization/virtualizedTextView'
import type { EditorCapabilities } from './capabilities'
import type { EditorRowDecorations } from './view/rowDecorations'

function deleteMapValue<Key, Value>(map: Map<Key, Value>, value: Value): void {
  for (const [key, entry] of map) {
    if (entry !== value) continue

    map.delete(key)
    return
  }
}

type ViewContributionRegistration = { contribution: EditorViewContribution | null }

type ContributionEditor = Pick<
  EditorInternalViewContributionContext,
  | 'authorEdits'
  | 'insertText'
  | 'onDidTransaction'
  | 'reconcile'
  | 'registerKeymapNode'
  | 'get'
  | 'setScrollPosition'
  | 'rowAtPoint'
  | 'markerAtPoint'
> & { focus(): void }

type ViewHost = Pick<
  EditorInternalViewContributionContext,
  | 'highlightPrefix'
  | 'workScheduler'
  | 'requireReadOnly'
  | 'getSnapshot'
  | 'revealLine'
  | 'prepareLineReveal'
  | 'announce'
  | 'setSelection'
  | 'setSelections'
> & {
  readonly editor: ContributionEditor
  readonly configuration: EditorViewConfiguration
  readonly anchors: EditorDocumentAnchors
  readonly inline: EditorInlinePresentation
  readonly viewInputs: EditorViewInputContributions
  readonly viewportNotifications: EditorViewportNotifications
  requestViewUpdate(contribution: EditorViewContribution | null): void
}

export class EditorContributions {
  private disposed = false

  constructor(
    private readonly view: VirtualizedTextView,
    private readonly container: HTMLElement,
    private readonly bufferBinding: EditorDocumentBufferBinding,
    private readonly inputSelection: InputSelectionController,
    private readonly commandRouter: EditorCommandRouter,
    private readonly capabilities: EditorCapabilities,
    private readonly contributionLifetime: EditorContributionLifetime,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly rowDecorations: EditorRowDecorations,
    private readonly decorations: EditorDecorationStore,
    private readonly getViewContributions: () => EditorViewContributionController,
    private readonly host: ViewHost,
  ) {
    this.commandContributions = new EditorContributionProviders(
      'command',
      this.contributionLifetime,
      (provider: EditorCommandContributionProvider) =>
        provider.createContribution(this.createCommandContributionContext()),
    )
    this.capabilityContributions = new EditorContributionProviders(
      'capability',
      this.contributionLifetime,
      (provider: EditorCapabilityContributionProvider) =>
        provider.createContribution(this.createCapabilityContributionContext()),
    )
    this.editContributions = new EditorContributionProviders(
      'edit',
      this.contributionLifetime,
      (provider: EditorEditContributionProvider) =>
        provider.createContribution(this.createEditContributionContext()),
    )
  }

  providerEvents(syncOptionalControllers: () => void): EditorPluginHostEvents {
    return {
      onViewContributionProviderAdded: (provider) => this.addViewContributionProvider(provider),
      onViewContributionProviderRemoved: (provider) =>
        this.removeViewContributionProvider(provider),
      onCommandContributionProviderAdded: (provider) => this.commandContributions.add(provider),
      onCommandContributionProviderRemoved: (provider) =>
        this.commandContributions.remove(provider),
      onCapabilityContributionProviderAdded: (provider) => {
        this.capabilityContributions.add(provider)
        syncOptionalControllers()
      },
      onCapabilityContributionProviderRemoved: (provider) => {
        this.capabilityContributions.remove(provider)
        syncOptionalControllers()
      },
      onEditContributionProviderAdded: (provider) => this.editContributions.add(provider),
      onEditContributionProviderRemoved: (provider) => this.editContributions.remove(provider),
      onDecorationContributionProviderAdded: (provider) =>
        this.addDecorationContributionProvider(provider),
      onDecorationContributionProviderRemoved: (provider) =>
        this.removeDecorationContributionProvider(provider),
    }
  }

  installDocumentProviders(host: EditorPluginHost): void {
    this.commandContributions.addAll(host.getCommandContributionProviders())
    this.capabilityContributions.addAll(host.getCapabilityContributionProviders())
    this.editContributions.addAll(host.getEditContributionProviders())
    this.createInitialDecorationContributions(host.getDecorationContributionProviders())
  }

  dispose(): void {
    this.disposed = true
    this.viewContributionsByProvider.clear()
    this.getViewContributions().dispose()
    this.disposeDecorationContributions()
    this.editContributions.dispose()
    this.capabilityContributions.dispose()
    this.commandContributions.dispose()
  }

  private readonly rowDecorationContributionOwners = new Map<EditorDecorationContribution, symbol>()

  readonly commandContributions: EditorContributionProviders<
    EditorCommandContributionProvider,
    NonNullable<ReturnType<EditorCommandContributionProvider['createContribution']>>
  >

  readonly capabilityContributions: EditorContributionProviders<
    EditorCapabilityContributionProvider,
    NonNullable<ReturnType<EditorCapabilityContributionProvider['createContribution']>>
  >

  readonly editContributions: EditorContributionProviders<
    EditorEditContributionProvider,
    NonNullable<ReturnType<EditorEditContributionProvider['createContribution']>>
  >

  private readonly decorationContributions: EditorDecorationContribution[] = []

  private readonly viewContributionsByProvider = new Map<
    EditorViewContributionProvider,
    ViewContributionRegistration
  >()

  private readonly decorationContributionsByProvider = new Map<
    EditorDecorationContributionProvider,
    EditorDecorationContribution
  >()

  addViewContributionProvider(provider: EditorViewContributionProvider): void {
    if (this.disposed || this.viewContributionsByProvider.has(provider)) return
    const registration: ViewContributionRegistration = { contribution: null }
    this.viewContributionsByProvider.set(provider, registration)
    const contribution = this.contributionLifetime.create('view', () =>
      provider.createContribution(this.createViewContributionContext(provider, registration)),
    )
    if (this.viewContributionsByProvider.get(provider) !== registration) {
      if (contribution) this.contributionLifetime.dispose(contribution, 'view')
      return
    }
    if (!contribution) {
      this.viewContributionsByProvider.delete(provider)
      return
    }

    registration.contribution = contribution
    this.getViewContributions().add(contribution)
  }

  removeViewContributionProvider(provider: EditorViewContributionProvider): void {
    const registration = this.viewContributionsByProvider.get(provider)
    if (!registration) return

    this.viewContributionsByProvider.delete(provider)
    if (registration.contribution) this.getViewContributions().remove(registration.contribution)
  }

  private createViewContributionContext(
    provider: EditorViewContributionProvider,
    registration: ViewContributionRegistration,
  ): EditorInternalViewContributionContext {
    const { editor, viewInputs, configuration, anchors, inline, viewportNotifications } = this.host
    const claims = this.contributionLifetime.currentClaims()
    // Removal ends writes before cleanup. A consumer can still read its dependencies
    // until cleanup finishes and the contribution releases its claims.
    const current = () =>
      claims.active && this.viewContributionsByProvider.get(provider) === registration
    const whileCurrent =
      <Args extends unknown[]>(run: (...args: Args) => void) =>
      (...args: Args) => {
        if (current()) run(...args)
      }
    return {
      ...this.createCapabilityContributionContext(),
      unstableEditor: editor,
      insertText: (text) => {
        if (!current() || !this.inputSelection.acceptsTextCommand()) return false
        // Evaluating a text gate can synchronously remove the requesting plugin.
        return current() && editor.insertText(text)
      },
      requireReadOnly: this.host.requireReadOnly,
      suspendWordWrap: () => configuration.suspendWordWrap(),
      getSelections: () =>
        claims.active ? this.inputSelection.resolveViewSelections('primary') : [],
      applyEdits: (edits, timingName, selection, options) =>
        current() && this.inputSelection.applyFindEdits(edits, timingName, selection, options),
      registerCommand: (command, handler) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.registerCommandHandler(command, handler),
        ),
      refreshInputs: () => this.getViewContributions()?.refreshInputs(),
      registerTextGate: (accepts) =>
        this.contributionLifetime.withClaims(claims, () =>
          viewInputs.registerTextGate(() => !current() || accepts()),
        ),
      setCursorStyle: (style) => {
        if (claims.active) viewInputs.setCursorStyle(style)
      },
      container: this.container,
      scrollElement: this.view.scrollElement,
      contentElement: this.view.contentElement,
      viewportOverlayElement: this.view.viewportOverlayElement,
      highlightPrefix: this.host.highlightPrefix,
      workScheduler: this.host.workScheduler,
      hasDocument: () => this.bufferBinding.hasDocument,
      getSnapshot: this.host.getSnapshot,
      getBaseInlineRowText: (row) => this.view.getBaseInlineRowText(row),
      getDocumentContributions: () => this.bufferBinding.analysis?.contributions ?? null,
      requestViewUpdate: whileCurrent(() => this.host.requestViewUpdate(registration.contribution)),
      authorEdits: (author) => {
        // Installing the author resets history, even if it is disposed immediately.
        if (!current()) return { dispose() {} }
        return this.contributionLifetime.withClaims(claims, () => editor.authorEdits(author))
      },
      onDidTransaction: (listener) =>
        this.contributionLifetime.withClaims(claims, () =>
          editor.onDidTransaction(whileCurrent(listener)),
        ),
      reconcile: whileCurrent((base, batches, options) => editor.reconcile(base, batches, options)),
      onDidType: (listener) =>
        this.contributionLifetime.withClaims(claims, () =>
          viewInputs.addTypedTextListener(whileCurrent(listener)),
        ),
      registerPressParticipant: (participant) =>
        this.contributionLifetime.withClaims(claims, () =>
          viewInputs.registerPressParticipant(
            (event) => current() && participant(event),
            this.inputSelection,
          ),
        ),
      registerNonCaretRows: (isNonCaret) =>
        this.contributionLifetime.withClaims(claims, () =>
          viewInputs.registerNonCaretRows((row) => current() && isNonCaret(row)),
        ),
      registerKeymapNode: (options) =>
        this.contributionLifetime.withClaims(claims, () => editor.registerKeymapNode(options)),
      registerKeymapContextKey: (key, read) =>
        this.contributionLifetime.withClaims(claims, () =>
          viewInputs.registerKeymapContextKey(key, read),
        ),
      get: (key) => (claims.active ? editor.get(key) : null),
      getProviders: (token, languageId) =>
        claims.active ? this.capabilities.languageFeatures.ordered(token, languageId) : [],
      log: (event) => this.telemetry.log(event),
      getRowTopForOffset: (offset) => this.view.topForOffset(offset),
      revealLine: whileCurrent(this.host.revealLine),
      prepareLineReveal: (row, signal) =>
        current() ? this.host.prepareLineReveal?.(row, signal) : undefined,
      announce: whileCurrent(this.host.announce),
      focusEditor: whileCurrent(() => editor.focus()),
      setSelection: whileCurrent(this.host.setSelection),
      setSelections: whileCurrent(this.host.setSelections),
      reserveOverlayWidth: (side, width) => {
        if (claims.active) configuration.reserveOverlayWidth(side, width)
      },
      getReservedOverlayWidth: (side) => this.view.reservedOverlayWidth(side),
      onDidChangeReservedOverlayWidth: (listener) =>
        this.contributionLifetime.withClaims(claims, () =>
          viewportNotifications.addReservedWidthListener(listener),
        ),
      setScrollPosition: whileCurrent((position) => editor.setScrollPosition(position)),
      getRowPresentation: (displayRow) => this.view.getRowPresentation(displayRow),
      rowAtPoint: (clientX, clientY) => editor.rowAtPoint(clientX, clientY),
      markerAtPoint: (clientX, clientY) => editor.markerAtPoint(clientX, clientY),
      textOffsetFromPoint: (clientX, clientY) =>
        this.inputSelection.textOffsetFromPoint(clientX, clientY),
      getRangeClientRect: (start, end) => this.inputSelection.rangeClientRect(start, end),
      trackPoint: (anchor) => anchors.trackDocumentPoint(anchor),
      trackRanges: (ranges, bias) => anchors.trackDocumentRanges(ranges, bias),
      setRangeHighlight: whileCurrent((name, ranges, style) =>
        this.view.setRangeHighlight(name, ranges, style),
      ),
      clearRangeHighlight: (name) => {
        if (claims.active) this.view.clearRangeHighlight(name)
      },
      requestSyntaxCaptures: () => inline.requestSyntaxCaptures(),
      getSyntaxCaptures: () => inline.getCurrentCaptures(),
      getInlineReplacementRanges: () => this.view.inlineReplacementRanges(),
    }
  }

  private createInitialDecorationContributions(
    providers: readonly EditorDecorationContributionProvider[],
  ): void {
    for (const provider of providers) this.addDecorationContributionProvider(provider, false)
  }

  addDecorationContributionProvider(
    provider: EditorDecorationContributionProvider,
    notify = true,
  ): void {
    const owner = Symbol('editor.decorationContribution')
    const contribution = this.createDecorationContribution(provider, owner)
    if (!contribution) return

    this.decorationContributionsByProvider.set(provider, contribution)
    this.rowDecorationContributionOwners.set(contribution, owner)
    this.decorationContributions.push(contribution)
    if (notify) contribution.handleEditorChange?.(null)
  }

  private createDecorationContribution(
    provider: EditorDecorationContributionProvider,
    owner: symbol,
  ): EditorDecorationContribution | null {
    const contribution = this.contributionLifetime.create('decoration', () =>
      provider.createContribution(this.createDecorationContributionContext(owner)),
    )
    // Rows are claimed against an owner rather than handed back as something to dispose, so they
    // are swept by that owner instead of unwinding with the rest of what the factory took.
    if (!contribution) this.rowDecorations.clearOwner(owner)

    return contribution
  }

  removeDecorationContributionProvider(provider: EditorDecorationContributionProvider): void {
    const contribution = this.decorationContributionsByProvider.get(provider)
    if (!contribution) return

    this.decorationContributionsByProvider.delete(provider)
    removeArrayItem(this.decorationContributions, contribution)
    this.contributionLifetime.dispose(contribution, 'decoration')
    this.clearContributionRowDecorationSources(contribution)
  }

  private disposeDecorationContributions(): void {
    while (this.decorationContributions.length > 0) {
      const contribution = this.decorationContributions.pop()
      if (!contribution) continue

      this.contributionLifetime.dispose(contribution, 'decoration')
      this.clearContributionRowDecorationSources(contribution)
    }
    this.decorationContributionsByProvider.clear()
  }

  private clearContributionRowDecorationSources(contribution: EditorDecorationContribution): void {
    const owner = this.rowDecorationContributionOwners.get(contribution)
    if (!owner) return

    this.rowDecorationContributionOwners.delete(contribution)
    this.rowDecorations.clearOwner(owner)
  }

  private createCommandContributionContext(): EditorCommandContributionContext {
    const claims = this.contributionLifetime.currentClaims()
    return {
      registerCommand: (command, handler) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.registerCommandHandler(command, handler),
        ),
    }
  }

  private createCapabilityContributionContext(): EditorCapabilityContributionContext {
    const claims = this.contributionLifetime.currentClaims()
    return {
      registerFeature: (key, feature) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.capabilities.registerFeature(key, feature),
        ),
      registerProvider: (token, selector, provider) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.capabilities.registerLanguageFeatureProvider(token, selector, provider),
        ),
    }
  }

  private createEditContributionContext(): EditorEditContributionContext {
    return {
      ...this.createCapabilityContributionContext(),
      hasDocument: () => this.bufferBinding.hasDocument,
      log: (event) => this.telemetry.log(event),
      materializeFullText: () =>
        this.bufferBinding.contributionTextSnapshot().materializeFullText(),
      getTextSnapshot: () =>
        this.bufferBinding.hasDocument ? this.bufferBinding.contributionTextSnapshot() : null,
      getCurrentDocumentSnapshot: () => this.bufferBinding.currentDocumentSnapshot(),
      getDocumentSyncPoint: () => this.bufferBinding.currentDocumentEditChain().point,
      changesSinceDocumentSyncPoint: (point, scope) =>
        this.bufferBinding.currentDocumentEditChain().changesSince(point, scope),
      changesBetweenDocumentSyncPoints: (base, target, scope) =>
        this.bufferBinding.currentDocumentEditChain().changesBetween(base, target, scope),
      getSelections: () => this.inputSelection.resolveViewSelections('primary'),
      focusEditor: () => this.view.focusInput(),
      applyEdits: (edits, timingName, selection, options) =>
        this.inputSelection.applyFindEdits(edits, timingName, selection, options),
      startSnippetSession: (stops) => this.inputSelection.startSnippetSession(stops),
    }
  }

  private createDecorationContributionContext(owner: symbol): EditorDecorationContributionContext {
    return {
      decorations: this.decorations,
      hasDocument: () => this.bufferBinding.hasDocument,
      log: (event) => this.telemetry.log(event),
      materializeFullText: () =>
        this.bufferBinding.contributionTextSnapshot().materializeFullText(),
      getTextSnapshot: () =>
        this.bufferBinding.hasDocument ? this.bufferBinding.contributionTextSnapshot() : null,
      getDocumentSyncPoint: () => this.bufferBinding.currentDocumentEditChain().point,
      changesSinceDocumentSyncPoint: (point, scope) =>
        this.bufferBinding.currentDocumentEditChain().changesSince(point, scope),
      changesBetweenDocumentSyncPoints: (base, target, scope) =>
        this.bufferBinding.currentDocumentEditChain().changesBetween(base, target, scope),
      setRangeHighlight: (name, ranges, style) => this.view.setRangeHighlight(name, ranges, style),
      clearRangeHighlight: (name) => this.view.clearRangeHighlight(name),
      setRowDecorations: (sourceId, decorations) =>
        this.rowDecorations.setSource(sourceId, decorations, owner),
      clearRowDecorations: (sourceId) => this.rowDecorations.clearSource(sourceId, owner),
    }
  }

  notifyEditorFeatureContributions(change: DocumentSessionChange | null): void {
    for (const contribution of Array.from(this.decorationContributions))
      this.notifyDecorationContributionChange(contribution, change)
  }

  private notifyDecorationContributionChange(
    contribution: EditorDecorationContribution,
    change: DocumentSessionChange | null,
  ): void {
    try {
      contribution.handleEditorChange?.(change)
    } catch (error) {
      this.telemetry.contributionFailure('decoration', 'update', error)
      this.removeFailedDecorationContribution(contribution)
    }
  }

  private removeFailedDecorationContribution(contribution: EditorDecorationContribution): void {
    removeArrayItem(this.decorationContributions, contribution)
    deleteMapValue(this.decorationContributionsByProvider, contribution)
    this.contributionLifetime.dispose(contribution, 'decoration')
    this.clearContributionRowDecorationSources(contribution)
  }

  registerCommandHandler(
    command: EditorAnyCommandId,
    handler: EditorCommandHandler,
  ): EditorDisposable {
    return this.contributionLifetime.claim(
      this.commandRouter.registerCommandHandler(command, handler),
    )
  }
}
