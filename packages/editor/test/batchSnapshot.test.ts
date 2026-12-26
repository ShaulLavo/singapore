import { expect, test } from 'vitest'
import {
  createEditorBufferSession,
  createEditorTextBuffer,
  createEditorViewSession,
  type TextReadSnapshot,
  type DocumentSyncPoint,
} from '@singapore-editor/core'

import type { Editor, EditorOptions } from '../src/editor'

import type { EditorViewSnapshot } from '../src/plugins'
import { setupEditorTestEnvironment } from './factories/editorTestEnvironment'

const { mountVisibleEditor } = setupEditorTestEnvironment({ fakeTimers: true })

function mountEditor(options: EditorOptions = {}): Editor {
  const editor = mountVisibleEditor(options)
  editor['view'].setScrollMetrics(0, 240, 640)
  return editor
}

test('shared-view snapshots publish text, selections and synchronization from one generation', () => {
  const buffer = createEditorTextBuffer('alpha\nbeta\ngamma')
  const committedPoints = new Map<TextReadSnapshot, DocumentSyncPoint>()
  buffer.subscribe(({ change }) =>
    committedPoints.set(change.textSnapshot, buffer.getDocumentSyncPoint()),
  )
  const snapshots: EditorViewSnapshot[] = []
  const first = mountEditor()
  let reentered = false
  const second = mountEditor({
    onChange: (_state, change) => {
      if (change?.kind !== 'edit' || reentered) return
      reentered = true
      second.edit([
        { from: 0, to: 0, text: 'X'.repeat(20) },
        { from: 6, to: 6, text: 'Y'.repeat(20) },
      ])
    },
  })
  const third = mountEditor({
    plugins: [
      {
        activate: (context) =>
          context.registerViewContribution({
            createContribution: () => ({
              update: (snapshot, _kind, change) => {
                if (change?.kind === 'edit') snapshots.push(snapshot)
              },
              dispose() {},
            }),
          }),
      },
    ],
  })
  first.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'first')))
  second.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'second')))
  third.attachSession(createEditorBufferSession(buffer, createEditorViewSession(buffer, 'third')))
  third.setSelection(buffer.getSnapshot().length)
  const initialPoint = buffer.getDocumentSyncPoint()

  first.edit([
    { from: 0, to: 1, text: 'A' },
    { from: 11, to: 12, text: 'G' },
  ])

  expect(snapshots.length).toBeGreaterThan(0)
  for (const snapshot of snapshots) {
    expect(snapshot.documentSyncPoint).toEqual(committedPoints.get(snapshot.textSnapshot))
    expect(snapshot.changesSinceDocumentSyncPoint(initialPoint, null)?.syncPointAfter).toEqual(
      snapshot.documentSyncPoint,
    )
    expect(
      snapshot.selections.every(
        (selection) => selection.headOffset <= snapshot.textSnapshot.length,
      ),
    ).toBe(true)
  }
  for (const editor of [first, second, third]) {
    expect(editor['view']['view'].rows.model.textSnapshot).toBe(buffer.getTextSnapshot())
  }
})
