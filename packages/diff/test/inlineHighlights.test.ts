import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Editor } from '@singapore-editor/dom'
import { createVisibleEditor } from './support/visibleEditor'
import { createDiffEditorOptions, createDiffPlugin } from '../src/editor'
import { createTextDiff } from '../src'
import type { DiffFile } from '../src'
import { highlightRegistry, installHighlightPolyfill } from './support/highlightPolyfill'

describe('inline word-diff tint', () => {
  let editor: Editor | null = null
  let host: HTMLElement | null = null

  beforeAll(() => {
    installHighlightPolyfill()
  })

  afterEach(() => {
    editor?.dispose()
    host?.remove()
    editor = null
    host = null
  })

  it('paints inline ranges with the projection text', () => {
    mount(
      createTextDiff({
        oldFile: { path: 'note.txt', text: 'keep\nconst value = 1\n' },
        newFile: { path: 'note.txt', text: 'keep\nconst value = 2\n' },
      }),
    )

    expect(inlineTintTexts()).toEqual(['1', '2'])
  })

  it('leaves an unpaired added line to its row background', () => {
    mount(
      createTextDiff({
        oldFile: { path: 'note.txt', text: 'call(a)\n' },
        newFile: { path: 'note.txt', text: 'call(\n  a,\n  b,\n)\n' },
      }),
    )

    const tinted = inlineTintTexts().join('')
    expect(tinted).not.toContain('b,')
  })

  function mount(file: DiffFile): void {
    host = document.createElement('div')
    host.className = 'editor-diff-view'
    document.body.appendChild(host)

    const plugin = createDiffPlugin({ source: { kind: 'patch', file }, syntaxHighlight: false })
    editor = createVisibleEditor(host, {
      ...createDiffEditorOptions(),
      plugins: [plugin],
    })
  }
})

/** The text under every range of the plugin's inline highlight, in document order. */
function inlineTintTexts(): readonly string[] {
  const texts: string[] = []
  for (const [name, highlight] of highlightRegistry()) {
    if (!name.endsWith('-inline')) continue

    for (const range of highlight.ranges) {
      const text = range.startContainer.textContent ?? ''
      texts.push(text.slice(range.startOffset, range.endOffset))
    }
  }
  return texts
}
