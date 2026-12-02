import {
  EditorTokenStore,
  createStringTextSnapshot,
  type SelectionAffinity,
} from '@singapore-editor/core'
import type { DocumentSyncSegment } from '@singapore-editor/core/internals'
import type { EditorViewSnapshot } from '@singapore-editor/dom'

import { pathOrUriToDocumentUri } from '../../src/paths'

type EditorLineStartsView = EditorViewSnapshot['lineStartsView']

const TEST_DOCUMENT_SYNC_SEGMENT = Object.freeze({}) as DocumentSyncSegment
const keyedSegments = new Map<string, DocumentSyncSegment>()

export function documentSyncSnapshotFields(
  textVersion: number,
  segmentKey?: string,
): Pick<EditorViewSnapshot, 'changesSinceDocumentSyncPoint' | 'documentSyncPoint'> {
  const segment = segmentKey ? segmentForKey(segmentKey) : TEST_DOCUMENT_SYNC_SEGMENT
  return {
    changesSinceDocumentSyncPoint: () => null,
    documentSyncPoint: {
      revision: textVersion,
      segment,
      textVersion,
    },
  }
}

export function viewSnapshotStructuralFields(): Pick<
  EditorViewSnapshot,
  | 'gutterLayout'
  | 'gutterWidth'
  | 'initialHighlightStatus'
  | 'syntaxStatus'
  | 'paintLayers'
  | 'toVisibleSnapshot'
> {
  return {
    gutterLayout: { leadingInset: 0, fixedWidth: 0, lanes: [] },
    gutterWidth: 0,
    initialHighlightStatus: 'painted',
    syntaxStatus: 'ready',
    paintLayers: [],
    toVisibleSnapshot() {
      return null
    },
  }
}

function segmentForKey(key: string): DocumentSyncSegment {
  const current = keyedSegments.get(key)
  if (current) return current

  const created = Object.freeze({}) as DocumentSyncSegment
  keyedSegments.set(key, created)
  return created
}

/** A view snapshot's text fields over a string, line starts included. */
export function viewTextFields(
  text: string,
): Pick<EditorViewSnapshot, 'textSnapshot' | 'lineStarts' | 'lineStartsView'> {
  const textSnapshot = createStringTextSnapshot(text)
  const lineStarts = Array.from({ length: textSnapshot.lineCount }, (_, index) =>
    textSnapshot.lineStart(index),
  )
  return { textSnapshot, lineStarts, lineStartsView: arrayLineStartsView(lineStarts) }
}

/** The whole text a fixture snapshot holds; tests read it, production code never does. */
export function viewText(snapshot: Pick<EditorViewSnapshot, 'textSnapshot'>): string {
  return snapshot.textSnapshot.readRange(0, snapshot.textSnapshot.length)
}

function arrayLineStartsView(lineStarts: readonly number[]): EditorLineStartsView {
  const indexForOffset = (offset: number): number => {
    let row = 0
    while (row + 1 < lineStarts.length && (lineStarts[row + 1] ?? 0) <= offset) row += 1
    return row
  }
  return {
    length: lineStarts.length,
    at: (index) => lineStarts[index],
    indexForOffset,
    firstIndexAtOrAfter: (offset) => {
      const index = lineStarts.findIndex((start) => start >= offset)
      return index === -1 ? lineStarts.length : index
    },
    toArray: () => lineStarts,
  }
}

export type FixtureViewSnapshotOptions = {
  readonly textVersion?: number
  /** An empty id leaves the snapshot without a document URI. */
  readonly documentId?: string
  readonly languageId?: string
  readonly caretOffset?: number
  readonly anchorOffset?: number
  readonly affinity?: SelectionAffinity
}

/**
 * A laid-out view of `text` with one selection, no tokens and an empty viewport. The URI follows
 * the document id, the way an opened document's does.
 */
export function fixtureViewSnapshot(
  text: string,
  options: FixtureViewSnapshotOptions = {},
): EditorViewSnapshot {
  const {
    textVersion = 1,
    documentId = 'src/index.ts',
    languageId = 'typescript',
    caretOffset = 0,
    anchorOffset = caretOffset,
    affinity = 'after',
  } = options
  const textFields = viewTextFields(text)
  return {
    baseInlineMapVersion: 0,
    ...documentSyncSnapshotFields(textVersion),
    ...viewSnapshotStructuralFields(),
    documentId,
    documentUri: documentId ? pathOrUriToDocumentUri(documentId) : undefined,
    languageId,
    ...textFields,
    textVersion,
    tokens: EditorTokenStore.empty(),
    brackets: [],
    selections: [
      {
        anchorOffset,
        headOffset: caretOffset,
        startOffset: Math.min(anchorOffset, caretOffset),
        endOffset: Math.max(anchorOffset, caretOffset),
        affinity,
      },
    ],
    metrics: {} as EditorViewSnapshot['metrics'],
    lineCount: textFields.lineStarts.length,
    contentWidth: 0,
    totalHeight: 0,
    tabSize: 4,
    foldMarkers: [],
    visibleRows: [],
    viewport: {
      scrollRow: 0,
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: 0,
      scrollWidth: 0,
      clientHeight: 0,
      clientWidth: 0,
      visibleRange: { start: 0, end: 1 } as EditorViewSnapshot['viewport']['visibleRange'],
    },
  }
}
