import { createEditorBufferSession } from '@singapore-editor/core'
import type { Editor } from '@singapore-editor/dom'

export const externalChanges = ['peer', 'reconcile', 'remote', 'external', 'replay'] as const

export function appendOutsideBinding(editor: Editor, source: (typeof externalChanges)[number]) {
  const session = editor.getBufferSession()!
  const end = session.getSnapshot().length
  const edit = { from: end, to: end, text: ' shared' }
  if (source === 'reconcile')
    return editor.reconcile(session.getSnapshot(), [[edit]], { edits: [edit] })
  if (source === 'peer') {
    createEditorBufferSession(session.buffer).applyText(edit.text)
    return
  }
  session.applyEdits([edit], { origin: source, history: 'skip' })
}
