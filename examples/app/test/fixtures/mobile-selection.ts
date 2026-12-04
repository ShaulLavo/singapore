import { Editor } from '../../../../packages/editor/src/editor.ts'
import { fixtureElement } from './touch-fixture.ts'

const host = fixtureElement('#host', HTMLElement)
const output = fixtureElement('#selection', HTMLOutputElement)
const changes: NonNullable<Window['touchSelectionChanges']> = []
window.touchSelectionChanges = changes
const editor = new Editor(host, {
  fontSize: 20,
  onChange() {
    changes.push(editor.getSelections()[0])
    showSelection()
  },
})
editor.setText('alpha bravo charlie\nsecond line\n'.repeat(100))
window.touchEditor = editor
function showSelection() {
  const range = editor.getSelections()[0]
  const text = editor
    .materializeFullText()
    .slice(
      Math.min(range.anchorOffset, range.headOffset),
      Math.max(range.anchorOffset, range.headOffset),
    )
  output.textContent = `Selected: ${text}`
}
document.addEventListener('selectionchange', showSelection)
