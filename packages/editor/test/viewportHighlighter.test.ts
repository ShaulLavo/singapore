import { expect, test, vi } from 'vitest'
import {
  createEmptySyntaxResult,
  EditorTokenStore,
  type EditorSyntaxRange,
} from '@singapore-editor/core'
import { createEditorHighlighterOperation } from '@singapore-editor/core/internals'
import { createEditorSyntaxController } from '../src/editor/language/syntaxController'
import { EditorPlainSyntax } from '../src/editor/language/syntaxPipeline'
import type { EditorPlugin, EditorViewportHighlightRequest } from '../src/plugins'
import { setupEditorTestEnvironment } from './factories/editorTestEnvironment'
import { createEmptySyntaxRuntime, createSyntaxPlugin } from './factories/syntaxRuntime'

const { mountVisibleEditor } = setupEditorTestEnvironment()

function tint({ ranges }: EditorViewportHighlightRequest) {
  return EditorTokenStore.fromTokens(
    ranges.map(({ startIndex, endIndex }) => ({
      start: startIndex,
      end: endIndex,
      style: { color: 'orange' },
    })),
  )
}

function viewport(highlight = tint, mode: 'standalone' | 'preview' = 'standalone'): EditorPlugin {
  return { activate: (context) => context.registerViewportHighlighter({ mode, highlight }) }
}

function backend(analyze: () => Promise<{ tokens: EditorTokenStore }>): EditorPlugin {
  const operation = createEditorHighlighterOperation(() => ({ analyze, dispose() {} }))
  return {
    activate: (context) => context.registerHighlighter({ operation }, createEditorSyntaxController),
  }
}

test('standalone colors are available for rich copy without loading the analysis controller', () => {
  const editor = mountVisibleEditor({ plugins: [viewport()] })
  editor.setText('hello')
  const syntax = editor['syntax']
  expect(syntax).toBeInstanceOf(EditorPlainSyntax)
  expect(syntax.copyTokens).toBe(syntax.tokens)
  expect(syntax.copyTokens.tokenAt(0).style.color).toBe('orange')
  const plugin = viewport(tint, 'preview')
  editor.setPlugins([plugin])
  expect(syntax.copyTokens.length).toBe(0)
  expect(syntax.tokens.length).toBe(1)
  editor.removePlugin(plugin)
  expect(syntax.tokens.length).toBe(0)
  expect(editor['view']['view'].overlays.tokens.length).toBe(0)
})

test('waiting for a full answer never makes the viewport source authoritative', async () => {
  const reply = Promise.withResolvers<{ tokens: EditorTokenStore }>()
  const editor = mountVisibleEditor({ plugins: [viewport(), backend(() => reply.promise)] })
  editor.setText('hello', { languageId: 'javascript' })
  expect(editor.getState().initialHighlightStatus).toBe('loading')
  expect(editor['syntax'].tokens.length).toBe(1)
  expect(editor['syntax'].copyTokens.length).toBe(0)
  editor.edit([{ from: 3, to: 3, text: 'a' }])
  expect(editor['syntax'].tokens.endAt(0)).toBe(6)
  expect(editor['syntax'].copyTokens.length).toBe(0)
  reply.resolve({ tokens: EditorTokenStore.empty() })
  await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
  expect(editor['syntax'].tokens.length).toBe(0)
  expect(editor['view']['view'].overlays.tokens.length).toBe(0)
})

test('authoritative plain ranges survive a scroll across the coverage boundary', async () => {
  const line = 'const abc = 10;\n'
  const calls: EditorSyntaxRange[] = []
  const release = Promise.withResolvers<void>()
  let paused = false
  const plugin = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    queryRange: async (range) => {
      if (paused) await release.promise
      calls.push(range)
      return createEmptySyntaxResult({ requestedRanges: [range] })
    },
  }))
  const editor = mountVisibleEditor({
    plugins: [plugin, viewport(tint, 'preview')],
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText(line.repeat(50_000), { languageId: 'javascript' })
  await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
  expect(editor['syntax'].tokens.length).toBe(0)
  const covered = Math.max(...calls.map((range) => range.endIndex))
  paused = true
  try {
    editor.setScrollPosition({ top: (Math.floor(covered / line.length) - 2) * 20 })
    const paint = editor['syntax'].tokens
    expect(paint.length).toBeGreaterThan(0)
    expect(paint.startAt(0)).toBeGreaterThanOrEqual(covered)
    expect(editor['syntax'].copyTokens.length).toBe(0)
  } finally {
    release.resolve()
  }
  await expect.poll(() => editor['syntax'].tokens.length).toBe(0)
})

test('disposing the source during a pending worker request drops the preview only', async () => {
  const reply = Promise.withResolvers<{ tokens: EditorTokenStore }>()
  const editor = mountVisibleEditor({ plugins: [backend(() => reply.promise)] })
  editor.setText('hello', { languageId: 'javascript' })
  const handle = editor.addPlugin(viewport(tint, 'preview'))
  expect(editor['syntax'].tokens.length).toBe(1)
  handle.dispose()
  expect(editor['syntax'].tokens.length).toBe(0)
  const tokens = EditorTokenStore.fromTokens([{ start: 0, end: 2, style: { color: 'blue' } }])
  reply.resolve({ tokens })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(tokens.toTokens())
  const highlight = vi.fn(tint)
  editor.addPlugin(viewport(highlight))
  expect(highlight).not.toHaveBeenCalled()
  expect(editor['syntax'].tokens.toTokens()).toEqual(tokens.toTokens())
})

test('typing leaves settled colors on untouched rows while the worker catches up', async () => {
  const result = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
  const editor = mountVisibleEditor({
    plugins: [viewport(), backend(async () => ({ tokens: result }))],
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo\nthree', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(result.toTokens())
  editor.edit({ from: 4, to: 7, text: 'other' })
  const tokens = editor['syntax'].tokens.toTokens()
  expect(tokens).toEqual([
    { start: 0, end: 3, style: { color: 'blue' } },
    { start: 4, end: 9, style: { color: 'orange' } },
  ])
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(result.toTokens())
})

test('edits on separated rows keep the worker colors between the cursors', async () => {
  const answer = EditorTokenStore.fromTokens([{ start: 4, end: 7, style: { color: 'blue' } }])
  const editor = mountVisibleEditor({
    plugins: [viewport(), backend(async () => ({ tokens: answer }))],
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo\nthree', { languageId: 'rust' })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
  editor.edit([
    { from: 8, to: 13, text: 'end' },
    { from: 0, to: 3, text: 'first' },
  ])
  expect(editor['syntax'].tokens.toTokens()).toEqual([
    { start: 0, end: 5, style: { color: 'orange' } },
    { start: 6, end: 9, style: { color: 'blue' } },
    { start: 10, end: 13, style: { color: 'orange' } },
  ])
})

test('adding and removing the backend transfers copy ownership on the same text', async () => {
  const editor = mountVisibleEditor({ plugins: [viewport()] })
  editor.setText('hello', { languageId: 'typescript' })
  expect(editor['syntax'].copyTokens.length).toBe(1)
  const answer = EditorTokenStore.fromTokens([{ start: 0, end: 2, style: { color: 'blue' } }])
  const worker = editor.addPlugin(backend(async () => ({ tokens: answer })))
  expect(editor['syntax'].copyTokens.length).toBe(0)
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual(answer.toTokens())
  worker.dispose()
  expect(editor['syntax'].tokens.tokenAt(0).style.color).toBe('orange')
  expect(editor['syntax'].copyTokens).toBe(editor['syntax'].tokens)
  expect(editor.getState().initialHighlightStatus).toBe('painted')
})

test('an unavailable highlighter leaves the preview visible without hiding its failure', async () => {
  const editor = mountVisibleEditor({
    plugins: [
      viewport(tint, 'preview'),
      backend(async () => {
        throw new Error('worker unavailable')
      }),
    ],
  })
  editor.setText('hello', { languageId: 'javascript' })
  await expect.poll(() => editor.getState().initialHighlightStatus, { timeout: 4000 }).toBe('error')
  expect(editor['syntax'].tokens.length).toBe(1)
  expect(editor['syntax'].copyTokens.length).toBe(0)
})
