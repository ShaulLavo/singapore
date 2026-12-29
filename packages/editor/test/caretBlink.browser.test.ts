import { afterEach, expect, it } from 'vitest'
import { Editor } from '../src/editor/Editor'
import { CARET_BLINK_OFF_ATTRIBUTE } from '../src/virtualization/caretBlink'
import '../src/style.css'

let editor: Editor | undefined
let host: HTMLElement | undefined

afterEach(() => {
  editor?.dispose()
  host?.remove()
})

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const layer = (root = host!) => root.querySelector<HTMLElement>('.editor-virtualized-caret-layer')!
const blinkedOff = () => layer().hasAttribute(CARET_BLINK_OFF_ATTRIBUTE)

function mount(text: string, height: number): Editor {
  host = document.createElement('div')
  host.style.cssText = `width:480px;height:${height}px;display:flex;flex-direction:column`
  document.body.append(host)
  editor = new Editor(host)
  editor.setText(text)
  editor.focus()
  editor.setSelection(0)
  return editor
}

it.each([false, true])('shows carets only in the focused editor (nested=%s)', async (nested) => {
  const left = mount('alpha beta', 120)
  left.setSelections([{ anchor: 1 }, { anchor: 7 }])
  const selections = left.getSelections()
  const other = document.createElement('div')
  other.style.cssText = host!.style.cssText
  const parent = nested ? host!.querySelector('.editor-virtualized')! : document.body
  parent.append(other)
  const right = new Editor(other, { inputRoute: 'edit-context' })
  try {
    right.setText('gamma')
    right.setSelection(2)
    await frame()
    const visibility = () => [layer(), layer(other)].map((el) => getComputedStyle(el).visibility)
    expect(visibility()).toEqual(['visible', 'hidden'])
    right.getInputElement().focus()
    expect(visibility()).toEqual(['hidden', 'visible'])
    expect(getComputedStyle(layer(other)).opacity).toBe('1')
    expect(left.getSelections()).toEqual(selections)

    left.edit({ from: 0, to: 0, text: 'x' })
    await frame()
    expect(visibility()).toEqual(['hidden', 'visible'])
    right.getInputElement().blur()
    expect(visibility()).toEqual(['hidden', 'hidden'])
    left.focus()
    expect(visibility()).toEqual(['visible', 'hidden'])
    expect(getComputedStyle(layer()).opacity).toBe('1')
  } finally {
    right.dispose()
    other.remove()
  }
})

it('hides the caret if moving an editor drops focus without a blur event', async () => {
  const editor = mount('left pane', 120)
  await frame()
  expect(editor.getInputElement().matches(':focus')).toBe(true)
  host!.remove()
  document.body.append(host!)
  await frame()
  expect(editor.getInputElement().matches(':focus')).toBe(false)
  expect(getComputedStyle(layer()).visibility).toBe('hidden')
  editor.focus()
  expect(getComputedStyle(layer()).visibility).toBe('visible')
})

it('blinks the caret and shows it solid each time the caret moves', async () => {
  const editor = mount('alpha beta gamma', 200)
  await frame()

  await expect.poll(blinkedOff).toBe(true)
  editor.setSelection(6)
  await frame()
  expect(blinkedOff()).toBe(false)

  await expect.poll(blinkedOff).toBe(true)
  editor.edit({ from: 6, to: 6, text: 'x' })
  await frame()
  expect(blinkedOff()).toBe(false)
  expect(getComputedStyle(layer()).opacity).toBe('1')
})

it('keeps the blink phase when a repaint leaves the caret where it was', async () => {
  mount('line\n'.repeat(200), 120)
  await frame()

  await expect.poll(blinkedOff).toBe(true)
  expect(getComputedStyle(layer()).opacity).toBe('0')
  host!.querySelector<HTMLElement>('.editor-virtualized')!.scrollTop = 40
  await frame()
  await frame()
  expect(blinkedOff()).toBe(true)
})

it('restyles nothing between blinks while a caret is on screen', async () => {
  mount('line\n'.repeat(200), 120)
  await frame()
  await frame()
  // Any restyle makes Chromium re-validate every CSS highlight and repaint the highlighted rows, so
  // an animated caret cost a full repaint in every frame anything else rendered.
  expect(layer().getAnimations()).toEqual([])
  expect(getComputedStyle(layer()).animationName).toBe('none')
})
