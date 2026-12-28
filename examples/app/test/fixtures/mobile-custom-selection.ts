import { Editor, type EditorOptions } from '../../../../packages/editor/src/editor.ts'
import { fixtureElement } from './touch-fixture.ts'

declare global {
  interface Window {
    customTouchState?: {
      start: number
      end: number
      value: string
      scrollTop: number
    }
  }
}

const shortText = 'alpha bravo charlie\nsecond line\nthird row'
const host = fixtureElement('#host', HTMLElement)
const status = fixtureElement('#status', HTMLElement)
const selectionOutput = fixtureElement('#selection', HTMLElement)
const state = fixtureElement('#state', HTMLElement)
const nativeState = fixtureElement('#native-state', HTMLElement)
const eventsOutput = fixtureElement('#events', HTMLElement)
const wrap = fixtureElement('#wrap', HTMLInputElement)
const editor = new Editor(host, {
  fontSize: 20,
  lineHeight: 24,
  touchSelection: touchSelectionOptions(),
  onChange: () => record(),
})
window.touchEditor = editor
window.mountTouchFixtureEditor = (host, options) => {
  const editor = new Editor(host, options)
  editor.setText(shortText)
  return editor
}

function touchSelectionOptions(): EditorOptions['touchSelection'] {
  const params = new URLSearchParams(location.search)
  if (params.has('no-menu')) return false
  if (!params.has('custom-menu')) return undefined
  return {
    haptics: true,
    items: ({ selectedText }) => [
      {
        id: 'inspect',
        label: 'Demo: count characters',
        run() {
          status.textContent = `Selection contains ${selectedText.length} characters.`
        },
      },
    ],
  }
}

function record() {
  const selection = editor.getSelections()[0]
  const start = Math.min(selection?.anchorOffset ?? 0, selection?.headOffset ?? 0)
  const end = Math.max(selection?.anchorOffset ?? 0, selection?.headOffset ?? 0)
  const value = editor.materializeFullText().slice(start, end)
  selectionOutput.textContent = `Selected: ${value}`
  state.textContent = `State: ${JSON.stringify({ session: [start, end], dom: document.getSelection()?.toString(), scrollTop: editor.getScrollPosition().top })}`
  window.customTouchState = { start, end, value, scrollTop: editor.getScrollPosition().top }
}
editor.setText(shortText)
editor.setSelection(0)
editor.onDidScroll(record)
wrap.onchange = () => {
  editor.update({ wordWrap: wrap.checked })
  record()
}
fixtureElement('#long', HTMLElement).onclick = () => {
  editor.setText(
    shortText +
      '\n' +
      Array.from(
        { length: 80 },
        (_, i) => `row ${i + 4}: alpha bravo charlie delta echo foxtrot golf hotel`,
      ).join('\n'),
  )
  editor.setSelection(0)
  record()
}
fixtureElement('#reset', HTMLElement).onclick = () => {
  editor.setText(shortText)
  editor.setSelection(0)
  record()
}
record()

const gestureEvents: { type: string; x?: number; y?: number }[] = []
let nativeRowSelections = 0
let nativeRowSelectionActive = false
document.addEventListener('selectionchange', () => {
  const selection = document.getSelection()
  const node = selection?.anchorNode
  const element = node instanceof Element ? node : node?.parentElement
  const active = !selection?.isCollapsed && Boolean(element?.closest('.editor-virtualized-row'))
  if (active && !nativeRowSelectionActive) nativeRowSelections++
  nativeRowSelectionActive = active
  nativeState.textContent = `Native row selections: ${nativeRowSelections}`
})
for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) {
  document.addEventListener(
    type,
    (event) => {
      const touch = event.changedTouches?.[0]
      gestureEvents.push({ type, x: touch?.clientX, y: touch?.clientY })
      eventsOutput.textContent = `Events: ${JSON.stringify(gestureEvents.slice(-4))}`
    },
    { capture: true },
  )
}
