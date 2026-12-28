import { ContentView } from './view/contentView'
import { EditorSecondaryChangeWork } from './document/secondaryChangeWork'
import { EditorViewportNotifications } from './view/viewportNotifications'
import { EditorDocumentLifecycle } from './document/documentLifecycle'
import { EditorViewConfiguration, initialViewOptions } from './viewConfiguration'
import { VIEW_SETTINGS, type ViewSettings } from './optionDescriptors'
import {
  APPLY_BINDING_OPTIONS,
  EditorConfiguration,
  editorEditability,
  validateEditorOptions,
  type EditorConfigurationOptions,
  type EditorPatch,
} from './configuration/editorConfiguration'
import { EditorPluginReconciler } from './configuration/pluginReconciler'
import { EditorDiagnostics } from './configuration/editorDiagnostics'
import type { PluginRegistration } from './configuration/pluginGroup'
import { disposableOnce, notifyRegistrationAdded } from '../runtime/disposables'
import { EditorCapabilities } from './capabilities'
import { EditorContributions } from './contributions'
import { EditorViewInputContributions } from './input/viewInputContributions'
import { EditorViewportSyntax } from './language/viewportSyntax'
import { EditorOperationController } from './document/operationController'
import { EditorDocumentRenderer } from './view/documentRenderer'
import { EditorNavigationHistory } from './navigationHistory'
import { EditorSnapshotReader } from './view/snapshotReader'
import { EditorDocumentBufferBinding } from './document/documentBufferBinding'
import { EditorInlinePresentation } from './view/inlinePresentation'
import { EditorDisplayProjections } from './view/displayProjections'
import type { EditorFolds } from './editorFolds'
import { EDITOR_MULTI_CURSOR } from './input/multiCursorSupport'
import { EDITOR_FOLDING, EDITOR_FOLD_MARKERS } from './folding/support'
import { EditorPresentation } from './view/presentation'
import { EditorDocumentAnchors } from './document/documentAnchors'
import { EditorDocumentTransactions } from './document/documentTransactions'
import {
  lastAddedSelectionIndex,
  nowMs,
  type EditorSyntaxRecords,
} from '@singapore-editor/core/internals'
import {
  beginEditorPerformanceCommand,
  endEditorPerformanceInput,
  normalizeTabSize,
  EditorDisposableStore,
  EditorEventSource,
  createError,
  type DocumentSession,
  type DocumentSessionChange,
  type DocumentSessionReconcileOptions,
  type DocumentEditAuthor,
  type EditorTextTransaction,
  type EditorBufferSession,
  EditorWorkScheduler,
  EDITOR_COMMAND_IDS,
  editorCommandMutates,
  isEditorCommandId,
  type EditorAnyCommandId,
  type EditorDisposable,
  type EditorSyntaxLanguageId,
  type FoldRange,
  toEditorTokenStore,
  type EditorTokenInput,
  type EditorDocument,
  type TextEdit,
  type TextSnapshot,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'
import { normalizeSuspiciousCharactersOptions } from '../unicode/unicodeHighlight'
import type { JumpCause } from './jumpHistory'
import type { EditorPointHit, EditorMarkerHit } from '../pointQueries'
import type { DocumentPaintCapture } from '../paint/documentPaint'
import type { EditorViewportPaintCapture } from './view/paintCapture'
import { EDITOR_PAINT_SNAPSHOT_FEATURE } from './view/paintSnapshotSupport'
import { detectPlatform } from '@shaulavo/hotkeys'
import { EditorHotkeys, type EditorKeymapContext, type EditorKeymapNodeOptions } from './hotkeys'
import { InputSelectionController } from './input/inputSelectionController'
import { defaultRtlMoveVisually } from './navigationTargets'
import { EditorSyntaxInstallation, type EditorSyntaxPipeline } from './language/syntaxPipeline'
import { EditorSecondaryWorkScheduler } from './secondaryWorkScheduler'
import type { EditorCommandContext, PluginCommandDeclaration } from './commands'
import { applyEditorEdits } from './input/editInput'
import { EditorDemandPlugins } from './demandPlugins'
import { createEditorCommandRouter, type EditorCommandRouter } from './commandRouter'
import { EditorAnnouncer } from './announce'
import { SelectionRangeStore } from './editing/selectionRanges'
import { EditorDecorationStore } from './view/decorationStore'
import { getHighlightRegistry, nextEditorHighlightPrefix, recordEditorMountTiming } from './runtime'
import { preservedScrollPosition } from '../scroll'
import { normalizeEditorSelectionSyncMode } from './editorDocument'
import { EditorDocumentController, editorBufferSession } from './documentController'
import { EditorLifecycleLogger } from './lifecycleLogger'
import { EditorContributionLifetime } from './contributionLifetime'
import { selectionRevealOffset, type EditorSetSelectionOptions } from './view/selectionReveal'
import { repeatedCaretEdits, syncTextEdit } from './editing/textEdits'
import { selectionsWithLastAddedAtEnd, TextChangeSource } from './editorUtils'
import type {
  EditorDocumentConfiguration,
  EditorEditInput,
  EditorDiagnostic,
  EditorWriteOperation,
  EditorEditOptions,
  EditorEditSelection,
  EditorEditability,
  EditorOptions,
  PluginInput,
  EditorOpenDocumentOptions,
  EditorRangeDecoration,
  EditorScrollPosition,
  EditorSetTextOptions,
  EditorSessionOptions,
  EditorState,
  EditorThemeCommitEvent,
} from './types'
import { EditorViewContributionController } from './view/viewContributions'
import type { FoldMap } from '../foldMap'
import type { PieceTableSnapshot } from '@singapore-editor/textbuffer'
import {
  EDITOR_PASTE_HANDLER,
  type EditorContributionChange,
  type EditorResolvedSelection,
  EditorPluginHost,
  type EditorCapabilityToken,
  type EditorLogInput,
  type EditorPlugin,
  type EditorSelectionRange,
  type EditorViewContribution,
  type EditorViewportSnapshot,
} from '../plugins'
import {
  VirtualizedTextView,
  type VirtualizedTextRowDecoration,
} from '../virtualization/virtualizedTextView'
import { observeBrowserTextMetricsInvalidation } from '../virtualization/browserMetrics'
import { EditorViewContributionUpdateKind } from '../viewContributionUpdateKind'

export class Editor {
  private readonly configuration: EditorViewConfiguration
  private readonly optionConfiguration: EditorConfiguration
  private readonly projections: EditorDisplayProjections
  private readonly inline: EditorInlinePresentation
  private folds: EditorFolds | null = null
  private foldingEnabled: boolean
  private dormantFolds: { version: number; ranges: readonly FoldRange[] } | null = null
  private readonly view: VirtualizedTextView
  private readonly el: HTMLDivElement
  private readonly keymapContext: EditorOptions['keymapContext']
  private readonly pluginHost: EditorPluginHost
  private readonly pluginReconciler: EditorPluginReconciler
  private readonly diagnostics: EditorDiagnostics
  private readonly demandPlugins?: EditorDemandPlugins
  private readonly contributions: EditorContributions
  private readonly commandRouter: EditorCommandRouter
  private readonly anchors: EditorDocumentAnchors
  private readonly transactions: EditorDocumentTransactions
  private readonly bufferBinding: EditorDocumentBufferBinding
  private readonly document: EditorDocumentController
  private readonly capabilities: EditorCapabilities
  private readonly contributionLifetime = new EditorContributionLifetime((kind, phase, error) =>
    this.telemetry.contributionFailure(kind, phase, error),
  )
  private readonly keymap: EditorHotkeys
  private readonly environmentRegistrations = new EditorDisposableStore()
  private readonly viewContributions: EditorViewContributionController
  private readonly navigationHistory: EditorNavigationHistory
  private readonly snapshots: EditorSnapshotReader
  private readonly lifecycle: EditorDocumentLifecycle
  private readonly operations: EditorOperationController
  private readonly viewportNotifications: EditorViewportNotifications
  private readonly viewportSyntax: EditorViewportSyntax
  private readonly renderer: EditorDocumentRenderer
  private readonly presentation: EditorPresentation
  private readonly workScheduler: EditorWorkScheduler
  private readonly ownsWorkScheduler: boolean
  private readonly secondaryChanges: EditorSecondaryChangeWork
  private readonly secondaryWork: EditorSecondaryWorkScheduler
  private readonly decorations = new EditorDecorationStore()
  private readonly highlightPrefix: string
  private readonly syntaxInstallation: EditorSyntaxInstallation
  private readonly viewInputs: EditorViewInputContributions
  private readonly inputSelection: InputSelectionController
  private readonly telemetry: EditorLifecycleLogger
  private readonly announcer: EditorAnnouncer
  private readonly themeCommitEvents = new EditorEventSource<EditorThemeCommitEvent>({
    action: 'editor.theme.commit_listener_failed',
  })
  private disposed = false

  private get textSnapshot(): TextSnapshot {
    return this.document.textSnapshot
  }

  private get session(): DocumentSession | null {
    return this.document.session
  }

  private get documentId(): string | null {
    return this.document.documentId
  }

  private get languageId(): EditorSyntaxLanguageId | null {
    return this.document.languageId
  }

  private get documentVersion(): number {
    return this.document.documentVersion
  }

  private get textVersion(): number {
    return this.document.textVersion
  }

  private get syntax(): EditorSyntaxPipeline {
    return this.syntaxInstallation.pipeline
  }

  constructor(container: HTMLElement, options: EditorOptions = {}) {
    const mountStart = nowMs()
    validateEditorOptions(options)
    this.optionConfiguration = new EditorConfiguration(options)
    const initialTabSize = normalizeTabSize(options.tabSize)
    this.keymapContext = options.keymapContext
    // On the host's container rather than on the scrolling element: everything under that element is
    // layers the view mounts and measures, and what the editor has to say is none of the document.
    this.announcer = new EditorAnnouncer(container)
    this.pluginHost = new EditorPluginHost(
      [],
      {},
      {
        isInstalled: () => this.syntaxInstallation.installed,
        install: (create, isActive) =>
          this.syntaxInstallation.install(create, () => !this.disposed && isActive()),
      },
    )
    this.capabilities = new EditorCapabilities(this.pluginHost, this.contributionLifetime)
    this.highlightPrefix = nextEditorHighlightPrefix()
    this.workScheduler = options.workScheduler ?? new EditorWorkScheduler()
    this.ownsWorkScheduler = !options.workScheduler
    this.secondaryWork = new EditorSecondaryWorkScheduler(this.workScheduler)
    this.document = new EditorDocumentController({
      inferLanguage: (filename) => this.pluginHost.inferLanguage(filename),
      defaultDocumentMode: options.documentMode,
      defaultLanguageId: options.languageId,
      defaultEditability: editorEditability(options),
      highlightPrefix: this.highlightPrefix,
    })
    this.diagnostics = new EditorDiagnostics(
      options.onDiagnostic,
      this.document,
      this.pluginHost,
      this.secondaryWork,
    )
    this.pluginReconciler = new EditorPluginReconciler(this.pluginHost, {
      requireReadOnly: () => this.requireReadOnly(),
      report: (issue) => this.diagnostics.report(issue),
      logFailure: (name, phase, error) =>
        this.telemetry.pluginFailure(
          phase === 'create' ? 'editor.plugin.install_failed' : 'editor.plugin.update_failed',
          name,
          error,
          0,
        ),
    })
    this.anchors = new EditorDocumentAnchors(this.document)
    this.transactions = new EditorDocumentTransactions(this.document, () => this.disposed)
    this.bufferBinding = new EditorDocumentBufferBinding(
      this.document,
      this.workScheduler,
      this.transactions,
      this.anchors,
      {
        operation: () => this.operations.current,
        withOperation: (run) => this.operations.withOperation(run),
        applyPublishedSessionChange: (change, totalName, totalStart, options) =>
          this.operations.applyPublishedSessionChange(change, totalName, totalStart, options),
        acceptReconcile: () => this.inputSelection.acceptReconcile(),
      },
    )
    this.telemetry = new EditorLifecycleLogger(this.pluginHost, this.document, this.highlightPrefix)
    this.viewportNotifications = new EditorViewportNotifications(
      () => this.getScrollPosition(),
      this.telemetry,
      this.contributionLifetime,
      () => this.disposed,
    )
    this.view = new VirtualizedTextView(container, {
      className: 'editor',
      highlightRegistry: getHighlightRegistry(),
      ...initialViewOptions(options, initialTabSize),
      workScheduler: this.workScheduler,
      onContentHeightChange: (height) => {
        if (!this.contentView) this.viewportNotifications.notifyContentHeight(height)
      },
      onFoldToggle: (marker) => this.folds?.handleFoldToggle(marker),
      prepareMountedTokens: () => this.viewportSyntax?.prepareMountedTokens(),
      onViewportChange: (prepared) => {
        if (prepared?.tokens)
          this.notifyViewContributions(EditorViewContributionUpdateKind.tokens, null)
        this.viewportSyntax.handleViewportChange(prepared !== undefined)
      },
      onViewportScroll: this.handleViewportScroll,
      selectionHighlightName: `${this.highlightPrefix}-selection`,
    })
    this.presentation = new EditorPresentation(this.document, this.view, options, {
      isDisposed: () => this.disposed,
      paintSupport: () => this.get(EDITOR_PAINT_SNAPSHOT_FEATURE),
      syntax: () => this.syntax,
      capture: (support) =>
        new support.Capture(
          this.view,
          this.viewContributions,
          () => this.configuration.resolvedTheme(),
          () => this.projections.composedGutterContributions(),
        ),
      contributions: () => this.viewContributions,
      syncViewEditability: () => this.lifecycle.syncViewEditability(),
      publishSyntaxDisplayDemand: () => this.viewportSyntax.publishSyntaxDisplayDemand(),
      flushFallbackFoldProjection: () => this.folds?.flushFallbackFoldProjection(),
      applyScrollPosition: (position) => this.applyScrollPosition(position),
      syncDomSelection: () => this.inputSelection.syncDomSelection(),
      remeasureTextMetrics: () => this.configuration.remeasureTextMetrics(),
      log: (event) => this.log(event),
    })
    this.viewportSyntax = new EditorViewportSyntax(
      this.document,
      this.view,
      this.presentation,
      () => this.syntaxInstallation,
      this.telemetry,
      (width, height) => {
        this.diagnostics.viewportChanged(this.el, width, height)
        this.notifyViewContributions('viewport', null)
      },
    )
    this.projections = new EditorDisplayProjections(
      this.document,
      this.view,
      this.pluginHost,
      this.telemetry,
      this.highlightPrefix,
      {
        layoutChanged: () => this.notifyViewContributions('layout', null),
        syncDomSelection: () => this.inputSelection.syncDomSelection(),
        runInOperation: (run) => this.runInOperation(run),
      },
    )
    this.foldingEnabled = options.folding ?? true
    this.configuration = new EditorViewConfiguration(
      this.document,
      this.view,
      () => this.folds,
      this.telemetry,
      initialTabSize,
      options,
      () => this.disposed,
      () => this.syntax,
      (kind) => this.notifyViewContributions(kind, null),
      () => {
        if (this.viewContributions) this.presentation.invalidateIncompatibleSnapshot()
      },
    )
    this.el = this.view.scrollElement
    this.view.setSuspiciousCharacters(
      normalizeSuspiciousCharactersOptions(options.suspiciousCharacters),
    )
    this.environmentRegistrations.add(
      observeBrowserTextMetricsInvalidation(this.el, () =>
        this.configuration.remeasureTextMetrics(),
      ),
    )
    this.inline = new EditorInlinePresentation(
      this.document,
      this.view,
      this.pluginHost,
      () => this.inputSelection,
      () => this.syntax.syncCaptureRequirement(),
      (options) => this.registerKeymapNode(options),
      () => this.notifyViewContributions('tokens', null),
    )
    this.syntaxInstallation = new EditorSyntaxInstallation({
      pluginHost: this.pluginHost,
      workScheduler: this.workScheduler,
      getDocumentVersion: () => this.documentVersion,
      getDocumentId: () => this.documentId,
      getFilename: () => this.document.filename,
      getTextVersion: () => this.textVersion,
      getCurrentSessionDocumentId: () => this.document.currentSessionDocumentId(),
      getLanguageId: () => this.languageId,
      getSession: () => this.session,
      getVisibleSyntaxRange: () => this.viewportSyntax.visibleSyntaxRange(),
      getMountedSyntaxRange: () => this.viewportSyntax.syntaxRangeAroundMountedRows(0, 0),
      adoptTokens: (tokens) => {
        this.viewportSyntax.adoptTokens(tokens)
        this.notifyViewContributions('tokens', null)
      },
      clearSyntaxFolds: () => {
        this.dormantFolds = null
        this.folds?.clearSyntaxFolds()
      },
      setSyntaxFolds: (folds) => this.setSyntaxFolds(folds),
      setSyntaxCaptures: (captures, records, publication) =>
        this.inline.setSyntaxCaptures(captures, records, publication),
      needsSyntaxCaptures: () => this.inline.needsCaptures(),
      notifyChange: (change) => this.operations.notifySyntaxChange(change),
      notifyViewUpdate: () => this.notifyViewContributions('tokens', null),
      deferInitialPaint: () => this.presentation.deferInitialPaint(),
      onInitialPaint: (event) => this.presentation.onInitialPaint(event),
      notifyThemeChanged: () => this.configuration.applyResolvedTheme(),
      onDidCommitTheme: (event) => {
        const committed: EditorThemeCommitEvent = {
          ...event,
          theme: this.configuration.resolvedTheme() ?? event.theme,
        }
        options.onDidCommitTheme?.(committed)
        this.themeCommitEvents.fire(committed)
      },
      log: (event) => this.telemetry.syntaxEvent(event),
    })
    this.renderer = new EditorDocumentRenderer(
      this.document,
      this.view,
      this.bufferBinding,
      () => this.folds,
      this.projections,
      this.syntaxInstallation,
      this.telemetry,
      () =>
        this.notifyViewContributions(
          'content',
          null,
          this.syntaxInstallation.viewportHighlighter ? ['tokens'] : [],
        ),
      (run) => this.runInOperation(run),
    )
    try {
      this.pluginReconciler.reconcile(options.plugins)
    } catch (error) {
      this.disposeFailedPluginMount()
      throw error
    }
    // Read per press rather than copied: outdent, backspace-through-indentation and the indentation
    // a line break copies all have to measure in the width the open document actually uses, and that
    // is only known once one has been loaded.
    const effectiveTabSize = (): number => this.configuration.effectiveTabSize
    const tabMovesFocus = (): boolean => this.configuration.isTabMovesFocusEnabled()
    this.viewInputs = new EditorViewInputContributions(
      this.document,
      this.view,
      this.contributionLifetime,
      this.telemetry,
    )
    this.inputSelection = new InputSelectionController({
      el: this.el,
      announcer: this.announcer,
      rtlMoveVisually: options.rtlMoveVisually ?? defaultRtlMoveVisually(detectPlatform()),
      nonCaretOffset: (offset) => this.viewInputs.isNonCaretOffset(offset),
      selectionSyncMode: normalizeEditorSelectionSyncMode(options.selectionSyncMode),
      touchSelection: options.touchSelection,
      autoClosingPairs: options.autoClosingPairs,
      surroundingPairs: options.surroundingPairs,
      get tabSize(): number {
        return effectiveTabSize()
      },
      // Read per press for the same reason as the width above: this one is toggled from a key, so a
      // copy taken here is the state at mount rather than the state the reader is in.
      get tabMovesFocus(): boolean {
        return tabMovesFocus()
      },
      view: this.view,
      workScheduler: this.workScheduler,
      getLanguageId: () => this.document.inputLanguageId,
      getSyntaxInjections: () => this.syntax.injections,
      getSession: () => this.lifecycle.ensureInputSession(),
      trackInputTarget: (session, matches) => this.document.trackInputTarget(session, matches),
      isPristine: () => this.document.pristine,
      getSessionOptions: () => this.document.sessionOptions,
      getPasteHandlers: () =>
        this.capabilities.languageFeatures.ordered(
          EDITOR_PASTE_HANDLER,
          this.document.inputLanguageId,
        ),
      getSyntaxTokens: () => this.syntax.copyTokens,
      getEditorTheme: () => this.configuration.resolvedTheme(),
      getTextSnapshot: () => this.getTextSnapshot(),
      canEditDocument: () => this.lifecycle.canEditDocument(),
      acceptsText: () => this.viewInputs.acceptsText(),
      beginPointerJump: () => this.navigationHistory.beginPointerJump(),
      cancelPointerJump: () => this.navigationHistory.cancelPointerJump(),
      finishPointerJump: () => this.navigationHistory.finishPointerJump(),
      runInOperation: (run) => this.runInOperation(run),
      applySessionChange: (change, totalName, totalStart, options) =>
        this.bufferBinding.applySessionChange(change, totalName, totalStart, options),
      onDidType: (session, text) => this.viewInputs.notifyTyped(session, text),
      claimPress: (event) => this.viewInputs.claimPress(event),
      notifyChangeWithTiming: (change) => this.operations.notifyChangeWithTiming(change),
      notifyViewContributions: (kind, change) => this.notifyViewContributions(kind, change),
    })
    this.navigationHistory = new EditorNavigationHistory(
      this.document,
      this.view,
      this.inputSelection,
      (run) => this.runInOperation(run),
      (selections, timingName, revealOffset, lastAddedIndex) =>
        this.applyRequestedSelections(selections, timingName, revealOffset, lastAddedIndex),
      () => this.getScrollPosition(),
      (position) => this.applyScrollPosition(position),
    )
    this.snapshots = new EditorSnapshotReader(
      this.document,
      this.view,
      this.syntaxInstallation,
      this.inputSelection,
      this.bufferBinding,
      () => this.configuration.resolvedTheme(),
      () => this.configuration.effectiveTabSize,
    )
    this.secondaryChanges = new EditorSecondaryChangeWork(
      this.document,
      this.syntaxInstallation,
      this.inline,
      this.secondaryWork,
      (change) => this.contributions.notifyEditorFeatureContributions(change),
    )
    this.operations = new EditorOperationController(
      this.document,
      this.view,
      this.inputSelection,
      this.renderer,
      this.snapshots,
      (snapshot, changes) => this.inline.acceptOperation(snapshot, changes),
      this.navigationHistory,
      this.decorations,
      this.secondaryChanges,
      this.telemetry,
      this.highlightPrefix,
      options,
      {
        isDisposed: () => this.disposed,
        openInputDocument: () => this.lifecycle.openInputDocument(),
        publishSyntaxDisplayDemand: () => this.viewportSyntax.publishSyntaxDisplayDemand(),
        notifyViewContributions: (kind, change, also) =>
          this.notifyViewContributions(kind, change, also),
        notifyEditorFeatureContributions: (change) =>
          this.contributions.notifyEditorFeatureContributions(change),
      },
    )
    this.lifecycle = new EditorDocumentLifecycle(
      this.document,
      {
        view: this.view,
        input: this.inputSelection,
        configuration: this.configuration,
        renderer: this.renderer,
        folds: () => this.folds,
        inline: this.inline,
        projections: this.projections,
        decorations: this.decorations,
        restoreScrollPosition: (position) => this.applyScrollPosition(position, 'restore'),
        notify: (kind) => this.notifyViewContributions(kind, null),
      },
      this.presentation,
      this.syntaxInstallation,
      this.bufferBinding,
      this.transactions,
      this.operations,
      (version) => this.refreshDocumentSyntax(version),
      this.navigationHistory,
      this.telemetry,
      () => this.viewportSyntax.visibleSyntaxPrefetchRange(),
      () => this.getScrollPosition(),
      () => this.disposed,
    )
    const selectionRanges = new SelectionRangeStore({
      getSession: () => this.session,
      getLanguageId: () => this.languageId,
      getSyntaxFolds: () => this.syntaxFoldRanges(),
      getProviders: () => this.pluginHost.getSelectionRangeProviders(),
      setSelections: (selections, timingName, revealOffset, primaryIndex) =>
        this.applyRequestedSelections(selections, timingName, revealOffset, primaryIndex),
    })
    this.commandRouter = createEditorCommandRouter(
      this.inputSelection,
      this.navigationHistory,
      selectionRanges,
      this.configuration,
      this.announcer,
      () => this.folds,
    )
    if (this.syntax.providerTheme || this.syntax.theme) this.configuration.applyResolvedTheme()
    if (this.pluginHost.hasHighlighterProviders() || this.pluginHost.hasSyntaxProviders()) {
      this.syntax.refreshHighlighterTheme()
    }
    this.contributions = new EditorContributions(
      this.view,
      container,
      this.bufferBinding,
      this.inputSelection,
      this.commandRouter,
      this.capabilities,
      this.contributionLifetime,
      this.telemetry,
      this.projections.rowDecorations,
      this.decorations,
      () => this.viewContributions,
      {
        editor: this,
        viewInputs: this.viewInputs,
        configuration: this.configuration,
        anchors: this.anchors,
        inline: this.inline,
        viewportNotifications: this.viewportNotifications,
        highlightPrefix: this.highlightPrefix,
        workScheduler: this.workScheduler,
        requireReadOnly: () => this.requireReadOnly(),
        getSnapshot: () => this.snapshots.captureView(),
        requestViewUpdate: (contribution) => this.requestViewUpdate(contribution),
        revealLine: (row) => {
          if (this.contentView) return this.contentView.revealLine(row)
          this.view.scrollToRow(row)
        },
        prepareLineReveal: (row, signal) => this.viewportSyntax.prepareLineReveal(row, signal),
        announce: (message) => this.announcer.status(message),
        setSelection: (anchor, head, timingName, options) =>
          this.applyRequestedSelection(anchor, head, timingName, options),
        setSelections: (selections, timingName, revealOffset) =>
          this.applyRequestedSelections(selections, timingName, revealOffset, 0),
      },
    )
    this.contributions.installDocumentProviders(this.pluginHost)
    this.syncOptionalControllers()
    this.keymap = new EditorHotkeys({
      target: this.el,
      hotkeys: options.hotkeys,
      parent: options.hotkeysParent,
      readContext: () => this.readHotkeysContext(),
      commands: this.getCommandIds(),
      reportConflict: (issue) => this.diagnostics.report(issue),
      keymap: options.keymap,
      dispatch: (command, context) => this.dispatchCommand(command, context),
    })
    this.view.onReservedOverlayWidthChange((side) =>
      this.viewportNotifications.notifyReservedWidth(side),
    )
    this.viewContributions = new EditorViewContributionController(
      [],
      () => this.snapshots.captureView(),
      (_contribution, phase, error) => this.telemetry.contributionFailure('view', phase, error),
      () => {
        if (this.view.isProvisional || this.view.isRenderingAtomically) return false
        const session = editorBufferSession(this.session)
        return !session || this.textSnapshot === session.getTextSnapshot()
      },
      (contribution) => this.contributionLifetime.releaseOf(contribution, 'view'),
    )
    this.projections.initializeGutters()
    this.pluginHost.setEvents({
      ...this.telemetry.pluginEvents(),
      onHighlighterProvidersChanged: () => this.syntax.reloadHighlighterAndSyntax(),
      onViewportHighlighterChanged: () => {
        this.syntaxInstallation.refreshViewportHighlighter()
        this.diagnostics.checkLanguage()
      },
      onSyntaxBindingChanged: () => this.inline.rebindSyntax(),
      onSyntaxProvidersChanged: () => this.syntax.reloadSyntaxSession(),
      ...this.contributions.providerEvents(() => this.syncOptionalControllers()),
      onContributedCommandsChanged: () => {
        if (this.disposed) return
        this.keymap.updateCommands(this.getCommandIds())
        this.keymap.updatePluginShortcuts(this.getContributedCommandDeclarations())
      },
      onGutterContributionsChanged: () => this.projections.syncGutterContributions(),
      onInjectedTextRowProvidersChanged: () =>
        this.projections.handleInjectedTextRowProvidersChanged(),
      onInlineReplacementProvidersChanged: (source) =>
        this.inline.handleInlineReplacementProvidersChanged(source),
    })
    this.inputSelection.install()
    this.environmentRegistrations.add(
      this.pluginHost.onDidChangeHighlightProviders(() => this.diagnostics.checkLanguage()),
    )
    // Authors bind initialized text; saved paint must see every installed layer's identity.
    this.lifecycle.initializeDefaultText(options.defaultText)
    if (options.languageId) this.diagnostics.checkLanguage()
    try {
      this.pluginReconciler.runLifecycle(() => {
        for (const provider of this.pluginHost.getViewContributionProviders())
          this.contributions.addViewContributionProvider(provider)
      })
    } catch (error) {
      this.dispose()
      throw error
    }
    if (this.disposed) return
    this.demandPlugins = new EditorDemandPlugins(
      this.capabilities.languageFeatures,
      (plugin) => this.add(plugin),
      (id, error) => this.telemetry.pluginFailure('editor.plugin.install_failed', id, error, 0),
    )
    this.setSnapshot(options.snapshot ?? null, options.documentKey ?? null)
    this.setRangeDecorations(options.rangeDecorations ?? [])
    const mountDurationMs = nowMs() - mountStart
    recordEditorMountTiming(mountDurationMs)
    this.telemetry.mounted(mountDurationMs)
  }

  private refreshDocumentSyntax(version: number): void {
    this.diagnostics.checkLanguage()
    this.secondaryChanges.refreshSyntax(version, null)
  }

  private disposeFailedPluginMount(): void {
    this.disposed = true
    this.diagnostics.dispose()
    try {
      this.pluginReconciler.dispose()
    } finally {
      this.syntaxInstallation.dispose()
      this.environmentRegistrations.dispose()
      this.announcer.dispose()
      this.view.dispose()
      if (this.ownsWorkScheduler) this.workScheduler.dispose()
    }
  }

  getPresentationState(): 'provisional' | 'live' | 'empty' {
    return this.presentation.getPresentationState()
  }

  setPresentationReady(ready: boolean): void {
    this.presentation.setPresentationReady(ready)
  }

  setSnapshot(snapshot: string | null, documentKey: string | null): void {
    this.presentation.setSnapshot(snapshot, documentKey)
  }

  captureSnapshot(options: { readonly scope: 'document' }): DocumentPaintCapture
  captureSnapshot(options?: { readonly scope: 'viewport' }): EditorViewportPaintCapture | null
  captureSnapshot(options?: { readonly scope: 'viewport' | 'document' }) {
    return options?.scope === EditorViewContributionUpdateKind.document
      ? this.presentation.captureDocumentSnapshot()
      : this.presentation.captureViewportSnapshot()
  }

  /** On a buffer session this replaces the buffer's text as one undoable edit every view sees. */
  setContent(text: string): void {
    const session = editorBufferSession(this.session)
    if (!session) {
      this.lifecycle.discardPristineInput()
      this.renderer.renderContent(text)
      return
    }
    const to = session.getSnapshot().length
    this.renderer.editBufferSession(session, 'setContent', [{ from: 0, to, text }], null)
  }

  setTokens(tokens: EditorTokenInput): void {
    this.syntax.setExternalTokens(toEditorTokenStore(tokens))
  }

  /** Withdraw explicitly supplied tokens without replacing the text or selection. */
  releaseHostTokens(): void {
    this.syntaxInstallation.releaseHostTokens()
  }

  /**
   * `textSnapshot` is the text after `edit`; a detached view renders it. On a buffer session the edit
   * goes through the session, which supplies its own.
   */
  applyEdit(edit: TextEdit, tokens: EditorTokenInput, textSnapshot: TextSnapshot): void {
    const session = editorBufferSession(this.session)
    if (!session) {
      this.lifecycle.discardPristineInput()
      this.renderer.renderEdit(edit, toEditorTokenStore(tokens), textSnapshot)
      return
    }
    this.renderer.editBufferSession(session, 'applyEdit', [edit], toEditorTokenStore(tokens))
  }

  setDocument(document: EditorDocument): void {
    if (editorBufferSession(this.session)) {
      throw createError({
        code: 'EDITOR_SET_DOCUMENT_ON_BUFFER_SESSION',
        status: 409,
        message:
          'setDocument cannot replace the document of an editor attached to a buffer session',
        why: 'The attached buffer owns the text and every view of it, so this editor cannot swap it alone.',
        fix: 'Call openDocument to give this editor its own document, or edit the buffer through its session.',
        internal: { operation: 'setDocument', sessionKind: 'buffer' },
      })
    }
    this.lifecycle.discardPristineInput()
    this.renderer.renderContent(
      document.text,
      document.tokens !== undefined ? toEditorTokenStore(document.tokens) : undefined,
    )
  }

  /** @internal */
  get [VIEW_SETTINGS](): ViewSettings {
    return this.configuration
  }

  isWordWrapEnabled(): boolean {
    return this.configuration.isWordWrapEnabled()
  }

  getInputElement(): HTMLElement {
    return this.view.inputElement
  }

  getKeymapContext(): EditorKeymapContext {
    return {
      ...this.viewInputs.contributedKeymapContext(),
      rowsSuspended: Boolean(this.contentView),
      writable: this.lifecycle.canEditDocument(),
      hasSelection: this.inputSelection
        .resolveViewSelections()
        .some((selection) => selection.startOffset !== selection.endOffset),
      tabFocusMode: this.configuration.isTabMovesFocusEnabled(),
      inlineSuggestionVisible: this.inputSelection.inlineSuggestionSpecs().length > 0,
    }
  }

  /** The dispatcher and focus node that own this editor's keyboard commands. */
  getHotkeysHost() {
    return this.keymap.host
  }

  registerKeymapNode(options: EditorKeymapNodeOptions) {
    const commands = Object.fromEntries(
      Object.entries(options.commands).map(([command, handle]) => [
        command,
        (invocation: Parameters<typeof handle>[0]) =>
          this.refusesMutation(command) ? false : handle(invocation),
      ]),
    )
    return this.keymap.registerNode({ ...options, commands })
  }

  private readHotkeysContext() {
    if (this.contentView) return { identifiers: ['rowsSuspended'], values: {} }
    const booleans = this.getKeymapContext()
    const identifiers = ['Editor'].concat(Object.keys(booleans).filter((key) => booleans[key]))
    const documentExtension = this.documentId?.match(/\.([^./]+)$/)?.[1]?.toLowerCase()
    const extension = this.keymapContext?.extension ?? documentExtension
    return {
      identifiers,
      values: { mode: this.keymapContext?.mode ?? 'full', ...(extension && { extension }) },
    }
  }

  isTabMovesFocusEnabled(): boolean {
    return this.configuration.isTabMovesFocusEnabled()
  }

  setFoldMap(foldMap: FoldMap | null): void {
    this.view.setFoldMap(foldMap)
  }

  /** Parsed records for this exact text revision; absent while analysis catches up. */
  getSyntaxRecords(): EditorSyntaxRecords | null {
    return this.inline.getSyntaxRecords()
  }

  /** Offers an inline suggestion. Passing null takes back whatever is showing. */
  setInlineSuggestion(edit: TextEdit | null): boolean {
    return this.inline.setInlineSuggestion(edit)
  }

  private syncOptionalControllers(): void {
    if (this.disposed) return
    this.inputSelection.setMultiCursor(this.get(EDITOR_MULTI_CURSOR))
    const commands = this.get(EDITOR_FOLDING)
    const Controller = commands ?? this.get(EDITOR_FOLD_MARKERS)
    if (!Controller) return this.releaseFolding()
    if (this.folds) return this.folds.setInteractive(commands !== null)
    const ranges = this.syntaxFoldRanges()
    this.dormantFolds = null
    const folds = new Controller(
      this.view,
      this.document,
      this.projections.registry,
      this.telemetry,
      this.announcer,
      this.secondaryWork,
      this.foldingEnabled,
      commands !== null,
      {
        preparingDocument: () => this.presentation.preparing,
        syntax: () => this.syntax,
        selections: () => this.inputSelection.resolveViewSelections('primary'),
        tabSize: () => this.configuration.effectiveTabSize,
        isDisposed: () => this.disposed,
        loggingEnabled: () => this.pluginHost.hasLoggers(),
        layoutChanged: () => this.notifyViewContributions('layout', null),
        projectionSource: () => this.projections.currentDisplayProjectionSource(),
        setSelections: (selections, timingName, revealOffset) =>
          this.applyRequestedSelections(selections, timingName, revealOffset, 0),
        runInOperation: (run) => this.runInOperation(run),
      },
    )
    this.folds = folds
    if (!this.session) return
    const saved = this.getBufferSession()?.view.getFoldState()
    folds.setSyntaxFolds(ranges)
    folds.restoreViewFolds(saved)
    folds.scheduleFallbackFoldProjection()
    this.notifyViewContributions('layout', null)
  }

  private releaseFolding(): void {
    const folds = this.folds
    if (!folds) return
    this.folds = null
    this.setSyntaxFolds(folds.syntaxFoldProjection())
    folds.release()
    this.notifyViewContributions('layout', null)
  }

  private syntaxFoldRanges(): readonly FoldRange[] {
    if (this.folds) return this.folds.syntaxFoldProjection()
    return this.dormantFolds?.version === this.textVersion ? this.dormantFolds.ranges : []
  }

  setSyntaxFolds(folds: readonly FoldRange[]): void {
    if (this.folds) return this.folds.setSyntaxFolds(folds)
    // A controller enabled after syntax arrived can adopt it without a new parse.
    this.dormantFolds = folds.length ? { version: this.textVersion, ranges: folds } : null
  }

  toggleFold(offset?: number): boolean {
    return this.folds?.toggleFold(offset) ?? false
  }

  fold(offset?: number): boolean {
    return this.folds?.fold(offset) ?? false
  }

  unfold(offset?: number): boolean {
    return this.folds?.unfold(offset) ?? false
  }

  foldAll(): boolean {
    return this.folds?.foldAll() ?? false
  }

  unfoldAll(): boolean {
    return this.folds?.unfoldAll() ?? false
  }

  setText(text: string, options: EditorSetTextOptions = {}): void {
    if (this.disposed) return
    this.runInOperation(() =>
      this.transactions.hold(() => {
        const transactionBefore = this.transactions.captureReplacement()
        const currentScrollPosition = this.getScrollPosition()
        const documentVersion = this.lifecycle.resetOwnedDocument(
          { ...options, text },
          {
            documentId: null,
            persistentIdentity: false,
            scrollPosition: preservedScrollPosition(currentScrollPosition, options.scrollPosition),
          },
          transactionBefore,
        )
        this.operations.notifyChange(null)
        this.refreshDocumentSyntax(documentVersion)
        this.telemetry.documentEvent('setTextCount')
      }),
    )
  }

  syncText(text: string, options: EditorSetTextOptions = {}): void {
    if (this.disposed) return
    const session = this.session
    if (!session) return this.setText(text, options)

    const { scrollPosition, tokens, ...configuration } = options
    const sync = () => {
      this.configureDocument(configuration)
      if (this.disposed || session !== this.session) return
      this.syncSessionText(text, scrollPosition)
      if (tokens !== undefined) this.setTokens(tokens)
    }
    if (tokens === undefined) this.runInOperation(sync)
    else this.runInPresentationUpdate(sync)
  }

  // An echo that rewrites the last keystroke removes the character the
  // caret was anchored to. Keep the next keystroke after the transformed text.
  private replacementCarets(session: DocumentSession, edit: TextEdit) {
    if (edit.from === edit.to || !edit.text) return
    const selections = this.inputSelection.resolveViewSelections()
    if (selections.some(({ anchorOffset, headOffset }) => anchorOffset !== headOffset)) return
    const primary = lastAddedSelectionIndex(session.getSelections())
    const edits = repeatedCaretEdits(session.getTextSnapshot(), edit, selections)
    const delta = edit.from + edit.text.length - edit.to
    if (edits) {
      const shift = delta / edits.length
      const carets = selections.map(({ headOffset, affinity }, index) => ({
        anchor: headOffset + shift * (index + 1),
        affinity,
      }))
      return { edits, selections: selectionsWithLastAddedAtEnd(carets, primary) }
    }
    const carets: EditorEditSelection[] = []
    let replaced = false
    for (const { headOffset, affinity } of selections) {
      if (headOffset > edit.from && headOffset <= edit.to) {
        if (headOffset !== edit.to && delta !== 0) return
        replaced = true
      }
      const anchor = headOffset >= edit.to ? headOffset + delta : headOffset
      carets.push({ anchor, affinity })
    }
    if (replaced)
      return { edits: [edit], selections: selectionsWithLastAddedAtEnd(carets, primary) }
  }

  private syncSessionText(text: string, scroll?: EditorScrollPosition): void {
    const session = this.session
    if (!session) return

    const edit = syncTextEdit(session.getTextSnapshot(), text)
    if (edit.from === edit.to && edit.text.length === 0) return

    const scrollPosition = preservedScrollPosition(this.getScrollPosition(), scroll)
    const replacement = this.replacementCarets(session, edit)
    const change = session.applyEdits(replacement?.edits ?? [edit], {
      history: 'skip',
      selections: replacement?.selections,
    })
    if (change.kind === DocumentSessionChangeKind.none) return

    this.bufferBinding.applySessionChange(change, 'editor.syncText', nowMs(), {
      syncDomSelection: false,
      textSource: TextChangeSource.external,
    })
    if (this.disposed || session !== this.session) return
    // Refresh the caret without changing the page selection. A transformed
    // keystroke also moves the next input past the replacement.
    if (replacement) this.inputSelection.adoptSessionSelection()
    else this.inputSelection.syncSessionSelectionHighlight()
    this.lifecycle.applyDocumentScrollPosition(scrollPosition)
    this.telemetry.documentEvent('syncedTextCount')
  }

  /**
   * Runs `run` as a single mutating pass. The caret is revealed and listeners are notified at
   * the end. Nested calls join the current pass.
   */
  runInOperation<T>(run: () => T): T {
    return this.operations.runInOperation(run)
  }

  /** Applies a projection’s document and presentation changes in one render. */
  runInPresentationUpdate<T>(update: () => T): T {
    return this.runInOperation(() => this.presentation.runUpdate(update))
  }

  /** Each logical edit, before view updates can coalesce it. The registration survives document swaps. */
  onDidTransaction(listener: (event: EditorTextTransaction) => void): EditorDisposable {
    if (this.disposed) return { dispose() {} }
    return this.contributionLifetime.claim(this.transactions.onDidTransaction(listener))
  }

  authorEdits(author: DocumentEditAuthor): EditorDisposable {
    const session = editorBufferSession(this.lifecycle.ensureInputSession())
    if (!session) throw new TypeError('edit author requires a document')
    const registration = this.contributionLifetime.claim(session.buffer.setEditAuthor(author))
    // An explicit author owns this buffer, including the first controlled sync.
    if (this.document.pristine)
      notifyRegistrationAdded(registration, () => this.lifecycle.openInputDocument())
    return registration
  }

  reconcile(
    base: PieceTableSnapshot,
    batches: readonly (readonly TextEdit[])[],
    options: DocumentSessionReconcileOptions,
  ): void {
    this.runInOperation(() => {
      if (this.disposed) return
      const session = this.lifecycle.ensureInputSession()
      if (!session) return
      const change = session.reconcile(base, batches, options)
      if (change.kind !== DocumentSessionChangeKind.none)
        this.bufferBinding.applySessionChange(change, 'editor.reconcile', nowMs())
    })
  }

  /** Apply one edit or a batch to the current document. Returns false if no change was applied. */
  edit(editOrEdits: EditorEditInput, options: EditorEditOptions = {}): boolean {
    return this.write('edit', (session) => applyEditorEdits(session, editOrEdits, options))
  }

  /** Insert literal text at each caret, replacing each selection in one undo step. */
  insertText(text: string): boolean {
    return this.write('insertText', (session) =>
      text ? session.applyText(text) : session.deleteSelection(),
    )
  }

  /** Replace the current text in one undo step. Other views of this buffer see the same edit. */
  replaceText(text: string): boolean {
    return this.write('replaceText', (session) => {
      const edit = syncTextEdit(session.getTextSnapshot(), text)
      if (edit.from === edit.to && !edit.text) return null
      return session.applyEdits([edit])
    })
  }

  private write(
    operation: EditorWriteOperation,
    apply: (session: DocumentSession) => DocumentSessionChange | null,
  ): boolean {
    if (this.disposed) return false
    if (!this.lifecycle.canEditDocument()) {
      const { effective, holds } = this.document.inspectReadOnly()
      if (effective) this.diagnostics.readOnlyEdit(operation, holds)
      return false
    }
    return this.runInOperation(() => {
      const session = this.lifecycle.ensureInputSession()
      if (!session) return false
      const change = apply(session)
      if (!change || change.kind === DocumentSessionChangeKind.none) return false
      this.bufferBinding.applySessionChange(change, 'editor.' + operation, nowMs())
      return true
    })
  }

  clearDocument(): void {
    this.clear()
  }

  /** Every selection as document offsets, primary first. */
  getSelections(): readonly EditorResolvedSelection[] {
    return this.inputSelection.resolveViewSelections('primary')
  }

  getState(): EditorState {
    return this.snapshots.captureState()
  }

  /** Copy the whole document for save or export. O(document length). */
  getText(): string {
    return this.materializeFullText()
  }

  undo(): boolean {
    return Boolean(this.session?.canUndo()) && this.dispatchCommand('undo')
  }

  redo(): boolean {
    return Boolean(this.session?.canRedo()) && this.dispatchCommand('redo')
  }

  /** O(document length) on every call, never cached; save and export are what it is for. */
  materializeFullText(): string {
    return this.getTextSnapshot().materializeFullText()
  }

  // The buffer behind the open document, when the document is backed by one. Hosts
  // that want history browsing or checkout talk to the buffer, not the editor.
  getBufferSession(): EditorBufferSession | null {
    return editorBufferSession(this.session)
  }

  getTextSnapshot(): TextSnapshot {
    return this.document.liveTextSnapshot
  }

  private contentView: ContentView | null = null

  /** Present one plugin-owned scrollport until the returned registration is released. */
  mountContentView(element: HTMLElement, revealLine: (row: number) => void): EditorDisposable {
    if (this.contentView) throw new Error('A content view is already mounted')
    const saved = this.getScrollPosition()
    const version = this.document.documentVersion
    const view = new ContentView(
      this.el,
      element,
      revealLine,
      () => this.viewportNotifications.reportScroll(),
      (height) => this.viewportNotifications.notifyContentHeight(height),
    )
    this.contentView = view
    this.view.setRowsSuspended(true)
    this.pluginHost.setRowsSuspended(true)
    this.notifyViewContributions('document')
    return disposableOnce(() => {
      this.releaseContentView(view)
      if (!this.disposed && version === this.document.documentVersion) this.setScrollPosition(saved)
    })
  }

  private releaseContentView(view: ContentView): void {
    if (this.contentView !== view) return
    this.contentView = null
    const focused = view.dispose()
    if (this.disposed) return
    this.view.setRowsSuspended(false)
    this.pluginHost.setRowsSuspended(false)
    this.syncPluginLanguage()
    this.notifyViewContributions('document')
    this.viewportNotifications.notifyContentHeight(this.getContentHeight())
    if (focused) this.focus()
  }

  focus(): void {
    if (this.contentView) return this.contentView.element.focus()
    this.view.focusInput()
  }

  setSelection(anchor: number, head = anchor, options?: EditorSetSelectionOptions): void {
    this.runInOperation(() => {
      this.applyRequestedSelection(anchor, head, 'editor.setSelection', options, true)
    })
  }

  /** Set carets or ranges in UTF-16 offsets. The first range is primary and controls scrolling. */
  setSelections(
    selections: readonly EditorEditSelection[],
    options?: { readonly reveal?: boolean },
  ): void {
    if (this.disposed || !selections.length) return
    const ranges = selections.map(({ anchor, head = anchor, affinity }) => ({
      anchor,
      head,
      affinity,
    }))
    const reveal = selectionRevealOffset(options, ranges[0]!.head, true)
    this.runInOperation(() =>
      this.applyRequestedSelections(ranges, 'editor.setSelections', reveal, 0),
    )
  }

  jumpTo(anchor: number, head = anchor, cause: JumpCause = 'provider'): void {
    this.setSelection(anchor, head, { jumpCause: cause, reveal: true })
  }

  jumpBack(): boolean {
    return this.navigationHistory.applyJumpHistory('back')
  }

  jumpForward(): boolean {
    return this.navigationHistory.applyJumpHistory('forward')
  }

  /** Returns the carets, and the view, to where they were before the last caret move. */
  cursorUndo(): boolean {
    return this.navigationHistory.applyCursorHistory('undo')
  }

  cursorRedo(): boolean {
    return this.navigationHistory.applyCursorHistory('redo')
  }

  onDidScroll(listener: (position: Required<EditorScrollPosition>) => void): EditorDisposable {
    return this.viewportNotifications.onDidScroll(listener)
  }

  onDidChangeContentHeight(listener: (height: number) => void): EditorDisposable {
    return this.viewportNotifications.onDidChangeContentHeight(listener)
  }

  getContentHeight(): number {
    return this.contentView?.element.scrollHeight ?? this.view.getContentHeight()
  }

  /** Logical offsets of the editor’s own scroll viewport. */
  getScrollPosition(): Required<EditorScrollPosition> {
    const element = this.contentView?.element
    if (element) return { top: element.scrollTop, left: element.scrollLeft }
    return this.view.getScrollPosition()
  }

  setScrollPosition(scrollPosition: EditorScrollPosition): void {
    this.applyScrollPosition(scrollPosition)
  }

  onDidCommitTheme(listener: (event: EditorThemeCommitEvent) => void): EditorDisposable {
    if (this.disposed) return disposableOnce(() => undefined)
    return this.themeCommitEvents.subscribe(listener)
  }

  setKeymap(keymap: EditorOptions['keymap']): void {
    if (!this.keymap.setKeymap(keymap)) return

    this.log({
      action: 'editor.keymap.changed',
      level: 'info',
      keymap: { configured: Boolean(keymap) },
    })
  }

  setEditability(editability: EditorEditability): void {
    if (this.document.setEditability(editability)) this.notifyEditabilityChanged()
  }

  private requireReadOnly(): EditorDisposable {
    const previous = this.document.editability
    const hold = this.document.holdReadOnly()
    this.diagnostics.readOnlyChanged()
    const release = disposableOnce(() => {
      const beforeRelease = this.document.editability
      hold.dispose()
      this.diagnostics.readOnlyChanged()
      if (beforeRelease !== this.document.editability) this.notifyEditabilityChanged()
    })
    if (previous !== this.document.editability)
      notifyRegistrationAdded(release, () => this.notifyEditabilityChanged())
    return release
  }

  private notifyEditabilityChanged(): void {
    // Constructor plugins can claim read-only before the input view exists.
    // initializeDefaultText applies the resulting editability on first mount.
    if (this.disposed || !this.lifecycle) return
    this.diagnostics.readOnlyChanged()
    this.lifecycle.syncViewEditability()
    this.operations.notifyChange(null)
    this.log({
      action: 'editor.editability.changed',
      level: 'info',
      editability: this.document.editability,
    })
  }

  setRangeDecorations(decorations: readonly EditorRangeDecoration[]): void {
    this.projections.setRangeDecorations(decorations)
  }

  setRowDecorations(decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>): void {
    this.projections.setRowDecorations(decorations)
  }

  setFolding(enabled: boolean): void {
    this.foldingEnabled = enabled
    this.folds?.setFolding(enabled)
  }

  setTokenPainting(mode: EditorOptions['tokenPainting']): void {
    this.view.setTokenPainting(mode)
  }

  /** Patch live settings. Supplying plugins replaces the declarative list. */
  update(patch: EditorPatch): void {
    if (this.disposed) return
    validateEditorOptions(patch)
    const apply = (plugins?: readonly EditorPlugin[], install?: () => void) =>
      this.runInOperation(() => {
        this.optionConfiguration.patch(this, patch)
        const changed = this.document.patchDefaults(patch)
        install?.()
        if (changed || plugins) this.syncPluginLanguage()
        if (plugins) this.telemetry.pluginsSet(plugins)
      })
    if (!Object.hasOwn(patch, 'plugins')) return this.pluginReconciler.runLifecycle(apply)
    this.pluginReconciler.reconcile(patch.plugins, apply)
  }

  /** Set the open document's language, or the default before a load. Null requests plain text. */
  setLanguage(languageId: EditorSyntaxLanguageId | null | undefined): void {
    if (!this.session) return this.update({ languageId })
    this.configureDocument({ languageId })
  }

  /** @internal */
  [APPLY_BINDING_OPTIONS](options: EditorConfigurationOptions): void {
    if (this.disposed) return
    validateEditorOptions(options)
    this.pluginReconciler.reconcile(options.plugins, (_, reconcilePlugins) => {
      this.runInOperation(() => {
        this.optionConfiguration.apply(this, options)
        this.document.setDefaults(options)
        reconcilePlugins()
        this.syncPluginLanguage()
      })
    })
  }

  /** Update the open document's configuration while keeping its buffer and view attached. */
  configureDocument(configuration: EditorDocumentConfiguration): void {
    this.lifecycle.configure(configuration)
  }

  /** Run now or after composition. Replacing the pending update or document discards it. */
  runWhenCompositionEnds(run: () => void, discard?: () => void): void {
    this.lifecycle.runWhenCompositionEnds(run, discard)
  }

  /** Inspect active plugins and setup issues without copying document text. */
  inspect(): {
    readonly plugins: readonly string[]
    readonly diagnostics: readonly EditorDiagnostic[]
  }
  /** Compare the configured size to the live CSS size, in pixels. Reads layout on demand. */
  inspect(setting: 'fontSize'): {
    readonly requested: number | undefined
    readonly effective: number | null
    readonly source: 'constructor' | 'update' | 'stylesheet'
  }
  /** Compare the current preference to the effective value while plugins hold a constraint. */
  inspect(setting: 'readOnly' | 'wordWrap'): {
    readonly requested: boolean
    readonly effective: boolean
    readonly holds: number
  }
  inspect(setting?: 'fontSize' | 'readOnly' | 'wordWrap') {
    if (setting === 'fontSize') return this.configuration.inspectFontSize()
    if (setting === 'readOnly') return this.document.inspectReadOnly()
    if (setting === 'wordWrap') return this.configuration.inspectWordWrap()
    return {
      plugins: this.pluginHost.getActivePluginNames(),
      diagnostics: this.diagnostics.inspect(
        this.pluginReconciler.diagnostics,
        this.keymap.diagnostics,
      ),
    }
  }

  /** Own a plugin or group separately from the declarative plugins list. */
  add(plugins: PluginInput): PluginRegistration {
    return this.pluginReconciler.add(plugins, () => this.syncPluginLanguage())
  }

  private syncPluginLanguage(): void {
    this.lifecycle.configure({})
    this.diagnostics.checkLanguage('plugins')
  }

  dispatchCommand(command: EditorAnyCommandId, context: EditorCommandContext = {}): boolean {
    if (this.view.isProvisional) return false
    if (this.refusesMutation(command)) return false
    const scope = beginEditorPerformanceCommand(command)
    try {
      return this.dispatchCommandInOperation(command, context)
    } finally {
      endEditorPerformanceInput(scope)
    }
  }

  /**
   * The commands this editor knows: every built-in, then those its plugins contribute. The
   * built-ins' titles are in `EDITOR_COMMANDS` from `@singapore-editor/core`, which only a
   * palette or shortcut UI needs to load.
   */
  getCommandIds(): readonly EditorAnyCommandId[] {
    const builtIns: readonly EditorAnyCommandId[] = EDITOR_COMMAND_IDS
    return builtIns.concat(this.pluginHost.getContributedCommands().map((command) => command.id))
  }

  /** The commands this editor's plugins contribute, with their titles. */
  getContributedCommandDeclarations(): readonly PluginCommandDeclaration[] {
    return this.pluginHost.getContributedCommands()
  }

  private refusesMutation(command: string): boolean {
    if (isEditorCommandId(command))
      return editorCommandMutates(command) && !this.lifecycle.canEditDocument()
    const declared = this.pluginHost.getContributedCommands().find((entry) => entry.id === command)
    return declared?.mutates === true && !this.lifecycle.canEditDocument()
  }

  private dispatchCommandInOperation(
    command: EditorAnyCommandId,
    context: EditorCommandContext,
  ): boolean {
    const start = nowMs()
    const handled = this.runInOperation(() => this.commandRouter.dispatch(command, context))
    this.log({
      action: 'editor.command.dispatched',
      level: handled ? 'info' : 'debug',
      command: {
        id: command,
        handled,
        keyboardEvent: Boolean(context.event),
      },
      durationMs: nowMs() - start,
    })
    return handled
  }

  openDocument(document: EditorOpenDocumentOptions): void {
    this.lifecycle.openDocument(document)
  }

  attachSession(session: DocumentSession, options: EditorSessionOptions = {}): void {
    this.lifecycle.attachSession(session, options)
  }

  /** Stop following the session and leave its last snapshot inert until load, attach or clear. */
  detachSession(): void {
    this.lifecycle.detachSession()
    this.diagnostics.checkLanguage()
  }

  /** Release the document and return to empty input, respecting any read-only holds. */
  clear(): void {
    if (this.disposed) return
    this.lifecycle.clear()
    this.diagnostics.checkLanguage()
    this.operations.notifyChange(null)
  }

  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.diagnostics.dispose()
    this.configuration.cancelOverlayReservations()
    if (this.contentView) this.releaseContentView(this.contentView)
    this.transactions.dispose()
    this.navigationHistory.clearJumps()
    this.presentation.dispose()
    this.telemetry.beginDisposal()
    this.demandPlugins?.dispose()
    this.environmentRegistrations.dispose()
    this.secondaryWork.dispose()
    this.folds?.reset()
    this.projections.registry.clear()
    this.inputSelection.dispose()
    this.contributions.dispose()
    this.keymap.dispose()
    this.announcer.dispose()
    this.syntaxInstallation.dispose()
    this.bufferBinding.releaseAnalysis()
    this.detachSession()
    this.telemetry.logSummary()
    // The view owns listeners on window and document, so it has to come down even when a plugin
    // takes the host with it. The host contains a throwing dispose per plugin; this catches what
    // escapes that — a throwing installation disposable, or a host-owned registration.
    try {
      this.pluginReconciler.dispose()
    } finally {
      try {
        this.view.dispose()
      } finally {
        if (this.ownsWorkScheduler) this.workScheduler.dispose()
      }
    }
  }

  private applyScrollPosition(position: EditorScrollPosition, intent?: 'restore'): void {
    if (this.contentView) return this.contentView.scroll(position)
    if (this.view.isPageScrolled) return
    if (this.presentation.deferScroll(position)) return
    this.view.setScrollPosition(position, intent)
  }

  private log(event: EditorLogInput): void {
    this.telemetry.log(event)
  }

  private notifyViewContributions(
    kind: EditorViewContributionUpdateKind,
    change?: EditorContributionChange | null,
    also: readonly EditorViewContributionUpdateKind[] = [],
  ): void {
    this.viewportSyntax.publishSyntaxDisplayDemand()
    if (!this.viewContributions || this.presentation?.committing) return
    if (this.view.isProvisional) {
      if (this.presentation.invalidateIncompatibleSnapshot()) return
      this.presentation.commitSnapshotIfReady()
      return
    }
    this.viewContributions.notify(kind, change ?? null, also)
  }

  private requestViewUpdate(contribution: EditorViewContribution | null): void {
    if (!this.viewContributions || this.presentation?.committing) return
    if (this.view.isProvisional) {
      this.notifyViewContributions('layout', null)
      return
    }
    this.viewContributions.requestUpdate(contribution)
  }

  /** Look up a plugin's controls for this editor. Returns null while unavailable. */
  get<T>(token: EditorCapabilityToken<T>): T | null {
    return this.capabilities.get(token)
  }

  rowAtPoint(clientX: number, clientY: number): EditorPointHit | null {
    return this.view.rowAtPoint(clientX, clientY)
  }

  markerAtPoint(clientX: number, clientY: number): EditorMarkerHit | null {
    return this.view.markerAtPoint(clientX, clientY)
  }

  textOffsetFromPoint(clientX: number, clientY: number): number | null {
    return this.view.textOffsetFromPoint(clientX, clientY)
  }

  private readonly readViewport = (): EditorViewportSnapshot => this.view.getViewport()

  private readonly handleViewportScroll = (): void => {
    this.viewportSyntax?.handleViewportScroll()
    if (this.presentation?.committing || this.view.isProvisional) return
    this.viewportNotifications.reportScroll()
    this.viewContributions?.notifyViewport(this.readViewport)
  }

  /**
   * Moves the selection somewhere this editor was asked to go, opening whatever hides it on the way.
   *
   * A caret can never be asked afterwards whether it is on a row nobody is shown: one that would land
   * there is pulled back onto the header of the region hiding it before it is ever stored, so by then
   * the answer is always no. This is the last place the position that was asked for still exists, and
   * opening the regions here means the landing is the one the request named rather than the nearest
   * row that happened to be on screen.
   *
   * Nothing is deferred behind a scheduler: there is one call per request rather than a stream of
   * cursor movements to coalesce, and someone who asked to be taken somewhere is waiting to see it.
   */
  private applyRequestedSelection(
    anchor: number,
    head: number,
    timingName: string,
    options?: EditorSetSelectionOptions,
    revealByDefault = false,
  ): void {
    if (options?.jumpCause) this.navigationHistory.beginJump()
    this.folds?.revealFoldedOffset(head)
    this.inputSelection.applyFindSelection(anchor, head, timingName, {
      affinity: options?.affinity,
      revealBlock: options?.revealBlock,
      revealOffset: selectionRevealOffset(options, head, revealByDefault),
    })
  }

  /** The primary selection is the one reveal follows, so it is the one that has to end up on screen. */
  private applyRequestedSelections(
    selections: readonly EditorSelectionRange[],
    timingName: string,
    revealOffset?: number,
    lastAddedIndex?: number,
  ): void {
    const primary = selections[lastAddedIndex ?? 0]
    if (primary) this.folds?.revealFoldedOffset(primary.head)
    this.inputSelection.applyFindSelections(selections, timingName, revealOffset, lastAddedIndex)
  }
}
