import { EditorDocumentBufferBinding } from './documentBufferBinding'
import {
  type DocumentSessionChange,
  type EditorAnyCommandId,
  type EditorDisposable,
} from '@singapore-editor/core'
import { InputSelectionController } from './input/inputSelectionController'
import { EditorCommandRouter } from './commandRouter'
import { EditorDecorationStore } from './view/decorationStore'
import { EditorDocumentController } from './documentController'
import { EditorLifecycleLogger } from './lifecycleLogger'
import { removeArrayItem } from './editorUtils'
import { EditorContributionLifetime, EditorContributionProviders } from './contributionLifetime'
import { EditorViewContributionController } from './view/viewContributions'
import {
  EditorPluginHost,
  type EditorCapabilityContributionContext,
  type EditorCapabilityContributionProvider,
  type EditorCommandContributionContext,
  type EditorCommandContributionProvider,
  type EditorCommandHandler,
  type EditorDecorationContribution,
  type EditorDecorationContributionContext,
  type EditorDecorationContributionProvider,
  type EditorEditContributionContext,
  type EditorEditContributionProvider,
  type EditorViewContribution,
  type EditorInternalViewContributionContext,
  type EditorViewContributionProvider,
} from '../plugins'
import { VirtualizedTextView } from '../virtualization/virtualizedTextView'
import type { EditorCapabilities } from './capabilities'
import type { EditorRowDecorations } from './view/rowDecorations'

function deleteMapValue<Key, Value>(map: Map<Key, Value>, value: Value): void {
  for (const [key, entry] of map) {
    if (entry !== value) continue

    map.delete(key)
    return
  }
}

type CreateViewContext = (
  container: HTMLElement,
  owner: () => EditorViewContribution | null,
) => EditorInternalViewContributionContext

export class EditorContributions {
  constructor(
    private readonly document: EditorDocumentController,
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
    private readonly viewContext: CreateViewContext,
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

  installDocumentProviders(host: EditorPluginHost): void {
    this.commandContributions.addAll(host.getCommandContributionProviders())
    this.capabilityContributions.addAll(host.getCapabilityContributionProviders())
    this.editContributions.addAll(host.getEditContributionProviders())
    this.createInitialDecorationContributions(host.getDecorationContributionProviders())
  }

  dispose(): void {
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
    EditorViewContribution
  >()

  private readonly decorationContributionsByProvider = new Map<
    EditorDecorationContributionProvider,
    EditorDecorationContribution
  >()

  addViewContributionProvider(provider: EditorViewContributionProvider): void {
    if (this.viewContributionsByProvider.has(provider)) return
    const contribution = this.createViewContribution(provider)
    if (!contribution) return

    this.viewContributionsByProvider.set(provider, contribution)
    this.getViewContributions().add(contribution)
  }

  removeViewContributionProvider(provider: EditorViewContributionProvider): void {
    const contribution = this.viewContributionsByProvider.get(provider)
    if (!contribution) return

    this.viewContributionsByProvider.delete(provider)
    this.getViewContributions().remove(contribution)
  }

  private createViewContribution(
    provider: EditorViewContributionProvider,
  ): EditorViewContribution | null {
    let owner: EditorViewContribution | null = null
    const contribution = this.contributionLifetime.create('view', () =>
      provider.createContribution(this.viewContext(this.container, () => owner)),
    )
    owner = contribution
    return contribution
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
    const claims = this.contributionLifetime.currentClaims()
    return {
      hasDocument: () => this.document.session !== null,
      log: (event) => this.telemetry.log(event),
      materializeFullText: () =>
        this.bufferBinding.contributionTextSnapshot().materializeFullText(),
      getTextSnapshot: () =>
        this.document.session ? this.bufferBinding.contributionTextSnapshot() : null,
      getCurrentDocumentSnapshot: () => this.bufferBinding.currentDocumentSnapshot(),
      getDocumentSyncPoint: () => this.bufferBinding.currentDocumentEditChain().point,
      changesSinceDocumentSyncPoint: (point, scope) =>
        this.bufferBinding.currentDocumentEditChain().changesSince(point, scope),
      getSelections: () => this.inputSelection.resolveViewSelections(),
      registerFeature: (key, feature) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.capabilities.registerFeature(key, feature),
        ),
      registerProvider: (token, selector, provider) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.capabilities.registerLanguageFeatureProvider(token, selector, provider),
        ),
      focusEditor: () => this.view.focusInput(),
      applyEdits: (edits, timingName, selection, options) =>
        this.inputSelection.applyFindEdits(edits, timingName, selection, options),
      startSnippetSession: (stops) => this.inputSelection.startSnippetSession(stops),
    }
  }

  private createDecorationContributionContext(owner: symbol): EditorDecorationContributionContext {
    return {
      decorations: this.decorations,
      hasDocument: () => this.document.session !== null,
      log: (event) => this.telemetry.log(event),
      materializeFullText: () =>
        this.bufferBinding.contributionTextSnapshot().materializeFullText(),
      getTextSnapshot: () =>
        this.document.session ? this.bufferBinding.contributionTextSnapshot() : null,
      getDocumentSyncPoint: () => this.bufferBinding.currentDocumentEditChain().point,
      changesSinceDocumentSyncPoint: (point, scope) =>
        this.bufferBinding.currentDocumentEditChain().changesSince(point, scope),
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
