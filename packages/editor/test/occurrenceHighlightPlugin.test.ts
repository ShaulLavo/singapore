import { describe, expect, it } from 'vitest'
import { createTestPluginContext, createTestViewContributionContext } from '../src/testContexts'

import { createOccurrenceHighlightPlugin } from '../src/occurrenceHighlightPlugin'
import type {
  EditorViewContribution,
  EditorViewContributionContext,
  EditorViewContributionProvider,
  EditorViewSnapshot,
} from '../src/plugins'
import { textRows } from './factories/visibleRows'

type HighlightCall =
  | { readonly kind: 'set'; readonly ranges: readonly { start: number; end: number }[] }
  | { readonly kind: 'clear' }

describe('occurrence highlight contribution', () => {
  it('paints every visible occurrence of the caret word in document offsets', () => {
    const calls: HighlightCall[] = []
    const contribution = createContribution(calls)

    contribution.update(snapshotWithCaret(8), 'selection')

    expect(calls).toEqual([
      {
        kind: 'set',
        ranges: [
          { start: 6, end: 11 },
          { start: 23, end: 28 },
        ],
      },
    ])
  })

  // The store answers "nothing moved" from what it already holds, so the contribution keeps no
  // second copy of what it painted to compare against.
  it('does not repaint when the recomputed set is the one already registered', () => {
    const calls: HighlightCall[] = []
    const contribution = createContribution(calls)

    contribution.update(snapshotWithCaret(8), 'selection')
    contribution.update(snapshotWithCaret(9), 'viewport')

    expect(calls).toHaveLength(1)
  })

  it('empties once when the caret leaves a word, and stays quiet after', () => {
    const calls: HighlightCall[] = []
    const contribution = createContribution(calls)

    contribution.update(snapshotWithCaret(8), 'selection')
    contribution.update(snapshotWithCaret(5), 'selection')
    contribution.update(snapshotWithCaret(5), 'selection')

    expect(calls).toEqual([expect.objectContaining({ kind: 'set' }), { kind: 'set', ranges: [] }])
  })

  it('empties on a cleared view and removes the highlight when the view goes', () => {
    const calls: HighlightCall[] = []
    const contribution = createContribution(calls)

    contribution.update(snapshotWithCaret(8), 'selection')
    contribution.update({ ...snapshotWithCaret(8), selections: [] }, 'clear')
    contribution.dispose()

    expect(calls).toEqual([
      expect.objectContaining({ kind: 'set' }),
      { kind: 'set', ranges: [] },
      { kind: 'clear' },
    ])
  })
})

const LINES = ['const value = 1', 'return value']

function createContribution(calls: HighlightCall[]): EditorViewContribution {
  const registered: EditorViewContributionProvider[] = []
  const pluginContext = createTestPluginContext({
    registerViewContribution: (provider: EditorViewContributionProvider) => {
      registered.push(provider)
      return { dispose: () => {} }
    },
  })

  createOccurrenceHighlightPlugin().activate(pluginContext)
  const contribution = registered[0]?.createContribution(contributionContext(calls))
  if (!contribution) throw new Error('occurrence highlight contribution was not registered')

  return contribution
}

function contributionContext(calls: HighlightCall[]): EditorViewContributionContext {
  return createTestViewContributionContext({
    highlightPrefix: 'editor',
    // The editor opens with no caret yet.
    getSnapshot: () => ({ ...snapshotWithCaret(0), selections: [] }),
    setRangeHighlight: (_name, ranges) => {
      calls.push({
        kind: 'set',
        ranges: ranges.map((range) => ({ start: range.start, end: range.end })),
      })
    },
    clearRangeHighlight: () => {
      calls.push({ kind: 'clear' })
    },
  })
}

function snapshotWithCaret(caretOffset: number): EditorViewSnapshot {
  return {
    selections: [
      {
        anchorOffset: caretOffset,
        headOffset: caretOffset,
        startOffset: caretOffset,
        endOffset: caretOffset,
      },
    ],
    visibleRows: textRows(LINES),
  } as unknown as EditorViewSnapshot
}
