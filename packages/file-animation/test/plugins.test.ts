// NOT-PORTABLE: Imports ignored editor/dist; direct tests require a prior workspace build.
import {
  acquireRowPresentation,
  completeRowPresentation,
  invalidateRowPresentations,
} from '../../editor/dist/rowPresentation'
import { EditorTokenStore } from '@singapore-editor/core/syntax'
import { createTestViewSnapshotSource } from '@singapore-editor/core/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  EditorContributionChange,
  EditorRowPresentation,
  EditorPluginContext,
  EditorViewContribution,
  EditorViewContributionContext,
  EditorViewContributionProvider,
  EditorViewSnapshot,
} from '@singapore-editor/core/extensions'
import {
  createFileTransitionPlugin,
  createFileEditAnimationPlugin,
  type FileTransitionPluginOptions,
  type FileEditAnimationPluginOptions,
} from '../src/index'
import { RangeText } from '../../editor/dist/text/textContent'
import { measureString } from '../../editor/dist/text/textMeasurements'
import {
  createTestPluginContext,
  createTestViewContributionContext,
} from '@singapore-editor/core/testing'

const SAMPLE = 'function f() {\n  if (x) {\n    y()\n  }\n}\n'
const TEST_DOCUMENT_SYNC_SEGMENT = Object.freeze(
  {},
) as EditorViewSnapshot['documentSyncPoint']['segment']

type RecordedAnimation = {
  readonly element: HTMLElement
  readonly keyframes: Keyframe[]
  readonly options: KeyframeAnimationOptions
  readonly cancel: ReturnType<typeof vi.fn>
  readonly finish: () => void
  readonly progress: { value: number }
}

let recorded: RecordedAnimation[] = []
let mountedMorphs: EditorViewContribution[] = []
let originalAnimate: typeof HTMLElement.prototype.animate

beforeEach(() => {
  recorded = []
  mountedMorphs = []
  originalAnimate = HTMLElement.prototype.animate
  HTMLElement.prototype.animate = function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ) {
    const cancel = vi.fn()
    const finish = vi.fn<() => void>()
    const finished = new Promise<void>((resolve) => finish.mockImplementation(resolve))
    const progress = { value: 0 }
    recorded.push({
      element: this,
      keyframes: (Array.isArray(keyframes) ? keyframes : []) as Keyframe[],
      options: (options ?? {}) as KeyframeAnimationOptions,
      cancel,
      finish,
      progress,
    })
    return {
      finished,
      effect: { getComputedTiming: () => ({ progress: progress.value }) },
      cancel,
      playState: 'running',
    } as unknown as Animation
  } as typeof HTMLElement.prototype.animate
})

afterEach(() => {
  for (const contribution of mountedMorphs) contribution.dispose()
  HTMLElement.prototype.animate = originalAnimate
  vi.restoreAllMocks()
})

const rowAnimations = () =>
  recorded.filter((entry) => entry.element.classList.contains('editor-virtualized-row'))
// The cover holds a row invisible for as long as the overlay draws it.
const coverAnimations = () =>
  rowAnimations().filter(
    (entry) => entry.keyframes[0]?.opacity === 0 && entry.keyframes[1]?.opacity === 0,
  )
const pieceSpans = (context: EditorViewContributionContext) =>
  Array.from(context.contentElement.querySelectorAll<HTMLElement>('.editor-morph-piece'))
const pieceDelays = () =>
  recorded
    .filter((entry) => entry.element.classList.contains('editor-morph-piece'))
    .map((entry) => Number(entry.options.delay ?? 0))
const carets = (context: EditorViewContributionContext) =>
  context.contentElement.querySelectorAll('.editor-file-transition-caret')
const revealLayer = (context: EditorViewContributionContext) =>
  context.contentElement.querySelector('.editor-file-transition-layer')

describe('createFileTransitionPlugin', () => {
  it('registers a single view contribution', () => {
    const registerViewContribution = vi.fn<EditorPluginContext['registerViewContribution']>(() => ({
      dispose: vi.fn(),
    }))
    const plugin = createFileTransitionPlugin()

    const disposable = plugin.activate(pluginContext(registerViewContribution))

    expect(plugin.name).toBe('editor.fileTransition')
    expect(disposable).toBeDefined()
    expect(registerViewContribution).toHaveBeenCalledOnce()
  })

  it('starts the moment a document opens, before its highlight settles', () => {
    const { context, contribution } = mount()
    contribution.update(loading(), 'document')

    expect(revealLayer(context)).not.toBeNull()
    expect(pieceSpans(context).length).toBeGreaterThan(0)
    expect(rowAnimations().length).toBeGreaterThan(0)
    expect(context.scrollElement.classList.contains('editor-file-transition-active')).toBe(true)
    contribution.dispose()
  })

  it('takes the colours of a highlight that lands mid-reveal', () => {
    const { context, contribution } = mount()
    contribution.update(loading(), 'document')
    expect(pieceSpans(context).some((span) => span.style.color !== '')).toBe(false)

    contribution.update(snapshot({ tokens: someTokens() }), 'tokens')

    expect(pieceSpans(context)[0]?.style.color).toBe('var(--editor-syntax-keyword)')
    contribution.dispose()
  })

  it('streams autoregressive pieces in reading order behind one caret', () => {
    const { context, contribution } = mount({ mode: 'autoregressive' })
    contribution.update(snapshot({ tokens: someTokens() }), 'document')

    const delays = pieceDelays()
    expect(delays.length).toBeGreaterThan(3)
    expect(delays.every((delay, index) => index === 0 || delay > (delays[index - 1] ?? 0))).toBe(
      true,
    )
    expect(carets(context)).toHaveLength(1)
    contribution.dispose()
  })

  it('types every row at once in parallel, from staggered starts, one caret per row', () => {
    const { context, contribution } = mount({ mode: 'parallel' })
    const opened = snapshot({ tokens: someTokens() })
    contribution.update(opened, 'document')

    const rows = opened.visibleRows.filter((row) => row.text.length > 0).length
    expect(carets(context)).toHaveLength(rows)
    expect(new Set(pieceDelays()).size).toBeGreaterThan(rows / 2)
    contribution.dispose()
  })

  it('stamps one token per perTokenMs, scaled by speed', () => {
    const { contribution } = mount({ mode: 'token', perTokenMs: 40, speed: 2 })
    contribution.update(snapshot({ tokens: someTokens() }), 'document')

    expect(pieceDelays().slice(0, 4)).toEqual([0, 20, 40, 60])
    contribution.dispose()
  })

  it('resolves diffusion pieces out of two scrambles each, with no caret', () => {
    const { context, contribution } = mount({ mode: 'diffusion' })
    contribution.update(snapshot({ tokens: someTokens() }), 'document')

    const spans = pieceSpans(context)
    expect(spans.length % 3).toBe(0)
    const noisy = spans.filter((span) => !SAMPLE.includes(span.textContent ?? ''))
    expect(noisy.length).toBeGreaterThan(0)
    expect(carets(context)).toHaveLength(0)
    contribution.dispose()
  })

  it.each(['input', 'edit', 'layout', 'dispose', 'document'] as const)(
    'shows the real rows and drops the overlay on %s',
    (reason) => {
      const { context, contribution, presentations } = mount()
      contribution.update(snapshot({ tokens: someTokens() }), 'document')
      if (reason === 'input') context.scrollElement.dispatchEvent(new Event('keydown'))
      if (reason === 'edit') contribution.update(snapshot({ textVersion: 2 }), 'content', edit(1))
      if (reason === 'layout') {
        contribution.update(snapshot({ metrics: { rowHeight: 24, characterWidth: 8 } }), 'layout')
      }
      if (reason === 'dispose') contribution.dispose()
      if (reason === 'document') {
        contribution.update(snapshot({ documentId: 'next', text: '' }), 'document')
      }

      expect(revealLayer(context)).toBeNull()
      expect(context.scrollElement.classList.contains('editor-file-transition-active')).toBe(false)
      expect(rowAnimations().every((entry) => entry.cancel.mock.calls.length > 0)).toBe(true)
      expect(presentations.every((handle) => vi.mocked(handle.dispose).mock.calls.length > 0)).toBe(
        true,
      )
    },
  )

  it('keeps a row hidden when the editor repaints it mid-reveal', () => {
    const { context, contribution } = mount()
    const opened = snapshot({ tokens: someTokens() })
    contribution.update(opened, 'document')
    const row = context.contentElement.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')!
    invalidateRowPresentations(row)
    completeRowPresentation(row)
    const before = recorded.length

    contribution.update(opened, 'tokens')

    const rehidden = recorded.slice(before).filter((entry) => entry.element === row)
    expect(rehidden).toHaveLength(1)
    expect(rehidden[0]?.cancel).not.toHaveBeenCalled()
    expect(revealLayer(context)).not.toBeNull()
    contribution.dispose()
  })

  it('keeps going through a scroll and a layout pass that moves nothing', () => {
    const { context, contribution } = mount()
    contribution.update(snapshot({ tokens: someTokens() }), 'document')
    contribution.updateViewport?.({ ...snapshot().viewport, scrollTop: 40, scrollRow: 2 })
    context.scrollElement.dispatchEvent(new Event('wheel'))
    contribution.update(snapshot({ tokens: someTokens() }), 'layout')

    expect(revealLayer(context)).not.toBeNull()
    contribution.dispose()
  })

  it('reveals a document once, and never an empty one', () => {
    const { context, contribution } = mount()
    contribution.update(snapshot({ documentId: 'empty', text: '' }), 'document')
    expect(revealLayer(context)).toBeNull()

    contribution.update(snapshot({ tokens: someTokens() }), 'document')
    contribution.dispose()
    recorded = []
    contribution.update(snapshot({ tokens: someTokens() }), 'document')
    expect(revealLayer(context)).toBeNull()
    expect(rowAnimations()).toHaveLength(0)
  })

  it('opens a horizontally windowed long line without a reveal', () => {
    const { context, contribution } = mount()
    const opened = snapshot({ tokens: someTokens() })
    const [first, ...rest] = opened.visibleRows
    const windowed: EditorViewSnapshot['visibleRows'][number] = {
      ...first!,
      text: new RangeText(4000, () => 'x'.repeat(4000), measureString('x')),
    }
    contribution.update({ ...opened, visibleRows: [windowed].concat(rest) }, 'document')

    expect(revealLayer(context)).toBeNull()
    expect(rowAnimations()).toHaveLength(0)
  })

  it('opens rows painted with inline replacements without a reveal', () => {
    const { context, contribution } = mount()
    vi.spyOn(context, 'getInlineReplacementRanges').mockReturnValue([{ start: 0, end: 2 }])
    contribution.update(snapshot({ tokens: someTokens() }), 'document')

    expect(revealLayer(context)).toBeNull()
    expect(rowAnimations()).toHaveLength(0)
  })

  it('opens without a reveal when more rows are mounted than it may draw', () => {
    const { context, contribution } = mount({ maxRows: 2 })
    contribution.update(snapshot({ tokens: someTokens() }), 'document')

    expect(revealLayer(context)).toBeNull()
    expect(rowAnimations()).toHaveLength(0)
  })

  it('settles when a covered row starts painting its text differently', () => {
    const { context, contribution } = mount()
    const opened = snapshot({ tokens: someTokens() })
    contribution.update(opened, 'document')
    const repainted = opened.visibleRows.map((row, index) =>
      index === 0 ? { ...row, mountedPaintSupport: 'unreplayable-plugin-css' as const } : row,
    )
    contribution.update({ ...opened, visibleRows: repainted }, 'tokens')

    expect(revealLayer(context)).toBeNull()
  })

  it('does nothing under reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
    const { context, contribution } = mount()
    contribution.update(snapshot({ tokens: someTokens() }), 'document')

    expect(revealLayer(context)).toBeNull()
  })
})

describe('magic move', () => {
  const MOVED = '  if (x) {\n    y()\n  }\nfunction f() {\n}\n'
  const fromY = (entry: RecordedAnimation) =>
    Number(/translate\([^,]+,\s*(-?[\d.]+)px\)/.exec(String(entry.keyframes[0]?.transform))?.[1])

  it('slides the text two files share from where it stood in the previous file', () => {
    const { context, contribution } = mount({ mode: 'magicMove' })
    contribution.update(snapshot(), 'layout')
    contribution.update(snapshot({ documentId: 'other', text: MOVED, textVersion: 2 }), 'document')

    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
    const rowHeight = snapshot().metrics.rowHeight
    // `function` stood on the first row and now stands on the fourth.
    const moved = recorded.filter((entry) => entry.element.textContent === 'function')
    expect(moved.map(fromY)).toEqual([-3 * rowHeight])
    expect(enterAnimations()).toHaveLength(0)
    contribution.dispose()
  })

  it('moves from the file another editor opened last, like the previous tab', () => {
    const provider = registeredProvider(createFileTransitionPlugin({ mode: 'magicMove' }))
    const firstContext = viewContext()
    populateRows(firstContext.contentElement, snapshot())
    const first = provider?.createContribution(firstContext)
    first?.update(snapshot({ documentId: 'previous-tab' }), 'document')
    first?.dispose()
    recorded = []

    const secondContext = viewContext()
    populateRows(secondContext.contentElement, snapshot({ text: MOVED }))
    const second = provider?.createContribution(secondContext)
    second?.update(snapshot({ documentId: 'next-tab', text: MOVED, textVersion: 2 }), 'document')

    const moved = recorded.filter((entry) => entry.element.textContent === 'function')
    expect(moved.map(fromY)).toEqual([-3 * snapshot().metrics.rowHeight])
    second?.dispose()
  })

  it('keeps a rendered row fading in after an overlay with nothing to draw is done', async () => {
    const provider = registeredProvider(createFileTransitionPlugin({ mode: 'magicMove' }))
    const context = { ...viewContext(), hasDocument: () => false }
    populateRows(context.contentElement, snapshot({ text: 'heading\n' }))
    // The whole file renders as something other than its source.
    vi.spyOn(context, 'getInlineReplacementRanges').mockReturnValue([{ start: 0, end: 7 }])
    const contribution = provider?.createContribution(context)
    contribution?.update(snapshot({ documentId: 'heading', text: 'heading\n' }), 'document')
    const fade = rowAnimations().find((entry) => entry.keyframes[0]?.opacity === 0)
    expect(fade).toBeDefined()

    await Promise.resolve()
    await Promise.resolve()

    expect(fade!.cancel).not.toHaveBeenCalled()
    contribution?.dispose()
  })

  it('slides a rendered row across from another editor beside this one', () => {
    const provider = registeredProvider(createFileTransitionPlugin({ mode: 'magicMove' }))
    const left = viewContext()
    vi.spyOn(left.scrollElement, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 400, 400),
    )
    document.body.append(left.scrollElement)
    vi.spyOn(left, 'getInlineReplacementRanges').mockReturnValue([{ start: 0, end: 7 }])
    const first = provider?.createContribution(left)
    first?.update(snapshot({ documentId: 'left', text: 'heading\n' }), 'document')

    const right = viewContext()
    vi.spyOn(right.scrollElement, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(400, 0, 400, 400),
    )
    document.body.append(right.scrollElement)
    vi.spyOn(right, 'getInlineReplacementRanges').mockReturnValue([{ start: 0, end: 7 }])
    populateRows(right.contentElement, snapshot({ text: 'heading\n' }))
    recorded = []
    const second = provider?.createContribution(right)
    second?.update(snapshot({ documentId: 'right', text: 'heading\n' }), 'document')

    const slide = rowAnimations().find((entry) => entry.keyframes[0]?.translate !== undefined)
    expect(slide?.keyframes[0]?.translate).toBe('-400px 0px')
    first?.dispose()
    second?.dispose()
    left.scrollElement.remove()
    right.scrollElement.remove()
  })

  it('brings the first file in when nothing came before it', () => {
    const provider = registeredProvider(createFileTransitionPlugin({ mode: 'magicMove' }))
    const context = { ...viewContext(), hasDocument: () => false }
    populateRows(context.contentElement, snapshot({ text: MOVED }))
    const contribution = provider?.createContribution(context)
    if (!contribution) throw new Error('file transition contribution was not created')
    contribution.update(snapshot({ documentId: 'first', text: MOVED, textVersion: 2 }), 'document')

    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
    expect(enterAnimations().length).toBeGreaterThan(0)
    contribution.dispose()
  })

  it('places the previous file where it stood on screen when the new one opens scrolled', () => {
    const { contribution } = mount({ mode: 'magicMove' })
    contribution.update(snapshot(), 'layout')
    const opened = snapshot({ documentId: 'other', text: SAMPLE, textVersion: 2 })
    const scrolled = { ...opened, viewport: { ...opened.viewport, scrollTop: 40 } }
    contribution.update(scrolled, 'document')

    const moved = recorded.filter((entry) => entry.element.textContent === 'function')
    // The same row on screen sits 40px further down the content of the scrolled file.
    expect(moved.map(fromY)).toEqual([40])
    contribution.dispose()
  })
})

const EDITED = 'function f(a: number) {\n  if (x) {\n    y(a)\n  }\n}\n'

describe('createFileEditAnimationPlugin', () => {
  it.each([
    ['clear', null, 2],
    ['document', 'replacement', 2],
    ['document', 'replacement', 7],
  ] as const)('retires old sources on %s to %s at version %s', (kind, documentId, textVersion) => {
    const opened = snapshot()
    const changed = snapshot({ text: EDITED, textVersion: 2 })
    const { context, contribution, presentations } = mountMorph({}, opened)
    contribution.update(changed, 'content', edit(12))
    const next = snapshot({ documentId, textVersion, text: kind === 'clear' ? '' : 'fresh text' })

    contribution.update(next, kind)

    expectNoFrameReference(contribution, opened.textSnapshot, changed.textSnapshot)
    expect(Reflect.get(contribution, 'before')).toBeNull()
    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
    expect(context.scrollElement.classList.contains('editor-morph-active')).toBe(false)
    expect(rowAnimations().every((entry) => entry.cancel.mock.calls.length > 0)).toBe(true)
    expect(presentations.every((handle) => vi.mocked(handle.dispose).mock.calls.length > 0)).toBe(
      true,
    )
    contribution.dispose()
    contribution.dispose()
    expectNoFrameReference(contribution, next.textSnapshot)
    expectEmptyFrames(contribution)
  })

  it.each([1, 2, 7])(
    'pairs the first replacement edit at version %s with its own text',
    (version) => {
      const opened = snapshot({ text: 'retired source' })
      const { context, contribution } = mountMorph({}, opened)
      const log = vi.spyOn(context, 'log')
      const next = snapshot({ documentId: 'replacement', text: 'fresh text', textVersion: version })
      contribution.update(next, 'document')
      const changed = snapshot({
        documentId: 'replacement',
        text: 'fresh text added',
        textVersion: version + 1,
      })

      contribution.update(changed, 'viewport')
      contribution.update(changed, 'viewport')
      contribution.update(changed, 'tokens')
      contribution.update(changed, 'content', edit(6))

      expectNoFrameReference(contribution, opened.textSnapshot, next.textSnapshot)
      expect(log).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'morph.start',
          pieceCount: 3,
          fromCount: 2,
          movedCount: 2,
        }),
      )
      contribution.update(changed, 'content', edit(6))
      contribution.update(changed, 'viewport')
      expect(log).toHaveBeenCalledTimes(2)
      expectNoFrameReference(contribution, opened.textSnapshot, next.textSnapshot)
      expect(pieceSpans(context).map((piece) => piece.textContent)).not.toContain('retired')
      contribution.dispose()
    },
  )

  it('pairs edits on the simple setText path without a document identity', () => {
    const opened = snapshot({ documentId: null, text: 'plain text' })
    const { context, contribution } = mountMorph({}, opened)
    const log = vi.spyOn(context, 'log')
    const changed = snapshot({ documentId: null, text: 'plain text added', textVersion: 2 })

    contribution.update(changed, 'viewport')
    contribution.update(changed, 'content')

    expectNoFrameReference(contribution, opened.textSnapshot)
    expect(log).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'morph.start',
        pieceCount: 3,
        fromCount: 2,
        movedCount: 2,
      }),
    )
    contribution.dispose()
    expectEmptyFrames(contribution)
  })

  it.each([false, true])('disposes twice with a running morph = %s', (running) => {
    const opened = snapshot()
    const { context, contribution } = mountMorph({}, opened)
    const changed = snapshot({ text: EDITED, textVersion: 2 })
    if (running) contribution.update(changed, 'content', edit(12))

    contribution.dispose()
    contribution.dispose()

    expectNoFrameReference(contribution, opened.textSnapshot, changed.textSnapshot)
    expectEmptyFrames(contribution)
    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
    expect(recorded.every((entry) => entry.cancel.mock.calls.length > 0)).toBe(true)
  })

  it('keeps only source-free mounted frames between edits and after completion', async () => {
    const opened = snapshot()
    const { context, contribution } = mountMorph({}, opened)
    expectNoFrameReference(contribution, opened.textSnapshot)
    const changed = snapshot({ text: EDITED, textVersion: 2 })
    contribution.update(changed, 'content', edit(12))
    expectNoFrameReference(contribution, opened.textSnapshot)
    expect(pieceSpans(context).length).toBeGreaterThan(0)

    await finishRecordedAnimations()

    expectNoFrameReference(contribution, opened.textSnapshot, changed.textSnapshot)
    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
    expect(coverAnimations().every((entry) => entry.cancel.mock.calls.length > 0)).toBe(true)
    const log = vi.spyOn(context, 'log')
    contribution.update(snapshot({ text: SAMPLE, textVersion: 3 }), 'content', edit(12, 'undo'))
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ action: 'morph.start' }))
    contribution.dispose()
  })

  it('retargets from the moving pieces without restoring a retired source', async () => {
    const opened = snapshot({ text: 'old' })
    const { context, contribution } = mountMorph({}, opened)
    const changed = snapshot({ text: 'old new', textVersion: 2 })
    contribution.update(changed, 'content', edit(4))
    const entering = recorded.find((entry) => entry.element.textContent === 'new')
    expect(entering).toBeDefined()
    entering!.progress.value = 0.5
    const firstRun = recorded.slice()
    const next = snapshot({ text: 'new old', textVersion: 3 })
    contribution.update(next, 'viewport')
    contribution.update(next, 'content', edit(4))

    expectNoFrameReference(contribution, opened.textSnapshot, changed.textSnapshot)
    const retargeted = recorded
      .slice(firstRun.length)
      .find((entry) => entry.element.textContent === 'new')
    expect(retargeted?.keyframes[0]?.opacity).toBe(0.5)
    const oldPieces = firstRun.filter((entry) =>
      entry.element.classList.contains('editor-morph-piece'),
    )
    expect(oldPieces.every((entry) => entry.cancel.mock.calls.length > 0)).toBe(true)
    await finishRecordedAnimations(firstRun)
    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
    await finishRecordedAnimations()
    expectNoFrameReference(contribution, next.textSnapshot)
    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
    contribution.dispose()
  })

  it.each(['row', 'chunk'] as const)('does not retain a source-backed lazy %s', (kind) => {
    const opened = snapshot()
    const source = opened.textSnapshot
    const lazy = new RangeText(
      source.length,
      () => source.readRange(0, source.length),
      measureString('x'),
    )
    const [first, ...rest] = opened.visibleRows
    if (!first) throw new Error('missing mounted row')
    const chunk: EditorViewSnapshot['visibleRows'][number]['chunks'][number] = {
      sourceStartOffset: first.startOffset,
      sourceEndOffset: first.endOffset,
      rowLocalStart: 0,
      rowLocalEnd: first.text.length,
      text: lazy,
      mountedPaint: { kind: 'replayable', parts: [{ kind: 'text', text: 'function f() {' }] },
    }
    const row: EditorViewSnapshot['visibleRows'][number] =
      kind === 'row' ? { ...first, text: lazy } : { ...first, chunks: [chunk] }
    const windowed = { ...opened, visibleRows: [row].concat(rest) }
    const { context, contribution } = mountMorph({}, windowed)

    expectNoFrameReference(contribution, source, lazy)
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(12))
    expectNoFrameReference(contribution, source, lazy)
    const layer = context.contentElement.querySelector('.editor-morph-layer')
    if (kind === 'chunk') expect(layer).not.toBeNull()
    if (kind === 'row') expect(layer).toBeNull()
    contribution.dispose()
    expectEmptyFrames(contribution)
  })

  it.each(['typing', 'layout', 'reduced motion', 'large frame'] as const)(
    'retires the previous source when %s interrupts a morph',
    (reason) => {
      const opened = snapshot()
      const { context, contribution } = mountMorph({ maxPieces: 30 }, opened)
      const changed = snapshot({ text: EDITED, textVersion: 2 })
      contribution.update(changed, 'content', edit(12))
      expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
      if (reason === 'reduced motion') {
        vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
      }
      const next =
        reason === 'layout'
          ? snapshot({
              text: EDITED,
              textVersion: 2,
              metrics: { rowHeight: 24, characterWidth: 8 },
            })
          : snapshot({
              text: reason === 'large frame' ? 'word '.repeat(40) : SAMPLE,
              textVersion: 3,
            })

      contribution.update(
        next,
        reason === 'layout' ? 'layout' : 'content',
        reason === 'typing' ? typed(1) : edit(1),
      )

      expectNoFrameReference(contribution, opened.textSnapshot, changed.textSnapshot)
      expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
      contribution.dispose()
      expectNoFrameReference(contribution, next.textSnapshot)
      expectEmptyFrames(contribution)
    },
  )

  it('does not retain or read lazy fold accessors and injected metadata', async () => {
    const opened = snapshot()
    const source = opened.textSnapshot
    const getter = vi.fn(() => ({ source }))
    const row = opened.visibleRows[0]!
    Object.defineProperty(row, 'foldMarker', { enumerable: true, get: getter })
    Object.defineProperty(row, 'metadata', { enumerable: true, value: { source } })
    const { contribution } = mountMorph({}, opened)
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(12))
    await finishRecordedAnimations()
    const retained = Reflect.get(contribution, 'before').visibleRows[0]
    expect(retained === row).toBe(false)
    expect(Object.getOwnPropertyDescriptor(retained, 'foldMarker')?.get).toBeUndefined()
    expect(retained.metadata).toBeUndefined()
    expect(getter).not.toHaveBeenCalled()
    expectNoFrameReference(contribution, source)
  })

  it.each([0, 1, 2])('settles a lazy whole row after %s preceding viewport updates', (count) => {
    const { context, contribution } = mountMorph({}, snapshot({ text: 'old' }))
    const changed = snapshot({ text: 'old new', textVersion: 2 })
    contribution.update(changed, 'content', edit(4))
    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
    const text = 'windowed text'
    const lazy = new RangeText(text.length, (from, to) => text.slice(from, to), measureString(text))
    const next = snapshot({
      text,
      textVersion: 3,
      visibleRows: snapshot({ text }).visibleRows.map((row) => ({ ...row, text: lazy })),
    })
    for (let index = 0; index < count; index++) contribution.update(next, 'viewport')
    contribution.update(next, 'content', edit(1))
    expect(Reflect.get(contribution, 'runSnapshot')).toBeNull()
    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
    expect(context.scrollElement.classList.contains('editor-morph-active')).toBe(false)
    expectNoFrameReference(contribution, changed.textSnapshot, next.textSnapshot, lazy)
  })

  it('copies only mounted token backing and styles, including overlapping boundary tokens', () => {
    const text = 'word\n'.repeat(1000)
    const allTokens = EditorTokenStore.fromTokens(
      [{ start: 0, end: text.length, style: { color: 'red' } }].concat(
        Array.from({ length: 1000 }, (_, index) => ({
          start: index * 5,
          end: index * 5 + 4,
          style: { color: index === 1 ? 'blue' : 'green' },
        })),
      ),
    )
    const full = snapshot({ text, tokens: allTokens })
    const rows = [full.visibleRows[1]!, full.visibleRows[900]!]
    const { contribution } = mountMorph({}, { ...full, visibleRows: rows })
    const captured = Reflect.get(contribution, 'latest')
    expect(captured.tokens === allTokens).toBe(false)
    expect(captured.tokens.toTokens()).toEqual([
      { start: 0, end: text.length, style: { color: 'red' } },
      { start: 5, end: 9, style: { color: 'blue' } },
      { start: 4500, end: 4504, style: { color: 'green' } },
    ])
    const documentBacking = EditorTokenStore.inspectRetention([allTokens]).backingBytes
    const capturedBacking = EditorTokenStore.inspectRetention([captured.tokens]).backingBytes
    expect(capturedBacking).toBeLessThan(100)
    expect(EditorTokenStore.inspectRetention([allTokens, captured.tokens]).backingBytes).toBe(
      documentBacking + capturedBacking,
    )
  })

  it('retains only replacement ranges intersecting mounted rows', () => {
    const opened = snapshot({ text: 'first\nsecond' })
    const { context, contribution } = mountMorph({}, opened)
    const onScreen = { start: 0, end: 5 }
    const offScreen = { start: 10000, end: 20000 }
    vi.spyOn(context, 'getInlineReplacementRanges').mockReturnValue([onScreen, offScreen])
    contribution.update(opened, 'tokens')
    expect(Reflect.get(contribution, 'latestReplaced')).toEqual([onScreen])
    expect(Reflect.get(contribution, 'latestReplaced')[0]).not.toBe(onScreen)
  })

  it('recolors a running morph through unchanged layout and viewport updates', () => {
    const opened = snapshot()
    const { context, contribution } = mountMorph({}, opened)
    const changed = snapshot({ text: EDITED, textVersion: 2 })
    contribution.update(changed, 'content', edit(12))
    contribution.update(changed, 'layout')
    contribution.update(changed, 'viewport')
    contribution.update({ ...changed, tokens: someTokens() }, 'tokens')

    expectNoFrameReference(contribution, opened.textSnapshot)
    const keyword = pieceSpans(context).find((piece) => piece.textContent === 'function')
    expect(keyword?.style.color).toBe('var(--editor-syntax-keyword)')
    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
    contribution.dispose()
  })

  it('clears moving rendered rows and all retained frames before repeated disposal', () => {
    const opened = snapshot({ text: 'first\nsecond' })
    const { context, contribution } = mountMorph({}, opened)
    vi.spyOn(context, 'getInlineReplacementRanges').mockReturnValue([{ start: 0, end: 12 }])
    contribution.update(opened, 'layout')
    const changed = snapshot({ text: 'second\nfirst', textVersion: 2 })
    contribution.update(changed, 'content', edit(1))
    const moved = rowAnimations().filter((entry) => entry.keyframes[0]?.translate !== undefined)
    expect(moved).toHaveLength(2)

    contribution.update(snapshot({ documentId: null, text: '', textVersion: 3 }), 'clear')
    contribution.dispose()
    contribution.dispose()

    expectNoFrameReference(contribution, opened.textSnapshot, changed.textSnapshot)
    expectEmptyFrames(contribution)
    expect(moved.every((entry) => entry.cancel.mock.calls.length > 0)).toBe(true)
    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
  })

  it('morphs an edit: the real rows hide under an overlay of pieces', () => {
    const { context, contribution } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(12))

    const layer = context.contentElement.querySelector('.editor-morph-layer')
    expect(layer?.querySelectorAll('.editor-morph-piece').length).toBeGreaterThan(0)
    expect(context.scrollElement.classList.contains('editor-morph-active')).toBe(true)
    expect(rowAnimations().length).toBeGreaterThan(0)
    contribution.dispose()
  })

  it('morphs from the old text when the new text arrived first under viewport', () => {
    const { context, contribution } = mountMorph()
    const next = snapshot({ text: EDITED, textVersion: 2 })
    contribution.update(next, 'viewport')
    contribution.update(next, 'content', edit(12))

    const pieces = Array.from(
      context.contentElement.querySelectorAll('.editor-morph-piece'),
      (piece) => piece.textContent,
    )
    // `number` is new, so it enters: the morph started from the text before the edit.
    expect(pieces).toContain('number')
    expect(enterAnimations().length).toBeGreaterThan(0)
    contribution.dispose()
  })

  it('keeps typing instant', () => {
    const { context, contribution } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', typed(1))

    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
    expect(rowAnimations()).toHaveLength(0)
  })

  it('morphs a command edit however small it is', () => {
    const { context, contribution } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(1))

    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
    contribution.dispose()
  })

  it('morphs undo however small it is', () => {
    const { context, contribution } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(1, 'undo'))

    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
    contribution.dispose()
  })

  it('shows the real rows and drops the overlay when a document opens', () => {
    const { context, contribution, presentations } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(12))
    contribution.update(snapshot({ documentId: 'next', textVersion: 3 }), 'document')

    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
    expect(context.scrollElement.classList.contains('editor-morph-active')).toBe(false)
    expect(rowAnimations().every((entry) => entry.cancel.mock.calls.length > 0)).toBe(true)
    expect(presentations.every((handle) => vi.mocked(handle.dispose).mock.calls.length > 0)).toBe(
      true,
    )
  })

  it('settles a running morph the moment the user types', () => {
    const { context, contribution } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(12))
    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()

    contribution.update(snapshot({ text: `${EDITED}a`, textVersion: 3 }), 'content', typed(1))

    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
    expect(rowAnimations().every((entry) => entry.cancel.mock.calls.length > 0)).toBe(true)
  })

  it('settles when layout changes under a running morph', () => {
    const { context, contribution } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(12))
    contribution.update(
      snapshot({ text: EDITED, textVersion: 2, metrics: { rowHeight: 24, characterWidth: 8 } }),
      'layout',
    )

    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
  })

  it('keeps rows whose paint it cannot redraw on screen', () => {
    const { contribution } = mountMorph()
    const next = snapshot({ text: EDITED, textVersion: 2 })
    const rows = next.visibleRows.map((row) => ({
      ...row,
      mountedPaintSupport: 'unreplayable-plugin-css' as const,
    }))
    contribution.update({ ...next, visibleRows: rows }, 'content', edit(12))

    expect(coverAnimations()).toHaveLength(0)
    contribution.dispose()
  })

  it('morphs the other rows when one draws control characters as boxes', () => {
    const { context, contribution } = mountMorph()
    const next = snapshot({ text: EDITED, textVersion: 2 })
    const [first, ...rest] = next.visibleRows
    const boxed = {
      ...first!,
      chunks: [
        {
          sourceStartOffset: first!.startOffset,
          sourceEndOffset: first!.endOffset,
          rowLocalStart: 0,
          rowLocalEnd: first!.text.length,
          text: first!.text,
          mountedPaint: {
            kind: 'replayable',
            parts: [{ kind: 'control', text: '\u0007' }],
          },
        },
      ],
    } as unknown as (typeof rest)[number]
    contribution.update({ ...next, visibleRows: [boxed].concat(rest) }, 'content', edit(12))

    const covered = coverAnimations().map((entry) => entry.element.dataset.editorVirtualRow)
    expect(covered).not.toContain(String(first!.index))
    expect(covered.length).toBeGreaterThan(0)
    expect(context.contentElement.querySelector('.editor-morph-layer')).not.toBeNull()
    contribution.dispose()
  })

  it('stops a rendered row moving when the editor recycles that row', () => {
    const { context, contribution, presentations } = mountMorph()
    const lines = SAMPLE.split('\n')
    const swapped = [lines[0], lines[2], lines[1]].concat(lines.slice(3)).join('\n')
    let replaced = rangeOf(SAMPLE, lines[2]!)
    vi.spyOn(context, 'getInlineReplacementRanges').mockImplementation(() => [replaced])
    contribution.update(snapshot(), 'layout')
    replaced = rangeOf(swapped, lines[2]!)
    contribution.update(snapshot({ text: swapped, textVersion: 2 }), 'content', edit(1))
    const moved = rowAnimations().find((entry) => entry.keyframes[0]?.translate !== undefined)
    expect(moved).toBeDefined()

    invalidateRowPresentations(moved!.element)

    expect(moved!.cancel).toHaveBeenCalled()
    expect(presentations.some((handle) => handle.element === moved!.element)).toBe(true)
    contribution.dispose()
  })

  it('slides a rendered row whole to where its text moved', () => {
    const { context, contribution } = mountMorph()
    const lines = SAMPLE.split('\n')
    const swapped = [lines[0], lines[2], lines[1]].concat(lines.slice(3)).join('\n')
    // `    y()` renders as something other than its source on both sides of the swap.
    let replaced = rangeOf(SAMPLE, lines[2]!)
    vi.spyOn(context, 'getInlineReplacementRanges').mockImplementation(() => [replaced])
    contribution.update(snapshot(), 'layout')
    replaced = rangeOf(swapped, lines[2]!)
    const next = snapshot({ text: swapped, textVersion: 2 })
    contribution.update(next, 'content', edit(1))

    const moved = rowAnimations().find((entry) => entry.element.dataset.editorVirtualRow === '1')
    const rowHeight = next.metrics.rowHeight
    expect(moved?.keyframes).toEqual([{ translate: `0px ${rowHeight}px` }, { translate: '0 0' }])
    const covered = coverAnimations().map((entry) => entry.element.dataset.editorVirtualRow)
    expect(covered).not.toContain('1')
    expect(pieceSpans(context).map((span) => span.textContent)).not.toContain('y')
    contribution.dispose()
  })

  it('settles when a save sync replaces the text under a running morph', () => {
    const { context, contribution } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(12))
    contribution.update(
      snapshot({ text: SAMPLE, textVersion: 3 }),
      'content',
      edit(1, 'synchronize'),
    )

    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
  })

  it('stays still under reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
    const { context, contribution } = mountMorph()
    contribution.update(snapshot({ text: EDITED, textVersion: 2 }), 'content', edit(12))

    expect(context.contentElement.querySelector('.editor-morph-layer')).toBeNull()
  })
})

const enterAnimations = () =>
  recorded.filter((entry) =>
    entry.keyframes.some((frame) => String(frame.filter ?? '').startsWith('blur(3')),
  )

function edit(size: number, kind: EditorContributionChange['kind'] = 'edit') {
  return {
    kind,
    edits: [{ from: 0, to: 0, text: 'x'.repeat(size) }],
  } as unknown as EditorContributionChange
}

function rangeOf(text: string, line: string) {
  const start = text.indexOf(line)
  return { start, end: start + line.length }
}

function typed(size: number): EditorContributionChange {
  return { ...edit(size), typing: true }
}

function expectNoFrameReference(
  contribution: EditorViewContribution,
  ...references: object[]
): void {
  for (const field of ['latest', 'before', 'runSnapshot']) {
    const retained: unknown = Reflect.get(contribution, field)
    for (const reference of references) {
      expect(referencePath(retained, reference, field)).toBeNull()
    }
  }
}

function referencePath(
  value: unknown,
  reference: object,
  path: string,
  visited = new Set<object>(),
): string | null {
  if (value === reference) return path
  if (typeof value !== 'object' || value === null || visited.has(value)) return null
  visited.add(value)
  for (const [key, child] of Object.entries(value)) {
    const found = referencePath(child, reference, `${path}.${key}`, visited)
    if (found) return found
  }
  return null
}

function expectEmptyFrames(contribution: EditorViewContribution): void {
  for (const field of ['latest', 'before', 'runSnapshot']) {
    expect(Reflect.get(contribution, field)).toBeNull()
  }
  expect(Reflect.get(contribution, 'latestReplaced')).toEqual([])
  expect(Reflect.get(contribution, 'beforeReplaced')).toEqual([])
}

async function finishRecordedAnimations(animations = recorded): Promise<void> {
  for (const entry of animations) entry.finish()
  await Promise.resolve()
  await Promise.resolve()
}

function mountMorph(
  options: FileEditAnimationPluginOptions = {},
  initial = snapshot({ tokens: someTokens() }),
): {
  context: EditorViewContributionContext
  contribution: EditorViewContribution
  presentations: EditorRowPresentation[]
} {
  let provider: EditorViewContributionProvider | undefined
  createFileEditAnimationPlugin(options).activate(
    pluginContext((registered) => {
      provider = registered
      return { dispose: vi.fn() }
    }),
  )
  const presentations: EditorRowPresentation[] = []
  const context = viewContext(presentations)
  vi.spyOn(context, 'getSnapshot').mockReturnValue(initial)
  populateRows(context.contentElement, initial)
  const contribution = provider?.createContribution(context)
  if (!contribution) throw new Error('morph contribution was not created')
  mountedMorphs.push(contribution)
  return { context, contribution, presentations }
}

function mount(options: FileTransitionPluginOptions = {}): {
  context: EditorViewContributionContext
  contribution: EditorViewContribution
  presentations: EditorRowPresentation[]
} {
  const provider = registeredProvider(createFileTransitionPlugin(options))
  const presentations: EditorRowPresentation[] = []
  const context = viewContext(presentations)
  populateRows(context.contentElement, snapshot())
  const contribution = provider?.createContribution(context)
  if (!contribution) throw new Error('file transition contribution was not created')
  return { context, contribution, presentations }
}

/** Stand in for the editor's already-rendered, highlight-painted row elements. */
function populateRows(scroll: HTMLElement, snap: EditorViewSnapshot): void {
  for (const row of snap.visibleRows) {
    if (row.kind !== 'text' || row.text.length === 0) continue

    const element = document.createElement('div')
    element.className = 'editor-virtualized-row'
    element.dataset.editorVirtualRow = String(row.index)
    element.textContent =
      typeof row.text === 'string' ? row.text : row.text.slice(0, row.text.length)
    scroll.appendChild(element)
  }
}

function registeredProvider(
  plugin: ReturnType<typeof createFileTransitionPlugin>,
): EditorViewContributionProvider | undefined {
  let registration: EditorViewContributionProvider | undefined
  plugin.activate(
    pluginContext((provider) => {
      registration = provider
      return { dispose: vi.fn() }
    }),
  )
  return registration
}

function pluginContext(
  registerViewContribution: EditorPluginContext['registerViewContribution'],
): EditorPluginContext {
  return createTestPluginContext({
    registerHighlighter: vi.fn(() => ({ dispose: vi.fn() })),
    registerSyntaxProvider: vi.fn(() => ({ dispose: vi.fn() })),
    registerViewContribution,
    registerCommandContribution: vi.fn(() => ({ dispose: vi.fn() })),
    registerCapabilityContribution: vi.fn(() => ({ dispose: vi.fn() })),
    registerEditContribution: vi.fn(() => ({ dispose: vi.fn() })),
    registerDecorationContribution: vi.fn(() => ({ dispose: vi.fn() })),
    registerGutterContribution: vi.fn(() => ({ dispose: vi.fn() })),
    registerInjectedTextRowProvider: vi.fn(() => ({ dispose: vi.fn() })),
  })
}

function viewContext(presentations: EditorRowPresentation[] = []): EditorViewContributionContext {
  const container = document.createElement('div')
  const scrollElement = document.createElement('div')
  const contentElement = document.createElement('div')
  scrollElement.appendChild(contentElement)
  container.appendChild(scrollElement)
  return createTestViewContributionContext({
    container,
    scrollElement,
    contentElement,
    getRowPresentation(index) {
      const element = scrollElement.querySelector<HTMLElement>(
        `[data-editor-virtual-row="${index}"]`,
      )
      if (!element) return null
      const handle = acquireRowPresentation(element)
      if (!handle) return null
      vi.spyOn(handle, 'dispose')
      presentations.push(handle)
      return handle
    },
    getSnapshot: () => snapshot({ tokens: someTokens() }),
  })
}

function snapshot({
  text = SAMPLE,
  ...overrides
}: Partial<EditorViewSnapshot> & { readonly text?: string } = {}): EditorViewSnapshot {
  return {
    documentId: 'transition-test',
    languageId: 'typescript',
    syntaxStatus: 'ready',
    paintLayers: [],
    ...createTestViewSnapshotSource(text),
    textVersion: 1,
    lineStarts: lineStarts(text),
    tokens: EditorTokenStore.empty(),
    brackets: [],
    selections: [],
    metrics: { rowHeight: 20, characterWidth: 8 },
    lineCount: lineStarts(text).length,
    contentWidth: 160,
    totalHeight: 120,
    tabSize: 2,
    foldMarkers: [],
    visibleRows: visibleRows(text),
    viewport: {
      scrollRow: 0,
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: 120,
      scrollWidth: 160,
      clientHeight: 80,
      clientWidth: 120,
      borderBoxHeight: 80,
      borderBoxWidth: 120,
      visibleRange: { start: 0, end: 6 },
    },
    ...overrides,
    initialHighlightStatus: overrides.initialHighlightStatus ?? 'painted',
    gutterWidth: overrides.gutterWidth ?? 0,
    gutterLayout: overrides.gutterLayout ?? { leadingInset: 0, fixedWidth: 0, lanes: [] },
    toVisibleSnapshot: overrides.toVisibleSnapshot ?? (() => null),
    documentSyncPoint: overrides.documentSyncPoint ?? {
      revision: overrides.textVersion ?? 1,
      segment: TEST_DOCUMENT_SYNC_SEGMENT,
      textVersion: overrides.textVersion ?? 1,
    },
    changesSinceDocumentSyncPoint: overrides.changesSinceDocumentSyncPoint ?? (() => null),
  }
}

function loading(): EditorViewSnapshot {
  return snapshot({ tokens: EditorTokenStore.empty(), initialHighlightStatus: 'loading' })
}

function someTokens(): EditorViewSnapshot['tokens'] {
  return EditorTokenStore.fromTokens([
    { start: 0, end: 8, style: { color: 'var(--editor-syntax-keyword)' } },
  ])
}

function visibleRows(text: string): EditorViewSnapshot['visibleRows'] {
  const starts = lineStarts(text)
  return starts.map((start, index) => {
    const nextStart = starts[index + 1] ?? text.length + 1
    const end = Math.max(start, Math.min(text.length, nextStart - 1))
    return {
      index,
      bufferRow: index,
      source: 'document',
      startOffset: start,
      endOffset: end,
      text: text.slice(start, end),
      kind: 'text',
      primaryText: true,
      firstWrapSegment: true,
      top: index * 20,
      height: 20,
      leftSpacerWidth: 0,
      contentCursorLine: false,
      gutterNumberCursorLine: false,
      gutterCursorLineBackgroundLaneIds: [],
      mountedPaintSupport: 'replayable',
      chunks: [],
      foldMarker: null,
    }
  })
}

function lineStarts(text: string): number[] {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1)
  }
  return starts
}
