import {
  createEditorTextBuffer,
  createEmptySyntaxResult,
  EditorWorkScheduler,
  type EditorPerformanceDiagnostic,
} from '@singapore-editor/core'
import { expect, it, vi } from 'vitest'
import { snapshotRecorder } from './factories/snapshotRecorder'
import { Editor } from '../src/editor/Editor'
import { createEmptySyntaxRuntime, createSyntaxPlugin } from './factories/syntaxRuntime'

function firstWordIsColored(
  host: HTMLElement,
  painter: 'css-highlight' | 'spans',
  line = 0,
): boolean {
  const row = host.querySelector(`[data-editor-virtual-row="${line}"]`)
  if (!row) return false
  if (painter === 'spans') return row.querySelector('.editor-token')?.textContent === 'const'
  for (const [name, ranges] of CSS.highlights) {
    if (!name.includes('-token-')) continue
    for (const range of ranges) {
      if (row.contains(range.startContainer) && range.startOffset === 0 && range.endOffset === 5)
        return true
    }
  }
  return false
}

it.each(['css-highlight', 'spans'] as const)(
  'paints cached rows on the first %s pass',
  async (tokenPainting) => {
    const host = document.createElement('div')
    host.style.cssText = 'height:200px;width:600px;display:flex'
    document.body.append(host)
    const plugin = createSyntaxPlugin(() => ({
      ...createEmptySyntaxRuntime(),
      queryRange: async (range) => ({
        ...createEmptySyntaxResult({ requestedRanges: [range] }),
        tokens: [{ start: range.startIndex, end: range.startIndex + 5, style: { color: 'green' } }],
      }),
    }))
    const editor = new Editor(host, { plugins: [plugin], tokenPainting })
    try {
      editor.setText('const value = 1\n'.repeat(50_000), { languageId: 'typescript' })
      await expect.poll(() => firstWordIsColored(host, tokenPainting)).toBe(true)
      editor.setScrollPosition({ top: 500_000 })
      await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
      expect(editor['syntax'].tokens.startAt(0)).toBeGreaterThan(0)

      const paints: boolean[] = []
      vi.stubGlobal('__EDITOR_PERFORMANCE_DIAGNOSTICS__', (event: EditorPerformanceDiagnostic) => {
        if (event.name === 'editor.tokenHighlights.ranges')
          paints.push(firstWordIsColored(host, tokenPainting))
      })
      editor.setScrollPosition({ top: 0 })
      expect(paints).toEqual([true])
    } finally {
      vi.unstubAllGlobals()
      editor.dispose()
      host.remove()
    }
  },
)

it('prepares a distant screen without moving or repainting the current one', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'height:200px;width:600px;display:flex'
  document.body.append(host)
  const line = 'const value = 1\n'
  const target = 40_000
  const start = target * line.length
  const queryRange = vi.fn(async (range: { startIndex: number; endIndex: number }) => ({
    ...createEmptySyntaxResult({ requestedRanges: [range] }),
    tokens: [{ start: range.startIndex, end: range.startIndex + 5, style: { color: 'green' } }],
  }))
  const plugin = createSyntaxPlugin(() => ({ ...createEmptySyntaxRuntime(), queryRange }))
  const editor = new Editor(host, { plugins: [plugin], lineHeight: 20, tokenPainting: 'spans' })
  try {
    editor.setText(line.repeat(50_000), { languageId: 'typescript' })
    await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
    const before = editor['syntax'].tokens
    const signal = new AbortController().signal
    expect(await editor['viewportSyntax'].prepareLineReveal(target, signal)).toBe(true)
    expect(queryRange).toHaveBeenCalledWith(
      { startIndex: start, endIndex: start + line.length * 10 },
      expect.anything(),
    )
    expect(await editor['viewportSyntax'].prepareLineReveal(target, signal)).toBe(true)
    expect(queryRange.mock.calls.filter(([range]) => range.startIndex === start)).toHaveLength(1)
    expect(editor.getScrollPosition().top).toBe(0)
    expect(editor['syntax'].tokens).toBe(before)
    editor.setScrollPosition({ top: target * 20 })
    expect(firstWordIsColored(host, 'spans', target)).toBe(true)
    await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
    // Abandoning a cached target before its promise resolves must not arm the next reveal.
    const cancelled = new AbortController()
    const cached = editor['viewportSyntax'].prepareLineReveal(target, cancelled.signal)
    cancelled.abort()
    expect(await cached).toBe(false)
  } finally {
    editor.dispose()
    host.remove()
  }
})

// Six rows stay in the mounted window. Sixteen move it and issue a new viewport request.
it.each([
  { distance: 6, prepareNext: false },
  { distance: 16, prepareNext: false },
  { distance: 6, prepareNext: true },
])(
  'prioritizes uncovered rows after a $distance-row scroll (next screen prepared: $prepareNext)',
  async ({ distance, prepareNext }) => {
    const host = document.createElement('div')
    host.style.cssText = 'height:200px;width:600px;display:flex'
    document.body.append(host)
    const line = 'const value = 1\n'
    const target = 40_000
    const bottom = target + distance + 9
    const start = bottom * line.length
    const plugin = createSyntaxPlugin(() => ({
      ...createEmptySyntaxRuntime(),
      queryRange: async (range) => ({
        ...createEmptySyntaxResult({ requestedRanges: [range] }),
        tokens:
          range.startIndex <= start && range.endIndex > start
            ? [{ start, end: start + 5, style: { color: 'green' } }]
            : [],
      }),
    }))
    let started = 0
    const workScheduler = new EditorWorkScheduler({
      onEvent(event) {
        if (event.key.endsWith('editor.syntax.visibleRange') && event.type === 'started') started++
      },
    })
    const editor = new Editor(host, {
      plugins: [plugin],
      lineHeight: 20,
      tokenPainting: 'spans',
      workScheduler,
    })
    try {
      editor.setText(line.repeat(50_000), { languageId: 'typescript' })
      await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
      const prepare = (row: number) =>
        editor['viewportSyntax'].prepareLineReveal(row, new AbortController().signal)
      expect(await prepare(target)).toBe(true)
      started = 0
      editor.setScrollPosition({ top: target * 20 })
      expect(started).toBe(0)
      if (prepareNext) expect(await prepare(target + distance)).toBe(true)
      editor.setScrollPosition({ top: (target + distance) * 20 })
      expect(started).toBe(prepareNext ? 0 : 1)
      if (prepareNext) expect(firstWordIsColored(host, 'spans', bottom)).toBe(true)
      await expect.poll(() => firstWordIsColored(host, 'spans', bottom)).toBe(true)
    } finally {
      editor.dispose()
      workScheduler.dispose()
      host.remove()
    }
  },
)

it('keeps settled range paint and copy on host release when the document opened plain', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'height:200px;width:600px;display:flex'
  document.body.append(host)
  const editor = new Editor(host)
  const open = vi.fn(() => ({
    ...createEmptySyntaxRuntime(),
    queryRange: async (range: { startIndex: number; endIndex: number }) => ({
      ...createEmptySyntaxResult({ requestedRanges: [range] }),
      tokens: [{ start: range.startIndex, end: range.startIndex + 1, style: { color: 'green' } }],
    }),
  }))
  try {
    editor.setText('const value = 1\n'.repeat(12000), { languageId: 'typescript' })
    editor.addPlugin(createSyntaxPlugin(open))
    await expect.poll(() => editor['syntax'].copyTokens.length).toBeGreaterThan(0)
    const paint = editor['syntax'].tokens
    const copy = editor['syntax'].copyTokens
    open.mockClear()
    editor.releaseHostTokens()
    expect(editor['syntax'].tokens).toBe(paint)
    expect(editor['syntax'].copyTokens).toBe(copy)
    expect(open).not.toHaveBeenCalled()
  } finally {
    editor.dispose()
    host.remove()
  }
})

it('keeps host tokens edited before syntax loads and drops the colors left behind', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'height:200px;width:600px;display:flex'
  document.body.append(host)
  const editor = new Editor(host)
  try {
    editor.setText(`${'x'.repeat(99)}\n`.repeat(12_000), { languageId: 'typescript' })
    const manual = { start: 500_000, end: 500_005, style: { color: 'gold' } }
    editor.setTokens([manual])
    editor.edit({ from: 50, to: 50, text: 'x' })
    const shifted = { ...manual, start: 500_001, end: 500_006 }
    expect(editor['syntax'].tokens.toTokens()).toEqual([shifted])

    editor.addPlugin(
      createSyntaxPlugin(() => ({
        ...createEmptySyntaxRuntime(),
        queryRange: async (range) => ({
          ...createEmptySyntaxResult({ requestedRanges: [range] }),
          tokens: [
            { start: range.startIndex, end: range.startIndex + 1, style: { color: 'green' } },
          ],
        }),
      })),
    )
    await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
    expect(editor['syntax'].tokens.startAt(0)).toBe(0)

    editor.setScrollPosition({ top: Number.MAX_VALUE })
    await expect
      .poll(() =>
        editor['syntax'].tokens
          .toTokens()
          .some((token) => token.start > 1_000_000 && token.style.color === 'green'),
      )
      .toBe(true)
    expect(editor['syntax'].tokens.toTokens()).toContainEqual(shifted)
    expect(editor['syntax'].tokens.startAt(0)).toBe(shifted.start)
    editor.releaseHostTokens()
    expect(editor['syntax'].tokens.toTokens()).not.toContainEqual(shifted)
    await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
    expect(editor['syntax'].tokens.toTokens()).not.toContainEqual(shifted)
    expect(editor['syntax'].tokens.toTokens().some((token) => token.style.color === 'green')).toBe(
      true,
    )
  } finally {
    editor.dispose()
    host.remove()
  }
})

it.each(['current', 'replacement'])(
  'keeps distant host colors after replaying the %s snapshot with unchanged text',
  async (source) => {
    const host = document.createElement('div')
    host.style.cssText = 'height:200px;width:600px;display:flex'
    document.body.append(host)
    const { plugin, snapshots } = snapshotRecorder()
    let color = 'blue'
    const syntax = createSyntaxPlugin(() => ({
      ...createEmptySyntaxRuntime(),
      queryRange: async (range) => ({
        ...createEmptySyntaxResult({ requestedRanges: [range] }),
        tokens: [{ start: range.startIndex, end: range.startIndex + 1, style: { color } }],
      }),
    }))
    const editor = new Editor(host, { plugins: [plugin, syntax] })
    const tokens = () => snapshots.at(-1)?.tokens.toTokens()
    try {
      const text = 'const n = 1\n'.repeat(50_000)
      const manual = { start: 400_000, end: 400_005, style: { color: 'gold' } }
      editor.setText(text, { languageId: 'typescript' })
      editor.setTokens([manual])
      await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
      expect(tokens()).toContainEqual(manual)
      const snapshot =
        source === 'current'
          ? editor.getBufferSession()!.getSnapshot()
          : createEditorTextBuffer(text).getSnapshot()
      color = 'green'
      editor.reconcile(snapshot, [], { origin: 'replay', edits: [] })
      await expect.poll(() => tokens()?.[0]?.style.color).toBe('green')
      expect(tokens()).toContainEqual(manual)
    } finally {
      editor.dispose()
      host.remove()
    }
  },
)
