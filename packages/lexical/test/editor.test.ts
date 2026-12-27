import { expect, test } from 'vitest'
import {
  createEditorTextBuffer,
  createEditorBufferSession,
  type EditorToken,
  type EditorTokenStore,
} from '@singapore-editor/core'
import { type EditorInitialPaintEvent, type EditorPlugin } from '@singapore-editor/dom'
import { createLexicalPlugin, highlightLexical } from '../src/index'
import { mount } from './editorFixture'

const text = 'const total = 4\nconsole.log(total)'
const expected = highlightLexical(text).toTokens()

test('a bare editor receives colors and settles on the initial setText', () => {
  const events: EditorInitialPaintEvent[] = []
  const { editor, snapshot } = mount([createLexicalPlugin()], {
    onInitialPaint: (event) => events.push(event),
  })
  editor.setText(text)
  expect(snapshot().tokens.toTokens()).toEqual(expected)
  expect(editor.getState()).toMatchObject({
    syntaxStatus: 'plain',
    initialHighlightStatus: 'painted',
  })
  expect(events.map((event) => event.phase)).toEqual(['text', 'highlight-settled'])
  expect(events.at(-1)).toMatchObject({ status: 'painted' })
  expect(snapshot().brackets).toEqual([])
})

test('explicit preview colors never report an authoritative result', () => {
  const { editor, snapshot } = mount([createLexicalPlugin({ mode: 'preview' })])
  editor.setText(text)
  expect(snapshot().tokens.toTokens()).toEqual(expected)
  expect(editor.getState().initialHighlightStatus).toBe('plain')
})

test('standalone edits, undo and document replacement all see current tokens', () => {
  const { editor, snapshot } = mount([createLexicalPlugin()])
  editor.setText(text)
  editor.edit([{ from: 0, to: 5, text: 'let' }])
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical(text.replace('const', 'let')).toTokens(),
  )
  editor.edit([
    { from: 0, to: 0, text: '/*' },
    { from: 3, to: 3, text: '\n' },
  ])
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical('/*let\n' + text.slice(5)).toTokens(),
  )
  editor.dispatchCommand('undo')
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical(text.replace('const', 'let')).toTokens(),
  )
  editor.setText('pass', { languageId: 'plaintext' })
  expect(snapshot().tokens.length).toBe(0)
  expect(editor.getState().initialHighlightStatus).toBe('plain')
  editor.setText(text)
  expect(snapshot().tokens.toTokens()).toEqual(expected)
  editor.clearDocument()
  expect(snapshot().tokens.length).toBe(0)
  expect(editor.getState().initialHighlightStatus).toBe('idle')
})

test('host tokens, including an empty answer, win over the lexer', () => {
  const { editor, snapshot } = mount([createLexicalPlugin()])
  const supplied: EditorToken[] = [{ start: 0, end: 5, style: { color: 'red' } }]
  editor.setText(text, { tokens: supplied })
  expect(snapshot().tokens.toTokens()).toEqual(supplied)
  editor.setText(text, { tokens: [] })
  expect(snapshot().tokens.length).toBe(0)
  editor.setText(text)
  editor.setTokens(supplied)
  expect(snapshot().tokens.toTokens()).toEqual(supplied)
})

test('registrations attach and detach on the open text and stay local to a view', () => {
  const plugin = createLexicalPlugin()
  const left = mount([])
  const right = mount([plugin])
  const buffer = createEditorTextBuffer(text)
  left.editor.attachSession(createEditorBufferSession(buffer))
  right.editor.attachSession(createEditorBufferSession(buffer))
  expect(left.snapshot().tokens.length).toBe(0)
  const handle = left.editor.addPlugin(plugin)
  expect(left.snapshot().tokens.toTokens()).toEqual(expected)
  handle.dispose()
  expect(left.snapshot().tokens.length).toBe(0)
  expect(right.snapshot().tokens.toTokens()).toEqual(expected)
})

test('a plugin can supply the dialect without adding document metadata', () => {
  const { editor, snapshot } = mount([createLexicalPlugin({ language: 'tsx' })])
  const jsx = 'export const app = <div role="button">Open</div>'
  editor.setText(jsx)
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical(jsx, { language: 'tsx' }).toTokens(),
  )
})

test('a document path can select TSX and an explicit filename takes precedence', () => {
  const { editor, snapshot } = mount([createLexicalPlugin()])
  const source = 'const view = <div>Submit</div>'
  const document = { documentId: 'src/View.tsx', text: source, languageId: 'typescript' }
  editor.openDocument(document)
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical(source, { language: 'tsx' }).toTokens(),
  )
  editor.openDocument({ ...document, documentId: 'file:///work/View.tsx#rev=2', languageId: 'ts' })
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical(source, { language: 'tsx' }).toTokens(),
  )
  editor.openDocument({ ...document, documentId: 'App.tsx#diff-old' })
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical(source, { language: 'tsx' }).toTokens(),
  )
  editor.openDocument({ ...document, filename: 'src/App#old.tsx' })
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical(source, { language: 'tsx' }).toTokens(),
  )
  editor.openDocument({ ...document, filename: 'View.ts' })
  expect(snapshot().tokens.toTokens()).toEqual(
    highlightLexical(source, { language: 'ts' }).toTokens(),
  )
})

test('static export uses normalized offsets after a BOM and CRLF', () => {
  const { editor, snapshot } = mount([])
  editor.setText('\uFEFFconst a=1\r\nlet b=2')
  editor.setTokens(highlightLexical(editor.materializeFullText(), { language: 'typescript' }))
  const source = editor.materializeFullText()
  expect(source).toBe('const a=1\nlet b=2')
  expect(
    snapshot()
      .tokens.toTokens()
      .some((t) => t.start === 10 && t.end === 13),
  ).toBe(true)
})

test('viewport failures do not interrupt editing', () => {
  const plugin: EditorPlugin = {
    activate: (context) =>
      context.registerViewportHighlighter({
        mode: 'standalone',
        highlight(): EditorTokenStore {
          throw new Error('broken highlighter')
        },
      }),
  }
  const { editor, snapshot } = mount([plugin])
  editor.setText(text)
  editor.edit([{ from: 0, to: 0, text: ' ' }])
  expect(editor.getState().length).toBe(text.length + 1)
  expect(snapshot().tokens.length).toBe(0)
})

test('projected host tokens still own a plain document after an edit', () => {
  const { editor, snapshot } = mount([createLexicalPlugin()])
  const manual = { start: 0, end: 5, style: { color: 'gold' } }
  editor.setText(text, { tokens: [manual] })
  editor.edit({ from: text.length, to: text.length, text: ';' })
  expect(snapshot().tokens.toTokens()).toEqual([manual])
})
