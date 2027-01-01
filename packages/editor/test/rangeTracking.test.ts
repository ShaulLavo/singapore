import { createEditorBufferSession, createPieceTableSnapshot } from '@singapore-editor/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Editor } from '../src/editor'
import { resetEditorInstanceCount } from '../src/public/testing'
import type {
  EditorPlugin,
  EditorTrackedPoint,
  EditorTrackedRanges,
  EditorViewContributionContext,
} from '../src/public/extensions'

type TrackRanges = NonNullable<EditorViewContributionContext['trackRanges']>
type TrackPoint = NonNullable<EditorViewContributionContext['trackPoint']>

/**
 * A contribution only ever reaches the tracking through the context it is handed, so the test takes
 * the same door: what a plugin outside this package can hold is exactly what is under test.
 */
function trackingPlugin(captured: {
  track: TrackRanges | null
  trackPoint: TrackPoint | null
}): EditorPlugin {
  return {
    name: 'test.range-tracking',
    activate: (context) =>
      context.registerViewContribution({
        createContribution: (viewContext) => {
          captured.track = viewContext.trackRanges ?? null
          captured.trackPoint = viewContext.trackPoint ?? null
          return { dispose: () => undefined, update: () => undefined }
        },
      }),
  }
}

describe('tracked document ranges', () => {
  let container: HTMLElement
  let editor: Editor
  const captured: { track: TrackRanges | null; trackPoint: TrackPoint | null } = {
    track: null,
    trackPoint: null,
  }

  beforeEach(() => {
    captured.track = null
    captured.trackPoint = null
    resetEditorInstanceCount()
    container = document.createElement('div')
    document.body.appendChild(container)
    editor = new Editor(container, {
      defaultText: 'alpha world gamma',
      plugins: [trackingPlugin(captured)],
    })
  })

  afterEach(() => {
    editor.dispose()
    container.remove()
  })

  it('answers from where the tracked text went, edit after edit', () => {
    const tracked = captured.track!([{ start: 6, end: 11 }])
    const resolved = () => tracked.resolve().map((range) => [range.start, range.end])

    expect(resolved()).toEqual([[6, 11]])

    // Before it: the span slides by what was inserted ahead of it.
    editor.edit({ from: 0, to: 0, text: '>> ' })
    expect(resolved()).toEqual([[9, 14]])

    // Inside it: it grows around the text that landed within.
    editor.edit({ from: 11, to: 11, text: 'XY' })
    expect(resolved()).toEqual([[9, 16]])

    // Across its start: what is left of it starts where the deletion cut.
    editor.edit({ from: 7, to: 10, text: '' })
    expect(resolved()).toEqual([[7, 13]])
    expect(editor.materializeFullText().slice(7, 13)).toBe('oXYrld')

    // After it: nothing moves.
    const end = editor.materializeFullText().length
    editor.edit({ from: end, to: end, text: '!' })
    expect(resolved()).toEqual([[7, 13]])
  })

  it('drops a span whose text was deleted out from under it', () => {
    const tracked = captured.track!([{ start: 6, end: 11 }])

    editor.edit({ from: 5, to: 12, text: '' })

    expect(tracked.resolve()).toEqual([])
  })

  it('keeps replaced text in a region and drops it from a find', () => {
    const inward = { startBias: 'right', endBias: 'left' } as const
    const region = captured.track!([{ start: 6, end: 11 }])
    const found = captured.track!([{ start: 6, end: 11 }], inward)

    editor.edit({ from: 6, to: 7, text: 'W' })
    expect(region.resolve()).toEqual([{ start: 6, end: 11 }])
    expect(found.resolve()).toEqual([{ start: 7, end: 11 }])

    editor.edit({ from: 6, to: 11, text: 'earth' })
    expect(region.resolve()).toEqual([{ start: 6, end: 11 }])
    expect(found.resolve()).toEqual([])
  })

  it('leaves text replaced beside a region out of it', () => {
    const word = captured.track!([{ start: 6, end: 11 }])
    const empty = captured.track!([{ start: 6, end: 6 }])

    editor.edit({ from: 5, to: 6, text: '--' })
    editor.edit({ from: 12, to: 13, text: '--' })
    expect(word.resolve()).toEqual([{ start: 7, end: 12 }])

    editor.edit({ from: 7, to: 8, text: 'WW' })
    expect(word.resolve()).toEqual([{ start: 7, end: 13 }])
    expect(empty.resolve()).toEqual([])
  })

  it('absorbs text typed at the edges of a region but not at the edges of a find', () => {
    const region = captured.track!([{ start: 6, end: 11 }])
    const found = captured.track!([{ start: 6, end: 11 }], { startBias: 'right', endBias: 'left' })
    const text = (tracked: EditorTrackedRanges) =>
      tracked.resolve().map((range) => editor.materializeFullText().slice(range.start, range.end))

    // Both edits land on an edge and nowhere else: 6 is where the spans start, 13 where they end
    // once the first insertion has pushed that boundary along.
    editor.edit({ from: 6, to: 6, text: 'AB' })
    editor.edit({ from: 13, to: 13, text: 'CD' })

    expect(editor.materializeFullText()).toBe('alpha ABworldCD gamma')
    expect(region.resolve()).toEqual([{ start: 6, end: 15 }])
    expect(text(region)).toEqual(['ABworldCD'])
    expect(found.resolve()).toEqual([{ start: 8, end: 13 }])
    expect(text(found)).toEqual(['world'])
  })

  it('tracks a biased point until its source position is deleted', () => {
    const left = captured.trackPoint!({ kind: 'point', offset: 6, bias: 'left' })
    const right = captured.trackPoint!({ kind: 'point', offset: 6, bias: 'right' })

    editor.edit({ from: 6, to: 6, text: 'AB' })

    expect(left.resolve()).toEqual({ kind: 'live', offset: 6 })
    expect(right.resolve()).toEqual({ kind: 'live', offset: 8 })

    editor.edit({ from: 5, to: 9, text: '' })

    expect(left.resolve()).toEqual({ kind: 'deleted' })
    expect(right.resolve()).toEqual({ kind: 'deleted' })
  })

  describe('beside a deletion in text that was typed around', () => {
    const removeLetter = { from: 4, to: 5, text: '' }

    beforeEach(() => {
      editor.setText('a foo end')
      editor.edit({ from: 0, to: 0, text: 'foo ' })
    })

    it.each([
      ['this editor', () => void editor.edit(removeLetter)],
      [
        'another view',
        () =>
          void createEditorBufferSession(editor.getBufferSession()!.buffer).applyEdits([
            removeLetter,
          ]),
      ],
      [
        'a reconciled edit',
        () =>
          editor.reconcile(createPieceTableSnapshot('foo  foo end'), [], {
            edits: [removeLetter],
          }),
      ],
    ])('keeps a region on its text after an edit by %s', (_name, remove) => {
      const tracked = captured.track!([{ start: 5, end: 9 }])

      remove()

      expect(editor.materializeFullText()).toBe('foo  foo end')
      expect(tracked.resolve()).toEqual([{ start: 4, end: 8 }])
    })

    it('answers for the committed text while an earlier edit is still being published', () => {
      const tracked = captured.track!([{ start: 5, end: 9 }])
      const resolved: unknown[] = []
      const { buffer } = editor.getBufferSession()!
      const stop = buffer.subscribe(() => {
        stop()
        createEditorBufferSession(buffer).applyEdits([removeLetter])
        resolved.push(tracked.resolve())
      })

      editor.edit({ from: 13, to: 13, text: '!' })

      expect(editor.materializeFullText()).toBe('foo  foo end!')
      expect(resolved).toEqual([[{ start: 4, end: 8 }]])
    })

    it('returns a span to its text when the deletion around it is undone', () => {
      const region = captured.track!([{ start: 6, end: 9 }])
      const found = captured.track!([{ start: 6, end: 9 }], { startBias: 'right', endBias: 'left' })

      editor.edit({ from: 5, to: 10, text: '' })
      expect([region.resolve(), found.resolve()]).toEqual([[], []])

      editor.dispatchCommand('undo')
      expect(editor.materializeFullText()).toBe('foo a foo end')
      expect([region.resolve(), found.resolve()]).toEqual([
        [{ start: 6, end: 9 }],
        [{ start: 6, end: 9 }],
      ])
    })

    it('returns a region to its text on a checkout that removes the text behind it', () => {
      const { buffer } = editor.getBufferSession()!
      const opened = buffer.getHistoryGraph().currentId
      editor.edit({ from: 13, to: 13, text: '!' })
      const region = captured.track!([{ start: 10, end: 13 }])
      editor.edit({ from: 9, to: 13, text: '' })

      buffer.checkoutHistoryState(opened)

      expect(editor.materializeFullText()).toBe('foo a foo end')
      expect(region.resolve()).toEqual([{ start: 10, end: 13 }])
    })

    it('leaves a point deleted until its text is back', () => {
      const point = captured.trackPoint!({ kind: 'point', offset: 5, bias: 'left' })
      editor.edit(removeLetter)
      expect(point.resolve()).toEqual({ kind: 'deleted' })
      editor.dispatchCommand('undo')
      expect(point.resolve()).toEqual({ kind: 'live', offset: 5 })
    })
  })

  it('moves ordered ranges as it moves each alone after replacements that touch', () => {
    editor.setText('abcdefghijklmnop')
    const ranges = Array.from({ length: 16 }, (_, index) => ({ start: 0, end: index + 1 }))
    const together = captured.track!(ranges)
    const alone = ranges.map((range) => captured.track!([range]))

    editor.edit({ from: 4, to: 4, text: '!' })
    editor.edit([
      { from: 0, to: 2, text: 'X' },
      { from: 2, to: 3, text: 'YZ' },
    ])
    editor.edit({ from: 3, to: 4, text: 'Q' })

    expect(editor.materializeFullText()).toBe('XYZQ!efghijklmnop')
    expect(together.resolve()).toEqual(alone.flatMap((tracked) => tracked.resolve()))
    expect(together.resolve()[0]).toEqual({ start: 0, end: 1 })
  })

  it('moves ordered ranges as it moves the same ranges in any order', () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz'
    let seed = 16
    const random = (limit: number) => {
      seed = (seed * 48_271) % 2_147_483_647
      return seed % limit
    }
    // Few deletions are searched for, and more of them visit every range.
    const batch = (length: number) => {
      const edits: { from: number; to: number; text: string }[] = []
      for (let from = random(length); from < length && edits.length < 5; from += random(30)) {
        const to = Math.min(length, from + random(6))
        edits.push({ from, to, text: letters.slice(0, random(7)) })
        from = to + 1
      }
      return edits
    }
    editor.setText(letters.repeat(8))
    const { buffer } = editor.getBufferSession()!
    const ranges = Array.from({ length: 52 }, (_, index) => ({
      start: index * 4,
      end: index * 4 + 3,
    }))
    const biases = [
      { startBias: 'left', endBias: 'right' },
      { startBias: 'right', endBias: 'left' },
    ] as const
    const pairs = biases.map((bias) => ({
      ordered: captured.track!(ranges, bias),
      shuffled: captured.track!(ranges.toReversed(), bias),
    }))

    for (let step = 0; step < 200; step++) {
      if (random(4) === 0) buffer.checkoutHistoryState(random(step + 1))
      else editor.edit(batch(editor.materializeFullText().length))
      for (const { ordered, shuffled } of pairs)
        expect(ordered.resolve()).toEqual(shuffled.resolve().toReversed())
    }
  })

  it('returns null when a point is tracked without an active document', () => {
    const emptyContainer = document.createElement('div')
    const emptyCapture: { track: TrackRanges | null; trackPoint: TrackPoint | null } = {
      track: null,
      trackPoint: null,
    }
    document.body.appendChild(emptyContainer)
    const emptyEditor = new Editor(emptyContainer, { plugins: [trackingPlugin(emptyCapture)] })

    try {
      const point: EditorTrackedPoint = emptyCapture.trackPoint!({
        kind: 'point',
        offset: 0,
        bias: 'right',
      })
      expect(point.resolve()).toBeNull()
    } finally {
      emptyEditor.dispose()
      emptyContainer.remove()
    }
  })
})
