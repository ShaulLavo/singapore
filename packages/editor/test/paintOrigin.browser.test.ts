import { it, expect } from 'vitest'
import '../src/style.css'
import { VirtualizedTextView } from '../src/virtualization'
import { renderRows } from '../src/virtualization/virtualizedTextViewRows'
import { positionRowElement } from '../src/virtualization/textView/rows/viewportRows'
import { releaseRowsOutside, removeReusableRows } from '../src/virtualization/textView/rows/rowPool'
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))
async function settle() {
  await frame()
  await frame()
  await frame()
}
it.each(['top', 'transform'] as const)(
  'keeps an active preedit visible after scrolling away and back across paint origins: %s',
  async (rowPositioning) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:720px;height:400px;display:flex;flex-direction:column'
    document.body.append(host)
    const view = new VirtualizedTextView(host, {
      rowHeight: 20,
      rowPositioning,
      scrollPastEnd: false,
    })
    try {
      const text = 'x\n'.repeat(3_000_000) + 'final'
      view.setText(text)
      await settle()
      view.setScrollPosition({ top: 59_999_620 })
      await settle()
      const initialScroll = view.getState().scrollTop
      const offset = Math.floor(initialScroll / 20) * 2 + 1
      view.setSelection(offset, offset)
      view.setCompositionPreedit('candidate')
      const candidate = host.querySelector<HTMLElement>('.editor-virtualized-composition')!
      expect(candidate.hidden).toBe(false)
      view.setScrollPosition({ top: 0 })
      await settle()
      view.setScrollPosition({ top: initialScroll })
      await settle()
      expect(candidate.hidden).toBe(false)
      const row = host.querySelector<HTMLElement>(
        `[data-editor-virtual-row="${Math.floor(offset / 2)}"]`,
      )!
      expect(candidate.getBoundingClientRect().top).toBeCloseTo(row.getBoundingClientRect().top, 0)
    } finally {
      view.dispose()
      host.remove()
    }
  },
)

it.each(['top', 'transform'] as const)(
  'keeps an unfocused caret aligned during the origin-crossing paint frame: %s',
  async (rowPositioning) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:720px;height:400px;display:flex;flex-direction:column'
    document.body.append(host)
    const view = new VirtualizedTextView(host, {
      rowHeight: 20,
      rowPositioning,
      scrollPastEnd: false,
    })
    try {
      view.setText('x\n'.repeat(3_000_000) + 'final')
      await settle()
      view.setScrollPosition({ top: 15_999_999 })
      view.setSelections([
        { anchorOffset: 1_600_001, headOffset: 1_600_001 },
        { anchorOffset: 1_600_000, headOffset: 1_600_000 },
      ])
      await settle()
      const carets = [...host.querySelectorAll<HTMLElement>('.editor-virtualized-caret')]
      const row = host.querySelector<HTMLElement>('[data-editor-virtual-row="800000"]')!
      expect(carets).toHaveLength(2)
      for (const caret of carets) {
        expect(caret.hidden).toBe(false)
        expect(caret.getBoundingClientRect().top).toBeCloseTo(row.getBoundingClientRect().top, 0)
      }
      const delta = await new Promise<number[]>((resolve) =>
        requestAnimationFrame(() => {
          view.setScrollPosition({ top: 16_000_001 })
          resolve(
            carets.map(
              (caret) => caret.getBoundingClientRect().top - row.getBoundingClientRect().top,
            ),
          )
        }),
      )
      for (const displacement of delta) expect(Math.abs(displacement)).toBeLessThanOrEqual(2)
    } finally {
      view.dispose()
      host.remove()
    }
  },
)

it('positions a pooled row using the current paint origin when its logical top is unchanged', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:320px;height:100px;display:flex;flex-direction:column'
  document.body.append(host)
  const view = new VirtualizedTextView(host, { rowHeight: 20, scrollPastEnd: false })
  try {
    view.setText('first\nsecond\nthird')
    await settle()
    const internal = view['view']
    const snapshot = internal.viewport.virtualizer.getSnapshot()
    const item = snapshot.virtualItems.find((candidate) => candidate.index === 2)!
    const row = internal.rows.rowElements.get(item.index)!
    internal.viewport.scroll.setDocumentHeight(60, 0, 60)
    positionRowElement(internal, row.element, item.start)
    const reusable = releaseRowsOutside(
      internal,
      snapshot.virtualItems.filter((candidate) => candidate.index !== item.index),
    )
    removeReusableRows(internal, reusable, () => {})
    internal.viewport.scroll.setDocumentHeight(60, 0, 0)
    renderRows(internal, snapshot, () => {})
    const first = host.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')!
    const restored = host.querySelector<HTMLElement>('[data-editor-virtual-row="2"]')!
    expect(restored.textContent).toBe('third')
    expect(restored.getBoundingClientRect().top - first.getBoundingClientRect().top).toBe(40)
  } finally {
    view.dispose()
    host.remove()
  }
})
