import type { EditorDocumentBufferBinding } from '../document/documentBufferBinding'
import {
  lastAddedSelectionIndex,
  type DocumentLogicalRevisionScope,
} from '@singapore-editor/core/internals'
import {
  type DocumentSessionChange,
  type DocumentSyncPoint,
  resolveSelection,
  type EditorTheme,
} from '@singapore-editor/core'
import type { InputSelectionController } from '../input/inputSelectionController'
import type { EditorSyntaxInstallation } from '../language/syntaxPipeline'
import { createEditorViewSnapshot } from './viewSnapshot'
import { LineStartsView } from '../../virtualization/lineStartIndex'
import type { EditorDocumentController } from '../documentController'
import type { EditorState } from '../types'
import { offsetToPoint } from '@singapore-editor/textbuffer'
import type { EditorViewSnapshot, EditorVisibleRowSnapshot } from '../../plugins'
import type {
  VirtualizedTextView,
  VirtualizedFoldMarker,
} from '../../virtualization/virtualizedTextView'

export class EditorSnapshotReader {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly syntaxInstallation: EditorSyntaxInstallation,
    private readonly inputSelection: InputSelectionController,
    private readonly bufferBinding: EditorDocumentBufferBinding,
    private readonly getTheme: () => EditorTheme | null,
    private readonly getTabSize: () => number,
  ) {}

  private lineStartsViewCache: {
    textVersion: number
    view: LineStartsView
  } | null = null

  get tokenRevision(): number {
    return this.syntaxInstallation.pipeline.tokens.revision
  }

  captureState(change?: DocumentSessionChange | null): EditorState {
    const snapshot = change?.snapshot ?? this.document.session?.getSnapshot()
    const length = snapshot?.length ?? this.document.textSnapshot.length
    const selections = change?.selections ?? this.document.session?.getSelections()
    const selection = selections?.selections[lastAddedSelectionIndex(selections)]
    const resolved = snapshot && selection ? resolveSelection(snapshot, selection) : null
    const point = snapshot ? offsetToPoint(snapshot, resolved?.headOffset ?? length) : null

    return {
      documentId: this.document.documentId,
      documentMode: this.document.documentMode,
      editability: this.document.editability,
      languageId: this.document.languageId,
      syntaxStatus: this.syntaxInstallation.pipeline.status,
      initialHighlightStatus: this.syntaxInstallation.pipeline.initialHighlightStatus,
      cursor: point ?? { row: 0, column: 0 },
      length,
      canUndo: change?.canUndo ?? this.document.session?.canUndo() ?? false,
      canRedo: change?.canRedo ?? this.document.session?.canRedo() ?? false,
      isDirty: change?.isDirty ?? this.document.session?.isDirty() ?? false,
    }
  }

  captureView(): EditorViewSnapshot {
    const viewState = this.view.getState()
    const textSnapshot = this.document.textSnapshot
    const viewport = this.view.getViewport()

    // One view per text version: repeat snapshots share the same lazily
    // materialized array instead of rebuilding it.
    const cachedView = this.lineStartsViewCache
    const lineStartsView =
      cachedView && cachedView.textVersion === this.document.textVersion
        ? cachedView.view
        : new LineStartsView(textSnapshot)
    this.lineStartsViewCache = {
      textVersion: this.document.textVersion,
      view: lineStartsView,
    }
    const sync = this.bufferBinding.currentDocumentEditChain()
    const deferredMarkerSource = this.view.captureDeferredFoldMarkerSource()
    let visibleFoldMarkers: ReadonlyMap<number, VirtualizedFoldMarker> | undefined
    const mountedRows = this.view.rowsSuspended ? [] : viewState.mountedRows
    const visibleRows: EditorVisibleRowSnapshot[] = mountedRows.map((row) => {
      const snapshotRow: EditorVisibleRowSnapshot = {
        index: row.index,
        bufferRow: row.bufferRow,
        source: row.source,
        injectedTextRowId: row.injectedTextRowId,
        metadata: row.metadata,
        startOffset: row.startOffset,
        endOffset: row.endOffset,
        text: row.text,
        kind: row.kind,
        primaryText: row.source === 'document',
        firstWrapSegment: row.primaryText,
        top: row.top,
        height: row.height,
        leftSpacerWidth: row.leftSpacerWidth,
        contentCursorLine: row.cursorLineContentActive,
        gutterNumberCursorLine: row.gutterNumberCursorLine,
        gutterCursorLineBackgroundLaneIds: [...row.gutterCursorLineBackgroundLaneIds],
        mountedPaintSupport: row.mountedPaintSupport,
        chunks: row.chunks.map((chunk) => ({
          sourceStartOffset: chunk.startOffset,
          sourceEndOffset: chunk.endOffset,
          rowLocalStart: chunk.localStart,
          rowLocalEnd: chunk.localEnd,
          text: chunk.text,
          mountedPaint: chunk.mountedPaint,
        })),
        foldMarker: row.foldMarker,
      }
      if (!deferredMarkerSource || !snapshotRow.firstWrapSegment) return snapshotRow
      Object.defineProperty(snapshotRow, 'foldMarker', {
        enumerable: true,
        get: () => {
          visibleFoldMarkers ??= deferredMarkerSource.readRows(
            visibleRows
              .filter((visibleRow) => visibleRow.firstWrapSegment)
              .map((visibleRow) => visibleRow.bufferRow),
          )
          return visibleFoldMarkers.get(snapshotRow.bufferRow) ?? null
        },
      })
      return snapshotRow
    })
    return createEditorViewSnapshot(
      {
        documentId: this.document.documentId,
        documentUri: this.document.documentUri,
        languageId: this.document.languageId,
        theme: this.getTheme(),
        textSnapshot,
        textVersion: this.document.textVersion,
        rowsSuspended: this.view.rowsSuspended,
        baseInlineMapVersion: this.view.baseInlineMapVersion,
        initialHighlightStatus: this.syntaxInstallation.pipeline.initialHighlightStatus,
        syntaxStatus: this.syntaxInstallation.pipeline.status,
        geometryCommitted: !this.view.isProvisional,
        documentSyncPoint: sync.point,
        changesSinceDocumentSyncPoint: (
          point: DocumentSyncPoint,
          scope: DocumentLogicalRevisionScope | null,
        ) => sync.changesSince(point, scope),
        // Materializing per snapshot costs O(lines) on every keystroke for
        // large documents; consumers that need the array pay lazily instead.
        get lineStarts() {
          return lineStartsView.toArray()
        },
        lineStartsView,
        tokens: this.syntaxInstallation.pipeline.tokens,
        viewportHighlightMode: this.syntaxInstallation.viewportHighlightMode,
        brackets: this.syntaxInstallation.pipeline.brackets,
        selections: this.inputSelection.resolveViewSelections('primary'),
        metrics: viewState.metrics,
        lineCount: viewState.lineCount,
        contentWidth: viewState.contentWidth,
        totalHeight: viewState.totalHeight,
        gutterWidth: viewState.gutterWidth,
        gutterLayout: viewState.gutterLayout,
        // The width in effect, not the one the view lays tab characters out on: contributions divide
        // an indent column by this to get a nesting level, so a guide has to be drawn one per level
        // the document actually writes.
        tabSize: this.getTabSize(),
        get foldMarkers() {
          return viewState.foldMarkers
        },
        visibleRows,
        viewport,
      },
      { paintPending: true },
    )
  }
}
