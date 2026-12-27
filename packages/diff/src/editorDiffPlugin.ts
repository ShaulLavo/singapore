import {
  type Editor,
  type EditorPlugin,
  type EditorViewScope,
  textInput,
  themeInput,
  tokensInput,
} from '@singapore-editor/dom'
import type { DocumentSyncPoint, EditorTokenStore, TextReadSnapshot } from '@singapore-editor/core'

import { createDiffPaneRows, diffSourceOffsets, type DiffSourceOffsets } from './browserProjection'
import type {
  DiffLiveSource,
  DiffOptions,
  DiffPaneOptions,
  DiffPaneSide,
  DiffPatchSource,
  DiffPlugin,
  DiffProjection,
  DiffSnapshotSource,
  DiffSource,
  DiffSplitLayout,
} from './browserTypes'
import { DiffPane } from './diffPane'
import { splitTextLines } from './lines'
import {
  createCompactModifiedPaneRows,
  createCompactOriginalPaneRows,
  createLazyLiveDiffFile,
  shiftLiveHunksForEdits,
  type OriginalTextIndex,
} from './liveCompact'
import type { LiveDiffHunksResult } from './liveDiffProtocol'
import {
  LiveDiffWorkerClient,
  type LiveDiffSettledEvent,
  type LiveDiffSyncBridge,
} from './liveDiffWorkerClient'
import { createTextDiff } from './model'
import { equalizeRows } from './liveProjection'
import {
  createDiffProjectionController,
  type DiffProjectionController,
} from './projectionController'
import { createDiffRegionStore, sameRegionFile, type DiffRegionStore } from './regions'
import { mountDiffSplit, type MountedDiffSplit } from './splitLayout'
import { DiffSide, type DiffFile } from './types'

export const DIFF_PLUGIN_NAME = 'singapore.diff'

const configureDiff = Symbol('configure diff')

/** One inert plugin definition for one diff editor. */
export function createDiffPlugin(options: DiffOptions): DiffPlugin {
  const diff = new DiffRuntime(options)
  const configure = (next: DiffOptions) => diff.configure(next)
  const plugin: DiffPlugin & { [configureDiff](next: DiffOptions): boolean } = {
    ...diff.plugin(),
    [configureDiff]: configure,
    configure,
    get originalEditor() {
      return diff.originalEditor
    },
    getPaneProjection: (side) => diff.getPaneProjection(side),
    getProjection: () => diff.projection,
    toggleRegion: (key) => diff.toggleRegion(key),
    whenSettled: () => diff.whenSettled(),
  }
  return plugin
}

export function updateDiffPlugin(active: EditorPlugin, options: DiffOptions): boolean {
  if (!(configureDiff in active) || typeof active[configureDiff] !== 'function') return false
  return active[configureDiff](options) === true
}

type SnapshotModel = {
  readonly file: DiffFile
  readonly offsets: DiffSourceOffsets
  readonly controller: DiffProjectionController
}

type SnapshotPreparationFailure = {
  readonly file: DiffFile
  readonly regions: DiffRegionStore
  readonly error: unknown
  attempts: number
}

type LivePublishedState = {
  readonly file: DiffFile
  readonly result: LiveDiffHunksResult
  readonly originalIndex: OriginalTextIndex
  readonly point: DocumentSyncPoint | null
  readonly snapshot: TextReadSnapshot
}

type LiveOriginalKey = {
  readonly original: string
  readonly path: string
  readonly languageId: string | null | undefined
}

class DiffRuntime {
  private readonly defaultRegions = createDiffRegionStore()
  private scope: EditorViewScope | null = null
  private controller: DiffProjectionController | null = null
  private file: DiffFile | null = null
  private offsets: DiffSourceOffsets | null = null
  private liveSnapshot: TextReadSnapshot | null = null
  private liveDispatchedSnapshot: TextReadSnapshot | null = null
  private livePublished: LivePublishedState | null = null
  private liveVisualResult: LiveDiffHunksResult | null = null
  private liveVisualSnapshot: TextReadSnapshot | null = null
  private liveVisualFile: DiffFile | null = null
  private liveVisualOriginalIndex: OriginalTextIndex | null = null
  private liveAwaitingWorker = false
  private liveClient: LiveDiffWorkerClient | null = null
  private liveTokens: EditorTokenStore | undefined
  private originalSyntaxFile: DiffFile | null = null
  private originalSyntaxKey: LiveOriginalKey | null = null
  private split: MountedDiffSplit | null = null
  private originalPane: DiffPane | null = null
  private readonly primary = new DiffPane(
    (key) => this.toggleRegion(key),
    () => this.requestPublication(),
  )
  private rendering = false
  private updating = false
  private pendingOptions: DiffOptions | null = null
  private renderPending = false
  private publishPending = false
  private rowsReady = false
  private announcedSplit: MountedDiffSplit | null = null
  private readonly paneClosures: (() => void)[] = []
  private updateFailure: { readonly error: unknown } | undefined
  private readonly rejectedSnapshots: SnapshotPreparationFailure[] = []
  projection: DiffProjection | null = null

  constructor(private options: DiffOptions) {}

  get originalEditor(): Editor | null {
    return this.split?.original ?? null
  }

  plugin(): EditorPlugin {
    return this.primary.plugin(DIFF_PLUGIN_NAME, (scope) => this.mount(scope))
  }

  getPaneProjection(side: DiffPaneSide) {
    return this.projection?.[side] ?? null
  }

  toggleRegion(key: string): void {
    if (!this.controller) return
    const row = this.projection?.modified.rows.find((candidate) => candidate.expandKey === key)
    if (row?.expandable) this.regions.toggleRegion(key)
  }

  whenSettled(): Promise<void> {
    return this.liveClient?.whenSettled() ?? Promise.resolve()
  }

  configure(options: DiffOptions): boolean {
    if ((this.options.source.kind === 'live') !== (options.source.kind === 'live')) return false
    this.pendingOptions = options
    this.flushUpdates(true)
    return true
  }

  private applyOptions(options: DiffOptions): void {
    const previous = this.options
    const scope = this.scope
    if (!scope) {
      this.options = options
      return
    }

    const sourceChanged = !sameSource(previous.source, options.source)
    const regionsChanged = options.source.kind !== 'live' && previous.regions !== options.regions
    const layoutChanged = !sameLayout(previous.splitLayout, options.splitLayout)
    const modeChanged = (previous.mode ?? 'unified') !== (options.mode ?? 'unified')
    const syntaxChanged = !sameSyntax(previous, options)
    const snapshot = this.prepareSnapshot(options, sourceChanged, regionsChanged)
    if (scope !== this.scope) {
      snapshot?.controller.dispose()
      return
    }

    this.options = options
    if (
      sourceChanged ||
      snapshot ||
      modeChanged ||
      layoutChanged ||
      syntaxChanged ||
      !this.rowsReady
    ) {
      this.rowsReady = false
      this.renderPending = true
    }
    if (sourceChanged) {
      this.liveSnapshot = null
      this.liveDispatchedSnapshot = null
      this.livePublished = null
      this.liveVisualResult = null
      this.liveVisualSnapshot = null
      this.liveVisualFile = null
      this.liveVisualOriginalIndex = null
      this.liveAwaitingWorker = false
    }
    if (snapshot) this.attemptUpdate(() => this.adoptSnapshot(snapshot))
    if (modeChanged || layoutChanged) this.closeSplit(previous.splitLayout)
  }

  private get mode() {
    return this.options.mode ?? 'unified'
  }

  private get regions(): DiffRegionStore {
    return this.options.regions ?? this.defaultRegions
  }

  private mount(scope: EditorViewScope): void {
    this.scope = scope
    scope.onDispose(() => this.unmount())
    if (this.options.source.kind !== 'live') scope.requireReadOnly()
    this.render()
    if (this.scope !== scope || !scope.view.scrollElement.parentNode) return

    scope.watch(textInput, (snapshot) => this.handleText(snapshot))
    scope.watch(tokensInput, (tokens) => {
      if (this.options.source.kind !== 'live') return
      this.liveTokens = tokens
      this.requestPublication()
    })
    scope.watch(themeInput, (theme) => {
      if (!this.options.splitLayout?.paneOptions?.original?.theme)
        this.split?.original.setTheme(theme)
    })
  }

  private unmount(): void {
    const controller = this.controller
    const liveClient = this.liveClient
    this.scope = null
    this.projection = null
    this.rowsReady = false
    this.controller = null
    this.liveClient = null
    this.file = null
    this.offsets = null
    this.liveSnapshot = null
    this.liveDispatchedSnapshot = null
    this.livePublished = null
    this.liveVisualResult = null
    this.liveVisualSnapshot = null
    this.liveVisualFile = null
    this.liveVisualOriginalIndex = null
    this.liveAwaitingWorker = false
    this.liveTokens = undefined
    this.originalSyntaxFile = null
    this.originalSyntaxKey = null
    try {
      this.closeSplit(this.options.splitLayout)
    } finally {
      liveClient?.dispose()
      controller?.dispose()
      this.requestPublication()
    }
  }

  private handleText(snapshot: TextReadSnapshot): void {
    if (!this.scope) return
    if (this.options.source.kind !== 'live') {
      if (!this.rendering && !this.primary.hasRenderedText(snapshot)) this.render()
      return
    }
    if (this.liveDispatchedSnapshot !== snapshot) this.render()
  }

  private liveTextChanged(): boolean {
    return (
      this.options.source.kind === 'live' &&
      this.scope !== null &&
      this.liveDispatchedSnapshot !== this.scope.editor.getTextSnapshot()
    )
  }

  private currentSyncPoint(): DocumentSyncPoint | null {
    return this.primary.getDecorationContext()?.getDocumentSyncPoint() ?? null
  }

  private readonly liveSyncBridge: LiveDiffSyncBridge = {
    getSyncPoint: () => this.currentSyncPoint(),
    getTextSnapshot: () => this.scope?.editor.getTextSnapshot() ?? null,
    changesBetween: (base, target) =>
      this.primary.getDecorationContext()?.changesBetweenDocumentSyncPoints(base, target, null) ??
      null,
  }

  private ensureLiveClient(): LiveDiffWorkerClient {
    if (this.liveClient) return this.liveClient
    this.liveClient = new LiveDiffWorkerClient({
      onResult: (event) => this.handleLiveWorkerResult(event),
      onError: (error) => {
        this.scope?.view.log({
          action: 'editor.diff.live_worker_failed',
          level: 'error',
          error: { message: diffUpdateErrorMessage(error) },
        })
      },
    })
    return this.liveClient
  }

  private handleLiveWorkerResult(event: LiveDiffSettledEvent): void {
    const scope = this.scope
    if (!scope || this.options.source.kind !== 'live') return
    if (scope.editor.getTextSnapshot() !== event.targetSnapshot) return
    this.liveTokens = scope.read(tokensInput)
    this.applySettledLiveResult(this.options.source, event)
    this.render()
  }

  private applySettledLiveResult(source: DiffLiveSource, event: LiveDiffSettledEvent): void {
    const file = createLazyLiveDiffFile(source, event.targetSnapshot, event.result)
    this.liveSnapshot = event.targetSnapshot
    this.liveDispatchedSnapshot = event.targetSnapshot
    this.livePublished = {
      file,
      result: event.result,
      originalIndex: event.originalIndex,
      point: event.targetPoint,
      snapshot: event.targetSnapshot,
    }
    this.liveVisualResult = event.result
    this.liveVisualSnapshot = event.targetSnapshot
    this.liveVisualFile = file
    this.liveVisualOriginalIndex = event.originalIndex
    this.liveAwaitingWorker = false
    this.file = file
    this.offsets = null
    this.updateOriginalSyntaxFile(source, file)
  }

  private updateOriginalSyntaxFile(source: DiffLiveSource, file: DiffFile): void {
    const nextKey: LiveOriginalKey = {
      original: source.original,
      path: source.path ?? '',
      languageId: source.languageId,
    }
    if (
      this.originalSyntaxFile &&
      this.originalSyntaxKey &&
      this.originalSyntaxKey.original === nextKey.original &&
      this.originalSyntaxKey.path === nextKey.path &&
      this.originalSyntaxKey.languageId === nextKey.languageId
    ) {
      return
    }
    this.originalSyntaxKey = nextKey
    this.originalSyntaxFile = file
  }

  private updateFile(scope: EditorViewScope): void {
    const { source } = this.options
    if (source.kind === 'live') {
      this.updateLiveFile(scope, source)
      return
    }

    const snapshot = this.prepareSnapshot(this.options, false, false)
    if (!snapshot) return
    if (scope !== this.scope) return snapshot.controller.dispose()
    this.adoptSnapshot(snapshot)
  }

  private updateLiveFile(scope: EditorViewScope, source: DiffLiveSource): void {
    const snapshot = scope.editor.getTextSnapshot()
    if (this.liveDispatchedSnapshot === snapshot && this.liveVisualResult !== null) return
    const point = this.currentSyncPoint()
    this.liveDispatchedSnapshot = snapshot
    this.liveTokens = scope.read(tokensInput)
    const client = this.ensureLiveClient()
    const syncEvent = client.request(
      source.original,
      source.path ?? '',
      point,
      snapshot,
      this.liveSyncBridge,
    )
    if (syncEvent !== null) {
      this.applySettledLiveResult(source, syncEvent)
      return
    }

    // Worker diff is in flight: shift published hunks locally for visual stability
    // without advancing publishedPoint or publishing stale mappings.
    this.liveAwaitingWorker = true
    const originalIndex = client.currentOriginalIndex
    const published = this.livePublished
    const pendingEdits =
      published && published.point !== null && point !== null
        ? (this.liveSyncBridge.changesBetween(published.point, point)?.edits ?? null)
        : null
    const visualResult =
      published && published.originalIndex === originalIndex && pendingEdits !== null
        ? shiftLiveHunksForEdits(published.result, published.snapshot, pendingEdits, snapshot)
        : emptyLiveResult(originalIndex, snapshot)
    const visualFile = createLazyLiveDiffFile(source, snapshot, visualResult)
    this.liveVisualResult = visualResult
    this.liveVisualSnapshot = snapshot
    this.liveVisualFile = visualFile
    this.liveVisualOriginalIndex = originalIndex
    this.updateOriginalSyntaxFile(source, visualFile)
  }

  private prepareSnapshot(
    { source, regions = this.defaultRegions }: DiffOptions,
    sourceChanged: boolean,
    regionsChanged: boolean,
  ): SnapshotModel | null {
    if (source.kind === 'live') return null
    if (this.file && !sourceChanged && !regionsChanged) return null
    const existing = sourceChanged ? null : this.file
    const file = existing ?? (source.kind === 'snapshot' ? snapshotFile(source) : patchFile(source))
    const offsets = diffSourceOffsets(file, source.kind === 'patch' ? source : undefined)
    const controller = this.trackSnapshot(file, regions)
    controller.onDidChange(() => this.render())
    return { file, offsets, controller }
  }

  private trackSnapshot(file: DiffFile, regions: DiffRegionStore): DiffProjectionController {
    const failure = this.rejectedSnapshots.find(
      (entry) => entry.regions === regions && sameRegionFile(entry.file, file),
    )
    if (failure && failure.attempts >= 2) throw failure.error

    try {
      return createDiffProjectionController(file, regions)
    } catch (error) {
      if (failure) failure.attempts += 1
      else this.rejectedSnapshots.push({ file, regions, error, attempts: 1 })
      throw error
    }
  }

  private adoptSnapshot({ file, offsets, controller }: SnapshotModel): void {
    const previous = this.controller
    this.file = file
    this.offsets = offsets
    this.controller = controller
    previous?.dispose()
  }

  private render(): void {
    this.renderPending = true
    this.flushUpdates()
  }

  private requestPublication(): void {
    if (this.rendering) return
    this.publishPending = true
    this.flushUpdates()
  }

  private flushUpdates(propagate = false): void {
    if (this.updating) return
    const scope = this.scope
    this.updating = true
    try {
      while (this.pendingOptions || this.renderPending || this.publishPending)
        this.attemptUpdate(() => this.applyNextUpdate())
    } finally {
      this.updating = false
      this.rejectedSnapshots.length = 0
    }
    const failure = this.updateFailure
    this.updateFailure = undefined
    if (!failure) return
    if (propagate) throw failure.error
    scope?.view.log({
      action: 'editor.diff.update_failed',
      level: 'error',
      error: { message: diffUpdateErrorMessage(failure.error) },
    })
  }

  private attemptUpdate(run: () => void): void {
    try {
      run()
    } catch (error) {
      this.updateFailure ??= { error }
    }
  }

  private applyNextUpdate(): void {
    const options = this.pendingOptions
    if (options) {
      this.pendingOptions = null
      this.applyOptions(options)
      return
    }
    if (this.renderPending) {
      this.renderPending = false
      this.renderCurrent()
      return
    }
    this.publishPending = false
    this.publishCurrent()
  }

  private renderCurrent(): void {
    const scope = this.scope
    if (!scope) return
    this.rowsReady = false
    this.updateFile(scope)
    if (scope !== this.scope) return
    if (this.options.source.kind === 'live') {
      if (
        !this.liveVisualResult ||
        !this.liveVisualSnapshot ||
        !this.liveVisualFile ||
        !this.liveVisualOriginalIndex
      )
        return
      this.rendering = true
      try {
        if (this.mode === 'split' && !this.split && !this.openSplit(scope)) return
        this.renderLivePanes(
          this.liveVisualFile,
          this.liveVisualResult,
          this.liveVisualSnapshot,
          this.liveVisualOriginalIndex,
        )
      } finally {
        this.rendering = false
      }
      if (scope !== this.scope) return
      if (!this.liveAwaitingWorker) {
        this.rowsReady = true
        this.publishPending = true
      } else if (this.split && this.split !== this.announcedSplit) {
        this.publishPending = true
      }
      return
    }
    if (!this.file || !this.offsets) return
    this.rendering = true
    try {
      if (this.mode === 'split' && !this.split && !this.openSplit(scope)) return
      this.renderPanes(this.file, this.offsets)
    } finally {
      this.rendering = false
    }
    if (scope !== this.scope) return
    this.rowsReady = true
    this.publishPending = true
  }

  private renderLivePanes(
    file: DiffFile,
    result: LiveDiffHunksResult,
    modifiedSnapshot: TextReadSnapshot,
    originalIndex: OriginalTextIndex,
  ): void {
    const options = this.options
    if (!this.originalPane) {
      this.primary.setRows(
        createCompactModifiedPaneRows(file, result, modifiedSnapshot, originalIndex, 'unified'),
        file,
        DiffSide.stacked,
        true,
        options,
      )
      return
    }

    this.originalPane.setRows(
      createCompactOriginalPaneRows(file, result, originalIndex),
      this.originalSyntaxFile ?? file,
      DiffSide.old,
      false,
      options,
    )
    this.primary.setRows(
      createCompactModifiedPaneRows(file, result, modifiedSnapshot, originalIndex, 'split'),
      file,
      DiffSide.new,
      true,
      options,
    )
    if (this.split) {
      const top = this.split.modified.getScrollPosition().top
      this.split.original.setScrollPosition({ top })
    }
  }

  private renderPanes(file: DiffFile, offsets: DiffSourceOffsets): void {
    const options = this.options
    if (!this.originalPane) {
      const rows = this.controller?.getStackedProjection().rows ?? []
      this.primary.setRows(
        createDiffPaneRows(file, offsets, rows, false),
        file,
        DiffSide.stacked,
        false,
        options,
      )
      return
    }

    const split = this.controller?.getSplitProjection()
    if (!split) return
    const [original, modified] = equalizeRows(split.leftRows, split.rightRows)
    this.originalPane.setRows(
      createDiffPaneRows(file, offsets, original, false),
      this.originalSyntaxFile ?? file,
      DiffSide.old,
      false,
      options,
    )
    this.primary.setRows(
      createDiffPaneRows(file, offsets, modified, false),
      file,
      DiffSide.new,
      false,
      options,
    )
    if (this.split) {
      const top = this.split.modified.getScrollPosition().top
      this.split.original.setScrollPosition({ top })
    }
  }

  private publishCurrent(): void {
    if (this.rowsReady && this.liveTextChanged()) {
      this.renderPending = true
      return
    }

    const changed = this.commitProjection()
    for (const close of this.paneClosures.splice(0)) this.attemptUpdate(close)
    if (this.rowsReady && this.liveTextChanged()) {
      this.renderPending = true
      return
    }
    if (changed && this.projection === changed)
      this.attemptUpdate(() => this.options.onProjectionChange?.(changed))

    const split = this.split
    const canAnnounceSplit = this.rowsReady || this.liveAwaitingWorker
    if (!canAnnounceSplit || !split || split === this.announcedSplit) return
    if (this.rowsReady && this.liveTextChanged()) {
      this.renderPending = true
      return
    }
    this.announcedSplit = split
    this.attemptUpdate(() => this.options.splitLayout?.onPaneStateChange?.(split))
  }

  private commitProjection(): DiffProjection | null {
    if (!this.rowsReady || !this.scope || !this.file) return null
    const modified = this.primary.projection(this.liveTokens)
    if (!modified) return null
    const original = this.originalPane?.projection() ?? null
    const previous = this.projection
    if (
      previous?.file === this.file &&
      previous.mode === this.mode &&
      previous.original === original &&
      previous.modified === modified
    )
      return null
    const projection = { file: this.file, mode: this.mode, original, modified }
    this.projection = projection
    return projection
  }

  private openSplit(scope: EditorViewScope): boolean {
    const original = new DiffPane(
      (key) => this.toggleRegion(key),
      () => this.requestPublication(),
    )
    const layout = this.options.splitLayout
    const split = mountDiffSplit(scope, original, layout, () => {
      if (this.scope !== scope) return false
      const pending = this.pendingOptions
      return !pending || (pending.mode === 'split' && sameLayout(layout, pending.splitLayout))
    })
    if (!split) return false

    this.split = split
    this.originalPane = original
    return true
  }

  private closeSplit(layout: DiffSplitLayout | undefined): void {
    const split = this.split
    if (!split) return
    this.split = null
    this.originalPane = null
    const notify = layout?.onPaneStateChange
    if (this.announcedSplit === split && notify) {
      this.paneClosures.push(() => notify(null))
      this.publishPending = true
    }
    this.announcedSplit = null
    split.dispose()
  }
}

function diffUpdateErrorMessage(error: unknown): string {
  try {
    return String(error)
  } catch {
    return 'Diff update threw an unprintable value'
  }
}

function snapshotFile(source: DiffSnapshotSource): DiffFile {
  const { original, modified, contextLines, path = '', languageId } = source
  return createTextDiff({
    oldFile: { path, text: original, languageId },
    newFile: { path, text: modified, languageId },
    contextLines,
  })
}

function patchFile(source: DiffPatchSource): DiffFile {
  const { file, originalText, modifiedText } = source
  if (originalText === undefined && modifiedText === undefined) return file
  return {
    ...file,
    oldLines: originalText === undefined ? file.oldLines : splitTextLines(originalText),
    newLines: modifiedText === undefined ? file.newLines : splitTextLines(modifiedText),
    isPartial: file.isPartial && (originalText === undefined || modifiedText === undefined),
  }
}

function emptyLiveResult(
  originalIndex: OriginalTextIndex,
  snapshot: TextReadSnapshot,
): LiveDiffHunksResult {
  const modifiedEndsWithNewline =
    snapshot.length > 0 && snapshot.readRange(snapshot.length - 1, snapshot.length) === '\n'
  return {
    originalLineCount: originalIndex.normalized.lineCount,
    originalEndsWithNewline: originalIndex.normalized.endsWithNewline,
    modifiedLineCount: snapshot.length === 0 ? 0 : snapshot.lineCount,
    modifiedEndsWithNewline,
    hunks: [],
    changeType: 'change',
  }
}

function sameSource(left: DiffSource, right: DiffSource): boolean {
  if (left === right) return true
  if (left.kind === 'patch' && right.kind === 'patch')
    return (
      left.file === right.file &&
      left.originalText === right.originalText &&
      left.modifiedText === right.modifiedText
    )
  if (left.kind === 'patch' || right.kind === 'patch' || left.kind !== right.kind) return false
  if (
    left.original !== right.original ||
    left.path !== right.path ||
    left.languageId !== right.languageId
  )
    return false
  if (left.kind === 'snapshot' && right.kind === 'snapshot')
    return left.modified === right.modified && left.contextLines === right.contextLines
  return true
}

function sameSyntax(left: DiffOptions, right: DiffOptions): boolean {
  return (
    left.syntaxHighlight === right.syntaxHighlight &&
    left.syntaxBackend?.kind === right.syntaxBackend?.kind &&
    left.syntaxBackend?.provider === right.syntaxBackend?.provider &&
    left.borrowPreparedSyntax === right.borrowPreparedSyntax
  )
}

function sameLayout(left?: DiffSplitLayout, right?: DiffSplitLayout): boolean {
  const original = left?.paneOptions?.original
  const nextOriginal = right?.paneOptions?.original
  return (
    left?.renderPanes === right?.renderPanes &&
    sameAppearance(original, nextOriginal) &&
    original?.inputLabel === nextOriginal?.inputLabel &&
    original?.gutterLeadingInset === nextOriginal?.gutterLeadingInset &&
    original?.hotkeys === nextOriginal?.hotkeys &&
    original?.hotkeysParent === nextOriginal?.hotkeysParent &&
    original?.keymap === nextOriginal?.keymap &&
    sameKeymapContext(original?.keymapContext, nextOriginal?.keymapContext) &&
    samePlugins(original?.plugins, nextOriginal?.plugins) &&
    sameAppearance(left?.paneOptions?.modified, right?.paneOptions?.modified)
  )
}

function sameKeymapContext(
  left: DiffPaneOptions['keymapContext'],
  right: DiffPaneOptions['keymapContext'],
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.mode === right.mode && left.extension === right.extension
}

function sameAppearance(
  left: NonNullable<DiffSplitLayout['paneOptions']>['modified'],
  right: NonNullable<DiffSplitLayout['paneOptions']>['modified'],
): boolean {
  return (
    left?.theme === right?.theme &&
    left?.fontSize === right?.fontSize &&
    left?.fontFamily === right?.fontFamily
  )
}

function samePlugins(left = EMPTY_PLUGINS, right = EMPTY_PLUGINS): boolean {
  return (
    left === right ||
    (left.length === right.length && left.every((plugin, index) => plugin === right[index]))
  )
}

const EMPTY_PLUGINS: NonNullable<DiffPaneOptions['plugins']> = []
