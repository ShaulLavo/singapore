import { Editor, setHighlightRegistry } from '@singapore-editor/dom'
import { init } from 'tree-sitter-md'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getTestTextView } from '../../editor/test/testTextView'
import { createMarkdownPlugin } from '../src/index'
import { HeldMarkdownSyntax } from './markdownSyntax'

beforeAll(() => init())

class MockHighlight extends Set<Range> {}

describe('Markdown markers between an edit and its parse', () => {
  let host: HTMLElement
  let editor: Editor
  let parses: HeldMarkdownSyntax

  beforeEach(() => {
    Object.assign(globalThis, { Highlight: MockHighlight })
    setHighlightRegistry(new Map<string, Highlight>())
    host = document.createElement('div')
    document.body.append(host)
    parses = new HeldMarkdownSyntax()
    editor = new Editor(host, {
      plugins: [parses.plugin, createMarkdownPlugin({ mode: 'reveal' })],
    })
  })

  afterEach(() => {
    editor.dispose()
    host.remove()
    setHighlightRegistry(undefined)
    Reflect.deleteProperty(globalThis, 'Highlight')
  })

  const row = () => host.querySelector('[data-editor-virtual-row="0"]')?.textContent
  const caret = () => editor.getSelections()[0]?.headOffset
  const open = async (source: string) => {
    editor.setText(source, { languageId: 'markdown' })
    getTestTextView(editor).setScrollMetrics(0, 240, 640)
    await vi.waitFor(() => expect(editor.getSyntaxRecords()?.languageId).toBe('markdown'))
    parses.hold()
  }
  const type = (at: number, text: string) => {
    editor.edit({ from: at, to: at, text }, { selection: { anchor: at + text.length } })
    expect(editor.getSyntaxRecords()).toBeNull()
  }

  it('shows every source column after the closing ** of a bold mention', async () => {
    await open('**@App*')
    type(7, '*')

    const shown = row()
    const columns = [caret()]
    for (let step = 0; step < 2; step += 1) {
      editor.dispatchCommand('cursorLeft')
      columns.push(caret())
    }
    expect({ shown, columns }).toEqual({ shown: '**@App**', columns: [8, 7, 6] })

    parses.release()
    await vi.waitFor(() => expect(editor.getSyntaxRecords()).not.toBeNull())
    expect(row()).toBe('**@App**')
  })

  it.each([
    ['*a* and more', 3, '*', '*a** and more'],
    ['*a** and more', 0, '*', '**a** and more'],
    ['~a~ and more', 3, '~', '~a~~ and more'],
    ['`a` and more', 3, '`', '`a`` and more'],
    ['__a_ and more', 4, '_', '__a__ and more'],
  ])('shows %j as source once a fence character joins its run', async (source, at, text, next) => {
    await open(source)
    type(at, text)
    editor.setSelection(next.length)
    expect(row()).toBe(next)
  })

  it.each([
    ['text inside', 'see **bold** end', 8, 'er', 'see boerld end'],
    ['text after the closing fence', 'see **bold** end', 12, 's', 'see bolds end'],
    ['a fence character elsewhere on the line', 'see **bold** end', 1, '*', 's*ee bold end'],
    ['text after a link', 'see [docs](https://a.b) end', 23, 'x', 'see docsx end'],
  ])('keeps markers hidden after typing %s', async (_, source, at, text, shown) => {
    await open(source)
    type(at, text)
    editor.setSelection(source.length + text.length)
    expect(row()).toBe(shown)
  })
})
