import { expect, test } from 'vitest'
import { setupEditorTestEnvironment } from './factories/editorTestEnvironment'
import { snapshotRecorder } from './factories/snapshotRecorder'

const { mountVisibleEditor } = setupEditorTestEnvironment({ fakeTimers: true })
const red = { color: 'red' }

test('setText paints the tokens it is given, with no uncoloured update in between', () => {
  const { plugin, snapshots } = snapshotRecorder()
  const editor = mountVisibleEditor({ plugins: [plugin], documentMode: 'static' })
  editor.setText('one\ntwo', { languageId: null, tokens: [{ start: 0, end: 3, style: red }] })
  snapshots.length = 0

  editor.setText('three\nfour', { languageId: null, tokens: [{ start: 6, end: 10, style: red }] })

  expect(snapshots.length).toBeGreaterThan(0)
  for (const snapshot of snapshots) {
    expect(snapshot.tokens.toTokens()).toEqual([{ start: 6, end: 10, style: red }])
  }
})

test('setText without tokens still clears the outgoing document’s', () => {
  const editor = mountVisibleEditor({ documentMode: 'static' })
  editor.setText('one', { languageId: null, tokens: [{ start: 0, end: 3, style: red }] })

  editor.setText('two', { languageId: null })

  expect(editor['syntax'].tokens.toTokens()).toEqual([])
})

test('syncText takes the host’s tokens over the ones it projected through the edit', () => {
  const editor = mountVisibleEditor()
  editor.setText('head\ntail', { languageId: null, tokens: [{ start: 0, end: 4, style: red }] })

  editor.syncText('head\nbody\ntail', {
    languageId: null,
    tokens: [{ start: 5, end: 9, style: red }],
  })

  expect(editor.materializeFullText()).toBe('head\nbody\ntail')
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 5, end: 9, style: red }])
})

test('syncText with tokens never shows the new text under the projected ones', () => {
  const { plugin, snapshots } = snapshotRecorder()
  const editor = mountVisibleEditor({ plugins: [plugin] })
  editor.setText('head\ntail', { languageId: null, tokens: [{ start: 0, end: 4, style: red }] })
  snapshots.length = 0

  editor.syncText('head\nbody\ntail', {
    languageId: null,
    tokens: [{ start: 5, end: 9, style: red }],
  })

  expect(snapshots.length).toBeGreaterThan(0)
  for (const snapshot of snapshots) {
    expect(snapshot.tokens.toTokens()).toEqual([{ start: 5, end: 9, style: red }])
  }
})
