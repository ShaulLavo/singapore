import { anchorManualFolds, resolveManualFolds } from '@singapore-editor/core/internals'
import type { TextEditBatch } from '../syntax/textEditBatch'
import {
  measureEditorPerformance,
  type EditorViewFoldState,
  resolveSelection,
  type FoldRange,
  type TextEdit,
  type TextSnapshot,
} from '@singapore-editor/core'
import {
  foldRangesEqual,
  projectSyntaxFoldsThroughEdit,
  projectSyntaxFoldsThroughEdits,
  rejectCrossingFoldRanges,
} from './folding/folds'
import { EditorFallbackFoldController } from './folding/fallbackFoldController'
import type { IndentationFoldIndex } from './folding/indentationFoldIndex'
import { EditorFoldState } from './folding/foldState'
import type { EditorSyntaxPipeline } from './language/syntaxPipeline'
import type { EditorSecondaryWorkScheduler } from './secondaryWorkScheduler'
import type { EditorAnnouncer } from './announce'
import {
  type EditorDisplayProjectionRegistry,
  FULL_DISPLAY_PROJECTION_INVALIDATION,
  NO_DISPLAY_PROJECTION_DISPOSAL,
  type EditorDisplayProjection,
  type EditorDisplayProjectionSource,
} from './view/displayProjectionRegistry'
import { type EditorDocumentController, editorBufferSession } from './documentController'
import { type EditorLifecycleLogger, foldLogContext } from './lifecycleLogger'
import {
  foldCandidateAtLocation,
  foldRangesOutsideSpans,
  manualFoldRangesForSpans,
  nestableFoldRanges,
  planFoldCommand,
  type EditorFoldCommandId,
  type EditorFoldPlanCommandId,
  type FoldCommandLocation,
  type FoldOperation,
  type ManualFoldSpan,
} from './folding/foldOperations'
import { offsetToPoint, type PieceTableSnapshot, pointToOffset } from '@singapore-editor/textbuffer'
import type { EditorResolvedSelection, EditorSelectionRange } from '../plugins'
import { clamp } from '../style-utils'
import type {
  VirtualizedTextView,
  VirtualizedFoldMarker,
} from '../virtualization/virtualizedTextView'

const SYNTAX_FOLD_PROJECTION_OWNER = 'editor.folds.syntax'

const MANUAL_FOLD_PROJECTION_OWNER = 'editor.folds.manual'

/**
 * Where a row's text ends. A fold starting here keeps its own row on screen and hides the rest, which
 * is what a region drawn over whole rows means.
 */
function rowEndOffset(snapshot: PieceTableSnapshot, row: number): number {
  return pointToOffset(snapshot, { row, column: Number.MAX_SAFE_INTEGER })
}

type FoldHooks = {
  readonly preparingDocument: () => boolean
  readonly syntax: () => Pick<EditorSyntaxPipeline, 'fallbackFoldSelection' | 'usesFallbackFolds'>
  readonly selections: () => readonly EditorResolvedSelection[]
  readonly tabSize: () => number
  readonly isDisposed: () => boolean
  readonly loggingEnabled: () => boolean
  readonly layoutChanged: () => void
  readonly projectionSource: () => EditorDisplayProjectionSource
  readonly setSelections: (
    selections: readonly EditorSelectionRange[],
    timingName: string,
    revealOffset?: number,
  ) => void
  readonly runInOperation: <T>(run: () => T) => T
}

export class EditorFolds {
  constructor(
    view: VirtualizedTextView,
    private readonly document: EditorDocumentController,
    private readonly displayProjections: EditorDisplayProjectionRegistry,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly announcer: EditorAnnouncer,
    scheduler: EditorSecondaryWorkScheduler,
    folding: boolean,
    private interactive: boolean,
    private readonly hooks: FoldHooks,
  ) {
    this.folding = folding
    this.foldState = new EditorFoldState(
      view,
      () => this.document.session?.getSnapshot() ?? null,
      () => this.foldCommandLocations().map((location) => location.row),
      (collapsedRegions) => {
        const session = editorBufferSession(this.document.session)
        if (!this.interactive || !session || this.hooks.preparingDocument()) return
        session.view.setFoldState({
          ...session.view.getFoldState(),
          collapsedRegions,
        })
      },
    )
    this.fallbackFolds = new EditorFallbackFoldController({
      scheduler: scheduler,
      context: () => ({
        snapshot: this.document.textSnapshot,
        languageId: this.document.languageId,
        tabSize: this.hooks.tabSize(),
        documentId: this.document.documentId,
        documentVersion: this.document.documentVersion,
        selection: this.hooks.syntax().fallbackFoldSelection,
        grammarProjectionSuppression:
          this.grammarDescribedFolds || this.syntaxFoldProjection().length > 0,
        active: this.document.session !== null && !this.hooks.isDisposed() && this.folding,
      }),
      publish: (index) => this.foldState.setFoldProjections(this.foldProjections(index), index),
      changed: () => this.hooks.layoutChanged(),
      loggingEnabled: () => this.hooks.loggingEnabled(),
      log: (fold) => this.telemetry.log({ action: 'editor.folds.fallback', level: 'debug', fold }),
    })
  }

  private readonly foldState: EditorFoldState

  private readonly fallbackFolds: EditorFallbackFoldController

  /**
   * Regions the user drew rather than any provider describing them. They are held here and merged in
   * at the fan-in instead of being registered as a contribution, because the contribution set is
   * refused whole when two of its ranges cross, and a hand-drawn region cannot promise anything about
   * ranges a provider has not produced yet.
   */
  private manualFolds: readonly FoldRange[] = []

  private folding: boolean

  /** Readers keep the ranges while only a folding owner can hide rows. */
  setInteractive(enabled: boolean): void {
    if (enabled === this.interactive) return
    this.interactive = enabled
    if (enabled) {
      this.restoreViewFolds(editorBufferSession(this.document.session)?.view.getFoldState())
    } else {
      this.dropManualFolds()
      this.foldState.clear()
      this.foldState.setFoldProjections(this.foldProjections(), this.fallbackFolds.index)
    }
    this.hooks.layoutChanged()
  }

  // Set once a parse has described a fold for this document, and never for a language whose grammar
  // ships no fold query. Cleared with the document rather than with the parse.
  private grammarDescribedFolds = false

  setSyntaxFolds(folds: readonly FoldRange[]): void {
    if (
      folds.length > 0 &&
      this.grammarDescribedFolds &&
      foldRangesEqual(this.syntaxFoldProjection(), folds)
    ) {
      return
    }
    this.hooks.runInOperation(() => {
      if (folds.length > 0) this.grammarDescribedFolds = true
      this.setSyntaxFoldProjection(folds)
      this.scheduleFallbackFoldProjection()
    })
  }

  toggleFold(offset?: number): boolean {
    return this.applyFoldOperation('toggle', offset)
  }

  fold(offset?: number): boolean {
    return this.applyFoldOperation('fold', offset)
  }

  unfold(offset?: number): boolean {
    return this.applyFoldOperation('unfold', offset)
  }

  foldAll(): boolean {
    if (!this.interactive || !this.document.session) return false

    this.flushFallbackFoldProjection()
    const changed = this.foldState.foldAll()
    if (changed) {
      this.announcer.status(`Folded all, ${this.foldState.collapsedFoldCount} regions collapsed`)
      this.hooks.layoutChanged()
      this.telemetry.log({
        action: 'editor.fold.all',
        level: 'info',
        fold: { collapsedCount: this.foldState.collapsedFoldCount },
      })
    }
    return changed
  }

  unfoldAll(): boolean {
    if (!this.interactive || !this.document.session) return false

    const changed = this.foldState.unfoldAll()
    if (changed) {
      this.announcer.status('Unfolded all')
      this.hooks.layoutChanged()
      this.telemetry.log({
        action: 'editor.unfold.all',
        level: 'info',
        fold: { collapsedCount: this.foldState.collapsedFoldCount },
      })
    }
    return changed
  }

  setFolding(enabled: boolean): void {
    if (this.folding === enabled) return
    this.folding = enabled
    this.scheduleFallbackFoldProjection()
    this.hooks.layoutChanged()
  }

  installPreparedFallbackFolds(index: IndentationFoldIndex | null): void {
    this.grammarDescribedFolds = false
    this.displayProjections.delete('folds', SYNTAX_FOLD_PROJECTION_OWNER)
    this.foldState.clear()
    this.fallbackFolds.adopt(index)
    this.foldState.setFoldProjections(this.foldProjections(), this.fallbackFolds.index)
  }

  private setSyntaxFoldProjection(folds: readonly FoldRange[]): boolean {
    const result = rejectCrossingFoldRanges(folds)
    if (result.rejected.length > 0) this.telemetry.rejectedSyntaxFolds(result.rejected)

    const acceptedFolds = result.folds
    if (foldRangesEqual(this.syntaxFoldProjection(), acceptedFolds)) return false
    if (acceptedFolds.length === 0) {
      return this.displayProjections.delete('folds', SYNTAX_FOLD_PROJECTION_OWNER)
    }

    this.displayProjections.set({
      kind: 'folds',
      owner: SYNTAX_FOLD_PROJECTION_OWNER,
      source: this.hooks.projectionSource(),
      invalidationRange: FULL_DISPLAY_PROJECTION_INVALIDATION,
      layer: 0,
      priority: 0,
      disposal: NO_DISPLAY_PROJECTION_DISPOSAL,
      value: acceptedFolds,
    })
    return true
  }

  syntaxFoldProjection(): readonly FoldRange[] {
    return this.displayProjections.get('folds', SYNTAX_FOLD_PROJECTION_OWNER)?.value ?? []
  }

  /**
   * Hand-drawn regions join the contributed ones here, and only the ones that still take a place in
   * the nesting: a provider is free to describe a block that half-overlaps one the user drew, and
   * when it does, the drawn region sits out rather than leaving the set with a range that has no
   * level. Its collapse outlives the eclipse, so the region comes back folded when the parse moves on.
   */
  private foldProjections(
    index = this.fallbackFolds.index,
  ): readonly EditorDisplayProjection<'folds'>[] {
    if (!this.folding) return []

    const contributed = this.displayProjections.values('folds')
    if (this.manualFolds.length === 0) return contributed

    const contributedFolds = contributed.flatMap((projection) => projection.value)
    const compatibleManualFolds = this.manualFolds.filter(
      (fold) =>
        !index || nestableFoldRanges([fold], index.ranges(fold.startLine, fold.endLine)).length > 0,
    )
    const manualFolds = nestableFoldRanges(compatibleManualFolds, contributedFolds)
    if (manualFolds.length === 0) return contributed

    return contributed.concat([
      {
        kind: 'folds',
        owner: MANUAL_FOLD_PROJECTION_OWNER,
        source: this.hooks.projectionSource(),
        invalidationRange: FULL_DISPLAY_PROJECTION_INVALIDATION,
        layer: 0,
        priority: 2,
        disposal: NO_DISPLAY_PROJECTION_DISPOSAL,
        value: manualFolds,
      },
    ])
  }

  private syncFoldStateFromProjections(): void {
    this.fallbackFolds.flush()
    this.foldState.setFoldProjections(this.foldProjections(), this.fallbackFolds.index)
  }

  flushFallbackFoldProjection(): void {
    this.fallbackFolds.flush()
  }

  scheduleFallbackFoldProjection(): void {
    this.fallbackFolds.schedule()
  }

  handleFoldToggle = (marker: VirtualizedFoldMarker): void => {
    if (!this.interactive || !this.foldState.toggle(marker)) return

    this.hooks.layoutChanged()
    this.telemetry.log({
      action: 'editor.fold.toggled',
      level: 'info',
      fold: foldLogContext(marker),
    })
  }

  applyFoldCommand(command: EditorFoldCommandId): boolean {
    if (!this.interactive) return false
    this.flushFallbackFoldProjection()
    if (command === 'editor.foldAll') return this.foldAll()
    if (command === 'editor.unfoldAll') return this.unfoldAll()
    if (command === 'editor.createFoldingRangeFromSelection') return this.createManualFolds()
    if (command === 'editor.removeManualFoldingRanges') return this.removeManualFolds()

    return this.applyFoldPlan(command)
  }

  private applyFoldPlan(command: EditorFoldPlanCommandId): boolean {
    const locations = this.foldCommandLocations()
    if (locations.length === 0) return false

    const plan = planFoldCommand(command, {
      folds: this.foldState.folds,
      locations,
      isCollapsed: (fold) => this.foldState.isCollapsed(fold),
    })
    let collapsed = 0
    let expanded = 0
    for (const fold of plan.collapse) if (this.foldState.fold(fold)) collapsed += 1
    for (const fold of plan.expand) if (this.foldState.unfold(fold)) expanded += 1
    if (collapsed === 0 && expanded === 0) return false

    this.announceFoldChange(collapsed, expanded)
    this.hooks.layoutChanged()
    this.telemetry.log({
      action: 'editor.fold.command',
      level: 'info',
      fold: {
        collapsedCount: this.foldState.collapsedFoldCount,
        command,
        foldCount: plan.collapse.length + plan.expand.length,
      },
    })
    return true
  }

  /**
   * Only a request that names a destination opens anything. Walking into a region with the arrow keys
   * is the reader moving through a document they folded themselves, and motion already steps over the
   * rows a region hides rather than stalling on its header — a key that opened them would be undoing
   * the fold on the way past.
   */
  revealFoldedOffset(offset: number): void {
    const location = this.foldLocation(offset)
    if (!location) return

    const expanded = this.foldState.revealRow(location.row)
    if (expanded === 0) return

    this.announceFoldChange(0, expanded)
    this.hooks.layoutChanged()
    this.telemetry.log({
      action: 'editor.fold.revealed',
      level: 'info',
      fold: {
        collapsedCount: this.foldState.collapsedFoldCount,
        foldCount: expanded,
      },
    })
  }

  /**
   * Rows leave the document without the caret moving, so a reader who cannot see the rows go has
   * nothing to tell them how much of the file just stopped being there.
   */
  private announceFoldChange(collapsed: number, expanded: number): void {
    const parts: string[] = []
    if (collapsed > 0) parts.push(`Folded ${collapsed} ${collapsed === 1 ? 'region' : 'regions'}`)
    if (expanded > 0) parts.push(`Unfolded ${expanded} ${expanded === 1 ? 'region' : 'regions'}`)

    this.announcer.status(parts.join(', '))
  }

  /**
   * The caret goes to the head row of each region drawn, which stays visible when the region folds.
   * Left where the gesture ended it would be inside rows the fold hides, and a caret in hidden rows
   * is what unfolds them again — the fold would come back open the moment it was made.
   */
  private createManualFolds(): boolean {
    if (!this.folding) return false

    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot) return false

    const created = manualFoldRangesForSpans(
      this.selectionFoldSpans(snapshot),
      this.foldState.folds,
    )
    if (created.length === 0) return false

    const carets = created.map((fold) =>
      pointToOffset(snapshot, { row: fold.startLine, column: 0 }),
    )
    this.hooks.setSelections(
      carets.map((offset) => ({ anchor: offset, head: offset })),
      'editor.fold.manual',
      carets[0],
    )
    this.manualFolds = this.manualFolds.concat(created)
    this.persistManualFolds()
    this.syncFoldStateFromProjections()
    for (const fold of created) this.foldState.fold(fold)

    this.hooks.layoutChanged()
    this.telemetry.log({
      action: 'editor.fold.manual.created',
      level: 'info',
      fold: {
        collapsedCount: this.foldState.collapsedFoldCount,
        foldCount: created.length,
      },
    })
    return true
  }

  private removeManualFolds(): boolean {
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot || this.manualFolds.length === 0) return false

    const kept = foldRangesOutsideSpans(this.manualFolds, this.selectionFoldSpans(snapshot))
    if (kept.length === this.manualFolds.length) return false

    const removedCount = this.manualFolds.length - kept.length
    this.manualFolds = kept
    this.persistManualFolds()
    this.syncFoldStateFromProjections()

    this.hooks.layoutChanged()
    this.telemetry.log({
      action: 'editor.fold.manual.removed',
      level: 'info',
      fold: {
        collapsedCount: this.foldState.collapsedFoldCount,
        foldCount: removedCount,
      },
    })
    return true
  }

  /** Text this editor did not arrive at one edit at a time is text those regions no longer describe. */
  dropManualFolds(): void {
    this.manualFolds = []
  }

  private persistManualFolds(): void {
    const session = editorBufferSession(this.document.session)
    if (!session) return
    session.view.setFoldState({
      ...session.view.getFoldState(),
      manualFolds: anchorManualFolds(session.getSnapshot(), this.manualFolds),
    })
  }

  restoreViewFolds(state: EditorViewFoldState | undefined): void {
    const session = editorBufferSession(this.document.session)
    if (!this.interactive || !session || !state) return
    session.view.setFoldState(state)
    this.manualFolds = resolveManualFolds(session.getSnapshot(), state.manualFolds)
    this.foldState.restore(state.collapsedRegions)
    this.foldState.setFoldProjections(this.foldProjections(), this.fallbackFolds.index)
  }

  private foldCommandLocations(): readonly FoldCommandLocation[] {
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot) return []

    return this.hooks.selections().map((selection) => ({
      offset: selection.headOffset,
      row: offsetToPoint(snapshot, selection.headOffset).row,
    }))
  }

  private selectionFoldSpans(snapshot: PieceTableSnapshot): readonly ManualFoldSpan[] {
    return this.hooks.selections().map((selection) => {
      const startRow = offsetToPoint(snapshot, selection.startOffset).row
      const end = offsetToPoint(snapshot, selection.endOffset)
      // A selection stopping at the head of a row has not taken any of that row's text with it.
      const endRow = end.column === 0 ? Math.max(startRow, end.row - 1) : end.row

      return {
        startRow,
        endRow,
        startIndex: rowEndOffset(snapshot, startRow),
        endIndex: rowEndOffset(snapshot, endRow),
      }
    })
  }

  private applyFoldOperation(operation: FoldOperation, offset?: number): boolean {
    if (!this.interactive) return false
    this.flushFallbackFoldProjection()
    const location = this.foldLocation(offset)
    if (!location) return false

    const fold = foldCandidateAtLocation(
      this.foldState.ranges(location.row, location.row),
      location.row,
      location.offset,
      (candidate) => this.foldState.isCollapsed(candidate),
      operation,
    )
    if (!fold) return false

    const changed = this.applyFoldStateChange(operation, fold)
    if (changed) {
      this.hooks.layoutChanged()
      this.telemetry.log({
        action: `editor.fold.${operation}`,
        level: 'info',
        fold: foldLogContext(fold),
      })
    }
    return changed
  }

  private foldLocation(offset?: number): { readonly offset: number; readonly row: number } | null {
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot) return null

    const locationOffset = clamp(
      offset ?? this.primarySelectionHeadOffsetFromSession(),
      0,
      snapshot.length,
    )
    return {
      offset: locationOffset,
      row: offsetToPoint(snapshot, locationOffset).row,
    }
  }

  private primarySelectionHeadOffsetFromSession(): number {
    const snapshot = this.document.session?.getSnapshot()
    const selection = this.document.session?.getSelections().selections[0]
    if (!snapshot || !selection) return this.document.liveTextSnapshot.length

    return resolveSelection(snapshot, selection).headOffset
  }

  private applyFoldStateChange(operation: FoldOperation, fold: FoldRange): boolean {
    if (operation === 'fold') return this.foldState.fold(fold)
    if (operation === 'unfold') return this.foldState.unfold(fold)
    return this.foldState.toggleFold(fold)
  }

  clearSyntaxFolds(): void {
    this.grammarDescribedFolds = false
    this.displayProjections.delete('folds', SYNTAX_FOLD_PROJECTION_OWNER)
    this.foldState.clear()
    if (!this.document.session || !this.hooks.syntax().usesFallbackFolds) {
      this.syncFoldStateFromProjections()
      return
    }

    this.scheduleFallbackFoldProjection()
  }

  release(): void {
    this.reset()
    this.displayProjections.delete('folds', SYNTAX_FOLD_PROJECTION_OWNER)
  }

  resetFallback(): void {
    this.fallbackFolds.reset()
  }

  reset(): void {
    this.fallbackFolds.reset()
    this.foldState.clear()
  }

  updateFallback(batch: TextEditBatch): void {
    this.fallbackFolds.update(batch)
  }

  projectSyntaxEdit(edit: TextEdit, previous: TextSnapshot): readonly FoldRange[] | null {
    const syntaxFolds = this.syntaxFoldProjection()
    return measureEditorPerformance(
      'editor.projectSyntaxFolds',
      () => projectSyntaxFoldsThroughEdit(syntaxFolds, edit, previous),
      () => ({ foldCount: syntaxFolds.length }),
    )
  }

  adoptEditProjection(
    edit: TextEdit,
    previous: TextSnapshot,
    projected: readonly FoldRange[] | null,
  ): void {
    const manual = projectSyntaxFoldsThroughEdit(this.manualFolds, edit, previous)
    if (manual) this.manualFolds = manual
    if (projected) this.setSyntaxFoldProjection(projected)
  }

  projectBatch(batch: TextEditBatch) {
    return {
      syntax: projectSyntaxFoldsThroughEdits(this.syntaxFoldProjection(), batch),
      manual: projectSyntaxFoldsThroughEdits(this.manualFolds, batch),
    }
  }

  adoptBatch(batch: TextEditBatch, projected: ReturnType<EditorFolds['projectBatch']>): void {
    if (projected.manual) this.manualFolds = projected.manual
    if (projected.syntax) this.setSyntaxFoldProjection(projected.syntax)
    this.fallbackFolds.update(batch)
    this.scheduleFallbackFoldProjection()
  }
}
