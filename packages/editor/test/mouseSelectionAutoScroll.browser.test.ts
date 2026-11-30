import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commands } from 'vitest/browser'
import '../src/style.css'

import { createLineGutterPlugin } from '../../gutters/src/index.ts'
import { Editor } from '../src/editor'
import { createDocumentSession } from '@singapore-editor/core'
import { editorElement } from './editorElement'

it.each([1_000, 900_000])('selects text while dragging below a %s-line viewport', async (lines) => {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:0;top:0;display:flex;width:400px;height:140px'
  document.body.append(host)
  const editor = new Editor(host, { lineHeight: 20, scrollPastEnd: false })
  try {
    editor.setText('line\n'.repeat(lines))
    const top = (lines - 100) * 20
    editor.setScrollPosition({ top })
    await expect.poll(() => editor.getScrollPosition().top).toBe(top)
    const scroller = editorElement(editor)
    const nativeTop = scroller.scrollTop
    const rect = scroller.getBoundingClientRect()
    const start = { x: rect.left + 14, y: rect.top + 30 }
    const initialHit = editor.textOffsetFromPoint(start.x, start.y)
    expect(initialHit).not.toBeNull()

    await commands.proofPointerDrag(start, { x: start.x, y: rect.bottom + 28 })

    expect(scroller.scrollTop).toBeGreaterThan(nativeTop)
    expect(editor.getScrollPosition().top).toBeGreaterThan(top)
    const selection = editor.getSelections()[0]!
    expect(selection.anchorOffset).toBe(initialHit)
    expect(selection.headOffset).toBeGreaterThan(selection.anchorOffset)
  } finally {
    editor.dispose()
    host.remove()
  }
})

it.each([
  { dragAxis: 'horizontal', nativeAxis: 'vertical' },
  { dragAxis: 'vertical', nativeAxis: 'horizontal' },
  { dragAxis: 'horizontal', nativeAxis: 'horizontal' },
  { dragAxis: 'vertical', nativeAxis: 'vertical' },
])(
  'applies a $dragAxis drag with pending $nativeAxis native scroll',
  async ({ dragAxis, nativeAxis }) => {
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;left:0;top:0;display:flex;width:400px;height:140px'
    document.body.append(host)
    const editor = new Editor(host, { lineHeight: 20, scrollPastEnd: false })
    const scroller = editorElement(editor)
    try {
      editor.setText(`${'x'.repeat(200)}\n`.repeat(200))
      editor.setScrollPosition({ top: 200, left: 200 })
      await expect.poll(() => [scroller.scrollTop, scroller.scrollLeft]).toEqual([200, 200])
      const rect = scroller.getBoundingClientRect()
      scroller.dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 70,
          clientY: rect.top + rect.height / 2,
          detail: 1,
        }),
      )
      const horizontal = dragAxis === 'horizontal'
      scroller.scrollTo({
        top: nativeAxis === 'vertical' ? 400 : 200,
        left: nativeAxis === 'horizontal' ? 400 : 200,
        behavior: 'instant',
      })
      document.dispatchEvent(
        new MouseEvent('mousemove', {
          cancelable: true,
          clientX: horizontal ? rect.right + 28 : rect.left + 70,
          clientY: horizontal ? rect.top + rect.height / 2 : rect.bottom + 28,
        }),
      )
      const sameAxis = dragAxis === nativeAxis
      expect(horizontal ? scroller.scrollLeft : scroller.scrollTop).toBeGreaterThan(
        sameAxis ? 400 : 200,
      )
      expect(horizontal ? scroller.scrollTop : scroller.scrollLeft).toBe(sameAxis ? 200 : 400)
    } finally {
      document.dispatchEvent(new MouseEvent('mouseup', { cancelable: true }))
      editor.dispose()
      host.remove()
    }
  },
)

it('stops scheduling drag frames at the native right edge', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:0;top:0;display:flex;width:400px;height:140px'
  document.body.append(host)
  const editor = new Editor(host, { lineHeight: 20, scrollPastEnd: false })
  const scroller = editorElement(editor)
  const requestFrame = window.requestAnimationFrame.bind(window)
  const settle = async () => {
    for (let frame = 0; frame < 8; frame++) await new Promise(requestFrame)
  }
  const frames = vi.spyOn(window, 'requestAnimationFrame')
  try {
    editor.setText(`${'x'.repeat(200)}\n`.repeat(200))
    editor.setScrollPosition({ top: 200, left: Number.MAX_VALUE })
    await settle()
    const atRightEdge = scroller.scrollLeft
    expect(atRightEdge).toBeGreaterThan(0)
    const rect = scroller.getBoundingClientRect()
    const middle = rect.top + rect.height / 2
    scroller.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 70,
        clientY: middle,
        detail: 1,
      }),
    )
    document.dispatchEvent(
      new MouseEvent('mousemove', { cancelable: true, clientX: rect.right + 28, clientY: middle }),
    )

    await settle()
    const scheduled = frames.mock.calls.length
    await settle()
    expect(scroller.scrollLeft).toBe(atRightEdge)
    expect(frames.mock.calls).toHaveLength(scheduled)
  } finally {
    document.dispatchEvent(new MouseEvent('mouseup', { cancelable: true }))
    editor.dispose()
    frames.mockRestore()
    host.remove()
  }
})

/**
 * Auto-scroll only means anything against a real scrollport: what it compares are `scrollWidth`
 * and `clientWidth`, and the column a drag lands on comes back from a hit test. happy-dom reports
 * all of those as zero, so a sideways drag can only be proven here.
 */
describe.skipIf(typeof globalThis.Highlight === 'undefined')(
  'dragging past a viewport edge',
  () => {
    const LONG_LINE = 'const value = 42; '.repeat(60)
    let container: HTMLElement
    let editor: Editor

    beforeEach(async () => {
      container = document.createElement('div')
      container.style.display = 'flex'
      container.style.height = '120px'
      container.style.width = '240px'
      document.body.appendChild(container)
      editor = new Editor(container, { plugins: [createLineGutterPlugin()] })
      editor.attachSession(createDocumentSession(LONG_LINE))
      await expect
        .poll(() => editorElement(editor).querySelector('[data-editor-virtual-row]'))
        .not.toBeNull()
    })

    afterEach(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { cancelable: true }))
      editor.dispose()
      container.remove()
    })

    function press(clientX: number, clientY: number): void {
      editorElement(editor).dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
          detail: 1,
        }),
      )
    }

    function drag(clientX: number, clientY: number): void {
      document.dispatchEvent(new MouseEvent('mousemove', { cancelable: true, clientX, clientY }))
    }

    it('scrolls right while the pointer is held past the right edge', () => {
      const el = editorElement(editor)
      const rect = el.getBoundingClientRect()
      expect(el.scrollWidth).toBeGreaterThan(el.clientWidth)

      press(rect.left + 60, rect.top + 5)
      drag(rect.right + 20, rect.top + 5)

      expect(el.scrollLeft).toBeGreaterThan(0)
      expect(el.scrollTop).toBe(0)
    })

    it('scrolls back left while the pointer is held over the gutter', () => {
      const el = editorElement(editor)
      const rect = el.getBoundingClientRect()

      press(rect.left + 60, rect.top + 5)
      drag(rect.right + 20, rect.top + 5)
      const scrolledRight = el.scrollLeft
      // Over the gutter, which is sticky: it hides the text behind it, so nothing else reaches it.
      drag(rect.left + 2, rect.top + 5)

      expect(scrolledRight).toBeGreaterThan(0)
      expect(el.scrollLeft).toBeLessThan(scrolledRight)
    })

    it('leaves the viewport alone while the pointer stays over text', () => {
      const el = editorElement(editor)
      const rect = el.getBoundingClientRect()

      press(rect.left + 60, rect.top + 5)
      drag(rect.left + 120, rect.top + 5)

      expect(el.scrollLeft).toBe(0)
      expect(el.scrollTop).toBe(0)
    })
  },
)
