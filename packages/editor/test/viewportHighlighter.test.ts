import { expect, test, vi } from 'vitest'
import {
  createEmptySyntaxResult,
  createStringTextSnapshot,
  EditorTokenStore,
  type EditorSyntaxRange,
} from '@singapore-editor/core'
import {
  createEditorHighlighterOperation,
  createEditorStructuralOperation,
} from '@singapore-editor/core/internals'
import { createPlugin, tokensInput } from '../src/createPlugin'
import { createEditorSyntaxController } from '../src/editor/language/syntaxController'
import { EditorPlainSyntax } from '../src/editor/language/syntaxPipeline'
import * as preview from '../src/editor/language/previewRows'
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

function viewport(
  highlight: (request: EditorViewportHighlightRequest) => EditorTokenStore | null = tint,
  mode: 'standalone' | 'preview' = 'standalone',
): EditorPlugin {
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
  editor.update({ plugins: [plugin] })
  expect(syntax.copyTokens.length).toBe(0)
  expect(syntax.tokens.length).toBe(1)
  editor.update({ plugins: [] })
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

test('clearing an explicit empty list restores standalone highlighting without replacing text', () => {
  const editor = mountVisibleEditor({ plugins: [viewport()] })
  editor.setText('one', { tokens: [] })
  const snapshot = editor.getTextSnapshot()
  expect(editor['syntax'].tokens.length).toBe(0)
  editor.releaseHostTokens()
  expect(editor.getTextSnapshot()).toBe(snapshot)
  expect(editor['syntax'].tokens.styleAt(0).color).toBe('orange')
  expect(editor['syntax'].copyTokens).toBe(editor['syntax'].tokens)
})

test('releasing host tokens also restores worker ownership and copy', async () => {
  const answer = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
  const editor = mountVisibleEditor({
    plugins: [viewport(), backend(async () => ({ tokens: answer }))],
  })
  editor.setText('one', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual(answer.toTokens())
  editor.setTokens([])
  expect(editor['syntax'].copyTokens.length).toBe(0)
  editor.releaseHostTokens()
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual(answer.toTokens())
  expect(editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
})

test('releasing host tokens after an atomic round trip refreshes unchanged mounted rows', () => {
  const editor = mountVisibleEditor({ plugins: [viewport()], lineHeight: 20, folding: false })
  editor['view'].setScrollMetrics(0, 240)
  editor.setText('one\n'.repeat(3000), { tokens: [] })
  const row = editor['view'].getState().mountedRows[0]!.element
  editor.runInPresentationUpdate(() => {
    editor.setScrollPosition({ top: 12000 })
    editor.setScrollPosition({ top: 0 })
    editor.releaseHostTokens()
  })
  expect(editor['view'].getState().mountedRows[0]!.element).toBe(row)
  expect(editor['syntax'].tokens.toTokens()[0]?.style.color).toBe('orange')
  expect(editor['syntax'].copyTokens).toBe(editor['syntax'].tokens)
  expect(editor['view']['view'].overlays.tokens).toBe(editor['syntax'].tokens)
})

test('a language-only change republishes standalone colors and copy without a remount', () => {
  const conditional = viewport((request) => (request.languageId === 'rust' ? tint(request) : null))
  const editor = mountVisibleEditor({ plugins: [conditional], folding: false })
  const text = 'fn main() {}'
  editor.setText(text, { languageId: 'plaintext' })
  expect(editor.getState().initialHighlightStatus).toBe('plain')
  editor.configureDocument({ languageId: 'rust' })
  expect(editor['syntax'].tokens.length).toBe(1)
  expect(editor['syntax'].copyTokens.length).toBe(1)
  expect(editor.getState().initialHighlightStatus).toBe('painted')
  editor.syncText(text, { languageId: 'plaintext' })
  expect(editor['syntax'].tokens.length).toBe(0)
  expect(editor['syntax'].copyTokens.length).toBe(0)
  expect(editor.getState().initialHighlightStatus).toBe('plain')
  editor.syncText(text, { languageId: 'rust' })
  expect(editor['syntax'].copyTokens.length).toBe(1)
  expect(editor.getState().initialHighlightStatus).toBe('painted')
})

test('viewport metadata can change without setting a language for the document parser', () => {
  const highlight = vi.fn(tint)
  const editor = mountVisibleEditor({ plugins: [viewport(highlight)], folding: false })
  const viewportHighlight = { languageId: 'rust', filename: 'main.rs' }
  editor.setText('fn main() {}', { viewportHighlight })
  const snapshot = editor.getTextSnapshot()
  expect(editor.getState().languageId).toBeNull()
  expect(highlight.mock.calls.at(-1)?.[0]).toMatchObject(viewportHighlight)
  highlight.mockClear()
  editor.configureDocument({ viewportHighlight: { ...viewportHighlight } })
  expect(highlight).not.toHaveBeenCalled()
  const next = { languageId: 'python', filename: 'main.py' }
  editor.configureDocument({ viewportHighlight: next })
  expect(highlight.mock.calls.at(-1)?.[0]).toMatchObject(next)
  expect(editor.getState().languageId).toBeNull()
  expect(editor.getTextSnapshot()).toBe(snapshot)
  editor.configureDocument({ viewportHighlight: undefined })
  expect(highlight.mock.calls.at(-1)?.[0]).toMatchObject({ languageId: null, filename: undefined })
})

test('removing structural paint restores the host colors still used for copy', async () => {
  const ready = Promise.withResolvers<void>()
  const host = [{ start: 0, end: 3, style: { color: 'purple' } }]
  const structural = [{ start: 0, end: 3, style: { color: 'blue' } }]
  const parser = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    async analyze() {
      await ready.promise
      return { ...createEmptySyntaxResult(), tokens: structural }
    },
  }))
  const viewportPlugin = viewport()
  const editor = mountVisibleEditor({ plugins: [viewportPlugin, parser] })
  editor.setText('one', { languageId: 'typescript', tokens: host })
  expect(editor['syntax'].tokens.toTokens()).toEqual(host)
  ready.resolve()
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(structural)
  expect(editor['syntax'].copyTokens.toTokens()).toEqual(host)
  editor.update({ plugins: [viewportPlugin] })
  expect(editor['syntax'].tokens.toTokens()).toEqual(host)
  expect(editor['view']['view'].overlays.tokens.toTokens()).toEqual(host)
  expect(editor['syntax'].copyTokens.toTokens()).toEqual(host)
  editor.releaseHostTokens()
  expect(editor['syntax'].tokens.styleAt(0).color).toBe('orange')
})

test('nested presentation updates publish initial paint only after mounting the final document', () => {
  const paints: string[] = []
  const editor = mountVisibleEditor({
    plugins: [viewport()],
    onInitialPaint(event) {
      paints.push(event.phase === 'text' ? 'text' : event.status)
    },
  })
  editor.runInPresentationUpdate(() => {
    editor.setText('old')
    editor.runInPresentationUpdate(() => editor.setText('const x = 1'))
    expect(paints).toEqual([])
  })
  expect(paints).toEqual(['text', 'painted'])
  expect(editor.getState().initialHighlightStatus).toBe('painted')
  expect(editor['syntax'].copyTokens.endAt(0)).toBe(11)
})

test.each(['remove', 'reject'])(
  'lazy parser %s restores standalone ownership before settlement',
  async (how) => {
    const pending = Promise.withResolvers<typeof createEditorSyntaxController>()
    const operation = createEditorStructuralOperation(() => createEmptySyntaxRuntime())
    const load = vi.fn(() => pending.promise)
    const parser: EditorPlugin = {
      activate: (context) => context.registerSyntaxProvider({ operation }, { load }),
    }
    const settled: string[] = []
    const viewportPlugin = viewport()
    const editor = mountVisibleEditor({
      plugins: [viewportPlugin, parser],
      onInitialPaint(event) {
        if (event.phase === 'highlight-settled') settled.push(event.status)
      },
    })
    editor.setText('one', { languageId: 'typescript' })
    await expect.poll(() => load.mock.calls.length).toBe(1)
    expect(settled).toEqual([])
    expect(editor['syntax'].copyTokens.length).toBe(0)
    if (how === 'remove') editor.update({ plugins: [viewportPlugin] })
    else pending.reject(new Error('controller failed'))
    await expect.poll(() => editor['syntax'].copyTokens.length).toBe(1)
    pending.resolve(createEditorSyntaxController)
    expect(editor.getState().initialHighlightStatus).toBe('painted')
    expect(settled).toEqual(['painted'])
  },
)

test('retiring a pending highlighter after an edit keeps the projected host base', async () => {
  const reply = Promise.withResolvers<{ tokens: EditorTokenStore }>()
  const analyze = vi.fn(() => reply.promise)
  const worker = backend(analyze)
  const viewportPlugin = viewport()
  const editor = mountVisibleEditor({ plugins: [viewportPlugin, worker] })
  editor.setText('one\ntwo', { languageId: 'typescript' })
  await expect.poll(() => analyze.mock.calls.length).toBeGreaterThan(0)
  const purple = { color: 'purple' }
  editor.setTokens([{ start: 0, end: 3, style: purple }])
  editor.edit({ from: 4, to: 7, text: 'TWO' })
  editor.update({ plugins: [viewportPlugin] })
  reply.resolve({ tokens: EditorTokenStore.empty() })
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 0, end: 3, style: purple }])
  expect(editor['view']['view'].overlays.tokens).toBe(editor['syntax'].tokens)
  editor.releaseHostTokens()
  expect(editor['syntax'].tokens.styleAt(0).color).toBe('orange')
})

test.each(['empty', 'nonempty'])(
  'a worker can accept the same %s token store as the host',
  async (kind) => {
    const reply = Promise.withResolvers<void>()
    const tokens =
      kind === 'empty'
        ? EditorTokenStore.empty()
        : EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'purple' } }])
    const worker = backend(async () => {
      await reply.promise
      return { tokens, theme: { foregroundColor: '#335577' } }
    })
    const viewportPlugin = viewport()
    const editor = mountVisibleEditor({ plugins: [viewportPlugin, worker] })
    editor.setText('one', { languageId: 'typescript' })
    editor.setTokens(kind === 'empty' ? [] : tokens)
    expect(editor['syntax'].tokens).toBe(tokens)
    reply.resolve()
    await expect.poll(() => editor['syntax'].theme?.foregroundColor).toBe('#335577')
    editor.update({ plugins: [viewportPlugin] })
    expect(editor['syntax'].tokens.toTokens()[0]?.style.color).toBe('orange')
    expect(editor['syntax'].copyTokens).toBe(editor['syntax'].tokens)
  },
)

test('a highlighter that declines the document settles after standalone ownership ends', () => {
  const settled: { status: string; copied: number }[] = []
  const editor = mountVisibleEditor({
    plugins: [viewport()],
    onInitialPaint(event) {
      if (event.phase !== 'highlight-settled') return
      settled.push({ status: event.status, copied: editor['syntax'].copyTokens.length })
    },
  })
  editor.setText('one', { languageId: 'typescript' })
  expect(settled).toEqual([{ status: 'painted', copied: 1 }])
  settled.length = 0
  const operation = createEditorHighlighterOperation(() => null)
  editor.add({
    activate: (context) => context.registerHighlighter({ operation }, createEditorSyntaxController),
  })
  expect(editor.getState().initialHighlightStatus).toBe('plain')
  expect(editor['syntax'].copyTokens.length).toBe(0)
  expect(settled).toEqual([{ status: 'plain', copied: 0 }])
})

test('a worker answer superseding host colors is released when its provider leaves', async () => {
  const reply = Promise.withResolvers<{ tokens: EditorTokenStore }>()
  const worker = backend(() => reply.promise)
  const viewportPlugin = viewport()
  const editor = mountVisibleEditor({ plugins: [viewportPlugin, worker] })
  editor.setText('one', { languageId: 'typescript' })
  editor.setTokens([{ start: 0, end: 3, style: { color: 'purple' } }])
  expect(editor['syntax'].copyTokens.styleAt(0).color).toBe('purple')
  const tokens = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
  reply.resolve({ tokens })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual(tokens.toTokens())
  editor.update({ plugins: [viewportPlugin] })
  expect(editor['syntax'].tokens.styleAt(0).color).toBe('orange')
  expect(editor['syntax'].copyTokens).toBe(editor['syntax'].tokens)
})

test('the last highlighter settles after standalone paint is restored', async () => {
  const tokens = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
  const worker = backend(async () => ({ tokens }))
  const settled: string[] = []
  const viewportPlugin = viewport()
  const editor = mountVisibleEditor({
    plugins: [viewportPlugin, worker],
    onInitialPaint(event) {
      if (event.phase === 'highlight-settled') settled.push(event.status)
    },
  })
  editor.setText('one', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(tokens.toTokens())
  settled.length = 0
  editor.update({ plugins: [viewportPlugin] })
  expect(editor.getState().initialHighlightStatus).toBe('painted')
  expect(settled).toEqual(['painted'])
})

test.each(['scroll first', 'remove first'])(
  'retiring a worker in an atomic scroll settles on the final window (%s)',
  async (order) => {
    const tokens = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
    const worker = backend(async () => ({ tokens }))
    const events: string[] = []
    const viewportPlugin = viewport()
    const editor = mountVisibleEditor({
      plugins: [viewportPlugin, worker],
      folding: false,
      lineHeight: 20,
      onInitialPaint(event) {
        events.push(event.phase === 'text' ? 'text' : event.status)
      },
    })
    editor['view'].setScrollMetrics(0, 200)
    editor.setText('one\n'.repeat(3000), { languageId: 'typescript' })
    await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual(tokens.toTokens())
    events.length = 0
    editor.runInPresentationUpdate(() => {
      if (order === 'scroll first') editor.setScrollPosition({ top: 12000 })
      editor.update({ plugins: [viewportPlugin] })
      if (order === 'remove first') editor.setScrollPosition({ top: 12000 })
      expect(events).toEqual([])
    })
    expect(events).toEqual(['painted'])
    expect(editor['syntax'].copyTokens.startAt(0)).toBeGreaterThan(1000)
    expect(editor['syntax'].copyTokens).toBe(editor['syntax'].tokens)
  },
)

test('a pending same-text language change drops the previous worker acceptance', async () => {
  const answer = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
  const editor = mountVisibleEditor({
    plugins: [viewport(), backend(async () => ({ tokens: answer }))],
    folding: false,
  })
  editor.setText('one\ntwo', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual(answer.toTokens())
  editor.configureDocument({ languageId: 'javascript' })
  expect(editor['syntax'].copyTokens.length).toBe(0)
  expect(editor['syntax'].tokens.styleAt(0).color).toBe('orange')
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
})

test('a full structural response protects unchanged rows during another parse', async () => {
  const tokens = [{ start: 0, end: 3, style: { color: 'blue' } }]
  const reply = Promise.withResolvers<void>()
  let paused = false
  const parser = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    async analyze() {
      if (paused) await reply.promise
      return { ...createEmptySyntaxResult(), tokens }
    },
  }))
  const editor = mountVisibleEditor({ plugins: [viewport(), parser], lineHeight: 20 })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo\nthree', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(tokens)
  paused = true
  try {
    editor.edit({ from: 4, to: 7, text: 'other' })
    expect(editor['syntax'].tokens.toTokens()).toEqual(
      tokens.concat({ start: 4, end: 9, style: { color: 'orange' } }),
    )
  } finally {
    reply.resolve()
  }
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(tokens)
})

test('switching from full to range answers retires previously edited rows', async () => {
  const reply = Promise.withResolvers<void>()
  let ranged = false
  let paused = false
  const full = { start: 0, end: 3, style: { color: 'blue' } }
  const fresh = { ...full, style: { color: 'purple' } }
  const parser = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    canQueryRange: () => ranged,
    analyze: async () => ({ ...createEmptySyntaxResult(), tokens: [full] }),
    async queryRange(range) {
      if (paused) await reply.promise
      return { ...createEmptySyntaxResult({ requestedRanges: [range] }), tokens: [fresh] }
    },
  }))
  const editor = mountVisibleEditor({
    plugins: [viewport(), parser],
    folding: false,
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo\n' + 'later\n'.repeat(15000), { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()[0]).toEqual(full)
  ranged = true
  editor.edit({ from: 1, to: 2, text: 'N' })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()[0]).toEqual(fresh)
  paused = true
  try {
    editor.edit({ from: 5, to: 6, text: 'W' })
    expect(editor['syntax'].tokens.toTokens()).toEqual([
      fresh,
      { start: 4, end: 7, style: { color: 'orange' } },
    ])
  } finally {
    reply.resolve()
  }
})

test('replacing a range provider does not grant its answer full-document ownership', async () => {
  const ready = Promise.withResolvers<void>()
  const lexer = viewport()
  const first = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    queryRange: async (range) => createEmptySyntaxResult({ requestedRanges: [range] }),
  }))
  const next = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    async analyze() {
      await ready.promise
      return createEmptySyntaxResult()
    },
  }))
  const editor = mountVisibleEditor({ plugins: [lexer, first], folding: false, lineHeight: 20 })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one two three\n'.repeat(50000), { languageId: 'typescript' })
  await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
  editor.add(next)
  editor.update({ plugins: [lexer] })
  try {
    editor.setScrollPosition({ top: 600000 })
    const tokens = editor['syntax'].tokens
    expect(tokens.toTokens()[0]?.style.color).toBe('orange')
    expect(tokens.startAt(0)).toBeGreaterThan(350000)
  } finally {
    ready.resolve()
  }
  await expect.poll(() => editor['syntax'].tokens.length).toBe(0)
})

test('a partial answer from a full-only runtime owns only its covered range', async () => {
  const blue = { start: 0, end: 3, style: { color: 'blue' } }
  const partial = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    async analyze() {
      const result = createEmptySyntaxResult()
      const coveredRange = { startIndex: 0, endIndex: 3 }
      return {
        ...result,
        tokens: [blue],
        projection: { ...result.projection, analysis: { kind: 'partial', coveredRange } },
      }
    },
  }))
  const editor = mountVisibleEditor({ plugins: [viewport(), partial], folding: false })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual([blue])
  expect(editor['syntax'].tokens.toTokens()).toEqual([
    blue,
    { start: 3, end: 7, style: { color: 'orange' } },
  ])
  editor.edit({ from: 5, to: 6, text: 'W' })
  expect(editor['syntax'].tokens.toTokens().at(-1)?.end).toBe(7)
  expect(editor['syntax'].tokens.toTokens()[0]).toEqual(blue)
})

test('after visible coverage settles an offscreen batch leaves no rows to project', async () => {
  let color = 'blue'
  const parser = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    async queryRange(range) {
      return {
        ...createEmptySyntaxResult({ requestedRanges: [range] }),
        tokens: [{ start: range.startIndex, end: range.startIndex + 1, style: { color } }],
      }
    },
  }))
  const editor = mountVisibleEditor({
    plugins: [viewport(), parser],
    folding: false,
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  const prefix = 'one\ntwo\n' + 'unchanged\n'.repeat(30000)
  editor.setText(prefix + 'a\nb\n'.repeat(2000), { languageId: 'typescript' })
  const first = () => editor['syntax'].copyTokens.toTokens()[0]?.style.color
  await expect.poll(first).toBe('blue')
  color = 'purple'
  const changes = Array.from({ length: 2000 }, (_, i) => {
    const from = prefix.length + i * 4
    return { from, to: from + 1, text: 'z' }
  })
  editor.edit(changes.concat({ from: 4, to: 5, text: 'T' }))
  await expect.poll(first).toBe('purple')
  const rows = vi.spyOn(preview, 'previewRows')
  try {
    editor.edit({ from: 5, to: 5, text: '!' })
    expect(rows.mock.calls[0]?.[2]).toHaveLength(0)
  } finally {
    rows.mockRestore()
  }
})

test('a partial first-row response leaves later pending edits eligible on the next change', async () => {
  let partial = false
  const plugin = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    async queryRange(range) {
      const coveredRange = partial ? { startIndex: 0, endIndex: 3 } : range
      const answer = createEmptySyntaxResult({ requestedRanges: [coveredRange] })
      const color = partial ? 'purple' : 'blue'
      const tokens = [{ start: 0, end: 3, style: { color } }]
      if (!partial) return { ...answer, tokens }
      return {
        ...answer,
        tokens,
        degraded: { kind: 'request-failed', message: 'only the first row is available' },
        projection: { ...answer.projection, analysis: { kind: 'partial', coveredRange } },
      }
    },
  }))
  const editor = mountVisibleEditor({
    plugins: [viewport(), plugin],
    folding: false,
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo\nthree\n' + 'later\n'.repeat(12000), { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()[0]?.style.color).toBe('blue')
  partial = true
  editor.edit({ from: 8, to: 13, text: 'THREE' })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()[0]?.style.color).toBe('purple')
  const third = { start: 8, end: 13, style: { color: 'orange' } }
  expect(editor['syntax'].tokens.toTokens()).toContainEqual(third)
  editor.edit({ from: 4, to: 7, text: 'TWO' })
  expect(editor['syntax'].tokens.toTokens()).toContainEqual(third)
  expect(editor['syntax'].tokens.toTokens()[0]?.style.color).toBe('purple')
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
  const handle = editor.add(viewport(tint, 'preview'))
  expect(editor['syntax'].tokens.length).toBe(1)
  handle.dispose()
  expect(editor['syntax'].tokens.length).toBe(0)
  const tokens = EditorTokenStore.fromTokens([{ start: 0, end: 2, style: { color: 'blue' } }])
  reply.resolve({ tokens })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(tokens.toTokens())
  const highlight = vi.fn(tint)
  editor.add(viewport(highlight))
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

test.each(['throw', 'decline'])(
  'withdrawing a preview restores earlier rows on %s',
  async (outcome) => {
    const answer = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
    const reply = Promise.withResolvers<void>()
    let paused = false
    let withdraw = false
    const plugin = viewport((request) => {
      if (!withdraw) return tint(request)
      if (outcome === 'throw') throw new Error('preview failed')
      return null
    })
    const worker = backend(async () => {
      if (paused) await reply.promise
      return { tokens: answer }
    })
    const editor = mountVisibleEditor({
      plugins: [plugin, worker],
      tokenPainting: 'spans',
      folding: false,
    })
    editor['view'].setScrollMetrics(0, 200)
    const host = editor['view'].scrollElement
    const colored = () =>
      host.querySelector('[data-editor-virtual-row="0"] .editor-token')?.textContent
    editor.setText('one two\nthree', { languageId: 'typescript' })
    await expect.poll(colored).toBe('one')
    paused = true
    try {
      editor.edit({ from: 4, to: 7, text: 'end' })
      expect(colored()).toBe('one end')
      withdraw = true
      editor.edit({ from: 8, to: 9, text: 'T' })
      expect(editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
      expect(colored()).toBe('one')
    } finally {
      reply.resolve()
    }
  },
)

test.each([false, true])(
  'preview fills a dropped multiline worker token (nested: %s)',
  async (nested) => {
    const text = '/* first\nmiddle\nlast */\nplain'
    const end = text.indexOf('\nplain')
    const tokens = [{ start: 0, end, style: { color: 'blue' } }]
    if (nested) tokens.push({ start: 9, end: 15, style: { color: 'purple' } })
    const answer = EditorTokenStore.fromTokens(tokens)
    expect(answer.monotonicEnd).toBe(!nested)
    const reply = Promise.withResolvers<void>()
    let paused = false
    const worker = backend(async () => {
      if (paused) await reply.promise
      return { tokens: answer }
    })
    const editor = mountVisibleEditor({ plugins: [viewport(), worker], folding: false })
    editor['view'].setScrollMetrics(0, 200)
    editor.setText(text, { languageId: 'rust' })
    await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
    paused = true
    try {
      editor.edit({ from: 11, to: 12, text: 'D' })
      expect(editor['syntax'].tokens.styleAt(0).color).toBe('blue')
      editor.edit({ from: 12, to: 12, text: '\n' })
      expect(editor['syntax'].tokens.toTokens()).toEqual([
        { start: 0, end: end + 1, style: { color: 'orange' } },
      ])
      editor.dispatchCommand('undo')
      expect(editor['syntax'].tokens.toTokens()).toEqual([
        { start: 0, end, style: { color: 'orange' } },
      ])
    } finally {
      reply.resolve()
    }
  },
)

test('same-line edits inside crossing worker tokens preserve both unedited rows', async () => {
  const answer = EditorTokenStore.fromTokens([
    { start: 0, end: 9, style: { color: 'blue' } },
    { start: 5, end: 14, style: { color: 'purple' } },
  ])
  const editor = mountVisibleEditor({
    plugins: [viewport(), backend(async () => ({ tokens: answer }))],
    folding: false,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('aaaa\nbbbb\ncccc', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
  editor.edit({ from: 6, to: 7, text: 'B' })
  const colors = editor['syntax'].tokens.toTokens().map((token) => token.style.color)
  expect(colors).toEqual(['blue', 'orange', 'purple'])
})

test('an edit keeps untouched rows plain after an empty full answer', async () => {
  const editor = mountVisibleEditor({
    plugins: [viewport(), backend(async () => ({ tokens: EditorTokenStore.empty() }))],
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo\nthree', { languageId: 'typescript' })
  await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
  expect(editor['syntax'].tokens.length).toBe(0)
  editor.edit({ from: 4, to: 7, text: 'other' })
  expect(editor['syntax'].tokens.toTokens()).toEqual([
    { start: 4, end: 9, style: { color: 'orange' } },
  ])
  editor.edit({ from: 9, to: 9, text: '!' })
  expect(editor['syntax'].tokens.toTokens()).toEqual([
    { start: 4, end: 10, style: { color: 'orange' } },
  ])
  await expect.poll(() => editor['syntax'].tokens.length).toBe(0)
})

test('a multiline replacement previews inserted rows while the worker is paused', async () => {
  const answer = EditorTokenStore.fromTokens([
    { start: 0, end: 3, style: { color: 'blue' } },
    { start: 4, end: 7, style: { color: 'blue' } },
  ])
  const reply = Promise.withResolvers<{ tokens: EditorTokenStore }>()
  let paused = false
  const editor = mountVisibleEditor({
    folding: false,
    wordWrap: false,
    plugins: [viewport(), backend(async () => (paused ? reply.promise : { tokens: answer }))],
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
  paused = true
  try {
    editor.edit({ from: 0, to: 3, text: 'new\nrow' })
    expect(editor['syntax'].tokens.toTokens()).toEqual([
      { start: 0, end: 7, style: { color: 'orange' } },
      { start: 8, end: 11, style: { color: 'blue' } },
    ])
    expect(editor['view']['view'].overlays.tokens).toBe(editor['syntax'].tokens)
  } finally {
    reply.resolve({ tokens: EditorTokenStore.empty() })
  }
  await expect.poll(() => editor['syntax'].tokens.length).toBe(0)
})

test('standalone edits notify token watchers once after the atomic render', () => {
  const watched: EditorTokenStore[] = []
  const contributions: EditorTokenStore[] = []
  const observer = createPlugin({
    name: 'watch-viewport-tokens',
    view(scope) {
      scope.watch(tokensInput, (tokens) => watched.push(tokens))
    },
  })
  const raw: EditorPlugin = {
    activate: (context) =>
      context.registerViewContribution({
        createContribution: () => ({
          inputs: ['tokens'],
          update: (snapshot) => contributions.push(snapshot.tokens),
          dispose() {},
        }),
      }),
  }
  const lexer = viewport()
  const editor = mountVisibleEditor({ plugins: [lexer, observer, raw], folding: false })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('const x = 1')
  watched.length = 0
  contributions.length = 0
  editor.edit({ from: 0, to: 5, text: 'let' })
  expect(editor['syntax'].tokens.endAt(0)).toBe(9)
  expect(watched).toEqual([editor['syntax'].tokens])
  expect(contributions).toEqual(watched)
  editor.edit({ from: 3, to: 3, text: '\n' })
  expect(watched.at(-1)).toBe(editor['syntax'].tokens)
  expect(contributions).toEqual(watched)
  expect(watched).toHaveLength(2)
  editor.runInPresentationUpdate(() => {
    editor.edit({ from: 0, to: 3, text: 'var' })
    editor.update({ plugins: [observer, raw] })
  })
  expect(watched.at(-1)?.length).toBe(0)
  expect(watched).toHaveLength(3)
  expect(contributions).toEqual(watched)
})

test('an atomic scroll delivers the new window to token-only subscriptions once', () => {
  const watched: EditorTokenStore[] = []
  const observer = createPlugin({
    name: 'atomic-scroll-tokens',
    view(scope) {
      scope.watch(tokensInput, (tokens) => watched.push(tokens))
    },
  })
  const editor = mountVisibleEditor({
    plugins: [viewport(), observer],
    folding: false,
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('const value = 1\n'.repeat(2000))
  watched.length = 0
  editor.runInPresentationUpdate(() => {
    editor.setScrollPosition({ top: 7000 })
    editor.runInPresentationUpdate(() => editor.setScrollPosition({ top: 10_000 }))
    expect(watched.length).toBe(0)
  })
  expect(editor['syntax'].tokens.startAt(0)).toBeGreaterThan(5000)
  expect(watched).toEqual([editor['syntax'].tokens])
  watched.length = 0
  editor.runInPresentationUpdate(() => {
    editor.edit({ from: 0, to: 5, text: 'let' })
    editor.setScrollPosition({ top: 18_000 })
  })
  expect(watched).toEqual([editor['syntax'].tokens])
})

test('an all-empty mounted window does not rescan or copy the start of the document', () => {
  const requested: EditorSyntaxRange[] = []
  const plugin = viewport((request) => {
    for (const range of request.ranges) requested.push(range)
    return tint(request)
  })
  const editor = mountVisibleEditor({ lineHeight: 20, plugins: [plugin], folding: false })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one' + '\n'.repeat(700))
  expect(editor['syntax'].copyTokens.length).toBe(1)
  requested.length = 0
  editor.setScrollPosition({ top: 6000 })
  expect(editor['view'].getState().mountedRows[0]!.index).toBeGreaterThan(0)
  expect(requested).toEqual([])
  expect(editor['syntax'].tokens.length).toBe(0)
  expect(editor['syntax'].copyTokens.length).toBe(0)
  editor.setScrollPosition({ top: 0 })
  expect(editor['syntax'].copyTokens.endAt(0)).toBe(3)
})

test('a measured hidden view never copies or requests opening rows', () => {
  const calls: EditorSyntaxRange[] = []
  const plugin = viewport((request) => {
    for (const range of request.ranges) calls.push(range)
    return tint(request)
  })
  const editor = mountVisibleEditor({ plugins: [plugin], folding: false, lineHeight: 20 })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('const value = 1\n'.repeat(1000))
  editor.setScrollPosition({ top: 10_000 })
  expect(editor['syntax'].copyTokens.startAt(0)).toBeGreaterThan(5000)
  calls.length = 0
  editor['view'].setScrollMetrics(10_000, 0)
  expect(editor['view'].getState().mountedRows).toHaveLength(0)
  expect(calls).toEqual([])
  expect(editor['syntax'].copyTokens.length).toBe(0)
  editor['view'].setScrollMetrics(10_000, 200)
  expect(editor['syntax'].copyTokens.startAt(0)).toBeGreaterThan(5000)
})

test('deleting the last colored token does not recolor unrelated rows', async () => {
  const answer = EditorTokenStore.fromTokens([{ start: 4, end: 7, style: { color: 'blue' } }])
  const editor = mountVisibleEditor({
    plugins: [viewport(), backend(async () => ({ tokens: answer }))],
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo\nthree', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
  editor.edit({ from: 4, to: 7, text: '' })
  expect(editor['syntax'].tokens.length).toBe(0)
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
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('one\ntwo', { languageId: 'typescript' })
  expect(editor['syntax'].copyTokens.length).toBe(1)
  const answer = EditorTokenStore.fromTokens([{ start: 0, end: 2, style: { color: 'blue' } }])
  const worker = editor.add(backend(async () => ({ tokens: answer })))
  expect(editor['syntax'].copyTokens.length).toBe(0)
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual(answer.toTokens())
  worker.dispose()
  expect(editor['syntax'].tokens.tokenAt(0).style.color).toBe('orange')
  expect(editor['syntax'].copyTokens).toBe(editor['syntax'].tokens)
  expect(editor.getState().initialHighlightStatus).toBe('painted')
  editor.edit({ from: 4, to: 7, text: 'next' })
  expect(editor['syntax'].tokens.toTokens()).toEqual([
    { start: 0, end: 8, style: { color: 'orange' } },
  ])
})

test('removal after an accepted edit drops offscreen worker tokens from standalone copy', async () => {
  const editor = mountVisibleEditor({ plugins: [viewport()], lineHeight: 20 })
  editor['view'].setScrollMetrics(0, 200)
  const text = 'one\ntwo\n' + 'later\n'.repeat(300)
  editor.setText(text, { languageId: 'typescript' })
  const answer = EditorTokenStore.fromTokens([
    { start: 0, end: 3, style: { color: 'blue' } },
    { start: text.length - 6, end: text.length - 1, style: { color: 'blue' } },
  ])
  const worker = editor.add(backend(async () => ({ tokens: answer })))
  await expect.poll(() => editor['syntax'].copyTokens.length).toBe(2)
  editor.edit({ from: 4, to: 7, text: 'TWO' })
  await expect.poll(() => editor['syntax'].copyTokens.length).toBe(2)
  worker.dispose()
  const copy = editor['syntax'].copyTokens
  expect(copy).toBe(editor['syntax'].tokens)
  expect(copy.length).toBe(1)
  expect(copy.styleAt(0).color).toBe('orange')
  expect(copy.endAt(0)).toBeLessThan(text.length)
})

test.each(['preview', 'unsupported'] as const)(
  'removing the last backend releases its copy and base colors (%s viewport)',
  async (kind) => {
    const plugin = kind === 'preview' ? viewport(tint, 'preview') : viewport(() => null)
    const editor = mountVisibleEditor({ plugins: [plugin] })
    editor.setText('value', { languageId: 'typescript' })
    const answer = EditorTokenStore.fromTokens([{ start: 0, end: 5, style: { color: 'blue' } }])
    const worker = editor.add(backend(async () => ({ tokens: answer })))
    await expect.poll(() => editor['syntax'].copyTokens.length).toBe(1)
    worker.dispose()
    expect(editor['syntax'].copyTokens.length).toBe(0)
    const tokens = editor['syntax'].tokens
    if (kind === 'preview') expect(tokens.styleAt(0).color).toBe('orange')
    else expect(tokens.length).toBe(0)
    editor.update({ plugins: [] })
    expect(editor['syntax'].tokens.length).toBe(0)
  },
)

test('removing the worker preserves explicit host colors until the host releases them', async () => {
  const editor = mountVisibleEditor({ plugins: [viewport()] })
  editor.setText('value', { languageId: 'typescript' })
  const worker = editor.add(backend(async () => ({ tokens: EditorTokenStore.empty() })))
  await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
  const tokens = [{ start: 0, end: 5, style: { color: 'purple' } }]
  editor.setTokens(tokens)
  worker.dispose()
  expect(editor['syntax'].tokens.toTokens()).toEqual(tokens)
  expect(editor['syntax'].copyTokens.toTokens()).toEqual(tokens)
  editor.releaseHostTokens()
  expect(editor['syntax'].tokens.styleAt(0).color).toBe('orange')
})

test.each(['lexer', 'worker'] as const)(
  'removing both plugins drops worker colors and rich copy with %s installed first',
  async (first) => {
    const answer = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
    const worker = backend(async () => ({ tokens: answer }))
    const plugins = first === 'lexer' ? [viewport(), worker] : [worker, viewport()]
    const editor = mountVisibleEditor({ plugins })
    editor.setText('one', { languageId: 'typescript' })
    await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
    editor.update({ plugins: [] })
    expect(editor['syntax'].tokens.length).toBe(0)
    expect(editor['syntax'].copyTokens.length).toBe(0)
    expect(editor['view']['view'].overlays.tokens.length).toBe(0)
  },
)

test('removing a highlighter returns both paint and copy to structural syntax', async () => {
  const red = [{ start: 0, end: 3, style: { color: 'red' } }]
  const blue = EditorTokenStore.fromTokens([{ start: 0, end: 3, style: { color: 'blue' } }])
  const parser = createSyntaxPlugin(() => ({
    ...createEmptySyntaxRuntime(),
    async analyze() {
      return { ...createEmptySyntaxResult(), tokens: red }
    },
  }))
  const worker = backend(async () => ({ tokens: blue }))
  const viewportPlugin = viewport()
  const editor = mountVisibleEditor({ plugins: [viewportPlugin, parser, worker] })
  editor.setText('one', { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].copyTokens.toTokens()).toEqual(blue.toTokens())
  editor.update({ plugins: [viewportPlugin, parser] })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(red)
  expect(editor['syntax'].copyTokens.toTokens()).toEqual(red)
})

test('pending rows follow unsorted edits that split and join lines', () => {
  // Before the batch the pending lines are bc, fg and jk in aa\nbc\nde\nfg\nhi\njk.
  const pending = [3, 9, 15].map((startIndex) => ({ startIndex, endIndex: startIndex + 2 }))
  const edits = [
    { from: 8, to: 12, text: ' ' },
    { from: 0, to: 0, text: '0\n' },
  ]
  const text = createStringTextSnapshot('0\naa\nbc\nde hi\njk')
  expect(preview.previewRows(text, edits, pending)).toEqual([
    { startIndex: 0, endIndex: 4 },
    { startIndex: 5, endIndex: 7 },
    { startIndex: 8, endIndex: 13 },
    { startIndex: 14, endIndex: 16 },
  ])
})

test('pending rows advance through a second 10,000-cursor batch in a single sweep', () => {
  const count = 10_000
  const text = createStringTextSnapshot('xxa\nb\n'.repeat(count))
  const pending = Array.from({ length: count }, (_, i) => ({
    startIndex: 5 * i,
    endIndex: 5 * i + 2,
  }))
  let reads = 0
  const edits = pending.map(({ startIndex }) => ({
    get from() {
      reads++
      return startIndex
    },
    get to() {
      reads++
      return startIndex
    },
    text: 'x',
  }))
  const rows = preview.previewRows(text, edits, pending)
  expect(rows.length).toBe(count)
  expect(rows.at(-1)).toEqual({ startIndex: text.length - 6, endIndex: text.length - 3 })
  expect(reads).toBeLessThan(count * 32)
})

test('consecutive cursor batches preserve the worker paint between edits', async () => {
  const count = 512
  const answer = EditorTokenStore.fromTokens([{ start: 0, end: 1, style: { color: 'blue' } }])
  const release = Promise.withResolvers<void>()
  let paused = false
  const editor = mountVisibleEditor({
    plugins: [
      viewport(),
      backend(async () => {
        if (paused) await release.promise
        return { tokens: answer }
      }),
    ],
    lineHeight: 20,
  })
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('a\nb\n'.repeat(count), { languageId: 'typescript' })
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
  paused = true
  const batch = (step: number) =>
    Array.from({ length: count }, (_, i) => ({
      from: 2 + i * step,
      to: 2 + i * step,
      text: 'x',
    }))
  try {
    editor.edit(batch(4))
    editor.edit(batch(5))
    expect(editor['syntax'].tokens.toTokens().slice(0, 3)).toEqual([
      { start: 0, end: 1, style: { color: 'blue' } },
      { start: 2, end: 5, style: { color: 'orange' } },
      { start: 8, end: 11, style: { color: 'orange' } },
    ])
    expect(editor['syntax'].copyTokens.length).toBe(0)
  } finally {
    release.resolve()
  }
  await expect.poll(() => editor['syntax'].tokens.toTokens()).toEqual(answer.toTokens())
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
  editor['view'].setScrollMetrics(0, 200)
  editor.setText('hello\nworld', { languageId: 'javascript' })
  await expect.poll(() => editor.getState().initialHighlightStatus, { timeout: 4000 }).toBe('error')
  expect(editor['syntax'].tokens.length).toBe(1)
  expect(editor['syntax'].copyTokens.length).toBe(0)
  editor.edit({ from: 0, to: 5, text: 'hi' })
  expect(editor['syntax'].tokens.toTokens()).toEqual([
    { start: 0, end: 8, style: { color: 'orange' } },
  ])
})
