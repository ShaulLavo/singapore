import { createEditorTextBuffer, createEmptySyntaxResult } from '@singapore-editor/core'
import { expect, it } from 'vitest'
import { snapshotRecorder } from './factories/snapshotRecorder'
import { Editor } from '../src/editor/Editor'
import { createEmptySyntaxRuntime, createSyntaxPlugin } from './factories/syntaxRuntime'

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
