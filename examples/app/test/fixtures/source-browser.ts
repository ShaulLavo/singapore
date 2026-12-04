import '../../src/style.css'
import { mountApp } from '../../src/app.ts'
import type { Editor as SourceEditor } from '../../../../packages/editor/src/editor.ts'

export type SourceEditorOptions = {
  readonly text: string
  readonly hostHeight?: number
  readonly before?: string
  readonly after?: string
}

declare global {
  interface Window {
    mountSourceEditor?: (options: SourceEditorOptions) => Promise<void>
    __editor?: SourceEditor
  }
}

async function mountSourceEditor({
  text,
  hostHeight = 300,
  before = '',
  after = '',
}: SourceEditorOptions): Promise<void> {
  const { Editor }: { Editor: typeof SourceEditor } =
    await import('../../../../packages/editor/src/editor.ts')
  const app = document.querySelector('#app')
  if (!app) throw new Error('Missing app root')

  app.innerHTML = `${before}<div id="host" style="display:flex;height:${hostHeight}px;width:700px"></div>${after}`
  const host = document.querySelector('#host')
  if (!(host instanceof HTMLElement)) throw new Error('Missing editor host')

  const editor = new Editor(host)
  editor.openDocument({ documentId: 'note.txt', text })
  window.__editor = editor
}

window.mountSourceEditor = mountSourceEditor
mountApp()
