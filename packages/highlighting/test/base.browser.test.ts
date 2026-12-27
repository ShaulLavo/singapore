import { expect, test } from 'vitest'
import { Editor, syntaxHighlighting } from '@singapore-editor/dom/base'
import { createHighlightingService } from '../src'

test('the base editor can borrow a worker service for the mounted viewport', async () => {
  const service = createHighlightingService()
  const failures: unknown[] = []
  const colors = syntaxHighlighting({
    service,
    language: 'typescript',
    onError: (error) => failures.push(error),
  })
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:220px'
  document.body.append(host)
  const editor = new Editor(host, { plugins: [colors] })
  const painted = (word: string) => {
    for (const group of CSS.highlights.values()) {
      for (const range of group) {
        if (!host.contains(range.startContainer)) continue
        const text = range.startContainer.textContent!
        if (text.slice(range.startOffset, range.endOffset) === word) return true
      }
    }
    return false
  }
  try {
    editor.setText('const first = 10\n'.repeat(600) + 'class End {}')
    await expect.poll(() => painted('const'), { timeout: 10000 }).toBe(true)
    editor.setSelection(editor.getState().length)
    await expect.poll(() => painted('class'), { timeout: 10000 }).toBe(true)
    editor.removePlugin(colors)
    expect(painted('class')).toBe(false)
    expect(service.inspect().disposed).toBe(false)
    expect(failures).toEqual([])
  } finally {
    editor.dispose()
    host.remove()
    await service.dispose()
  }
})
