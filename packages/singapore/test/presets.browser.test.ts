import { afterEach, beforeEach, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { find } from '@singapore-editor/find'
import {
  Editor,
  lineNumbers,
  type EditorOptions,
  type EditorPatch,
} from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
import { markdownEditor } from '@singapore-editor/singapore/markdown'
import { composer } from '@singapore-editor/singapore/composer'
import { diff, diffPlugin } from '@singapore-editor/singapore/diff'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex; width: 400px; height:240px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  host.remove()
})

test('extend code with a grammar and keep Find and history through a settings change', async () => {
  const code = codeEditor()
  code.wordWrap = true
  const options = {
    ...code,
    defaultText: 'const x = 42',
    plugins: [code.plugins, typescript()],
  } satisfies EditorOptions
  editor = new Editor(host, options)
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  expect(editor.inspect().plugins).toContain('editor.find')
  expect(editor.get(find)?.open()).toBe(true)
  editor.get(find)?.close()
  editor.edit({ from: 0, to: 0, text: 'export ' })
  const buffer = editor.getBufferSession()
  editor.update({ fontSize: 16 })
  expect(editor.isWordWrapEnabled()).toBe(true)
  expect(editor.getBufferSession()).toBe(buffer)
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe(options.defaultText)
  expect(codeEditor().wordWrap).toBe(false)
})

test('two recipes compose by spread and a nested plugin list', () => {
  const notes = markdownEditor({ mode: 'source' })
  const reading = { fontSize: 16, plugins: [find(), lineNumbers()] }
  const options = {
    ...notes,
    ...reading,
    fontSize: 18,
    plugins: [notes.plugins, reading.plugins],
  } satisfies EditorPatch
  editor = new Editor(host, options)
  editor.setText('# Title')
  expect(editor.getState().languageId).toBe('markdown')
  expect(editor.inspect('fontSize').effective).toBe(18)
  expect(editor.isWordWrapEnabled()).toBe(true)
  expect(editor.get(find)?.open()).toBe(true)
  expect(host.querySelector('.editor-virtualized-line-number')).not.toBeNull()
})

test('a copied recipe can omit gutters without losing Find', () => {
  editor = new Editor(host, { wordWrap: false, plugins: [find()] })
  editor.setText('plain')
  expect(editor.get(find)?.open()).toBe(true)
  expect(host.querySelector('.editor-virtualized-line-number')).toBeNull()
  expect(host.querySelector('[data-editor-fold-state]')).toBeNull()
})

test('switching composer callbacks updates one mounted view and submits the new text exactly once', async () => {
  const sent: string[] = []
  editor = new Editor(host, composer({ placeholder: 'old', onSubmit: () => sent.push('obsolete') }))
  const placeholder = host.querySelector('.editor-composer-placeholder')
  const input = editor.getInputElement()
  expect(input.getAttribute('autocorrect')).toBe('on')
  editor.update(
    composer({
      placeholder: 'new',
      onSubmit: (text, { intent }) => sent.push(intent + ' ' + text),
    }),
  )
  expect(placeholder?.textContent).toBe('new')
  expect(host.querySelector('.editor-composer-placeholder')).toBe(placeholder)
  editor.focus()
  await userEvent.keyboard('a{Shift>}{Enter}{/Shift}b{Enter}')
  expect(sent).toEqual(['submit a\nb'])
  editor.update({
    ...codeEditor(),
    height: 'container',
    maxHeight: undefined,
    inputKind: 'code',
    wordWrapBreak: 'character',
  })
  expect(host.querySelector('.editor-composer-placeholder')).toBeNull()
  expect(input.getAttribute('autocorrect')).toBe('off')
  expect(editor.getText()).toBe('a\nb')
  expect(editor.isWordWrapEnabled()).toBe(false)
})

test('snapshot diff owns read-only before the preference is released and live diff permits edits', () => {
  const editable: string[] = []
  editor = new Editor(host, {
    readOnly: true,
    defaultText: 'draft',
    onStateChange(state) {
      if (state.editability === 'editable') editable.push(editor.getText())
    },
  })
  editor.update({ readOnly: false, plugins: diff({ original: 'a', modified: 'b' }).plugins })
  expect(editable).toEqual([])
  expect(editor.insertText('!')).toBe(false)
  editor.update({ plugins: [diffPlugin({ source: { kind: 'live', original: 'a' } })] })
  expect(editor.inspect('readOnly').holds).toBe(0)
  editor.setText('live draft')
  expect(editor.insertText('!')).toBe(true)
})

test('the explicit diff source and the two-string form both mount the same patch', async () => {
  for (const options of [
    diff({ original: 'old', modified: 'new' }),
    diff({ source: { kind: 'snapshot', original: 'old', modified: 'new' } }),
  ]) {
    editor = new Editor(host, options)
    await expect
      .poll(() => host.querySelector('.editor-diff-row-addition')?.textContent)
      .toBe('new')
    expect(editor.getState().editability).toBe('readonly')
    editor.dispose()
  }
})

test('an obsolete setup fails before leaving a mounted writable editor', () => {
  const before = host.childElementCount
  const obsolete = { defaultText: 'protected', kit: codeEditor() }
  expect(() => new Editor(host, obsolete)).toThrow(/preset/)
  expect(host.childElementCount).toBe(before)
})
