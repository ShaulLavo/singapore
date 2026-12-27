import {
  Editor,
  type EditorOptions,
  type EditorPlugin,
  type EditorViewContributionContext,
} from '@singapore-editor/dom'
import { afterEach } from 'vitest'

const live: Editor[] = []

afterEach(() => {
  for (const editor of live.splice(0)) editor.dispose()
  document.body.replaceChildren()
})

export function mount(plugins: readonly EditorPlugin[], options: EditorOptions = {}) {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:720px;height:260px;overflow:hidden'
  document.body.appendChild(host)
  let view: EditorViewContributionContext
  const observer: EditorPlugin = {
    activate: (context) =>
      context.registerViewContribution({
        createContribution: (scope) => {
          view = scope
          return { update() {}, dispose() {} }
        },
      }),
  }
  const editor = new Editor(host, { ...options, plugins: plugins.concat(observer) })
  live.push(editor)
  return {
    host,
    editor,
    snapshot: () => view.getSnapshot(),
    reveal: (row: number) => view.revealLine(row),
  }
}
