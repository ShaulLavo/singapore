import { nowMs } from '../runtime/clock'
import type { PieceTableAnchor, PieceTableSnapshot } from '@singapore-editor/textbuffer'
import type {
  DocumentSessionApplyEditsOptions,
  DocumentSessionChange,
  DocumentSessionReconcileOptions,
  DocumentSessionSelectionOptions,
  DocumentSessionSelectionRange,
  EditorBufferSession,
  EditorSaveCheckpoint,
  EditorTextBuffer,
  EditorViewMetadataValue,
  EditorViewScrollPosition,
  EditorViewSession,
} from './model/documentSession'
import type { DocumentTextSnapshot } from './model/documentTextSnapshot'
import { DocumentSessionChangeKind } from './model/documentSessionChangeKind'
import { createAnchorFollower, followSelections, type AnchorFollower } from './model/livePositions'
import { reconcileSelections } from './model/reconciliation'
import {
  anchorBias,
  createAnchorSelection,
  createSelectionIdFactory,
  createSelectionSet,
  markSelectionSetDirty,
  normalizeSelectionSet,
  type AnchorSelection,
  type SelectionIdFactory,
  type SelectionSet,
} from '../text/selections'
import type { TextEdit } from '../tokens'
import type { EditorViewFoldState } from './model/viewFolds'
import { appendTiming, createDocumentSessionChange } from './sessionChange'

const bufferViews = new WeakMap<EditorTextBuffer, Set<WeakRef<EditorViewSession>>>()
const registeredBufferViews = new WeakSet<EditorViewSession>()
const publishedViewSelections = new WeakMap<
  DocumentSessionChange,
  WeakMap<EditorViewSession, SelectionSet<PieceTableAnchor>>
>()

function registerBufferView(buffer: EditorTextBuffer, view: EditorViewSession): void {
  if (registeredBufferViews.has(view)) return
  registeredBufferViews.add(view)
  let views = bufferViews.get(buffer)
  if (!views) {
    views = new Set()
    bufferViews.set(buffer, views)
  }
  views.add(new WeakRef(view))
}

class PieceTableEditorViewSession implements EditorViewSession {
  private readonly createSelectionId: SelectionIdFactory = createSelectionIdFactory()
  private readonly metadata = new Map<string, EditorViewMetadataValue>()
  public readonly buffer: EditorTextBuffer
  private scrollPosition: EditorViewScrollPosition | undefined
  private wordWrap: boolean | undefined
  private foldState: EditorViewFoldState = { collapsedRegions: [], manualFolds: [] }
  private selections: SelectionSet<PieceTableAnchor>

  public constructor(buffer: EditorTextBuffer, viewId: string) {
    this.buffer = buffer
    this.viewId = viewId
    this.selections = createInitialSelectionSet(buffer.getSnapshot(), this.createSelectionId)
  }

  public readonly viewId: string

  public getSelections(): SelectionSet<PieceTableAnchor> {
    return this.selections
  }

  public setSelection(
    anchorOffset: number,
    headOffset = anchorOffset,
    options: DocumentSessionSelectionOptions = {},
  ): DocumentSessionChange {
    return this.setSelections([{ anchor: anchorOffset, head: headOffset }], options)
  }

  public setSelections(
    selections: readonly DocumentSessionSelectionRange[],
    options: DocumentSessionSelectionOptions = {},
  ): DocumentSessionChange {
    const start = nowMs()
    this.buffer.breakTypingRun()
    this.selections = this.createNormalizedSelectionSet(selections, options)
    return appendTiming(this.createChange('selection', []), 'session.selection', start)
  }

  public addSelection(
    anchorOffset: number,
    headOffset = anchorOffset,
    options: DocumentSessionSelectionOptions = {},
  ): DocumentSessionChange {
    const start = nowMs()
    this.buffer.breakTypingRun()
    const nextSelection = this.createSelection(anchorOffset, headOffset, options)
    this.selections = normalizeSelectionSet(
      this.buffer.getSnapshot(),
      createSelectionSet(this.selections.selections.concat([nextSelection])),
    )
    return appendTiming(this.createChange('selection', []), 'session.addSelection', start)
  }

  public clearSecondarySelections(): DocumentSessionChange {
    const start = nowMs()
    const snapshot = this.buffer.getSnapshot()
    const normalized = normalizeSelectionSet(snapshot, this.selections)
    const primary = normalized.selections[0]
    if (!primary || normalized.selections.length <= 1) {
      return appendTiming(this.createChange('none', []), 'session.clearSecondarySelections', start)
    }

    this.selections = createSelectionSet([primary], true, snapshot)
    this.buffer.breakTypingRun()
    return appendTiming(
      this.createChange('selection', []),
      'session.clearSecondarySelections',
      start,
    )
  }

  public acceptBufferSelections(selections: SelectionSet<PieceTableAnchor>): void {
    this.selections = selections
  }

  public getScrollPosition(): EditorViewScrollPosition | undefined {
    return this.scrollPosition
  }

  public setScrollPosition(scrollPosition: EditorViewScrollPosition | undefined): void {
    this.scrollPosition = scrollPosition
  }

  public getWordWrap(): boolean | undefined {
    return this.wordWrap
  }

  public setWordWrap(enabled: boolean): void {
    this.wordWrap = enabled
  }

  public getMetadata(key: string): EditorViewMetadataValue | undefined {
    return this.metadata.get(key)
  }

  public getFoldState(): EditorViewFoldState {
    return this.foldState
  }

  public setFoldState(state: EditorViewFoldState): void {
    this.foldState = state
  }

  public setMetadata(key: string, value: EditorViewMetadataValue | undefined): void {
    if (value === undefined) {
      this.metadata.delete(key)
      return
    }

    this.metadata.set(key, value)
  }

  private createNormalizedSelectionSet(
    selections: readonly DocumentSessionSelectionRange[],
    options: DocumentSessionSelectionOptions,
  ): SelectionSet<PieceTableAnchor> {
    return createNormalizedSelectionSetForSnapshot(
      this.buffer.getSnapshot(),
      selections,
      options,
      this.createSelectionId,
    )
  }

  private createSelection(
    anchorOffset: number,
    headOffset: number,
    options: DocumentSessionSelectionOptions,
  ): AnchorSelection {
    return createAnchorSelection(this.buffer.getSnapshot(), anchorOffset, headOffset, {
      goal: options.goal,
      affinity: options.affinity,
      idFactory: this.createSelectionId,
    })
  }

  private createChange(
    kind: DocumentSessionChangeKind,
    edits: readonly TextEdit[],
  ): DocumentSessionChange {
    return createDocumentSessionChange({
      kind,
      edits,
      transaction: null,
      snapshot: this.buffer.getSnapshot(),
      selections: this.selections,
      textSnapshot: this.buffer.getTextSnapshot(),
      timings: [],
      canUndo: this.buffer.canUndo(),
      canRedo: this.buffer.canRedo(),
      isDirty: this.buffer.isDirty(),
      logicalRevisionCount: 0,
      logicalRevisionScope: null,
    })
  }
}

export class EditorBufferDocumentSession implements EditorBufferSession {
  public constructor(
    public readonly buffer: EditorTextBuffer,
    public readonly view: EditorViewSession,
  ) {}

  public applyText(text: string): DocumentSessionChange {
    return this.buffer.applyText(this.view.getSelections(), text, this.view)
  }

  public indentSelection(text: string): DocumentSessionChange {
    return this.buffer.indentSelection(this.view.getSelections(), text, this.view)
  }

  public outdentSelection(tabSize: number): DocumentSessionChange {
    return this.buffer.outdentSelection(this.view.getSelections(), tabSize, this.view)
  }

  public applyEdits(
    edits: readonly TextEdit[],
    options: DocumentSessionApplyEditsOptions = {},
  ): DocumentSessionChange {
    return this.buffer.applyEdits(this.view.getSelections(), edits, options, this.view)
  }

  public reconcile(
    base: PieceTableSnapshot,
    batches: readonly (readonly TextEdit[])[],
    options: DocumentSessionReconcileOptions,
  ): DocumentSessionChange {
    return this.buffer.reconcile(base, batches, options, this.view)
  }

  public backspace(tabSize?: number): DocumentSessionChange {
    return this.buffer.backspace(this.view.getSelections(), this.view, tabSize)
  }

  public deleteSelection(): DocumentSessionChange {
    return this.buffer.deleteSelection(this.view.getSelections(), this.view)
  }

  public deleteForward(): DocumentSessionChange {
    return this.buffer.deleteForward(this.view.getSelections(), this.view)
  }

  public undo(): DocumentSessionChange {
    return this.buffer.undo(this.view)
  }

  public redo(): DocumentSessionChange {
    return this.buffer.redo(this.view)
  }

  public setSelection(
    anchorOffset: number,
    headOffset?: number,
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange {
    return this.view.setSelection(anchorOffset, headOffset, options)
  }

  public setSelections(
    selections: readonly DocumentSessionSelectionRange[],
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange {
    return this.view.setSelections(selections, options)
  }

  public addSelection(
    anchorOffset: number,
    headOffset?: number,
    options?: DocumentSessionSelectionOptions,
  ): DocumentSessionChange {
    return this.view.addSelection(anchorOffset, headOffset, options)
  }

  public clearSecondarySelections(): DocumentSessionChange {
    return this.view.clearSecondarySelections()
  }

  public materializeFullText(): string {
    return this.buffer.materializeFullText()
  }

  public getTextSnapshot(): DocumentTextSnapshot {
    return this.buffer.getTextSnapshot()
  }

  public getSelections(): SelectionSet<PieceTableAnchor> {
    return this.view.getSelections()
  }

  public getSnapshot(): PieceTableSnapshot {
    return this.buffer.getSnapshot()
  }

  public canUndo(): boolean {
    return this.buffer.canUndo()
  }

  public canRedo(): boolean {
    return this.buffer.canRedo()
  }

  public isDirty(): boolean {
    return this.buffer.isDirty()
  }

  public captureSaveCheckpoint(): EditorSaveCheckpoint {
    return this.buffer.captureSaveCheckpoint()
  }

  public markClean(checkpoint?: EditorSaveCheckpoint): void {
    this.buffer.markClean(checkpoint)
  }

  public breakTypingRun(): void {
    this.buffer.breakTypingRun()
  }
}

export function createEditorViewSession(
  buffer: EditorTextBuffer,
  viewId = createEditorViewSessionId(),
): EditorViewSession {
  const view = new PieceTableEditorViewSession(buffer, viewId)
  registerBufferView(buffer, view)
  return view
}

export function createEditorBufferSession(
  buffer: EditorTextBuffer,
  view: EditorViewSession = createEditorViewSession(buffer),
): EditorBufferSession {
  registerBufferView(buffer, view)
  return new EditorBufferDocumentSession(buffer, view)
}

// Only native views can participate in a synchronous commit. Custom view
// methods could run caller code while the buffers are installing their edits.
export function checkBufferEditViews(
  buffer: EditorTextBuffer,
  sourceView: EditorViewSession | null,
): void {
  let found = sourceView === null
  for (const view of liveBufferViews(buffer)) {
    if (!(view instanceof PieceTableEditorViewSession) || view.buffer !== buffer)
      throw new TypeError('An edit group requires native buffer views')
    if (view === sourceView) found = true
  }
  if (!found) throw new TypeError('The source view does not belong to this buffer')
}

export function captureReconciledViewSelections(
  buffer: EditorTextBuffer,
  before: PieceTableSnapshot,
  after: PieceTableSnapshot,
  edits: readonly TextEdit[],
): { readonly view: EditorViewSession; readonly selections: SelectionSet<PieceTableAnchor> }[] {
  return Array.from(liveBufferViews(buffer), (view) => ({
    view,
    selections: reconcileSelections(before, after, view.getSelections(), edits),
  }))
}

export function mapViewSelections(
  buffer: EditorTextBuffer,
  before: PieceTableSnapshot,
  after: PieceTableSnapshot,
  edits: readonly TextEdit[],
): void {
  for (const view of liveBufferViews(buffer)) {
    view.acceptBufferSelections(reconcileSelections(before, after, view.getSelections(), edits))
  }
}

/** Moves the views that did not make a change through it, before anyone hears about it. */
export function followViewSelections(
  buffer: EditorTextBuffer,
  sourceView: EditorViewSession | null | undefined,
  before: PieceTableSnapshot,
  change: DocumentSessionChange,
): void {
  const follow = createAnchorFollower(before, change)
  if (!follow) return
  for (const view of liveBufferViews(buffer)) {
    if (view === sourceView) continue
    const current = view.getSelections()
    const next = followSelections(current, follow)
    if (next !== current) view.acceptBufferSelections(next)
  }
}

export function capturePublishedViewSelections(
  buffer: EditorTextBuffer,
  change: DocumentSessionChange,
): void {
  const selections = new WeakMap<EditorViewSession, SelectionSet<PieceTableAnchor>>()
  for (const view of liveBufferViews(buffer)) selections.set(view, view.getSelections())
  publishedViewSelections.set(change, selections)
}

export function publishedSelectionForView(
  change: DocumentSessionChange,
  view: EditorViewSession,
): SelectionSet<PieceTableAnchor> {
  return publishedViewSelections.get(change)?.get(view) ?? view.getSelections()
}

function* liveBufferViews(buffer: EditorTextBuffer): Generator<EditorViewSession> {
  const views = bufferViews.get(buffer)
  if (!views) return
  for (const reference of views) {
    const view = reference.deref()
    if (view) yield view
    else views.delete(reference)
  }
}

export function createInitialSelectionSet(
  snapshot: PieceTableSnapshot,
  idFactory: SelectionIdFactory,
): SelectionSet<PieceTableAnchor> {
  return createSelectionSet(
    [
      createAnchorSelection(snapshot, snapshot.length, snapshot.length, {
        idFactory,
      }),
    ],
    true,
    snapshot,
  )
}

export function selectionsAfterProgrammaticEdit(
  before: PieceTableSnapshot,
  snapshot: PieceTableSnapshot,
  edits: readonly TextEdit[],
  current: SelectionSet<PieceTableAnchor>,
  {
    selection,
    selections,
    takesInReplacedText,
  }: Pick<DocumentSessionApplyEditsOptions, 'selection' | 'selections' | 'takesInReplacedText'>,
): SelectionSet<PieceTableAnchor> {
  if (selections) return createNormalizedSelectionSetForSnapshot(snapshot, selections, {})
  if (selection) return createNormalizedSelectionSetForSnapshot(snapshot, [selection], {})
  if (current.normalizedFor === snapshot) return current
  const follow = createAnchorFollower(before, {
    kind: DocumentSessionChangeKind.edit,
    edits,
    snapshot,
  })
  if (!follow) return markSelectionSetDirty(current)
  const takeIn: AnchorFollower = (anchor) => follow(anchor, anchorBias(anchor))
  return markSelectionSetDirty(followSelections(current, takesInReplacedText ? takeIn : follow))
}

export function createNormalizedSelectionSetForSnapshot(
  snapshot: PieceTableSnapshot,
  selections: readonly DocumentSessionSelectionRange[],
  options: DocumentSessionSelectionOptions,
  idFactory?: SelectionIdFactory,
): SelectionSet<PieceTableAnchor> {
  const anchorSelections = selections.map((selection) => {
    const head = selection.head ?? selection.anchor
    return createAnchorSelection(snapshot, selection.anchor, head, {
      goal: selection.goal ?? options.goal,
      affinity: selection.affinity ?? options.affinity,
      idFactory,
    })
  })
  return normalizeSelectionSet(snapshot, createSelectionSet(anchorSelections))
}

let nextEditorViewSessionId = 0

function createEditorViewSessionId(): string {
  const id = nextEditorViewSessionId
  nextEditorViewSessionId += 1
  return `editor-view:${id.toString(36)}`
}
