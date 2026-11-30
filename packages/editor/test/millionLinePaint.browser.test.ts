import { afterEach, expect, test } from 'vitest'
import { commands } from 'vitest/browser'
import { Editor } from '../src/editor/Editor'
import '../src/style.css'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofKeyPress: (key: string) => Promise<void>
    proofType: (text: string) => Promise<void>
  }
}

let editor: Editor | undefined
let host: HTMLElement | undefined

afterEach(() => {
  editor?.dispose()
  host?.remove()
})

test('keeps a pending native scroll when the revealed selection is already visible', async () => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:600px;height:240px'
  document.body.append(host)
  editor = new Editor(host, { lineHeight: 20 })
  const line = `${'x'.repeat(200)}\n`
  editor.setText(line.repeat(200))
  editor.setScrollPosition({ top: 200, left: 200 })
  await frames()

  const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
  scroller.scrollTo({ top: 240, left: 240, behavior: 'instant' })
  const offset = 13 * line.length + 50
  editor.setSelection(offset, offset, { revealBlock: 'center-if-outside' })
  expect([scroller.scrollTop, scroller.scrollLeft]).toEqual([240, 240])
  await frames()
  expect(editor.getScrollPosition()).toEqual({ top: 240, left: 240 })
})

test.each([1_000, 1_000_000])(
  'restores and navigates a %s-line document through logical scroll positions',
  async (lines) => {
    host = document.createElement('div')
    host.style.cssText = 'display:flex;width:600px;height:200px'
    document.body.append(host)
    editor = new Editor(host, { lineHeight: 20, inputRoute: 'textarea', scrollPastEnd: false })
    const middle = lines / 2
    const top = middle * 20
    editor.openDocument({
      documentId: 'scroll.txt',
      text: 'line\n'.repeat(lines - 1) + 'final',
      scrollPosition: { top },
    })
    await frames()
    expect(editor.getScrollPosition().top).toBe(top)
    const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
    if (lines === 1_000_000) expect(scroller.scrollTop).toBeLessThan(top)
    else expect(scroller.scrollTop).toBe(top)
    assertPaintedRow(middle + 1)

    editor.focus()
    await commands.proofKeyPress('Control+End')
    await commands.proofType(' edited')
    await frames()
    expect(editor.getTextSnapshot().lineCount).toBe(lines)
    expect(editor.getState().cursor.row).toBe(lines - 1)
    expect(host.querySelector(`[data-editor-virtual-row="${lines - 1}"]`)?.textContent).toBe(
      'final edited',
    )
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight)
    expect(editor.getScrollPosition().top).toBe(lines * 20 - scroller.clientHeight)
    assertPaintedRow(lines - 2)
    assertPaintedRow(lines - 1)
  },
  30_000,
)

function assertPaintedRow(index: number) {
  const row = host!.querySelector<HTMLElement>(`[data-editor-virtual-row="${index}"]`)!
  expect(row).not.toBeNull()
  const box = row.getBoundingClientRect()
  expect(box.height).toBe(20)
  const hit = document.elementFromPoint(box.left + 8, box.top + box.height / 2)
  expect(hit === row || row.contains(hit)).toBe(true)
}

async function frames() {
  for (let index = 0; index < 3; index++) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
}
