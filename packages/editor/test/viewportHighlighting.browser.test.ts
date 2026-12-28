import { afterEach, expect, test, vi } from 'vitest'
import '../src/style.css'
import { editorElement } from './editorElement'
import type { EditorToken } from '@singapore-editor/core'
import {
  Editor,
  multiCursor,
  createFoldingPlugin as folding,
  syntaxHighlighting,
  type EditorPlugin,
  type HighlightRequest,
} from '../src/index'

const editors: Editor[] = []
function mount(text: string, plugins: readonly EditorPlugin[]): Editor {
  const host = document.createElement('div')
  host.style.cssText = 'width:360px;height:160px'
  document.body.append(host)
  const editor = new Editor(host, { plugins })
  editors.push(editor)
  editor.setText(text)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) {
    const container = editorElement(editor).parentElement
    editor.dispose()
    container?.remove()
  }
})

const token = (start: number, end: number) => ({ start, end, style: { color: '#8130bf' } })
function painted(editor: Editor): string[] {
  const parts: string[] = []
  for (const group of CSS.highlights.values()) {
    for (const range of group) {
      if (!editorElement(editor).contains(range.startContainer)) continue
      const text = range.startContainer.textContent!
      parts.push(text.slice(range.startOffset, range.endOffset))
    }
  }
  return parts
}

test('the same plugin paints multiple views, and disposal releases only its own ranges', async () => {
  const before = CSS.highlights.size
  const dispose = vi.fn()
  const plugin = syntaxHighlighting(() => ({ highlight: async () => [token(0, 5)], dispose }))
  const first = mount('const a', [plugin])
  const second = mount('class b', [plugin])
  await expect.poll(() => painted(first)).toEqual(['const'])
  expect(painted(second)).toEqual(['class'])
  expect(editorElement(first).querySelector('.editor-token, [data-editor-token]')).toBeNull()
  first.update({ plugins: [] })
  expect(painted(first)).toEqual([])
  expect(painted(second)).toEqual(['class'])
  second.update({ plugins: [] })
  expect(dispose).toHaveBeenCalledTimes(2)
  expect(CSS.highlights.size).toBe(before)
})

test('ignores out-of-order replies and drops work on plugin removal', async () => {
  const replies: Array<{ request: HighlightRequest; finish: (tokens: EditorToken[]) => void }> = []
  const plugin = syntaxHighlighting(() => ({
    highlight: (request) => new Promise((resolve) => replies.push({ request, finish: resolve })),
  }))
  const editor = mount('old', [plugin])
  editor.setText('const newValue = 1')
  expect(replies).toHaveLength(2)
  expect(replies[0]!.request.signal.aborted).toBe(true)
  replies[1]!.finish([token(0, 5)])
  await expect.poll(() => painted(editor)).toEqual(['const'])
  replies[0]!.finish([token(0, 3)])
  await Promise.resolve()
  expect(painted(editor)).toEqual(['const'])
  editor.edit({ from: 0, to: 5, text: 'class' })
  editor.update({ plugins: [] })
  expect(replies.at(-1)?.request.signal.aborted).toBe(true)
  replies.at(-1)!.finish([token(0, 5)])
  await Promise.resolve()
  expect(painted(editor)).toEqual([])
})

test('cancels language-specific highlighting and clears colors on language changes', async () => {
  const calls: AbortSignal[] = []
  const pending = Promise.withResolvers<{ tokens: EditorToken[] }>()
  const plugin = syntaxHighlighting({
    language: 'typescript',
    service: {
      async highlight(_text, { signal }) {
        calls.push(signal)
        return calls.length === 1 ? pending.promise : { tokens: [token(0, 5)] }
      },
    },
  })
  const editor = mount('const x = 1', [plugin])
  expect(calls).toHaveLength(1)
  editor.setLanguage(null)
  expect(calls[0]!.aborted).toBe(true)
  pending.resolve({ tokens: [token(0, 5)] })
  await new Promise(requestAnimationFrame)
  expect(painted(editor)).toEqual([])
  expect(calls).toHaveLength(1)
  editor.setLanguage('typescript')
  await expect.poll(() => painted(editor)).toEqual(['const'])
  editor.setLanguage('markdown')
  expect(painted(editor)).toEqual([])
  expect(calls).toHaveLength(2)
})

test('restores inferred syntax after changing plugins while rows are suspended', async () => {
  const highlight = vi.fn(async () => ({ tokens: [token(0, 5)] }))
  const editor = mount('const x = 1', [
    syntaxHighlighting({ service: { highlight }, language: 'typescript' }),
  ])
  await expect.poll(() => painted(editor)).toEqual(['const'])
  const pane = editor.mountContentView(document.createElement('div'), () => {})
  const tool = editor.add(multiCursor())
  expect(editor.getState().languageId).toBe('typescript')
  pane.dispose()
  expect(editor.getState().languageId).toBe('typescript')
  await expect.poll(() => painted(editor)).toEqual(['const'])
  editor.setLanguage(null)
  const second = editor.mountContentView(document.createElement('div'), () => {})
  tool.dispose()
  second.dispose()
  expect(editor.getState().languageId).toBeNull()
  expect(painted(editor)).toEqual([])
})

test('reports a failing source factory once and retries on a different source', async () => {
  const broken = syntaxHighlighting(() => {
    throw new Error('no source')
  })
  const editor = mount('const x = 1', [broken])
  expect(editor.inspect().diagnostics).toMatchObject([
    { code: 'PLUGIN_FAILED', plugin: 'syntaxHighlighting', phase: 'setup' },
  ])
  expect(editor.inspect().plugins).not.toContain('syntaxHighlighting')
  editor.update({ plugins: [syntaxHighlighting(() => ({ highlight: async () => [token(0, 5)] }))] })
  await expect.poll(() => painted(editor)).toEqual(['const'])
  expect(editor.inspect().diagnostics).toEqual([])
})

test('a folded gap never becomes one oversized highlighter request', async () => {
  const requests: HighlightRequest[] = []
  const plugin = syntaxHighlighting(() => ({
    async highlight(request) {
      requests.push(request)
      return [token(0, request.snapshot.length)]
    },
  }))
  const text = 'head\n' + '  hidden\n'.repeat(2000) + 'tail'
  const editor = mount(text, [folding(), plugin])
  expect(requests[0]!.ranges[0]!.end).toBeLessThan(1000)
  editor.setSelection(0)
  expect(editor.fold(0)).toBe(true)
  await expect.poll(() => painted(editor)).toEqual(['head', 'tail'])
  expect(requests.at(-1)!.ranges).toEqual([
    { start: 0, end: 4 },
    { start: text.length - 4, end: text.length },
  ])
  const count = requests.length
  editor.setSelection(1)
  expect(requests).toHaveLength(count)
})

test('borrows a snippet service, translating offsets across folded lines', async () => {
  const highlight = vi.fn(async (text: string) => ({ tokens: [token(0, text.length)] }))
  const plugin = syntaxHighlighting({
    service: { highlight },
    language: 'ts',
    filename: 'notes.ts',
  })
  const editor = mount('head\n  secret\ntail', [folding(), plugin])
  editor.setSelection(0)
  expect(editor.dispatchCommand('editor.fold')).toBe(true)
  await expect.poll(() => painted(editor)).toEqual(['head', 'tail'])
  expect(highlight.mock.calls.slice(-2).map(([text]) => text)).toEqual(['head', 'tail'])
  expect(highlight).toHaveBeenLastCalledWith(
    'tail',
    expect.objectContaining({
      language: 'ts',
      filename: 'notes.ts',
      signal: expect.any(AbortSignal),
    }),
  )
})

test('surfaces a rejected request once and clears obsolete colors', async () => {
  const failure = new Error('offline')
  const onError = vi.fn()
  const highlight = vi
    .fn()
    .mockResolvedValueOnce({ tokens: [token(0, 3)] })
    .mockRejectedValue(failure)
  const editor = mount('let a = 1', [
    syntaxHighlighting({ service: { highlight }, language: 'ts', onError }),
  ])
  await expect.poll(() => painted(editor)).toEqual(['let'])
  editor.edit({ from: 8, to: 9, text: '2' })
  await expect.poll(() => onError.mock.calls).toEqual([[failure]])
  expect(painted(editor)).toEqual([])
})

test('refreshes the same mounted rows when an edit outside the view changes the snapshot', async () => {
  const requests: HighlightRequest[] = []
  const editor = mount('let a = 1\n'.repeat(150), [
    syntaxHighlighting(() => ({
      async highlight(request) {
        requests.push(request)
        return [token(request.ranges[0]!.start, request.ranges[0]!.start + 3)]
      },
    })),
  ])
  editor.setSelection(0)
  const end = editor.getState().length
  editor.edit({ from: end, to: end, text: '!' }, { selection: { anchor: 0 } })
  await expect.poll(() => painted(editor)).toEqual(['let'])
  expect(requests).toHaveLength(2)
  editor.setScrollPosition({ top: 1000 })
  await expect.poll(() => requests.at(-1)!.ranges[0]!.start).toBeGreaterThan(0)
  expect(requests.at(-1)!.ranges[0]!.end).toBeLessThan(end)
})

test('keeps one long line bounded to the mounted horizontal window', async () => {
  const requests: HighlightRequest[] = []
  const source = 'abcdefg '.repeat(25000)
  const editor = mount(source, [
    syntaxHighlighting(() => ({
      async highlight(request) {
        requests.push(request)
        return []
      },
    })),
  ])
  editor.setSelection(0)
  await expect.poll(() => requests.at(-1)?.ranges[0]?.start).toBe(0)
  expect(requests.at(-1)!.ranges.at(-1)!.end).toBeLessThan(source.length / 2)
  editor.setSelection(source.length)
  await expect.poll(() => requests.at(-1)?.ranges.at(-1)?.end).toBe(source.length)
  expect(requests.at(-1)!.ranges[0]!.start).toBeGreaterThan(source.length / 2)
})

test('keeps colors on unchanged rows while the next highlight request is pending', async () => {
  const pending: Array<(tokens: EditorToken[]) => void> = []
  const plugin = syntaxHighlighting(() => ({
    highlight: () => new Promise((resolve) => pending.push(resolve)),
  }))
  const editor = mount('one\ntwo\nred\nfox\nend', [plugin])
  const colors = () => {
    const snapshot = editor.getTextSnapshot()
    return Array.from({ length: snapshot.lineCount }, (_, row) => {
      const { start, end } = snapshot.lineRange(row)
      return token(start, end)
    })
  }
  pending.shift()!(colors())
  await expect.poll(() => painted(editor)).toEqual(['one', 'two', 'red', 'fox', 'end'])
  editor.setSelection(1)
  editor.insertText('!')
  expect(pending).toHaveLength(1)
  expect(painted(editor)).toEqual(['two', 'red', 'fox', 'end'])
  pending.shift()!(colors())
  await expect.poll(() => painted(editor)).toEqual(['o!ne', 'two', 'red', 'fox', 'end'])
  editor.setText('new\ntwo\nred\nfox\nend')
  expect(painted(editor)).toEqual([])
  pending.shift()!([])
})
