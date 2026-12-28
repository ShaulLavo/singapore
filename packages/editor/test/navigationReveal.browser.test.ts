import { afterEach, expect, test } from 'vitest'

import { createPlugin } from '../src/createPlugin'
import { Editor } from '../src/editor/Editor'
import '../src/style.css'

const text = Array.from({ length: 200 }, (_, index) => `function target${index}() {}`).join('\n')
const editors: Editor[] = []
const containers: HTMLElement[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  for (const container of containers.splice(0)) container.remove()
})

async function mountEditor() {
  const container = document.createElement('div')
  container.style.cssText = 'display:flex;flex-direction:column;width:600px;height:240px'
  document.body.append(container)
  containers.push(container)
  const editor = new Editor(container, { defaultText: text })
  editors.push(editor)
  const scroller = container.querySelector<HTMLElement>('.editor-virtualized')
  if (!scroller) throw new Error('Editor did not mount its viewport')
  await expect.poll(() => scroller.clientHeight).toBe(240)
  return { container, editor, scroller }
}

function targetOffset(line: number) {
  return text.indexOf(`target${line}()`)
}

function targetRow(container: HTMLElement, line: number) {
  const row = container.querySelector<HTMLElement>(`[data-editor-virtual-row="${line}"]`)
  if (!row) throw new Error(`Target row ${line} is not mounted`)
  return row
}

async function expectCentered(container: HTMLElement, scroller: HTMLElement, line: number) {
  await expect
    .poll(() => {
      const row = targetRow(container, line).getBoundingClientRect()
      const viewport = scroller.getBoundingClientRect()
      return Math.abs(row.top + row.height / 2 - (viewport.top + scroller.clientHeight / 2))
    })
    .toBeLessThan(1)
}

test.each([
  { from: 150, to: 40 },
  { from: 40, to: 150 },
  { from: 40, to: 41 },
])('centers a jump from line $from to line $to', async ({ from, to }) => {
  const { container, editor, scroller } = await mountEditor()
  editor.setSelection(targetOffset(from), targetOffset(from), { revealBlock: 'center' })
  await expectCentered(container, scroller, from)
  editor.setSelection(targetOffset(to), targetOffset(to) + `target${to}`.length, {
    revealBlock: 'center',
    revealOffset: targetOffset(to),
  })
  editor.focus()

  await expectCentered(container, scroller, to)
})

test('centers a long definition on its start instead of its selection end', async () => {
  const { container, editor, scroller } = await mountEditor()
  editor.setSelection(targetOffset(50), targetOffset(150), {
    revealBlock: 'center',
    revealOffset: targetOffset(50),
  })
  editor.focus()

  await expectCentered(container, scroller, 50)
})

test('clamps centered jumps at the document boundaries', async () => {
  const { container, editor, scroller } = await mountEditor()
  editor.setSelection(targetOffset(100), targetOffset(100), { revealBlock: 'center' })
  editor.setSelection(0, 0, { revealBlock: 'center' })
  expect(scroller.scrollTop).toBe(0)

  editor.setSelection(text.length, text.length, { revealBlock: 'center' })
  await expect
    .poll(() => {
      const row = targetRow(container, 199).getBoundingClientRect()
      return Math.abs(row.bottom - scroller.getBoundingClientRect().bottom)
    })
    .toBeLessThan(1)
})

test('centers a target that is off screen and leaves one on screen where it is', async () => {
  const { container, editor, scroller } = await mountEditor()
  editor.setSelection(targetOffset(120), targetOffset(120), { revealBlock: 'center-if-outside' })
  await expectCentered(container, scroller, 120)

  // Two lines down is still in view: a jump there must not move the page under
  // the reader, which is what unconditional centering does on every step.
  const settled = scroller.scrollTop
  editor.setSelection(targetOffset(122), targetOffset(122), { revealBlock: 'center-if-outside' })
  editor.focus()
  await new Promise((resolve) => requestAnimationFrame(resolve))

  expect(scroller.scrollTop).toBe(settled)
})

async function mountHiddenEditor() {
  const pane = await mountEditor()
  const rows = () => pane.scroller.querySelectorAll('[data-editor-virtual-row]').length
  await expect.poll(rows).toBeGreaterThan(0)
  pane.container.style.display = 'none'
  await expect.poll(rows).toBe(0)
  return pane
}

test.each([0, 150])('keeps row %i visible on a jump during activation', async (line) => {
  const { container, editor, scroller } = await mountHiddenEditor()
  editor.setSelection(targetOffset(70), targetOffset(70), { revealBlock: 'center' })
  container.style.display = 'flex'
  editor.jumpTo(targetOffset(line))
  editor.focus()

  await expect
    .poll(() => {
      const row = targetRow(container, line).getBoundingClientRect()
      const viewport = scroller.getBoundingClientRect()
      return row.height > 0 && row.top >= viewport.top && row.bottom <= viewport.bottom
    })
    .toBe(true)
  expect(editor.getState().cursor.row).toBe(line)
})

async function expectAtStart(container: HTMLElement, scroller: HTMLElement) {
  container.style.display = 'flex'
  await expect.poll(() => scroller.querySelector('[data-editor-virtual-row]')).not.toBeNull()
  expect(scroller.scrollTop).toBe(0)
  expect(targetRow(container, 0).getBoundingClientRect().height).toBeGreaterThan(0)
}

test('an explicit scroll supersedes a jump while the viewport is hidden', async () => {
  const { container, editor, scroller } = await mountHiddenEditor()
  editor.jumpTo(targetOffset(150))
  editor.setScrollPosition({ top: 0 })

  await expectAtStart(container, scroller)
})

test('a plugin line reveal supersedes a jump while the viewport is hidden', async () => {
  const { container, editor, scroller } = await mountHiddenEditor()
  editor.jumpTo(targetOffset(150))
  editor.addPlugin(
    createPlugin({ name: 'show-first-line', view: ({ view }) => view.revealLine(0) }),
  )

  await expectAtStart(container, scroller)
})

test('a horizontal scroll preserves a pending vertical jump', async () => {
  const { container, editor, scroller } = await mountHiddenEditor()
  editor.setSelection(targetOffset(150), targetOffset(150), { revealBlock: 'center' })
  editor.setScrollPosition({ left: 0 })
  container.style.display = 'flex'

  await expectCentered(container, scroller, 150)
})
