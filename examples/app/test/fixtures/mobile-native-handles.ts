import { Editor } from '../../../../packages/editor/src/editor.ts'
import { fixtureElement } from './touch-fixture.ts'

declare global {
  interface Window {
    handleEvents?: ReturnType<typeof describeEvent>[]
  }
}

const text = 'alpha bravo charlie\nsecond line\nthird row'
const mode = new URL(location.href).searchParams.get('mode') ?? 'editor'
const host = fixtureElement('#host', HTMLElement)
const output = fixtureElement('#selection', HTMLOutputElement)
const state = fixtureElement('#state', HTMLOutputElement)
const events: NonNullable<Window['handleEvents']> = []
let editor: Editor | undefined
let textarea: HTMLTextAreaElement | undefined

if (mode === 'editor') {
  editor = new Editor(host, { fontSize: 20, lineHeight: 24 })
  editor.setText(text)
  window.touchEditor = editor
} else if (mode === 'textarea') {
  textarea = document.createElement('textarea')
  textarea.id = 'native'
  textarea.value = text
  host.append(textarea)
} else {
  const native = document.createElement('div')
  native.id = 'native'
  native.contentEditable = 'true'
  native.textContent = text
  host.append(native)
}

window.handleEvents = events

function describeEvent(event: Event) {
  const selection = document.getSelection()
  const range = editor?.getSelections()[0]
  const caret = document.querySelector<HTMLElement>('.editor-virtualized-caret')
  const row = selection?.focusNode?.parentElement?.closest('[data-editor-virtual-row]')
  const touch =
    typeof TouchEvent !== 'undefined' && event instanceof TouchEvent ? event.touches[0] : undefined
  return {
    type: event.type,
    time: Math.round(performance.now()),
    text: selection?.toString(),
    anchor: selection?.anchorOffset,
    focus: selection?.focusOffset,
    focusRow: row instanceof HTMLElement ? row.dataset.editorVirtualRow : undefined,
    session: range && [range.anchorOffset, range.headOffset],
    caret: caret?.style.transform,
    touch: touch && [touch.clientX, touch.clientY],
  }
}

function record(event: Event): void {
  const data = describeEvent(event)
  events.push(data)
  const selected = textarea
    ? text.slice(textarea.selectionStart, textarea.selectionEnd)
    : (data.text ?? '')
  output.textContent = 'Selected: ' + selected
  state.textContent = 'State: ' + JSON.stringify(data)
}

for (const type of ['selectionchange', 'touchstart', 'touchmove', 'touchend'])
  document.addEventListener(type, record)
fixtureElement('#reset', HTMLButtonElement).onclick = () => location.reload()
