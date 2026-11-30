import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Editor } from '@singapore-editor/dom'
import { createVisibleEditor } from './support/visibleEditor'
import { createDiffPlugin } from '../src/editor'
import { highlightRangesWithin, installHighlightPolyfill } from './support/highlightPolyfill'

let container: HTMLElement | null = null
let editor: Editor | null = null

describe('live unified deletion rows', () => {
  beforeAll(() => {
    installHighlightPolyfill()
  })

  afterEach(() => {
    editor?.dispose()
    container?.remove()
    editor = null
    container = null
  })

  it('keeps an injected deletion row free of live source tokens', () => {
    const mounted = mountLiveDiff()
    // Document buffer 'a\nb\nadd\n': 'a' = [0,1), 'b' = [2,3), 'add' = [4,7).
    mounted.editor.setTokens([
      { start: 0, end: 1, style: { color: 'rgb(255, 0, 0)' } },
      { start: 2, end: 3, style: { color: 'rgb(0, 255, 0)' } },
      { start: 4, end: 7, style: { color: 'rgb(0, 0, 255)' } },
    ])

    const deletion = mounted.container.querySelector<HTMLElement>('.editor-diff-row-deletion')
    expect(deletion?.textContent).toBe('remove')

    expect(highlightRangesWithin(deletion!)).toEqual([])
  })

  it('leaves subsequent buffer offsets and source rows intact', () => {
    const mounted = mountLiveDiff()
    const lines = mounted.editor.materializeFullText().split('\n')

    const rendered = [
      ...mounted.container.querySelectorAll<HTMLElement>('[data-editor-virtual-row]'),
    ]
    const mismatched = rendered.filter(
      (row) => lines[Number(row.dataset.editorVirtualRow)] !== row.textContent,
    )

    expect(rendered.length).toBeGreaterThan(0)
    // The injected 'remove' row itself, then every row below it — shifted one slot past its own
    // line, right down to the trailing empty one, which is pushed off the end of the buffer.
    expect(mismatched.map((row) => row.textContent)).toEqual(['remove', 'b', 'add', ''])
  })

  it('cannot copy a deleted line, because it is not in the document at all', () => {
    // The consequence of the two above, and the reason `document` mode exists: in overlay mode the
    // deleted text lives only in the projection, never in the buffer, so no selection can reach it
    // and no copy can carry it.
    const mounted = mountLiveDiff()
    mounted.editor.setSelection(0, mounted.editor.materializeFullText().length)

    const copied = copyFrom(mounted.container)
    expect(copied).toBe('a\nb\nadd\n')
    expect(copied).not.toContain('remove')
  })
})

function mountLiveDiff(): { container: HTMLElement; editor: Editor } {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const plugin = createDiffPlugin({
    source: { kind: 'live', path: 'note.txt', original: 'a\nremove\nb\n' },
  })
  const mounted = createVisibleEditor(host, { plugins: [plugin] })

  mounted.openDocument({ documentId: 'note.txt', text: 'a\nb\nadd\n' })

  container = host
  editor = mounted
  return { container: host, editor: mounted }
}

function copyFrom(host: HTMLElement): string {
  const element = host.querySelector<HTMLElement>('.editor')
  if (!element) throw new Error('Expected a mounted editor')

  const transfer = new DataTransfer()
  const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: transfer })
  element.dispatchEvent(event)
  return transfer.getData('text/plain')
}
