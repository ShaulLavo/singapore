import { Editor, folding, lineNumbers } from '@singapore-editor/singapore'
import { afterEach, beforeEach, expect, test } from 'vitest'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:500px;height:240px'
  document.body.append(host)
})
afterEach(() => {
  editor?.dispose()
  host.remove()
})

const toggle = () => host.querySelector('.editor-virtualized-fold-toggle:not([hidden])')
const body = () =>
  Array.from(host.querySelectorAll<HTMLElement>('.editor-virtualized-row:not([hidden])')).some(
    (row) => row.textContent?.includes('body'),
  )

test('folds only when enabled and restores the view after losing the last owner', async () => {
  editor = new Editor(host, { wordWrap: true, plugins: [lineNumbers()] })
  editor.setText('head\n  body\n  tail\nend')
  const session = editor.getBufferSession()
  editor.edit({ from: 0, to: 0, text: 'a' })
  expect(editor.fold(0)).toBe(false)
  expect(editor.dispatchCommand('editor.foldAll')).toBe(false)
  expect(toggle()).toBeNull()
  const folds = editor.add(folding())
  await expect.poll(toggle).not.toBeNull()
  expect(editor.fold(0)).toBe(true)
  expect(body()).toBe(false)
  const second = editor.add(folding())
  folds.dispose()
  expect(body()).toBe(false)
  second.dispose()
  expect(toggle()).toBeNull()
  expect(body()).toBe(true)
  expect(editor.getBufferSession()).toBe(session)
  expect(editor.isWordWrapEnabled()).toBe(true)
  editor.update({ plugins: [lineNumbers(), folding()] })
  await expect.poll(body).toBe(false)
  expect(editor.unfold(0)).toBe(true)
  editor.update({ plugins: [] })
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('head\n  body\n  tail\nend')
})

test('a late command-only plugin takes the current syntax ranges without a gutter', () => {
  editor = new Editor(host, { defaultText: 'head\nbody\ntail\nend' })
  editor.setSyntaxFolds([
    {
      startIndex: 4,
      endIndex: 14,
      startLine: 0,
      endLine: 2,
      languageId: 'typescript',
      type: 'statement_block',
    },
  ])
  const foldingOnly = editor.add(folding({ gutter: false }))
  expect(toggle()).toBeNull()
  expect(editor.fold(0)).toBe(true)
  expect(body()).toBe(false)
  foldingOnly.dispose()
  expect(body()).toBe(true)
  editor.setText('one\ntwo\nthree')
  editor.add(folding({ gutter: false }))
  expect(editor.fold(0)).toBe(false)
})

test('unloading a folding plugin while work is queued never hides rows later', async () => {
  editor = new Editor(host, { plugins: [folding()] })
  editor.setText('head\n  body\n'.repeat(5000))
  editor.update({ plugins: [] })
  await new Promise(requestAnimationFrame)
  expect(toggle()).toBeNull()
  expect(editor.fold(0)).toBe(false)
  expect(body()).toBe(true)
})
