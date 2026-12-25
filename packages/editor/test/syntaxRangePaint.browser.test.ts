import { createEmptySyntaxResult } from '@singapore-editor/core'
import { expect, it } from 'vitest'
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
