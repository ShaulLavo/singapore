import { ContentView } from './view/contentView'
import { EditorSecondaryChangeWork } from './document/secondaryChangeWork'
import { EditorViewportNotifications } from './view/viewportNotifications'
import { EditorDocumentLifecycle } from './document/documentLifecycle'
import { EditorViewConfiguration } from './viewConfiguration'
import {
  EditorConfiguration,
  editorEditability,
  validateEditorOptions,
  type EditorConfigurationOptions,
  type EditorPatch,
} from './configuration/editorConfiguration'
import { EditorPluginReconciler } from './configuration/pluginReconciler'
import { EditorDiagnostics } from './configuration/editorDiagnostics'
import { flattenPlugins, type PluginRegistration } from './configuration/pluginGroup'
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
import { EDITOR_FOLDING } from './folding/support'
import { EditorPresentation } from './view/presentation'
import { EditorDocumentAnchors } from './document/documentAnchors'
import { EditorDocumentTransactions } from './document/documentTransactions'
import { editorSizing, type EditorHeight } from '../virtualization/viewport/editorHeight'
import { nowMs, type EditorSyntaxRecords } from '@singapore-editor/core/internals'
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
  type EditorContributedCommandDeclaration,
  type EditorDisposable,
  type EditorSyntaxLanguageId,
  type FoldRange,
  type EditorTheme,
  type EditorTokenStore,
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
import type { EditorCommandContext } from './commands'
import { normalizeEditorEditInput } from './input/editInput'
import { EditorDemandPlugins } from './demandPlugins'
import { EditorCommandRouter } from './commandRouter'
import { EditorAnnouncer } from './announce'
import { SelectionRangeStore } from './editing/selectionRanges'
import { EditorDecorationStore } from './view/decorationStore'
import { getHighlightRegistry, nextEditorHighlightPrefix, recordEditorMountTiming } from './runtime'
import { preservedScrollPosition } from '../scroll'
import { normalizeEditorSelectionSyncMode } from './editorDocument'
import { EditorDocumentController, editorBufferSession } from './documentController'
import { EditorLifecycleLogger } from './lifecycleLogger'
import { EditorContributionLifetime } from './contributionLifetime'
import { EDITOR_FIND_FEATURE, type EditorFindFeature } from './findFeature'
import { selectionRevealOffset, type EditorSetSelectionOptions } from './view/selectionReveal'
import { syncTextEdit } from './editing/textEdits'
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
import type { InlineMap } from '../text/inlineMap'
import type { PieceTableSnapshot } from '@singapore-editor/textbuffer'
import {
  EDITOR_PASTE_HANDLER,
  type EditorContributionChange,
  type EditorInlineReplacementProvider,
  type EditorInlineReplacementProviderOptions,
  type EditorResolvedSelection,
  EditorPluginHost,
  type EditorCapabilityToken,
  type EditorLogInput,
  type EditorPlugin,
  type EditorSelectionRange,
  type EditorViewContribution,
  type EditorInternalViewContributionContext,
  type EditorViewportSnapshot,
} from '../plugins'
import {
  VirtualizedTextView,
  type HiddenCharactersMode,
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
  private readonly selectionRanges: SelectionRangeStore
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
    this.pluginReconciler = new EditorPluginReconciler(this.pluginHost, (issue) =>
      this.diagnostics.report(issue),
    )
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
      workScheduler: this.workScheduler,
      onContentHeightChange: (height) => {
        if (!this.contentView) this.viewportNotifications.notifyContentHeight(height)
      },
      wrap: options.wordWrap ?? false,
      wrapBreak: options.wordWrapBreak,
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
      paintSupport: () => this.getFeature(EDITOR_PAINT_SNAPSHOT_FEATURE),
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
        this.view.adoptTokens(tokens)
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
      () => this.notifyViewContributions('content', null),
    )
    try {
      this.pluginReconciler.reconcile(options)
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
      getLanguageId: () => this.languageId,
      getSyntaxInjections: () => this.syntax.injections,
      getSession: () => this.session,
      getSessionOptions: () => this.document.sessionOptions,
      getPasteHandlers: () =>
        this.capabilities.languageFeatures.ordered(EDITOR_PASTE_HANDLER, this.languageId),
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
      onDidType: (text) => this.viewInputs.notifyTyped(text),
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
    this.selectionRanges = new SelectionRangeStore({
      getSession: () => this.session,
      getLanguageId: () => this.languageId,
      getSyntaxFolds: () => this.syntaxFoldRanges(),
      getProviders: () => this.pluginHost.getSelectionRangeProviders(),
      setSelections: (selections, timingName, revealOffset) =>
        this.applyRequestedSelections(selections, timingName, revealOffset),
    })
    this.commandRouter = new EditorCommandRouter({
      newline: (context) => this.inputSelection.applyNewlineCommand(context),
      clipboard: (command, context) => this.inputSelection.applyClipboardCommand(command, context),
      history: (command, context) => this.inputSelection.applyHistoryCommand(command, context),
      cursorHistory: (command) => this.navigationHistory.applyCursorHistory(command),
      jumpHistory: (command) => this.navigationHistory.applyJumpHistory(command),
      delete: (direction, context) => this.inputSelection.applyDeleteCommand(direction, context),
      indent: (direction, context) => this.inputSelection.applyIndentCommand(direction, context),
      editAction: (command, context) =>
        this.inputSelection.applyEditActionCommand(command, context),
      fold: (command) => this.folds?.applyFoldCommand(command) ?? false,
      inlineSuggest: (command, context) =>
        this.inputSelection.applyInlineSuggestCommand(command, context),
      selectAll: (context) => this.inputSelection.applySelectAllCommand(context),
      smartSelect: (direction) => this.selectionRanges.apply(direction),
      addNextOccurrence: (context) =>
        this.inputSelection.multiCursor?.applyAddNextOccurrenceCommand(context) ?? false,
      clearSecondarySelections: (context) =>
        this.inputSelection.applyClearSecondarySelections(context),
      insertCursor: (direction, context) =>
        this.inputSelection.multiCursor?.applyInsertCursorCommand(direction, context) ?? false,
      selectExactOccurrences: (command, context) =>
        this.inputSelection.multiCursor?.applySelectExactOccurrencesCommand(command, context) ??
        false,
      moveSelectionToNextOccurrence: (context) =>
        this.inputSelection.multiCursor?.applyMoveSelectionToNextOccurrenceCommand(context) ??
        false,
      toggleWordWrap: () => {
        this.setWordWrap(!this.configuration.wordWrapPreference)
        return true
      },
      toggleTabFocusMode: () => {
        const moves = this.setTabMovesFocus(!this.isTabMovesFocusEnabled())
        // Said, not shown: the reader this key exists for is the one who cannot see an indicator
        // change, and the next press of Tab is about to do something other than what it did.
        this.announcer.alert(
          moves ? 'Tab moves focus out of the editor' : 'Tab inserts indentation',
        )
        return true
      },
      navigation: (command, context) =>
        this.inputSelection.applyNavigationCommand(command, context),
    })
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
      (element, owner) => this.createViewContributionContext(element, owner),
    )
    this.contributions.installDocumentProviders(this.pluginHost)
    this.syncOptionalControllers()
    this.keymap = new EditorHotkeys({
      target: this.el,
      hotkeys: options.hotkeys,
      parent: options.hotkeysParent,
      readContext: () => this.readHotkeysContext(),
      commands: this.getCommandIds(),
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
      onSyntaxBindingChanged: () => this.inline.rebindSyntax(),
      onSyntaxProvidersChanged: () => this.syntax.reloadSyntaxSession(),
      onViewContributionProviderAdded: (provider) =>
        this.contributions.addViewContributionProvider(provider),
      onViewContributionProviderRemoved: (provider) =>
        this.contributions.removeViewContributionProvider(provider),
      onCommandContributionProviderAdded: (provider) =>
        this.contributions.commandContributions.add(provider),
      onCommandContributionProviderRemoved: (provider) =>
        this.contributions.commandContributions.remove(provider),
      onContributedCommandsChanged: () => {
        if (this.disposed) return
        this.keymap.updateCommands(this.getCommandIds())
      },
      onCapabilityContributionProviderAdded: (provider) => {
        this.contributions.capabilityContributions.add(provider)
        this.syncOptionalControllers()
      },
      onCapabilityContributionProviderRemoved: (provider) => {
        this.contributions.capabilityContributions.remove(provider)
        this.syncOptionalControllers()
      },
      onEditContributionProviderAdded: (provider) =>
        this.contributions.editContributions.add(provider),
      onEditContributionProviderRemoved: (provider) =>
        this.contributions.editContributions.remove(provider),
      onDecorationContributionProviderAdded: (provider) =>
        this.contributions.addDecorationContributionProvider(provider),
      onDecorationContributionProviderRemoved: (provider) =>
        this.contributions.removeDecorationContributionProvider(provider),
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
      this.pluginHost,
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
      this.renderer.renderContent(text)
      return
    }
    const to = session.getSnapshot().length
    this.editBufferSession(session, 'setContent', [{ from: 0, to, text }], null)
  }

  setTokens(tokens: EditorTokenInput): void {
    this.syntax.setExternalTokens(toEditorTokenStore(tokens))
  }

  /**
   * `textSnapshot` is the text after `edit`; a detached view renders it. On a buffer session the edit
   * goes through the session, which supplies its own.
   */
  applyEdit(edit: TextEdit, tokens: EditorTokenInput, textSnapshot: TextSnapshot): void {
    const session = editorBufferSession(this.session)
    if (!session) {
      this.renderer.renderEdit(edit, toEditorTokenStore(tokens), textSnapshot)
      return
    }
    this.editBufferSession(session, 'applyEdit', [edit], toEditorTokenStore(tokens))
  }

  private editBufferSession(
    session: EditorBufferSession,
    operation: string,
    edits: readonly TextEdit[],
    tokens: EditorTokenStore | null,
  ): void {
    // The same gate edit() applies, so a read-only or still-provisional view cannot write the buffer.
    if (this.view.isProvisional || !this.document.canEditDocument()) {
      throw createError({
        code: 'EDITOR_NOT_EDITABLE',
        status: 409,
        message: `${operation} cannot edit the buffer through an editor that is not editable`,
        why: 'The editor is read-only, or is still showing saved paint in place of its document.',
        fix: 'Make the editor editable, or wait until it has finished opening the document.',
        internal: {
          operation,
          provisional: this.view.isProvisional,
          editability: this.document.editability,
          documentMode: this.document.documentMode,
        },
      })
    }
    // Tokens are adopted inside the edit's operation: its listeners run when it ends, and one of
    // them may open another document that these tokens do not describe.
    this.runInOperation(() => {
      const change = session.applyEdits(edits)
      if (change.kind !== DocumentSessionChangeKind.none)
        this.bufferBinding.applySessionChange(change, `editor.${operation}`, nowMs())
      if (tokens) this.renderer.adoptTokens(tokens)
    })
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
    this.renderer.renderContent(
      document.text,
      document.tokens !== undefined ? toEditorTokenStore(document.tokens) : undefined,
    )
  }

  /** Turns soft wrap on or off. Returns the state actually in effect afterwards. */
  setWordWrap(enabled: boolean): boolean {
    return this.configuration.setWordWrap(enabled)
  }

  setWordWrapBreak(mode: NonNullable<EditorOptions['wordWrapBreak']>): void {
    this.view.setWrapEnabled(this.view.isWrapEnabled(), mode)
  }

  isWordWrapEnabled(): boolean {
    return this.configuration.isWordWrapEnabled()
  }

  /**
   * Gives Tab back to the page, or takes it for indentation again. Returns the state in effect
   * afterwards. Nothing is announced from here: a host writing its own controls says what it did in
   * its own words, and the key that toggles this from inside the editor speaks for itself.
   */
  setTabMovesFocus(enabled: boolean): boolean {
    return this.configuration.setTabMovesFocus(enabled)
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

  /**
   * Installs the inline replacements this document renders instead of parts of its own text — the
   * entry point a markdown live-preview view drives. Passing null restores raw buffer text.
   */
  setInlineMap(inlineMap: InlineMap | null): void {
    this.view.setInlineMap(inlineMap)
  }

  /**
   * Registers a provider that turns the document's syntax captures into inline replacements. The map
   * is rebuilt whenever fresh captures land. Passing null removes the transform.
   */
  setInlineReplacementProvider(
    provider: EditorInlineReplacementProvider | null,
    options: EditorInlineReplacementProviderOptions = {},
  ): void {
    this.inline.setInlineReplacementProvider(provider, options)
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
    this.inputSelection.setMultiCursor(this.getFeature(EDITOR_MULTI_CURSOR))
    const Controller = this.getFeature(EDITOR_FOLDING)
    if (!Controller) return this.releaseFolding()
    if (this.folds) return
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
      {
        preparingDocument: () => this.presentation.preparing,
        syntax: () => this.syntax,
        selections: () => this.inputSelection.resolveViewSelections(),
        tabSize: () => this.configuration.effectiveTabSize,
        isDisposed: () => this.disposed,
        loggingEnabled: () => this.pluginHost.hasLoggers(),
        layoutChanged: () => this.notifyViewContributions('layout', null),
        projectionSource: () => this.projections.currentDisplayProjectionSource(),
        setSelections: (selections, timingName, revealOffset) =>
          this.applyRequestedSelections(selections, timingName, revealOffset),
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
          {
            ...options,
            text,
            documentMode: options.documentMode ?? this.document.requestedMode,
          },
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

  private syncSessionText(text: string, scroll?: EditorScrollPosition): void {
    if (!this.session) return

    const edit = syncTextEdit(this.session.getTextSnapshot(), text)
    if (edit.from === edit.to && edit.text.length === 0) return

    const scrollPosition = preservedScrollPosition(this.getScrollPosition(), scroll)
    const change = this.session.applyEdits([edit], {
      history: 'skip',
    })
    if (change.kind === DocumentSessionChangeKind.none) return

    this.bufferBinding.applySessionChange(change, 'editor.syncText', nowMs(), {
      syncDomSelection: false,
      external: true,
    })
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
    return this.runInOperation(() => this.view.runAtomicRender(update))
  }

  /** Each logical edit, before view updates can coalesce it. The registration survives document swaps. */
  onDidTransaction(listener: (event: EditorTextTransaction) => void): EditorDisposable {
    if (this.disposed) return { dispose() {} }
    return this.contributionLifetime.claim(this.transactions.onDidTransaction(listener))
  }

  authorEdits(author: DocumentEditAuthor): EditorDisposable {
    this.lifecycle.ensureAnonymousSession()
    const session = this.getBufferSession()
    if (!session) throw new TypeError('edit author requires a document')
    return this.contributionLifetime.claim(session.buffer.setEditAuthor(author))
  }

  reconcile(
    base: PieceTableSnapshot,
    batches: readonly (readonly TextEdit[])[],
    options: DocumentSessionReconcileOptions,
  ): void {
    this.runInOperation(() => {
      if (this.disposed) return
      this.lifecycle.ensureAnonymousSession()
      if (!this.session) return
      const change = this.session.reconcile(base, batches, options)
      if (change.kind !== DocumentSessionChangeKind.none)
        this.bufferBinding.applySessionChange(change, 'editor.reconcile', nowMs())
    })
  }

  /** Apply one edit or a batch to the current document. Returns false if no change was applied. */
  edit(editOrEdits: EditorEditInput, options: EditorEditOptions = {}): boolean {
    return this.write('edit', (session) =>
      session.applyEdits(normalizeEditorEditInput(editOrEdits), options),
    )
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
      this.lifecycle.ensureAnonymousSession()
      if (!this.session) return false
      const change = apply(this.session)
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
    return this.inputSelection.resolveViewSelections()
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
    this.runInOperation(() => this.applyRequestedSelections(ranges, 'editor.setSelections', reveal))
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

  openFind(): boolean {
    return this.findFeature()?.openFind() ?? false
  }

  openFindReplace(): boolean {
    return this.findFeature()?.openFindReplace() ?? false
  }

  closeFind(): boolean {
    return this.findFeature()?.closeFind() ?? false
  }

  findNext(): boolean {
    return this.findFeature()?.findNext() ?? false
  }

  findPrevious(): boolean {
    return this.findFeature()?.findPrevious() ?? false
  }

  replaceOne(): boolean {
    return this.findFeature()?.replaceOne() ?? false
  }

  replaceAll(): boolean {
    return this.findFeature()?.replaceAll() ?? false
  }

  selectAllMatches(): boolean {
    return this.findFeature()?.selectAllMatches() ?? false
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

  setTheme(theme: EditorTheme | null | undefined): void {
    this.configuration.setTheme(theme)
  }

  onDidCommitTheme(listener: (event: EditorThemeCommitEvent) => void): EditorDisposable {
    if (this.disposed) return disposableOnce(() => undefined)
    return this.themeCommitEvents.subscribe(listener)
  }

  setHiddenCharacters(mode: HiddenCharactersMode): void {
    this.configuration.setHiddenCharacters(mode)
  }

  setSuspiciousCharacters(options: EditorOptions['suspiciousCharacters']): void {
    this.configuration.setSuspiciousCharacters(options)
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
    if (this.disposed) return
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

  setLineHeight(lineHeight: number | undefined): void {
    this.configuration.setLineHeight(lineHeight)
  }

  /** Switch all gutter lanes between the viewport edge and the horizontally scrolling text. */
  setGutterScroll(mode: NonNullable<EditorOptions['gutterScroll']>): void {
    this.configuration.setGutterScroll(mode)
  }

  /** Empty pixels before the first gutter lane; row decorations tint them. 0 removes the inset. */
  setGutterLeadingInset(inset: number): void {
    this.configuration.setGutterLeadingInset(inset)
  }

  setRowGap(rowGap: number): void {
    this.configuration.setRowGap(rowGap)
  }

  /**
   * Columns a tab spans, and the fallback the open document's indentation is guessed against, so a
   * document that gave no sign of its own follows the new width. Undefined is the default, 4.
   */
  setTabSize(tabSize: number | undefined): void {
    this.configuration.setTabSize(tabSize)
  }

  setDetectIndentation(enabled: boolean): void {
    this.configuration.setDetectIndentation(enabled)
  }

  setFolding(enabled: boolean): void {
    this.foldingEnabled = enabled
    this.folds?.setFolding(enabled)
  }

  /** Undefined hands the size back to the stylesheet. */
  setFontSize(fontSize: number | undefined): void {
    this.configuration.setFontSize(fontSize)
  }

  /** A CSS `font-family` list; undefined hands the face back to the stylesheet. */
  setFontFamily(fontFamily: string | undefined): void {
    this.configuration.setFontFamily(fontFamily)
  }

  setHeight(height: EditorHeight, maxHeight?: number): void {
    this.configuration.setHeight(height, maxHeight)
  }

  /** @deprecated Use `setHeight`. */
  setScrollMode(scrollMode: EditorOptions['scrollMode']): void {
    this.setHeight(editorSizing(undefined, undefined, scrollMode).height)
  }

  setTokenPainting(mode: EditorOptions['tokenPainting']): void {
    this.view.setTokenPainting(mode)
  }

  /** Patch live settings. Supplying plugins replaces the declarative list. */
  update(patch: EditorPatch): void {
    if (this.disposed) return
    validateEditorOptions(patch)
    const plugins = Object.hasOwn(patch, 'plugins') ? flattenPlugins(patch.plugins) : undefined
    this.runInOperation(() => {
      this.optionConfiguration.patch(this, patch)
      const changed = this.document.patchDefaults(patch)
      if (plugins) this.setPlugins(plugins)
      else if (changed) this.lifecycle.configure({})
      if (changed && !this.session) this.diagnostics.checkLanguage()
    })
  }

  /** Set the open document's language, or the default before a load. Null requests plain text. */
  setLanguage(languageId: EditorSyntaxLanguageId | null | undefined): void {
    if (!this.session) return this.update({ languageId })
    this.configureDocument({ languageId })
  }

  /** Apply a complete snapshot of plugins and view options. Use update to change individual fields. */
  reconfigure(options: EditorConfigurationOptions): void {
    if (this.disposed) return
    validateEditorOptions(options)
    this.pluginReconciler.reconcile(options, (next, reconcilePlugins) => {
      this.runInOperation(() => {
        this.optionConfiguration.apply(this, next)
        this.document.setDefaults(next)
        reconcilePlugins()
        this.syncPluginLanguage()
      })
    })
  }

  /** Update the open document's configuration while keeping its buffer and view attached. */
  configureDocument(configuration: EditorDocumentConfiguration): void {
    this.lifecycle.configure(configuration)
  }

  /** Replace the pending host update while the view is composing text. */
  runWhenCompositionEnds(run: () => void): void {
    this.lifecycle.runWhenCompositionEnds(run)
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
      diagnostics: this.diagnostics.inspect(this.pluginReconciler.diagnostics),
    }
  }

  /** Own a plugin or group separately from the declarative plugins list. */
  add(plugins: PluginInput): PluginRegistration {
    return this.pluginReconciler.add(plugins, () => this.syncPluginLanguage())
  }

  private syncPluginLanguage(): void {
    this.lifecycle.configure({})
    this.diagnostics.checkLanguage()
  }

  addPlugin(plugin: EditorPlugin): EditorDisposable {
    const registration = this.pluginHost.addPlugin(plugin)
    if (!plugin.primaryLanguage) return registration
    this.syncPluginLanguage()
    return disposableOnce(() => {
      registration.dispose()
      this.syncPluginLanguage()
    })
  }

  removePlugin(plugin: EditorPlugin): boolean {
    const removed = this.pluginReconciler.removePlugin(plugin)
    if (removed && plugin.primaryLanguage) this.syncPluginLanguage()
    return removed
  }

  setPlugins(plugins: readonly EditorPlugin[]): void {
    if (this.disposed) return
    this.pluginReconciler.setPlugins(plugins)
    this.syncPluginLanguage()
    this.telemetry.pluginsSet(plugins)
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
  getContributedCommandDeclarations(): readonly EditorContributedCommandDeclaration[] {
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

  detachSession(): void {
    this.lifecycle.detachSession()
    this.diagnostics.checkLanguage()
  }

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

  private createViewContributionContext(
    container: HTMLElement,
    owner: () => EditorViewContribution | null,
  ): EditorInternalViewContributionContext {
    const claims = this.contributionLifetime.currentClaims()
    return {
      unstableEditor: this,
      requireReadOnly: () => this.requireReadOnly(),
      suspendWordWrap: () => this.configuration.suspendWordWrap(),
      getSelections: () => this.inputSelection.resolveViewSelections(),
      applyEdits: (edits, timingName, selection, options) =>
        this.inputSelection.applyFindEdits(edits, timingName, selection, options),
      registerCommand: (command, handler) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.contributions.registerCommandHandler(command, handler),
        ),
      refreshInputs: () => this.viewContributions?.refreshInputs(),
      registerTextGate: (accepts) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.viewInputs.registerTextGate(accepts),
        ),
      setCursorStyle: (style) => this.viewInputs.setCursorStyle(style),
      container,
      scrollElement: this.el,
      contentElement: this.view.contentElement,
      viewportOverlayElement: this.view.viewportOverlayElement,
      highlightPrefix: this.highlightPrefix,
      workScheduler: this.workScheduler,
      hasDocument: () => this.session !== null,
      getSnapshot: () => this.snapshots.captureView(),
      getBaseInlineRowText: (row) => this.view.getBaseInlineRowText(row),
      getDocumentContributions: () => this.bufferBinding.analysis?.contributions ?? null,
      requestViewUpdate: () => this.requestViewUpdate(owner()),
      authorEdits: (author) =>
        this.contributionLifetime.withClaims(claims, () => this.authorEdits(author)),
      onDidTransaction: (listener) =>
        this.contributionLifetime.withClaims(claims, () => this.onDidTransaction(listener)),
      reconcile: (base, batches, options) => this.reconcile(base, batches, options),
      onDidType: (listener) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.viewInputs.addTypedTextListener(listener),
        ),
      registerPressParticipant: (participant) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.viewInputs.registerPressParticipant(participant, this.inputSelection),
        ),
      registerNonCaretRows: (isNonCaret) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.viewInputs.registerNonCaretRows(isNonCaret),
        ),
      registerKeymapNode: (options) =>
        this.contributionLifetime.withClaims(claims, () => this.registerKeymapNode(options)),
      registerKeymapContextKey: (key, read) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.viewInputs.registerKeymapContextKey(key, read),
        ),
      getFeature: (key) => this.getFeature(key),
      getProviders: (token, languageId) =>
        this.capabilities.languageFeatures.ordered(token, languageId),
      registerProvider: (token, selector, provider) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.capabilities.registerLanguageFeatureProvider(token, selector, provider),
        ),
      log: (event) => this.log(event),
      getRowTopForOffset: (offset) => this.view.topForOffset(offset),
      revealLine: (row) => {
        if (this.contentView) return this.contentView.revealLine(row)
        this.view.scrollToRow(row)
      },
      prepareLineReveal: (row, signal) => this.viewportSyntax.prepareLineReveal(row, signal),
      announce: (message) => this.announcer.status(message),
      focusEditor: () => this.focus(),
      setSelection: (anchor, head, timingName, options) =>
        this.applyRequestedSelection(anchor, head, timingName, options),
      setSelections: (selections, timingName, revealOffset) =>
        this.applyRequestedSelections(selections, timingName, revealOffset),
      reserveOverlayWidth: (side, width) => this.configuration.reserveOverlayWidth(side, width),
      getReservedOverlayWidth: (side) => this.view.reservedOverlayWidth(side),
      onDidChangeReservedOverlayWidth: (listener) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.viewportNotifications.addReservedWidthListener(listener),
        ),
      setScrollPosition: (position) => this.applyScrollPosition(position),
      getRowPresentation: (displayRow) => this.view.getRowPresentation(displayRow),
      rowAtPoint: (clientX, clientY) => this.rowAtPoint(clientX, clientY),
      markerAtPoint: (clientX, clientY) => this.markerAtPoint(clientX, clientY),
      textOffsetFromPoint: (clientX, clientY) =>
        this.inputSelection.textOffsetFromPoint(clientX, clientY),
      getRangeClientRect: (start, end) => this.inputSelection.rangeClientRect(start, end),
      trackPoint: (anchor) => this.anchors.trackDocumentPoint(anchor),
      trackRanges: (ranges, bias) => this.anchors.trackDocumentRanges(ranges, bias),
      setRangeHighlight: (name, ranges, style) => this.view.setRangeHighlight(name, ranges, style),
      clearRangeHighlight: (name) => this.view.clearRangeHighlight(name),
      requestSyntaxCaptures: () => this.inline.requestSyntaxCaptures(),
      getSyntaxCaptures: () => this.inline.getCurrentCaptures(),
      getInlineReplacementRanges: () => this.view.inlineReplacementRanges(),
    }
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

  /** A capability a plugin registered on this editor, such as spellcheck. */
  getFeature<T>(token: EditorCapabilityToken<T>): T | null {
    return this.capabilities.getFeature(token)
  }

  private findFeature(): EditorFindFeature | null {
    return this.getFeature(EDITOR_FIND_FEATURE)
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
    const primary = selections[0]
    if (primary) this.folds?.revealFoldedOffset(primary.head)
    this.inputSelection.applyFindSelections(selections, timingName, revealOffset, lastAddedIndex)
  }
}
