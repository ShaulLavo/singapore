import { EditorRowDecorations } from './rowDecorations'
import {
  EditorDisplayProjectionRegistry,
  FULL_DISPLAY_PROJECTION_INVALIDATION,
  NO_DISPLAY_PROJECTION_DISPOSAL,
  type EditorDisplayProjectionSource,
} from './displayProjectionRegistry'
import type { EditorDocumentController } from '../documentController'
import type { EditorLifecycleLogger } from '../lifecycleLogger'
import {
  groupedRangeDecorations,
  rangeDecorationsWithProjectionStacking,
  sameEditorRangeDecorations,
} from './rangeDecorations'
import type { EditorRangeDecoration } from '../types'
import type { InjectedTextRow } from '../../text/displayTransforms'
import type {
  EditorPluginHost,
  EditorGutterContribution,
  EditorInjectedTextRowProviderContext,
} from '../../plugins'
import type {
  VirtualizedTextView,
  VirtualizedTextRowDecoration,
} from '../../virtualization/virtualizedTextView'

const DIRECT_RANGE_DECORATION_OWNER = 'editor.rangeDecorations.direct'

const PLUGIN_GUTTER_PROJECTION_OWNER = 'editor.gutters.plugins'

const PLUGIN_INJECTED_ROWS_PROJECTION_OWNER = 'editor.injectedRows.plugins'

function sameInjectedTextRows(
  left: readonly InjectedTextRow[],
  right: readonly InjectedTextRow[],
): boolean {
  if (left.length !== right.length) return false
  return left.every((row, index) => row === right[index])
}

function sameGutterContributions(
  left: readonly EditorGutterContribution[],
  right: readonly EditorGutterContribution[],
): boolean {
  if (left.length !== right.length) return false
  return left.every((contribution, index) => contribution === right[index])
}

type ProjectionHooks = {
  readonly layoutChanged: () => void
  readonly syncDomSelection: () => void
  readonly runInOperation: <T>(run: () => T) => T
}

export class EditorDisplayProjections {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly pluginHost: EditorPluginHost,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly highlightPrefix: string,
    private readonly hooks: ProjectionHooks,
  ) {
    this.rowDecorations = new EditorRowDecorations(
      this.registry,
      () => this.currentDisplayProjectionSource(),
      (decorations) => {
        this.view.setRowDecorations(decorations)
        this.view.refreshGutterWidth()
        this.hooks.layoutChanged()
      },
    )
  }

  initializeGutters(): void {
    if (this.setGutterProjection(this.pluginHost.getGutterContributions()))
      this.view.setGutterContributions(this.composedGutterContributions())
  }

  readonly registry = new EditorDisplayProjectionRegistry()

  readonly rowDecorations: EditorRowDecorations

  private appliedRangeDecorationNames: readonly string[] = []

  private appliedInjectedTextRows: readonly InjectedTextRow[] = []

  setRangeDecorations(decorations: readonly EditorRangeDecoration[]): void {
    if (sameEditorRangeDecorations(this.directRangeDecorations(), decorations)) return

    this.hooks.runInOperation(() => {
      this.registry.set({
        kind: 'rangeDecorations',
        owner: DIRECT_RANGE_DECORATION_OWNER,
        source: this.currentDisplayProjectionSource(),
        invalidationRange: FULL_DISPLAY_PROJECTION_INVALIDATION,
        layer: 0,
        priority: 0,
        disposal: NO_DISPLAY_PROJECTION_DISPOSAL,
        value: [...decorations],
      })
      this.applyRangeDecorations()
      this.telemetry.log({
        action: 'editor.decorations.range.changed',
        level: 'info',
        decorations: { count: decorations.length },
      })
    })
  }

  setRowDecorations(decorations: ReadonlyMap<number, VirtualizedTextRowDecoration>): void {
    this.hooks.runInOperation(() => {
      this.rowDecorations.setDirect(decorations)
      this.telemetry.log({
        action: 'editor.decorations.row.changed',
        level: 'info',
        decorations: { count: decorations.size },
      })
    })
  }

  syncGutterContributions(): void {
    const contributions = this.pluginHost.getGutterContributions()
    if (!this.setGutterProjection(contributions)) return
    if (!this.view.setGutterContributions(this.composedGutterContributions())) return

    this.hooks.layoutChanged()
    this.telemetry.log({
      action: 'editor.plugins.gutters.changed',
      level: 'info',
      plugins: {
        gutterContributionCount: this.composedGutterContributions().length,
      },
    })
  }

  private setGutterProjection(contributions: readonly EditorGutterContribution[]): boolean {
    if (sameGutterContributions(this.pluginGutterContributions(), contributions)) return false
    if (contributions.length === 0) {
      return this.registry.delete('gutters', PLUGIN_GUTTER_PROJECTION_OWNER)
    }

    this.registry.set({
      kind: 'gutters',
      owner: PLUGIN_GUTTER_PROJECTION_OWNER,
      source: this.currentDisplayProjectionSource(),
      invalidationRange: FULL_DISPLAY_PROJECTION_INVALIDATION,
      layer: 0,
      priority: 0,
      disposal: NO_DISPLAY_PROJECTION_DISPOSAL,
      value: [...contributions],
    })
    return true
  }

  private pluginGutterContributions(): readonly EditorGutterContribution[] {
    return this.registry.get('gutters', PLUGIN_GUTTER_PROJECTION_OWNER)?.value ?? []
  }

  composedGutterContributions(): readonly EditorGutterContribution[] {
    const contributions: EditorGutterContribution[] = []
    for (const projection of this.registry.values('gutters')) {
      contributions.push(...projection.value)
    }

    return contributions
  }

  handleInjectedTextRowProvidersChanged(): void {
    if (!this.syncInjectedTextRows()) return

    this.hooks.layoutChanged()
    this.hooks.syncDomSelection()
    this.telemetry.log({
      action: 'editor.plugins.injected_rows.changed',
      level: 'info',
      plugins: {
        injectedTextRowProviderCount: this.pluginHost.getInjectedTextRowProviders().length,
        rowCount: this.appliedInjectedTextRows.length,
      },
    })
  }

  syncInjectedTextRows(): boolean {
    const rows = this.injectedTextRowsForProviders()
    if (!this.setInjectedRowsProjection(rows)) return false

    this.appliedInjectedTextRows = this.composedInjectedTextRows()
    this.view.setInjectedTextRows(this.appliedInjectedTextRows)
    return true
  }

  private setInjectedRowsProjection(rows: readonly InjectedTextRow[]): boolean {
    if (sameInjectedTextRows(this.pluginInjectedTextRows(), rows)) return false
    if (rows.length === 0) {
      return this.registry.delete('injectedRows', PLUGIN_INJECTED_ROWS_PROJECTION_OWNER)
    }

    this.registry.set({
      kind: 'injectedRows',
      owner: PLUGIN_INJECTED_ROWS_PROJECTION_OWNER,
      source: this.currentDisplayProjectionSource(),
      invalidationRange: FULL_DISPLAY_PROJECTION_INVALIDATION,
      layer: 0,
      priority: 0,
      disposal: NO_DISPLAY_PROJECTION_DISPOSAL,
      value: [...rows],
    })
    return true
  }

  private pluginInjectedTextRows(): readonly InjectedTextRow[] {
    return this.registry.get('injectedRows', PLUGIN_INJECTED_ROWS_PROJECTION_OWNER)?.value ?? []
  }

  private composedInjectedTextRows(): readonly InjectedTextRow[] {
    const rows: InjectedTextRow[] = []
    for (const projection of this.registry.values('injectedRows')) {
      rows.push(...projection.value)
    }

    return rows
  }

  private injectedTextRowsForProviders(): readonly InjectedTextRow[] {
    const providers = this.pluginHost.getInjectedTextRowProviders()
    if (providers.length === 0) return []

    const context = this.createInjectedTextRowProviderContext()
    const rows: InjectedTextRow[] = []
    for (const provider of providers) rows.push(...provider.getInjectedTextRows(context))
    return rows
  }

  private createInjectedTextRowProviderContext(): EditorInjectedTextRowProviderContext {
    return {
      documentId: this.document.documentId,
      textSnapshot: this.document.liveTextSnapshot,
      lineCount: this.view.getLineCount(),
    }
  }

  applyRangeDecorations(): void {
    const decorations = this.composedRangeDecorations()
    if (this.document.textSnapshot.length === 0 || decorations.length === 0) {
      this.clearAppliedRangeDecorations()
      return
    }

    const groups = groupedRangeDecorations(decorations, this.highlightPrefix)
    const names: string[] = []

    for (const group of groups) {
      names.push(group.name)
      this.view.setRangeHighlight(group.name, group.ranges, group.style)
    }

    this.clearStaleAppliedRangeDecorations(new Set(names))
    this.appliedRangeDecorationNames = names
  }

  private clearAppliedRangeDecorations(): void {
    for (const name of this.appliedRangeDecorationNames) this.view.clearRangeHighlight(name)
    this.appliedRangeDecorationNames = []
  }

  private clearStaleAppliedRangeDecorations(nextNames: ReadonlySet<string>): void {
    for (const name of this.appliedRangeDecorationNames) {
      if (!nextNames.has(name)) this.view.clearRangeHighlight(name)
    }
  }

  private directRangeDecorations(): readonly EditorRangeDecoration[] {
    return this.registry.get('rangeDecorations', DIRECT_RANGE_DECORATION_OWNER)?.value ?? []
  }

  private composedRangeDecorations(): readonly EditorRangeDecoration[] {
    return rangeDecorationsWithProjectionStacking(
      this.registry.values('rangeDecorations').map((projection) => projection.value),
    )
  }

  retagDisplayProjectionSources(): void {
    const source = this.currentDisplayProjectionSource()
    this.registry.retagKind('folds', source)
    this.registry.retagKind('rangeDecorations', source)
    this.registry.retagKind('rowDecorations', source)
    this.registry.retagKind('injectedRows', source)
    this.registry.retagKind('gutters', source)
  }

  currentDisplayProjectionSource(): EditorDisplayProjectionSource {
    return {
      documentId: this.document.documentId,
      documentVersion: this.document.documentVersion,
      textVersion: this.document.textVersion,
    }
  }
}
