import { Editor } from '../../../../packages/editor/src/editor.ts'
import { createFoldGutterPlugin } from '../../../../packages/gutters/src/index.ts'
import { createSyntaxPlugin } from '../../../../packages/editor/test/factories/syntaxRuntime.ts'
import { createEmptySyntaxResult } from '@singapore-editor/core'
import type { EditorPlugin } from '../../../../packages/editor/src/plugins.ts'
import { fixtureElement } from './touch-fixture.ts'

const result = {
  ...createEmptySyntaxResult(),
  folds: [
    {
      startIndex: 18,
      endIndex: 30,
      startLine: 0,
      endLine: 2,
      type: 'statement_block',
      languageId: 'typescript',
    },
  ],
}
const syntax = createSyntaxPlugin(() => ({
  analyze: async () => result,
  getResult: () => result,
  getTokens: () => [],
  foldingSupport: 'supported',
  getSnapshotVersion: () => 0,
  dispose() {},
}))
const activations: string[] = []
window.gutterActivations = activations

function gutterCell(document: Document, id: string): HTMLSpanElement {
  const cell = document.createElement('span')
  const control = document.createElement(id === 'line-comment' ? 'button' : 'span')
  if (id === 'breakpoint') {
    control.setAttribute('role', 'button')
    control.tabIndex = 0
  }
  control.setAttribute('aria-label', id)
  control.textContent = id === 'line-comment' ? '+' : '●'
  control.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  control.addEventListener('click', () => activations.push(id))
  cell.append(control)
  return cell
}

function gutterControl(id: string): EditorPlugin {
  return {
    activate: (context) =>
      context.registerGutterContribution({
        id,
        interactive: true,
        width: () => 30,
        createCell: (document) => gutterCell(document, id),
        updateCell() {},
      }),
  }
}

const controls = ['line-comment', 'breakpoint'].map(gutterControl)
const plugins: EditorPlugin[] = [createFoldGutterPlugin({ width: 30 }), syntax]
const editor = new Editor(fixtureElement('#host', HTMLElement), {
  fontSize: 20,
  plugins: plugins.concat(controls),
})
editor.setText('function outer() {\n  hello()\n}\ntail')
editor.setSelection(32)
window.touchEditor = editor
