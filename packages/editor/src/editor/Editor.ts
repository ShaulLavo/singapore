import { EditorCapabilities } from './capabilities'
import { EditorContributions } from './contributions'
import { EditorViewInputContributions } from './input/viewInputContributions'
import { EditorViewportSyntax } from './language/viewportSyntax'
import { EditorOperationController } from './operationController'
import { EditorDocumentRenderer } from './view/documentRenderer'
import { EditorNavigationHistory } from './navigationHistory'
import { EditorSnapshotReader } from './view/snapshotReader'
import { EditorDocumentBufferBinding } from './documentBufferBinding'
import { EditorInlinePresentation } from './view/inlinePresentation'
import { EditorDisplayProjections } from './view/displayProjections'
import { EditorFolds } from './folding/editorFolds'
import { EditorPresentation } from './view/presentation'
import { EditorDocumentAnchors } from './documentAnchors'
import {
  EditorDocumentTransactions,
  type ReplacementTransactionBefore,
} from './documentTransactions'
import '../style.css'
import { editorSizing, type EditorHeight } from '../virtualization/viewport/editorHeight'
import {
  getDocumentMutationLeaseState,
  nowMs,
  beginEditorPerformanceCommand,
  endEditorPerformanceInput,
  recordEditorPerformanceDiagnostic,
  type EditorSyntaxRecords,
  normalizeTabSize,
  normalizeSuspiciousCharactersOptions,
  EditorDisposableStore,
  createError,
} from '@singapore-editor/core/internals'
import { normalizeGutterLeadingInset } from '../virtualization/virtualizedTextViewHelpers'
import { type JumpCause } from './jumpHistory'
import type { EditorPointHit, EditorMarkerHit } from '../pointQueries'
import type { DocumentPaintCapture } from '../paint/documentPaint'
import { EditorPaintCapture } from './view/paintCapture'
import { EDITOR_PAINT_SNAPSHOT_FEATURE } from './view/paintSnapshotSupport'
import { detectPlatform } from '@shaulavo/hotkeys'
import {
  type DocumentSession,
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
  editorThemesEqual,
  mergeEditorThemes,
  EditorTokenStore,
  toEditorTokenStore,
  type EditorTokenInput,
  type EditorDocument,
  type TextEdit,
  type TextSnapshot,
} from '@singapore-editor/core'
import { guessedTabSize } from './editing/indentationGuess'
import { EditorHotkeys, type EditorKeymapContext, type EditorKeymapNodeOptions } from './hotkeys'
import { InputSelectionController } from './input/inputSelectionController'
import { defaultRtlMoveVisually } from './navigationTargets'
import { EditorSyntaxInstallation, type EditorSyntaxPipeline } from './language/syntaxPipeline'
import { EditorSecondaryWorkScheduler } from './secondaryWorkScheduler'
import { scheduleFrame, type ScheduledFrame } from '../runtime/scheduleFrame'
import type { EditorCommandContext } from './commands'
import { normalizeEditorEditInput } from './input/editInput'
import { EditorAmbientPluginController } from './ambientPlugins'
import { EditorCommandRouter } from './commandRouter'
import { EditorAnnouncer } from './announce'
import { SelectionRangeStore } from './editing/selectionRanges'
import { EditorDecorationStore } from './view/decorationStore'
import { getHighlightRegistry, nextEditorHighlightPrefix, recordEditorMountTiming } from './runtime'
import {
  DOCUMENT_START_SCROLL_POSITION,
  normalizeScrollOffset,
  preservedScrollPosition,
} from './view/scroll'
import {
  normalizeEditorDocumentMode,
  normalizeEditorSelectionSyncMode,
  type ResetOwnedDocumentOptions,
} from './editorDocument'
import { EditorDocumentController, editorBufferSession } from './documentController'
import { EditorLifecycleLogger, editorLogError } from './lifecycleLogger'
import { disposableOnce, EditorContributionLifetime } from './contributionLifetime'
import { EDITOR_FIND_FEATURE, type EditorFindFeature } from './findFeature'
import { selectionRevealOffset, type EditorSetSelectionOptions } from './view/selectionReveal'
import { syncTextEdit } from './editing/textEdits'
import type {
  EditorDocumentMode,
  EditorEditInput,
  EditorEditOptions,
  EditorEditability,
  EditorOptions,
  EditorOpenDocumentOptions,
  EditorRangeDecoration,
  EditorScrollPosition,
  EditorSetTextOptions,
  EditorSessionOptions,
  EditorState,
} from './types'
import { EditorViewContributionController } from './view/viewContributions'
import type { FoldMap } from '../foldMap'
import { type InlineMap } from '../text/inlineMap'
import { type PieceTableSnapshot } from '@singapore-editor/textbuffer'
import {
  EDITOR_PASTE_HANDLER,
  type EditorContributionChange,
  type EditorInlineReplacementProvider,
  type EditorInlineReplacementProviderOptions,
  type EditorResolvedSelection,
  EditorPluginHost,
  type EditorCapabilityToken,
  type EditorLogInput,
  type EditorOverlaySide,
  type EditorPlugin,
  type EditorSelectionRange,
  type EditorViewContribution,
  type EditorInternalViewContributionContext,
  type EditorViewContributionUpdateKind,
  type EditorViewportSnapshot,
} from '../plugins'
import {
  VirtualizedTextView,
  type HiddenCharactersMode,
  type VirtualizedTextRowDecoration,
} from '../virtualization/virtualizedTextView'
import {
  observeBrowserTextMetricsInvalidation,
  type BrowserTextMetrics,
} from '../virtualization/browserMetrics'

export class Editor {
  private remeasuringFace = false
  private readonly pendingOverlayWidths = new Map<EditorOverlaySide, number>()
  private overlayReservationFrame: ScheduledFrame | null = null
  private readonly projections: EditorDisplayProjections
  private readonly inline: EditorInlinePresentation
  private readonly folds: EditorFolds
  private readonly view: VirtualizedTextView
  private readonly el: HTMLDivElement
  private readonly options: EditorOptions
  private pendingWordWrapOverride: boolean | undefined
  private wordWrapOwner: 'host' | 'external-view' = 'host'
  private readonly pluginHost: EditorPluginHost
  private readonly ambientPlugins: EditorAmbientPluginController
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
  private readonly operations: EditorOperationController
  private readonly viewportSyntax: EditorViewportSyntax
  private readonly renderer: EditorDocumentRenderer
  private readonly presentation: EditorPresentation
  private readonly paintCapture: EditorPaintCapture
  private readonly workScheduler: EditorWorkScheduler
  private readonly ownsWorkScheduler: boolean
  private readonly secondaryWork: EditorSecondaryWorkScheduler
  private readonly decorations = new EditorDecorationStore()
  private readonly highlightPrefix: string
  private readonly syntaxInstallation: EditorSyntaxInstallation
  private readonly viewInputs: EditorViewInputContributions
  private readonly inputSelection: InputSelectionController
  private readonly selectionRanges: SelectionRangeStore
  private configuredTheme: EditorTheme | null = null
  private readonly telemetry: EditorLifecycleLogger
  /** The width a host named, which no document may contradict. */
  private configuredTabSize: number
  private detectIndentation: boolean
  /** The width in effect: the host's when it named one, otherwise the loaded document's own. */
  private tabSize: number
  private tabMovesFocus: boolean
  private readonly announcer: EditorAnnouncer
  private disposed = false

  private get textSnapshot(): TextSnapshot {
    return this.document.textSnapshot
  }

  private get session(): DocumentSession | null {
    return this.document.session
  }

  private get sessionOptions(): EditorSessionOptions {
    return this.document.sessionOptions
  }

  private get documentId(): string | null {
    return this.document.documentId
  }

  private get documentMode(): EditorDocumentMode {
    return this.document.documentMode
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
    this.options = options
    this.pendingWordWrapOverride = options.wordWrap
    this.configuredTabSize = normalizeTabSize(options.tabSize)
    this.detectIndentation = options.detectIndentation ?? true
    this.tabSize = this.configuredTabSize
    this.tabMovesFocus = options.tabMovesFocus ?? false
    // On the host's container rather than on the scrolling element: everything under that element is
    // layers the view mounts and measures, and what the editor has to say is none of the document.
    this.announcer = new EditorAnnouncer(container)
    this.configuredTheme = options.theme ?? null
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
      defaultDocumentMode: options.documentMode,
      defaultEditability: options.editability,
      highlightPrefix: this.highlightPrefix,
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
        syncViewEditability: () => this.syncViewEditability(),
        acceptReconcile: () => this.inputSelection.acceptReconcile(),
      },
    )
    this.telemetry = new EditorLifecycleLogger(this.pluginHost, this.document, this.highlightPrefix)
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
      tabSize: this.tabSize,
      textMetrics: options.textMetrics,
      theme: this.configuredTheme,
      inputRoute: options.inputRoute,
      inputLabel: options.inputLabel,
      inputKind: options.inputKind,
      scrollPastEnd: options.scrollPastEnd,
      workScheduler: this.workScheduler,
      onContentHeightChange: (height) => this.notifyContentHeight(height),
      wrap: options.wordWrap ?? false,
      wrapBreak: options.wordWrapBreak,
      onFoldToggle: (marker) => this.folds.handleFoldToggle(marker),
      onViewportChange: () => this.viewportSyntax.handleViewportChange(),
      onViewportScroll: this.handleViewportScroll,
      selectionHighlightName: `${this.highlightPrefix}-selection`,
    })
    this.presentation = new EditorPresentation(this.document, this.view, options, {
      isDisposed: () => this.disposed,
      paintSupport: () => this.getFeature(EDITOR_PAINT_SNAPSHOT_FEATURE),
      syntax: () => this.syntax,
      capture: () => this.paintCapture,
      contributions: () => this.viewContributions,
      syncViewEditability: () => this.syncViewEditability(),
      publishSyntaxDisplayDemand: () => this.viewportSyntax.publishSyntaxDisplayDemand(),
      flushFallbackFoldProjection: () => this.folds.flushFallbackFoldProjection(),
      applyScrollPosition: (position) => this.applyScrollPosition(position),
      syncDomSelection: () => this.inputSelection.syncDomSelection(),
      remeasureTextMetrics: () => this.remeasureTextMetrics(),
      log: (event) => this.log(event),
    })
    this.viewportSyntax = new EditorViewportSyntax(
      this.document,
      this.view,
      this.presentation,
      () => this.syntaxInstallation,
      this.telemetry,
      () => this.notifyViewContributions('viewport', null),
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
    this.folds = new EditorFolds(
      this.view,
      this.document,
      this.projections.registry,
      this.telemetry,
      this.announcer,
      this.secondaryWork,
      options.folding ?? true,
      {
        preparingDocument: () => this.presentation.preparing,
        syntax: () => this.syntax,
        selections: () => this.inputSelection.resolveViewSelections(),
        tabSize: () => this.tabSize,
        isDisposed: () => this.disposed,
        loggingEnabled: () => this.pluginHost.hasLoggers(),
        layoutChanged: () => this.notifyViewContributions('layout', null),
        projectionSource: () => this.projections.currentDisplayProjectionSource(),
        setSelections: (selections, timingName, revealOffset) =>
          this.applyRequestedSelections(selections, timingName, revealOffset),
        runInOperation: (run) => this.runInOperation(run),
      },
    )
    this.el = this.view.scrollElement
    this.view.setSuspiciousCharacters(
      normalizeSuspiciousCharactersOptions(options.suspiciousCharacters),
    )
    this.environmentRegistrations.add(
      observeBrowserTextMetricsInvalidation(this.el, () => this.remeasureTextMetrics()),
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
      getCurrentSessionDocumentId: () => this.currentSessionDocumentId(),
      getLanguageId: () => this.languageId,
      getSession: () => this.session,
      getVisibleSyntaxRange: () => this.viewportSyntax.visibleSyntaxRange(),
      getMountedSyntaxRange: () => this.viewportSyntax.syntaxRangeAroundMountedRows(0, 0),
      adoptTokens: (tokens) => {
        this.view.adoptTokens(tokens)
        this.notifyViewContributions('tokens', null)
      },
      clearSyntaxFolds: () => this.folds.clearSyntaxFolds(),
      setSyntaxFolds: (folds) => this.folds.setSyntaxFolds(folds),
      setSyntaxCaptures: (captures, records) => this.inline.setSyntaxCaptures(captures, records),
      needsSyntaxCaptures: () => this.inline.needsCaptures(),
      notifyChange: (change) => this.operations.notifySyntaxChange(change),
      notifyViewUpdate: () => this.notifyViewContributions('tokens', null),
      onInitialPaint: (event) => this.presentation.onInitialPaint(event),
      notifyThemeChanged: () => this.applyResolvedTheme(),
      log: (event) => this.telemetry.syntaxEvent(event),
    })
    this.renderer = new EditorDocumentRenderer(
      this.document,
      this.view,
      this.bufferBinding,
      this.folds,
      this.projections,
      this.syntaxInstallation,
      this.telemetry,
      () => this.notifyViewContributions('content', null),
    )
    this.pluginHost.setPlugins(options.plugins ?? [])
    // Read per press rather than copied: outdent, backspace-through-indentation and the indentation
    // a line break copies all have to measure in the width the open document actually uses, and that
    // is only known once one has been loaded.
    const effectiveTabSize = (): number => this.tabSize
    const tabMovesFocus = (): boolean => this.tabMovesFocus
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
      getSessionOptions: () => this.sessionOptions,
      getPasteHandlers: () =>
        this.capabilities.languageFeatures.ordered(EDITOR_PASTE_HANDLER, this.languageId),
      getSyntaxTokens: () => this.syntax.copyTokens,
      getEditorTheme: () => this.resolvedTheme(),
      getTextSnapshot: () => this.getTextSnapshot(),
      canEditDocument: () => this.canEditDocument(),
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
      () => this.resolvedTheme(),
      () => this.tabSize,
    )
    this.operations = new EditorOperationController(
      this.document,
      this.view,
      this.inputSelection,
      this.syntaxInstallation,
      this.renderer,
      this.snapshots,
      this.inline,
      this.navigationHistory,
      this.decorations,
      this.transactions,
      this.secondaryWork,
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
    this.selectionRanges = new SelectionRangeStore({
      getSession: () => this.session,
      getLanguageId: () => this.languageId,
      getSyntaxFolds: () => this.folds.syntaxFoldProjection(),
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
      fold: (command) => this.folds.applyFoldCommand(command),
      inlineSuggest: (command, context) =>
        this.inputSelection.applyInlineSuggestCommand(command, context),
      selectAll: (context) => this.inputSelection.applySelectAllCommand(context),
      smartSelect: (direction) => this.selectionRanges.apply(direction),
      addNextOccurrence: (context) => this.inputSelection.applyAddNextOccurrenceCommand(context),
      clearSecondarySelections: (context) =>
        this.inputSelection.applyClearSecondarySelections(context),
      insertCursor: (direction, context) =>
        this.inputSelection.applyInsertCursorCommand(direction, context),
      selectExactOccurrences: (command, context) =>
        this.inputSelection.applySelectExactOccurrencesCommand(command, context),
      moveSelectionToNextOccurrence: (context) =>
        this.inputSelection.applyMoveSelectionToNextOccurrenceCommand(context),
      toggleWordWrap: () => {
        this.setWordWrap(!this.isWordWrapEnabled())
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
    if (this.syntax.providerTheme || this.syntax.theme) this.applyResolvedTheme()
    if (this.pluginHost.hasHighlighterProviders()) this.syntax.refreshHighlighterTheme()
    this.contributions = new EditorContributions(
      this.document,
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
    this.keymap = new EditorHotkeys({
      target: this.el,
      hotkeys: options.hotkeys,
      parent: options.hotkeysParent,
      readContext: () => this.readHotkeysContext(),
      commands: this.getCommandIds(),
      keymap: options.keymap,
      dispatch: (command, context) => this.dispatchCommand(command, context),
    })
    this.view.onReservedOverlayWidthChange((side) => this.notifyReservedWidth(side))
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
    this.paintCapture = new EditorPaintCapture(
      this.view,
      this.viewContributions,
      () => this.resolvedTheme(),
      () => this.projections.composedGutterContributions(),
    )
    this.pluginHost.setEvents({
      ...this.telemetry.pluginEvents(),
      onHighlighterProvidersChanged: () => this.syntax.reloadHighlighterAndSyntax(),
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
      onCapabilityContributionProviderAdded: (provider) =>
        this.contributions.capabilityContributions.add(provider),
      onCapabilityContributionProviderRemoved: (provider) =>
        this.contributions.capabilityContributions.remove(provider),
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
      onInlineReplacementProvidersChanged: () =>
        this.inline.handleInlineReplacementProvidersChanged(),
    })
    // After the host reports provider changes to this editor: an ambient plugin installed before
    // that would register its contributions into silence.
    this.ambientPlugins = new EditorAmbientPluginController(
      this.capabilities.languageFeatures,
      this.pluginHost,
      (ambient, error) =>
        this.telemetry.pluginFailure('editor.plugin.install_failed', ambient.demand.id, error, 0),
    )
    this.inputSelection.install()
    // Authors bind initialized text; saved paint must see every installed layer's identity.
    this.initializeDefaultText()
    for (const provider of this.pluginHost.getViewContributionProviders())
      this.contributions.addViewContributionProvider(provider)
    this.setSnapshot(options.snapshot ?? null, options.documentKey ?? null)
    this.setRangeDecorations(options.rangeDecorations ?? [])
    const mountDurationMs = nowMs() - mountStart
    recordEditorMountTiming(mountDurationMs)
    this.telemetry.mounted(mountDurationMs)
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
  captureSnapshot(options?: {
    readonly scope: 'viewport'
  }): ReturnType<EditorPresentation['captureViewportSnapshot']>
  captureSnapshot(options?: { readonly scope: 'viewport' | 'document' }) {
    return options?.scope === 'document'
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
    const lease = getDocumentMutationLeaseState(session.buffer)
    if (lease.isLeased) {
      throw createError({
        code: 'EDITOR_BUFFER_LEASED',
        status: 409,
        message: `${operation} cannot edit the buffer while another writer holds its lease`,
        why: 'A leased buffer refuses every edit until the lease is released.',
        fix: 'Wait for the lease holder to release the buffer, then edit again.',
        internal: { operation, sessionKind: 'buffer', leaseOwner: lease.ownerId },
      })
    }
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
      if (change.kind !== 'none')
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
    this.view.setWrapEnabled(enabled)
    const actual = this.isWordWrapEnabled()
    const logicalView = editorBufferSession(this.session)?.view
    logicalView?.setWordWrap(actual)
    if (this.wordWrapOwner === 'host') this.pendingWordWrapOverride = actual
    return actual
  }

  isWordWrapEnabled(): boolean {
    return this.view.isWrapEnabled()
  }

  private restoreViewWordWrap(): void {
    const logicalView = editorBufferSession(this.session)?.view
    if (!logicalView) {
      this.wordWrapOwner = 'host'
      return
    }
    const enabled =
      this.pendingWordWrapOverride ?? logicalView.getWordWrap() ?? this.isWordWrapEnabled()
    this.view.setWrapEnabled(enabled)
    logicalView.setWordWrap(this.isWordWrapEnabled())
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

  getInputElement(): HTMLElement {
    return this.view.inputElement
  }

  getKeymapContext(): EditorKeymapContext {
    return {
      ...this.viewInputs.contributedKeymapContext(),
      writable: this.canEditDocument(),
      hasSelection: this.inputSelection
        .resolveViewSelections()
        .some((selection) => selection.startOffset !== selection.endOffset),
      tabFocusMode: this.tabMovesFocus,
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
    const booleans = this.getKeymapContext()
    const identifiers = ['Editor'].concat(Object.keys(booleans).filter((key) => booleans[key]))
    const documentExtension = this.documentId?.match(/\.([^./]+)$/)?.[1]?.toLowerCase()
    const extension = this.options.keymapContext?.extension ?? documentExtension
    return {
      identifiers,
      values: { mode: this.options.keymapContext?.mode ?? 'full', ...(extension && { extension }) },
    }
  }

  isTabMovesFocusEnabled(): boolean {
    return this.tabMovesFocus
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

  setSyntaxFolds(folds: readonly FoldRange[]): void {
    this.folds.setSyntaxFolds(folds)
  }

  toggleFold(offset?: number): boolean {
    return this.folds.toggleFold(offset)
  }

  fold(offset?: number): boolean {
    return this.folds.fold(offset)
  }

  unfold(offset?: number): boolean {
    return this.folds.unfold(offset)
  }

  foldAll(): boolean {
    return this.folds.foldAll()
  }

  unfoldAll(): boolean {
    return this.folds.unfoldAll()
  }

  setText(text: string, options: EditorSetTextOptions = {}): void {
    this.runInOperation(() =>
      this.transactions.hold(() => {
        const transactionBefore = this.transactions.captureReplacement()
        const currentScrollPosition = this.getScrollPosition()
        const documentVersion = this.resetOwnedDocument(
          {
            ...options,
            text,
            documentMode: options.documentMode ?? this.documentMode,
          },
          {
            documentId: null,
            persistentIdentity: false,
            scrollPosition: preservedScrollPosition(currentScrollPosition, options.scrollPosition),
          },
          transactionBefore,
        )
        this.operations.notifyChange(null)
        this.operations.refreshSyntax(documentVersion, null)
        this.telemetry.documentEvent('setTextCount')
      }),
    )
  }

  syncText(text: string, options: EditorSetTextOptions = {}): void {
    this.runInOperation(() => {
      if (!this.document.matchesTextOptions(options)) {
        this.setText(text, options)
        return
      }
      const { tokens } = options
      if (tokens === undefined) return this.syncSessionText(text, options)
      // One render: the edit alone would paint the old tokens projected through it first.
      this.view.runAtomicRender(() => {
        this.syncSessionText(text, options)
        this.setTokens(tokens)
      })
    })
  }

  private syncSessionText(text: string, options: EditorSetTextOptions): void {
    if (!this.session) return

    const edit = syncTextEdit(this.session.getTextSnapshot(), text)
    if (edit.from === edit.to && edit.text.length === 0) return

    const scrollPosition = preservedScrollPosition(this.getScrollPosition(), options.scrollPosition)
    const change = this.session.applyEdits([edit], {
      history: 'skip',
    })
    if (change.kind === 'none') return

    this.bufferBinding.applySessionChange(change, 'editor.syncText', nowMs(), {
      syncDomSelection: false,
    })
    this.applyDocumentScrollPosition(scrollPosition)
    this.telemetry.documentEvent('syncedTextCount')
  }

  /**
   * Runs `run` as a single mutating pass. The caret is revealed and listeners are notified at
   * the end. Nested calls join the current pass.
   */
  runInOperation<T>(run: () => T): T {
    return this.operations.runInOperation(run)
  }

  /** Each logical edit, before view updates can coalesce it. The registration survives document swaps. */
  onDidTransaction(listener: (event: EditorTextTransaction) => void): EditorDisposable {
    if (this.disposed) return { dispose() {} }
    return this.contributionLifetime.claim(this.transactions.onDidTransaction(listener))
  }

  authorEdits(author: DocumentEditAuthor): EditorDisposable {
    this.ensureAnonymousSession()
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
      this.ensureAnonymousSession()
      if (!this.session) return
      const change = this.session.reconcile(base, batches, options)
      if (change.kind !== 'none')
        this.bufferBinding.applySessionChange(change, 'editor.reconcile', nowMs())
    })
  }

  edit(editOrEdits: EditorEditInput, options: EditorEditOptions = {}): void {
    this.runInOperation(() => {
      if (!this.canEditDocument()) return

      this.ensureAnonymousSession()
      if (!this.session) return

      const edits = normalizeEditorEditInput(editOrEdits)
      const change = this.session.applyEdits(edits, options)
      if (change.kind === 'none') return

      this.bufferBinding.applySessionChange(change, 'editor.edit', nowMs())
    })
  }

  openDocument(document: EditorOpenDocumentOptions): void {
    this.operations.runDocumentReplacement(() => {
      // Content loads can resolve after teardown (e.g. a StrictMode-unmounted
      // editor whose file fetch lands later). Opening then would start a syntax
      // session nothing ever disposes, leaking a parse tree in the worker.
      if (this.disposed) return

      this.bufferBinding.rotateDetachedHistory()
      const documentVersion = this.resetOwnedDocument(document, {
        documentId: document.documentId ?? null,
        persistentIdentity: true,
        scrollPosition: document.scrollPosition,
      })
      this.operations.notifyChange(null)
      this.operations.refreshSyntax(documentVersion, null)
      this.telemetry.documentEvent('openedCount')
    })
  }

  private ensureAnonymousSession(): void {
    if (this.session) return

    this.resetOwnedDocument(
      { text: '', languageId: null },
      {
        documentId: null,
        persistentIdentity: false,
        scrollPosition: DOCUMENT_START_SCROLL_POSITION,
      },
    )
  }

  clearDocument(): void {
    this.clear()
    this.operations.notifyChange(null)
  }

  /** Every selection as document offsets, primary first. */
  getSelections(): readonly EditorResolvedSelection[] {
    return this.inputSelection.resolveViewSelections()
  }

  getState(): EditorState {
    return this.snapshots.captureState()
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
    return this.session?.getTextSnapshot() ?? this.textSnapshot
  }

  focus(): void {
    this.view.focusInput()
  }

  setSelection(anchor: number, head = anchor, options?: EditorSetSelectionOptions): void {
    this.runInOperation(() => {
      this.applyRequestedSelection(anchor, head, 'editor.setSelection', options, true)
    })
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

  /**
   * Called when the editor's own scroll position changes, including after a programmatic move or
   * clamp. View contributions receive the visible viewport when an outside ancestor scrolls.
   */
  onDidScroll(listener: (position: Required<EditorScrollPosition>) => void): EditorDisposable {
    if (this.scrollListeners.size === 0) this.reportedScroll = this.getScrollPosition()
    this.scrollListeners.add(listener)
    return disposableOnce(() => this.scrollListeners.delete(listener))
  }

  /**
   * Called with the rows' total height in pixels whenever it changes: lines added or removed, wrap
   * reflowing, the font changing. A host that grows with its text sizes itself from this.
   */
  onDidChangeContentHeight(listener: (height: number) => void): EditorDisposable {
    this.contentHeightListeners.add(listener)
    return disposableOnce(() => this.contentHeightListeners.delete(listener))
  }

  getContentHeight(): number {
    return this.view.getContentHeight()
  }

  private notifyContentHeight(height: number): void {
    for (const listener of this.contentHeightListeners) {
      if (this.disposed) return
      listener(height)
    }
  }

  getScrollPosition(): Required<EditorScrollPosition> {
    if (this.view.isPageScrolled) return DOCUMENT_START_SCROLL_POSITION
    const provisional = this.view.provisionalScrollPosition
    if (provisional) return provisional
    const viewState = this.view.getState()
    return {
      top: viewState.scrollTop,
      left: viewState.scrollLeft,
    }
  }

  setScrollPosition(scrollPosition: EditorScrollPosition): void {
    this.applyScrollPosition(scrollPosition)
  }

  setTheme(theme: EditorTheme | null | undefined): void {
    const nextTheme = theme ?? null
    if (editorThemesEqual(this.configuredTheme, nextTheme)) return

    const replacementGeneration = this.syntax.beginThemeReplacement()
    this.configuredTheme = nextTheme
    this.applyResolvedTheme()
    const notified = this.syntax.completeThemeReplacement(replacementGeneration)
    if (!notified) this.notifyViewContributions('tokens', null)
    this.log({
      action: 'editor.theme.changed',
      level: 'info',
      theme: { configured: nextTheme !== null },
    })
  }

  setHiddenCharacters(mode: HiddenCharactersMode): void {
    this.view.setHiddenCharacters(mode)
    this.log({
      action: 'editor.rendering.hidden_characters_changed',
      level: 'info',
      rendering: { hiddenCharacters: mode },
    })
  }

  setSuspiciousCharacters(options: EditorOptions['suspiciousCharacters']): void {
    if (!this.view.setSuspiciousCharacters(normalizeSuspiciousCharactersOptions(options))) return

    this.log({
      action: 'editor.rendering.suspicious_characters_changed',
      level: 'info',
      rendering: { suspiciousCharacters: options ?? null },
    })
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
    if (!this.document.setEditability(editability)) return

    this.syncViewEditability()
    this.operations.notifyChange(null)
    this.log({
      action: 'editor.editability.changed',
      level: 'info',
      editability,
    })
  }

  setRangeDecorations(decorations: readonly EditorRangeDecoration[]): void {
    this.projections.setRangeDecorations(decorations)
  }

  setRowDecorations(decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>): void {
    this.projections.setRowDecorations(decorations)
  }

  setLineHeight(lineHeight: number): void {
    if (!this.view.setLineHeight(lineHeight)) return

    this.notifyViewContributions('layout', null)
    this.log({
      action: 'editor.layout.line_height_changed',
      level: 'info',
      layout: { lineHeight },
    })
  }

  /** Switch all gutter lanes between the viewport edge and the horizontally scrolling text. */
  setGutterScroll(mode: NonNullable<EditorOptions['gutterScroll']>): void {
    if (!this.view.setGutterScroll(mode)) return
    this.notifyViewContributions('layout', null)
    this.log({
      action: 'editor.layout.gutter_scroll_changed',
      level: 'info',
      layout: { gutterScroll: mode },
    })
  }

  /** Empty pixels before the first gutter lane; row decorations tint them. 0 removes the inset. */
  setGutterLeadingInset(inset: number): void {
    if (!this.view.setGutterLeadingInset(inset)) return

    this.notifyViewContributions('layout', null)
    this.log({
      action: 'editor.layout.gutter_leading_inset_changed',
      level: 'info',
      layout: { gutterLeadingInset: normalizeGutterLeadingInset(inset) },
    })
  }

  setRowGap(rowGap: number): void {
    if (!this.view.setRowGap(rowGap)) return

    this.notifyViewContributions('layout', null)
    this.log({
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
      ? guessedTabSize(this.getTextSnapshot(), configured)
      : configured
    // Indentation folds are measured in the width in effect.
    this.folds.scheduleFallbackFoldProjection()
    this.notifyViewContributions('layout', null)
    this.log({
      action: 'editor.layout.tab_size_changed',
      level: 'info',
      layout: { configuredTabSize: configured, tabSize: this.tabSize },
    })
  }

  setDetectIndentation(enabled: boolean): void {
    if (this.detectIndentation === enabled) return
    this.detectIndentation = enabled
    this.tabSize = enabled
      ? guessedTabSize(this.getTextSnapshot(), this.configuredTabSize)
      : this.configuredTabSize
    this.folds.scheduleFallbackFoldProjection()
    this.notifyViewContributions('layout', null)
  }

  setFolding(enabled: boolean): void {
    this.folds.setFolding(enabled)
  }

  /** Undefined hands the size back to the stylesheet. */
  setFontSize(fontSize: number | undefined): void {
    this.announceFontMetrics(this.view.setFontSize(fontSize), 'font_size')
  }

  /** A CSS `font-family` list; undefined hands the face back to the stylesheet. */
  setFontFamily(fontFamily: string | undefined): void {
    this.announceFontMetrics(this.view.setFontFamily(fontFamily), 'font_family')
  }

  private remeasureTextMetrics(): void {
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

    this.notifyViewContributions('layout', null)
    this.log({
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

    this.notifyViewContributions('layout', null)
    this.log({
      action: 'editor.layout.height_changed',
      level: 'info',
      layout: sizing,
    })
  }

  /** @deprecated Use `setHeight`. */
  setScrollMode(scrollMode: EditorOptions['scrollMode']): void {
    this.setHeight(editorSizing(undefined, undefined, scrollMode).height)
  }

  setTokenPainting(mode: EditorOptions['tokenPainting']): void {
    this.view.setTokenPainting(mode)
  }

  addPlugin(plugin: EditorPlugin): EditorDisposable {
    return this.pluginHost.addPlugin(plugin)
  }

  removePlugin(plugin: EditorPlugin): boolean {
    return this.pluginHost.removePlugin(plugin)
  }

  setPlugins(plugins: readonly EditorPlugin[]): void {
    this.pluginHost.setPlugins(plugins)
    this.log({
      action: 'editor.plugins.set',
      level: 'info',
      plugins: plugins.map((plugin) => plugin.name ?? 'anonymous'),
    })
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
    if (isEditorCommandId(command)) return editorCommandMutates(command) && !this.canEditDocument()
    const declared = this.pluginHost.getContributedCommands().find((entry) => entry.id === command)
    return declared?.mutates === true && !this.canEditDocument()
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

  attachSession(session: DocumentSession, options: EditorSessionOptions = {}): void {
    const analysis = options.analysis ?? options.preparedDocument?.analysis
    if (analysis && analysis.buffer !== editorBufferSession(session)?.buffer)
      throw new TypeError('Document analysis must reference the attached buffer')
    this.operations.runDocumentReplacement(() => {
      const savedScroll = this.presentation.prepareReplacement()
      if (!options.scrollPosition && savedScroll)
        options = { ...options, scrollPosition: savedScroll }
      const replacingDocument = this.session !== null
      this.bufferBinding.disposeBufferSubscriptions()
      const attachment = this.document.attachSession(session, options)
      this.restoreViewWordWrap()
      this.presentation.adoptDocument(attachment.documentVersion)
      this.bufferBinding.attachAnalysis(
        session,
        options.analysis ?? options.preparedDocument?.analysis,
      )
      this.bufferBinding.subscribeToBufferSession(session)
      const syntaxDocument = {
        analysis: this.bufferBinding.analysis,
        structuralConfigurationTag: options.structuralConfigurationTag,
        highlighterConfigurationTag: options.highlighterConfigurationTag,
        documentId: attachment.internalDocumentId,
        languageId: attachment.languageId,
        textSnapshot: attachment.textSnapshot,
        snapshot: attachment.session.getSnapshot(),
      }
      const { preparedDocument } = options
      if (preparedDocument) this.syntaxInstallation.install(preparedDocument.createSyntaxController)
      const prepared =
        preparedDocument?.borrow(
          this.syntax.preparedDocumentMatch(syntaxDocument, {
            configuredTabSize: this.configuredTabSize,
            tabSizePolicy: this.detectIndentation ? 'detect-indentation' : 'fixed',
            documentConfigurationTag: options.documentConfigurationTag ?? [],
            highlighterConfigurationTag: options.highlighterConfigurationTag ?? [],
            structuralConfigurationTag: options.structuralConfigurationTag ?? [],
          }),
        ) ?? null
      recordEditorPerformanceDiagnostic('editor.document.attach', {
        prepared: prepared !== null,
        structural: preparedTransferStage(prepared?.structural),
        highlighter: preparedTransferStage(prepared?.highlighter),
      })
      this.inline.invalidateCaptures()
      this.syntax.startDocument(syntaxDocument, prepared)
      this.telemetry.documentEvent('startedCount')
      this.syncViewEditability()
      if (prepared) this.adoptPreparedDocumentTabSize(prepared.tabSize)
      else this.adoptDocumentTabSize(attachment.textSnapshot)
      // Asked for before the text lands so the replacement renders the restored viewport directly.
      // Setting it afterwards drew the outgoing offset first and every row twice.
      this.view.requestScrollTop(options.scrollPosition?.top ?? DOCUMENT_START_SCROLL_POSITION.top)
      if (prepared) {
        this.view.runAtomicRender(() => {
          this.renderer.renderPreparedDocument(attachment.textSnapshot, prepared)
          this.syntax.adoptPreparedReadyResults(
            prepared,
            this.viewportSyntax.visibleSyntaxPrefetchRange(),
          )
        })
      } else {
        this.view.runAtomicRender(() => {
          this.renderer.renderContent(attachment.textSnapshot)
          this.syntax.adoptReadyAnalysis(this.viewportSyntax.visibleSyntaxPrefetchRange())
        })
      }
      // A host handing over its own session is replacing the document just as much as opening one is.
      if (replacingDocument) this.forgetOutgoingDocumentProjections()
      // Still applied: it settles the horizontal offset, and clamps the vertical one against the
      // rows that actually rendered. A match with the request above makes it a no-op.
      this.applyDocumentScrollPosition(options.scrollPosition)
      this.inputSelection.syncDomSelection()
      if (prepared) this.notifyViewContributions('content', null)
      this.notifyViewContributions('document', null)
      this.presentation.finishReplacement()
      this.operations.notifyChange(null)
      this.operations.refreshSyntax(attachment.documentVersion, null)
      this.telemetry.documentEvent('attachedCount')
    })
  }

  detachSession(): void {
    this.transactions.hold(() => {
      this.navigationHistory.clearJumps()
      this.folds.reset()
      this.bufferBinding.disposeBufferSubscriptions()
      this.syntax.clearDocument()
      this.bufferBinding.releaseAnalysis()
      this.document.detachSession()
      this.wordWrapOwner = 'host'
      this.inputSelection.clearSelectionHighlight()
      this.view.setEditable(false)
      this.telemetry.documentEvent('detachedCount')
    })
  }

  clear(): void {
    this.transactions.hold(() => {
      this.navigationHistory.clearJumps()
      this.presentation.clear()
      this.bufferBinding.rotateDetachedHistory()
      this.bufferBinding.disposeBufferSubscriptions()
      this.document.clear()
      this.wordWrapOwner = 'host'
      this.syntax.clearDocument()
      this.bufferBinding.releaseAnalysis()
      this.inputSelection.clearSelectionHighlight()
      this.forgetOutgoingDocumentProjections()
      this.view.setEditable(false)
      this.renderer.renderContent('')
      this.applyDocumentScrollPosition()
      this.notifyViewContributions('clear', null)
      this.telemetry.documentEvent('clearedCount')
    })
  }

  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.overlayReservationFrame?.cancel()
    this.overlayReservationFrame = null
    this.pendingOverlayWidths.clear()
    this.transactions.dispose()
    this.navigationHistory.clearJumps()
    this.presentation.dispose()
    this.telemetry.beginDisposal()
    this.environmentRegistrations.dispose()
    this.secondaryWork.dispose()
    this.folds.reset()
    this.projections.registry.clear()
    this.inputSelection.dispose()
    this.viewContributions.dispose()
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
      this.ambientPlugins.dispose()
      this.pluginHost.dispose()
    } finally {
      try {
        this.view.dispose()
      } finally {
        if (this.ownsWorkScheduler) this.workScheduler.dispose()
      }
    }
  }

  private resetOwnedDocument(
    document: EditorOpenDocumentOptions,
    options: ResetOwnedDocumentOptions,
    transactionBefore?: ReplacementTransactionBefore,
  ): number {
    const savedScroll = this.presentation.prepareReplacement()
    if (!options.scrollPosition && savedScroll)
      options = { ...options, scrollPosition: savedScroll }
    // Asked before the swap, because afterwards there is a document either way. An owner that
    // registered ranges before the editor ever held one meant them for the document it was waiting
    // for, and that document is the one arriving here.
    const replacingDocument = this.session !== null
    this.bufferBinding.disposeBufferSubscriptions()
    const attachment = this.document.resetOwnedDocument(document, options)
    const transaction = this.transactions.queueReplacement(
      transactionBefore,
      attachment.session,
      attachment.text,
    )
    this.wordWrapOwner = 'host'
    editorBufferSession(attachment.session)?.view.setWordWrap(this.isWordWrapEnabled())
    this.bufferBinding.attachAnalysis(attachment.session)
    this.bufferBinding.subscribeToBufferSession(attachment.session)
    this.presentation.adoptDocument(attachment.documentVersion)
    this.inline.invalidateCaptures()
    this.syntax.startDocument({
      analysis: this.bufferBinding.analysis,
      documentId: attachment.internalDocumentId,
      languageId: attachment.languageId,
      textSnapshot: attachment.textSnapshot,
      snapshot: attachment.session.getSnapshot(),
    })
    this.telemetry.documentEvent('startedCount')
    this.syncViewEditability()
    this.adoptDocumentTabSize(attachment.textSnapshot)
    // Asked for before the text lands, so the replacement renders the restored viewport directly.
    this.view.requestScrollTop(options.scrollPosition?.top ?? DOCUMENT_START_SCROLL_POSITION.top)
    this.renderer.renderContent(
      attachment.textSnapshot,
      document.tokens !== undefined ? toEditorTokenStore(document.tokens) : undefined,
    )
    // After the text is in, so what is rebuilt here is measured against the document that arrived.
    if (replacingDocument) this.forgetOutgoingDocumentProjections()
    this.projections.applyRangeDecorations()
    this.applyDocumentScrollPosition(options.scrollPosition)
    this.inputSelection.syncDomSelection()
    this.notifyViewContributions('document', null)
    this.presentation.finishReplacement()
    transaction?.()
    return attachment.documentVersion
  }

  /**
   * Lets go of what the document being replaced was the only thing giving meaning to.
   *
   * A replacement is not an edit, so nothing carries these across it the way the flush carries a
   * decoration through a keystroke. A range registered over the old text would be redrawn across
   * whatever characters now sit at those offsets, and would then keep being carried by every later
   * edit; an editor walked through a hundred files would never shed the ranges of the ninety-nine
   * behind it. A suggestion is the same story with a shorter fuse: the view only refuses a map
   * describing text of another length, so a replacement of the same length paints the old
   * document's ghost text into the new one.
   *
   * The owners hear about the new document immediately after this and restate whatever still
   * applies to it, which is the only account of it that can be right.
   */
  private forgetOutgoingDocumentProjections(): void {
    this.decorations.clear()
    this.setInlineSuggestion(null)
  }

  /**
   * Takes the newly loaded document's indentation width as the one in effect.
   *
   * Without detection every editor would measure every file in the configured width, which is wrong
   * for all but the files that happen to use it. The guess reads a bounded sample of lines, so
   * opening a large file does not scan it.
   */
  private adoptDocumentTabSize(source: TextSnapshot): void {
    if (!this.detectIndentation) return

    this.tabSize = guessedTabSize(source, this.configuredTabSize)
  }

  private adoptPreparedDocumentTabSize(tabSize: number): void {
    if (!this.detectIndentation) return

    this.tabSize = tabSize
  }

  private initializeDefaultText(): void {
    if (this.options.defaultText === undefined) return

    this.resetOwnedDocument(
      {
        text: this.options.defaultText,
        documentMode: normalizeEditorDocumentMode(this.options.documentMode),
        languageId: null,
      },
      {
        documentId: null,
        persistentIdentity: false,
        scrollPosition: DOCUMENT_START_SCROLL_POSITION,
      },
    )
  }

  private applyDocumentScrollPosition(scrollPosition?: EditorScrollPosition): void {
    this.applyScrollPosition({
      top: scrollPosition?.top ?? DOCUMENT_START_SCROLL_POSITION.top,
      left: scrollPosition?.left ?? DOCUMENT_START_SCROLL_POSITION.left,
    })
  }

  private applyScrollPosition(scrollPosition: EditorScrollPosition): void {
    if (this.view.isPageScrolled) return
    if (this.presentation.deferScroll(scrollPosition)) return
    const viewState = this.view.getState()
    const scrollTop = normalizeScrollOffset(
      scrollPosition.top,
      viewState.scrollTop,
      viewState.scrollHeight - viewState.viewportHeight,
    )
    const scrollLeft = normalizeScrollOffset(
      scrollPosition.left,
      viewState.scrollLeft,
      viewState.scrollWidth - viewState.viewportWidth,
    )
    if (scrollTop === viewState.scrollTop && scrollLeft === viewState.scrollLeft) return

    // Both axes first: the element's scrollTop setter is the virtualizer's, and on its own it would
    // publish a position with the old scrollLeft to anything following the scroll.
    this.view.setScrollMetrics(
      scrollTop,
      viewState.viewportHeight,
      viewState.viewportWidth,
      scrollLeft,
    )
    this.el.scrollTop = scrollTop
    this.el.scrollLeft = scrollLeft
  }

  private currentSessionDocumentId(): string {
    return this.document.currentSessionDocumentId()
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
      onDidTouchSelection: (listener) =>
        this.contributionLifetime.withClaims(claims, () =>
          this.inputSelection.onDidTouchSelection(listener),
        ),
      getTouchSelectionAnchor: () => this.inputSelection.touchSelectionAnchor(),
      getSelectedText: () => this.inputSelection.selectedText(),
      getInputCommandState: () => this.inputSelection.inputCommandState(),
      runInputCommand: (command) => this.inputSelection.runInputCommand(command),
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
      revealLine: (row) => this.view.scrollToRow(row),
      announce: (message) => this.announcer.status(message),
      focusEditor: () => this.focus(),
      setSelection: (anchor, head, timingName, options) =>
        this.applyRequestedSelection(anchor, head, timingName, options),
      setSelections: (selections, timingName, revealOffset) =>
        this.applyRequestedSelections(selections, timingName, revealOffset),
      reserveOverlayWidth: (side, width) => this.reserveOverlayWidth(side, width),
      getReservedOverlayWidth: (side) => this.view.reservedOverlayWidth(side),
      onDidChangeReservedOverlayWidth: (listener) =>
        this.contributionLifetime.withClaims(claims, () => this.addReservedWidthListener(listener)),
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

  private canEditDocument(): boolean {
    if (this.view.isProvisional) return false
    if (!this.document.canEditDocument()) return false
    const session = editorBufferSession(this.session)
    if (!session) return true
    return !getDocumentMutationLeaseState(session.buffer).isLeased
  }

  private syncViewEditability(): void {
    const editable = this.canEditDocument()
    this.view.setEditable(editable)
    this.inputSelection.syncNativeInputHandlers(editable)
  }

  private readonly scrollListeners = new Set<(position: Required<EditorScrollPosition>) => void>()
  private readonly contentHeightListeners = new Set<(height: number) => void>()
  private reportedScroll: Required<EditorScrollPosition> | null = null

  private reportScroll(): void {
    if (this.scrollListeners.size === 0) return
    const { top, left } = this.getScrollPosition()
    const reported = this.reportedScroll
    if (reported?.top === top && reported.left === left) return

    this.reportedScroll = { top, left }
    for (const listener of [...this.scrollListeners]) this.deliverScroll(listener, { top, left })
  }

  private deliverScroll(
    listener: (position: Required<EditorScrollPosition>) => void,
    position: Required<EditorScrollPosition>,
  ): void {
    try {
      listener(position)
    } catch (error) {
      this.log({
        action: 'editor.scroll_listener_failed',
        level: 'error',
        error: editorLogError(error),
      })
    }
  }

  private readonly reservedWidthListeners = new Set<(side: EditorOverlaySide) => void>()
  private readonly pendingReservedWidthSides: EditorOverlaySide[] = []
  private notifyingReservedWidth = false

  private addReservedWidthListener(listener: (side: EditorOverlaySide) => void): EditorDisposable {
    this.reservedWidthListeners.add(listener)
    return this.contributionLifetime.claim(
      disposableOnce(() => this.reservedWidthListeners.delete(listener)),
    )
  }

  // A change made by a listener queues behind the one being delivered; nothing is dropped.
  private notifyReservedWidth(side: EditorOverlaySide): void {
    this.pendingReservedWidthSides.push(side)
    if (this.notifyingReservedWidth) return

    this.notifyingReservedWidth = true
    try {
      for (let next = this.pendingReservedWidthSides.shift(); next;) {
        this.deliverReservedWidth(next)
        next = this.pendingReservedWidthSides.shift()
      }
    } finally {
      this.notifyingReservedWidth = false
    }
  }

  private deliverReservedWidth(side: EditorOverlaySide): void {
    for (const listener of [...this.reservedWidthListeners]) {
      try {
        listener(side)
      } catch (error) {
        this.telemetry.contributionFailure('view', 'reserved-width', error)
      }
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

  private reserveOverlayWidth(side: EditorOverlaySide, width: number): void {
    if (this.disposed) return
    if (this.remeasuringFace) {
      // Font metrics must reach rows before paint. Only the padding that resizes the observed
      // ancestor waits until its descendant font probe's ResizeObserver delivery has finished.
      this.pendingOverlayWidths.set(side, width)
      this.overlayReservationFrame ??= scheduleFrame(
        this.applyOverlayReservations,
        this.el.ownerDocument.defaultView ?? undefined,
      )
      return
    }

    this.pendingOverlayWidths.delete(side)
    if (this.pendingOverlayWidths.size === 0) {
      this.overlayReservationFrame?.cancel()
      this.overlayReservationFrame = null
    }
    if (!this.view.reserveOverlayWidth(side, width)) return

    this.notifyViewContributions('layout', null)
  }

  private readonly applyOverlayReservations = (): void => {
    this.overlayReservationFrame = null
    for (const [side, width] of Array.from(this.pendingOverlayWidths)) {
      if (!Object.is(this.pendingOverlayWidths.get(side), width)) continue
      this.reserveOverlayWidth(side, width)
    }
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
    this.viewportSyntax?.publishSyntaxDisplayDemand()
    if (this.presentation?.committing || this.view.isProvisional) return
    this.reportScroll()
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
    this.folds.revealFoldedOffset(head)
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
    if (primary) this.folds.revealFoldedOffset(primary.head)
    this.inputSelection.applyFindSelections(selections, timingName, revealOffset, lastAddedIndex)
  }

  private applyResolvedTheme(): void {
    this.view.setTheme(this.resolvedTheme())
    if (this.viewContributions) this.presentation.invalidateIncompatibleSnapshot()
  }

  private resolvedTheme(): EditorTheme | null {
    return mergeEditorThemes(this.syntax.providerTheme, this.syntax.theme, this.configuredTheme)
  }
}

function preparedTransferStage(
  transfer: { readonly readyResult: unknown } | null | undefined,
): 'absent' | 'pending' | 'ready' {
  if (!transfer) return 'absent'
  return transfer.readyResult ? 'ready' : 'pending'
}
