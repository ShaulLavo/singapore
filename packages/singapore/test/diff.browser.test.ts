import { createEditorDocumentOptionSync, Editor } from '@singapore-editor/dom'
import { expect, test } from 'vitest'
import { diff } from '../src/diff'

test.each([false, true])(
  'retains both sides of a snapshot diff with document binding %s',
  async (bind) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:600px;height:220px'
    document.body.append(host)
    const editor = new Editor(host, {
      kit: diff({ source: { kind: 'snapshot', original: 'before\n', modified: 'after\n' } }),
    })
    try {
      if (bind) createEditorDocumentOptionSync().sync(editor, { defaultText: '' })
      expect(editor.materializeFullText()).toBe('before\nafter')
      await expect
        .poll(() => host.querySelector('.editor-diff-row-deletion')?.textContent)
        .toBe('before')
      expect(host.querySelector('.editor-diff-row-addition')?.textContent).toBe('after')
    } finally {
      editor.dispose()
      host.remove()
    }
  },
)
