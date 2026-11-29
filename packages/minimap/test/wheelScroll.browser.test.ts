import type { EditorViewContributionContext } from '@singapore-editor/core/extensions'
import { visibleDocumentLineRange } from '../src/layout'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@singapore-editor/core/editor'
import '@singapore-editor/core/style.css'
import { createMinimapPlugin } from '../src/index'
import { canUseMinimapWorker } from '../src/workerClient'

declare module 'vitest/browser' {
  interface BrowserCommands {
    wheelOverMinimap(selector: string, delta: number): Promise<void>
  }
}

const disposables: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposables.splice(0)) dispose()
})

// Use the published core facade, not a second source import of the native scroll owner.
// This exercises the actual Editor, minimap contribution, worker, and package-boundary wiring.
describe.skipIf(!canUseMinimapWorker())('minimap wheel delegation', () => {
  it('keeps its colour probe inside an editor whose text exactly fills it', async () => {
    const host = document.createElement('div')
    host.style.cssText = 'display:flex;position:relative;width:640px;height:100px'
    document.body.append(host)
    const editor = new Editor(host, {
      defaultText: ['one', 'two', 'three', 'four', 'five'].join('\n'),
      lineHeight: 20,
      plugins: [createMinimapPlugin()],
    })
    disposables.push(() => {
      editor.dispose()
      host.remove()
    })
    const element = host.querySelector<HTMLDivElement>('.editor')!
    // The minimap resolves colours through a probe inside the scroller once it paints.
    await waitFor(() => host.querySelector('.editor-minimap-canvas') !== null)
    await waitFor(() => element.querySelector(':scope > span[style*="visibility"]') !== null)

    const probe = element.querySelector<HTMLElement>(':scope > span[style*="visibility"]')!
    // Chromium draws a scrollbar for an absolute box past the scroller's edge even though
    // scrollHeight leaves it out, so the probe has to stay inside the box.
    expect(probe.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      element.getBoundingClientRect().bottom,
    )
    expect(element.scrollHeight).toBe(element.clientHeight)
  })

  it.each([20, 2_000])(
    'forwards minimap wheel input through a %spx line height',
    async (lineHeight) => {
      const { commands } = await import('vitest/browser')
      const lines = lineHeight === 20 ? 1_000 : 9_000
      const { editor, host, element, context } = await mount(false, lineHeight, lines)
      const root = host.querySelector<HTMLElement>('.editor-minimap')!
      expect(root.parentElement).toBe(host)
      expect(element.contains(root)).toBe(false)
      const { clientHeight, scrollHeight } = context().getSnapshot().viewport
      const ratio = (scrollHeight - clientHeight) / (element.scrollHeight - element.clientHeight)
      if (lineHeight === 2_000) expect(ratio).toBeGreaterThan(1)
      else expect(ratio).toBe(1)

      for (const selector of [
        '.editor-minimap-canvas:not(.editor-minimap-decorations)',
        '.editor-minimap-slider',
      ]) {
        editor.setScrollPosition({ top: 0, left: 0 })
        await expect.poll(() => element.scrollTop).toBe(0)
        await commands.wheelOverMinimap(selector, 120)
        await expect.poll(() => element.scrollTop).toBe(120)
        await expect.poll(() => editor.getScrollPosition().top).toBeCloseTo(120 * ratio, 3)
      }
    },
  )

  it('maps wrapped document lines through clicks and keeps a slider-centre click stationary', async () => {
    const { editor, host, context } = await mount(true)
    editor.setScrollPosition({ top: 1000 })
    await waitFor(() => context().getSnapshot().viewport.scrollTop === 1000)
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    const root = host.querySelector<HTMLElement>('.editor-minimap')!
    const slider = root.querySelector<HTMLElement>('.editor-minimap-slider')!
    const before = context().getSnapshot()
    const range = visibleDocumentLineRange(before, before.viewport)
    expect(range.start).toBeLessThan(before.viewport.scrollRow)
    const rect = slider.getBoundingClientRect()
    root.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientY: rect.top + rect.height / 2,
      }),
    )
    expect(editor.getScrollPosition().top).toBe(1000)
    const lineHeight =
      (root.getBoundingClientRect().height - rect.height) /
      (before.lineCount - (range.end - range.start))
    const target = range.start + 60
    root.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientY: rect.top + rect.height / 2 + 60.25 * lineHeight,
      }),
    )
    await waitFor(() => {
      const snapshot = context().getSnapshot()
      return visibleDocumentLineRange(snapshot, snapshot.viewport).start === target
    })
    await waitFor(() => {
      const after = slider.getBoundingClientRect()
      const clickedY = rect.top + rect.height / 2 + 60.25 * lineHeight
      return Math.abs(after.top + after.height / 2 - clickedY) < 2
    })
    expect(context().getSnapshot().selections).toEqual(before.selections)
  })

  it.each([20, 2_000])(
    'reveals rows by clicking and dragging with a %spx line height',
    async (lineHeight) => {
      const { editor, host, element } = await mount(
        false,
        lineHeight,
        lineHeight === 20 ? 1_000 : 9_000,
      )
      const root = host.querySelector<HTMLElement>('.editor-minimap')!
      const rect = root.getBoundingClientRect()
      root.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 1,
          clientX: rect.left + 2,
          clientY: rect.top + rect.height / 2,
        }),
      )
      await waitFor(() => editor.getScrollPosition().top > 0)
      editor.setScrollPosition({ top: 0 })
      await waitFor(() => editor.getScrollPosition().top === 0)
      const slider = root.querySelector<HTMLElement>('.editor-minimap-slider')!
      await waitFor(() => slider.getBoundingClientRect().height > 0)
      const start = slider.getBoundingClientRect()
      slider.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 2,
          clientX: start.left + 2,
          clientY: start.top + 2,
        }),
      )
      document.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 2,
          clientY: start.top + 32,
        }),
      )
      document.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          pointerId: 2,
          clientY: start.top + 32,
        }),
      )
      await waitFor(() => editor.getScrollPosition().top > 0)
      if (lineHeight === 2_000)
        expect(editor.getScrollPosition().top).toBeGreaterThan(element.scrollTop)
    },
  )
})

async function mount(wordWrap = false, lineHeight = 20, lines = 1_000) {
  let contributionContext: EditorViewContributionContext | undefined
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;position:relative;width:640px;height:260px'
  document.body.append(host)
  const editor = new Editor(host, {
    defaultText: Array.from({ length: lines }, (_, line) => `${line} ${'x'.repeat(120)}`).join(
      '\n',
    ),
    lineHeight,
    wordWrap,
    plugins: [
      createMinimapPlugin({ showSlider: 'always' }),
      {
        name: 'capture-minimap-context',
        activate(context) {
          return [
            context.registerViewContribution({
              createContribution(current) {
                contributionContext = current
                return { update() {}, dispose() {} }
              },
            }),
          ]
        },
      },
    ],
  })
  disposables.push(() => {
    editor.dispose()
    host.remove()
  })
  const element = host.querySelector<HTMLDivElement>('.editor')!
  await waitFor(
    () =>
      element.clientHeight > 0 &&
      element.scrollHeight > element.clientHeight &&
      (host.querySelector('.editor-minimap')?.getBoundingClientRect().width ?? 0) > 0,
  )
  // Let the ResizeObserver measurement commit before dispatching input.
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )
  return { editor, host, element, context: () => contributionContext! }
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = performance.now() + 5000
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error('Timed out waiting for the editor viewport')
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
}
