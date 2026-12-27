import { expect, test, vi } from 'vitest'
import { type EditorPerformanceDiagnostic } from '@singapore-editor/core'
import { type EditorInitialPaintEvent, type EditorPlugin } from '@singapore-editor/dom'
import { typeScript } from '@singapore-editor/tree-sitter-languages/typescript'
import {
  createShikiHighlighterPlugin,
  createShikiWorkerOwner,
  editorThemeToShikiTheme,
  loadShikiGrammar,
} from '@singapore-editor/shiki'
import { createLexicalPlugin, highlightLexical } from '../src/index'
import { mount } from './editorFixture'

function colored(
  host: HTMLElement,
  painter: 'css-highlight' | 'spans',
  rowIndex: number,
  word: string,
) {
  const row = host.querySelector(`[data-editor-virtual-row="${rowIndex}"]`)
  if (!row) return false
  if (painter === 'spans') return row.querySelector('.editor-token')?.textContent === word
  for (const [name, ranges] of CSS.highlights) {
    if (!name.includes('-token-')) continue
    for (const range of ranges) {
      if (
        row.contains(range.startContainer) &&
        range.startOffset === 0 &&
        range.endOffset === word.length
      )
        return true
    }
  }
  return false
}

function recordPaints(probe: () => boolean, act: () => void) {
  const paints: boolean[] = []
  vi.stubGlobal('__EDITOR_PERFORMANCE_DIAGNOSTICS__', (event: EditorPerformanceDiagnostic) => {
    if (event.name === 'editor.tokenHighlights.ranges') paints.push(probe())
  })
  try {
    act()
    return paints
  } finally {
    vi.unstubAllGlobals()
  }
}

test.each(['css-highlight', 'spans'] as const)(
  'paints the initial text, a same-line edit and a jump synchronously with %s',
  (tokenPainting) => {
    const { host, editor, snapshot } = mount([createLexicalPlugin()], {
      tokenPainting,
      lineHeight: 20,
    })
    const source = 'const total = 123\n'.repeat(50_000)
    const first = recordPaints(
      () => colored(host, tokenPainting, 0, 'const'),
      () => editor.setText(source),
    )
    expect(first[0]).toBe(true)
    expect(editor.getState().initialHighlightStatus).toBe('painted')
    expect(snapshot().tokens.length).toBeLessThan(1000)
    editor.edit([{ from: 0, to: 5, text: 'let' }])
    expect(colored(host, tokenPainting, 0, 'let')).toBe(true)
    const jump = recordPaints(
      () => colored(host, tokenPainting, 30_000, 'const'),
      () => editor.setScrollPosition({ top: 600_000 }),
    )
    expect(jump).toEqual([true])
    expect(snapshot().tokens.startAt(0)).toBeGreaterThan(400_000)
  },
)

const text = 'const answer = { value: 42 }; const { value } = answer;\n'
async function verifyHandoff(backend: EditorPlugin, previewFirst: boolean) {
  const preview = createLexicalPlugin({ mode: 'preview' })
  const plugins = previewFirst ? [preview, backend] : [backend, preview]
  const events: EditorInitialPaintEvent[] = []
  const target = mount(plugins, {
    tokenPainting: 'spans',
    onInitialPaint: (event) => events.push(event),
  })
  const initial = recordPaints(
    () => colored(target.host, 'spans', 0, 'const'),
    () => target.editor.setText(text, { languageId: 'typescript' }),
  )
  expect(initial[0]).toBe(true)
  expect(target.editor.getState().initialHighlightStatus).toBe('loading')
  expect(events.map((event) => event.phase)).toEqual(['text'])
  const provisional = target.snapshot().tokens.toTokens()
  expect(provisional).toEqual(highlightLexical(text).toTokens())
  const control = mount([backend], { tokenPainting: 'spans' })
  control.editor.setText(text, { languageId: 'typescript' })
  await expect.poll(() => target.editor.getState().initialHighlightStatus).toBe('painted')
  await expect.poll(() => control.editor.getState().initialHighlightStatus).toBe('painted')
  expect(events.map((event) => event.phase)).toEqual(['text', 'highlight-settled'])
  const settled = target.snapshot().tokens.toTokens()
  expect(settled.length).toBeGreaterThan(0)
  expect(settled).toEqual(control.snapshot().tokens.toTokens())
  expect(target.snapshot().brackets).toEqual(control.snapshot().brackets)
}

test('the Tree-sitter worker replaces preview colors, including text it leaves plain', async () => {
  await verifyHandoff(typeScript(), true)
})

test('Shiki owns the final colors regardless of registration order', async () => {
  const workerOwner = createShikiWorkerOwner()
  const shiki = createShikiHighlighterPlugin({
    workerOwner,
    theme: 'dark',
    resolveLanguage: loadShikiGrammar,
    resolveTheme: async () => editorThemeToShikiTheme({ type: 'dark' }, { name: 'dark' }),
  })
  try {
    await verifyHandoff(shiki, false)
  } finally {
    await workerOwner.dispose()
  }
})

test('a horizontal jump scans the mounted part of a minified line', () => {
  const { editor, snapshot } = mount([createLexicalPlugin()])
  const unit = 'const answer=42; '
  editor.setText(unit.repeat(25_000))
  editor.setScrollPosition({ left: 400_000 })
  const { tokens, visibleRows } = snapshot()
  const chunk = visibleRows[0]!.chunks[0]!
  expect(chunk.sourceStartOffset).toBeGreaterThan(16_384)
  const start = Math.ceil(chunk.sourceStartOffset / unit.length) * unit.length
  const index = tokens.firstStartingAtOrAfter(start)
  expect(tokens.startAt(index)).toBe(start)
  expect(tokens.endAt(index)).toBe(start + 5)
})

test('quick document replacements never mix syntax generations', async () => {
  const { editor, snapshot } = mount([createLexicalPlugin({ mode: 'preview' }), typeScript()])
  editor.setText('const old = true;\n'.repeat(10_000), { languageId: 'typescript' })
  editor.setText('plain', { languageId: 'plaintext' })
  expect(snapshot().tokens.length).toBe(0)
  editor.setText('let next = 1', { languageId: 'typescript' })
  expect(snapshot().tokens.toTokens()).toEqual(highlightLexical('let next = 1').toTokens())
  await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
  expect(snapshot().tokens.toTokens()).toEqual(highlightLexical('let next = 1').toTokens())
})

test('initial measurement requests only the mounted rows of the incoming snapshot', () => {
  const requests: number[] = []
  const observer: EditorPlugin = {
    activate: (context) =>
      context.registerViewportHighlighter({
        mode: 'preview',
        highlight({ ranges }) {
          for (const range of ranges) requests.push(range.endIndex - range.startIndex)
          return null
        },
      }),
  }
  const { editor } = mount([observer])
  editor.setText('const value = 1\n'.repeat(50_000))
  expect(requests).toHaveLength(1)
  expect(requests[0]).toBeLessThan(4096)
})
