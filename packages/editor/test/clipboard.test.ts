import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../src/editor'
import { clipboardHtml } from '../src/editor/editing/clipboardMetadata'
import { createDocumentSession, resolveSelection } from '@singapore-editor/core'
import { setHighlightRegistry } from '../src/public/testing'

// The clipboard is reached through events the browser fires, never through the editor's own API,
// so every case here dispatches copy/cut/paste at the element the keystroke would land on.

// happy-dom doesn't provide the Highlight constructor, so we polyfill it.
class MockHighlight extends Set<Range> {}

const mockRegistry = {
  set: () => undefined,
  delete: () => true,
}

describe('clipboard', () => {
  let container: HTMLElement
  let editor: Editor

  beforeEach(() => {
    // @ts-expect-error — see MockHighlight above.
    globalThis.Highlight = MockHighlight
    setHighlightRegistry(mockRegistry)
    container = document.createElement('div')
    document.body.appendChild(container)
    editor = new Editor(container, { defaultText: '' })
    editor.focus()
  })

  afterEach(() => {
    editor.dispose()
    container.remove()
    setHighlightRegistry(undefined)
  })

  describe('cut', () => {
    it('keeps the active line when cutting several carets from one line', () => {
      const clipboard = createClipboard()
      editor.setText('abc\nmid\ndef\nend')
      editor.setSelections([{ anchor: 2 }, { anchor: 1 }, { anchor: 9 }])
      clipboard.cut()
      expect(clipboard.text()).toBe('abc\ndef\n')
      expect(editor.getText()).toBe('mid\nend')
      expect(editor.getSelections().map(({ headOffset }) => headOffset)).toEqual([0, 4])
    })

    it('takes the selection out of the document and onto the clipboard', () => {
      const clipboard = createClipboard()
      editor.setText('alpha beta')
      editor.setSelection(6, 10)

      clipboard.cut()

      expect(clipboard.text()).toBe('beta')
      expect(editor.materializeFullText()).toBe('alpha ')
      // No browser offers the gesture over an element it considers unwritable, so the handler
      // above would never be reached if the focused input were left read-only.
      expect(editorInput().readOnly).toBe(false)
    })

    it('takes the whole line when nothing is selected', () => {
      const clipboard = createClipboard()
      editor.setText('one\ntwo\nthree')
      editor.setSelection(5, 5)

      clipboard.cut()

      expect(clipboard.text()).toBe('two\n')
      expect(editor.materializeFullText()).toBe('one\nthree')
    })

    it('takes nothing from a document that cannot be edited', () => {
      const clipboard = createClipboard()
      editor.setText('alpha beta')
      editor.setSelection(6, 10)
      editor.setEditability('readonly')

      clipboard.cut()

      // Handing the text out and then failing to remove it would be a copy the user asked to be
      // destructive, so the gesture has to stop before the clipboard is written, not after.
      expect(clipboard.text()).toBe('')
      expect(editor.materializeFullText()).toBe('alpha beta')
    })
  })

  describe('copy', () => {
    it('takes a line once for every caret standing on it', () => {
      const clipboard = createClipboard()
      const session = createDocumentSession('alpha beta')
      session.setSelections([
        { anchor: 2, head: 2 },
        { anchor: 7, head: 7 },
      ])
      editor.attachSession(session)

      clipboard.copy()

      expect(clipboard.text()).toBe('alpha beta\n')
    })
  })

  // Markup travels beside the text, never instead of it: a target with no use for it reads the
  // text/plain the cases above are about.
  describe('copy as html', () => {
    it('carries the copied range as the markup it was being read in', () => {
      const clipboard = createClipboard()
      editor.setText('const x = 1')
      editor.setTokens([{ start: 0, end: 5, style: { color: '#569cd6' } }])
      editor.setSelection(0, 7)

      clipboard.copy()

      expect(clipboard.html()).toContain('<span style="color: #569cd6;">const</span>')
      expect(clipboard.text()).toBe('const x')
    })

    it('takes the line a caret is standing on, without the terminator that would paste blank', () => {
      const clipboard = createClipboard()
      editor.setText('alpha\nbeta')
      editor.setTokens([{ start: 6, end: 10, style: { color: '#569cd6' } }])
      editor.setSelection(8, 8)

      clipboard.copy()

      expect(clipboard.html()).toContain('>beta</span>')
      expect(clipboard.html()).not.toContain('\n')
      expect(clipboard.text()).toBe('beta\n')
    })

    it('writes no markup for a document nothing has highlighted', () => {
      const clipboard = createClipboard()
      editor.setText('const x = 1')
      editor.setSelection(0, 7)

      clipboard.copy()

      expect(clipboard.html()).toBe('')
      expect(clipboard.text()).toBe('const x')
    })

    it('styles multiple selections with the same separators as plain text', () => {
      const clipboard = createClipboard()
      const session = createDocumentSession('const x = 1')
      session.setSelections([
        { anchor: 0, head: 5 },
        { anchor: 6, head: 7 },
      ])
      editor.attachSession(session)
      editor.setTokens([{ start: 0, end: 5, style: { color: '#569cd6' } }])

      clipboard.copy()

      expect(clipboard.html()).toContain('<span style="color: #569cd6;">const</span>\nx')
      expect(clipboard.text()).toBe('const\nx')
    })

    it('omits projected syntax until current-revision tokens arrive', () => {
      const clipboard = createClipboard()
      editor.setText('const x = 1\nconst y = 2')
      editor.setTokens([{ start: 0, end: 5, style: { color: '#569cd6' } }])
      editor.edit({ from: 0, to: 0, text: '/*' })
      editor.setSelection(2, 7)
      clipboard.copy()
      expect(clipboard.text()).toBe('const')
      expect(clipboard.html()).toBe('')
      editor.setTokens([{ start: 2, end: 7, style: { color: '#123456' } }])
      clipboard.copy()
      expect(clipboard.html()).toContain('color: #123456')
    })

    it('writes no markup for a payload past the size cap', () => {
      const clipboard = createClipboard()
      const text = 'x'.repeat(65537)
      editor.setText(text)
      editor.setTokens([{ start: 0, end: 5, style: { color: '#569cd6' } }])
      editor.setSelection(0, text.length)

      clipboard.copy()

      expect(clipboard.html()).toBe('')
      expect(clipboard.text()).toBe(text)
    })

    it('leaves oversized whole-line copies on the plain and custom clipboard formats', () => {
      const clipboard = createClipboard()
      const text = '漢'.repeat(100_000)
      editor.setText(text)
      editor.setSelection(0)

      clipboard.copy()

      expect(clipboard.html()).toBe('')
      expect(clipboard.text()).toBe(`${text}\n`)
      editor.setText('abc')
      editor.setSelection(1)
      clipboard.paste()
      expect(editor.materializeFullText()).toBe(`${text}\nabc`)
    })

    it('counts metadata and UTF-8 markup together against the HTML cap', () => {
      const richBody = `<div>${'漢'.repeat(349_500)}</div>`
      const text = 'abc'
      expect(
        clipboardHtml(text, { perSelection: [text], pasteOnNewLine: false }, richBody),
      ).toBeNull()
    })
  })

  describe('paste', () => {
    it('hands every cursor back the fragment it copied', () => {
      const clipboard = createClipboard()
      const session = createDocumentSession('one two three\nA B C')
      session.setSelections([
        { anchor: 0, head: 3 },
        { anchor: 4, head: 7 },
        { anchor: 8, head: 13 },
      ])
      editor.attachSession(session)
      clipboard.copy()
      session.setSelections([
        { anchor: 14, head: 15 },
        { anchor: 16, head: 17 },
        { anchor: 18, head: 19 },
      ])

      clipboard.paste()

      expect(editor.materializeFullText()).toBe('one two three\none two three')
      expect(selectionHeads(session)).toEqual([17, 21, 27])
    })

    it('pastes all the plain text at each cursor when metadata was dropped', () => {
      const clipboard = createClipboard()
      const session = createDocumentSession('one two three\nA B C')
      session.setSelections([
        { anchor: 0, head: 3 },
        { anchor: 4, head: 7 },
        { anchor: 8, head: 13 },
      ])
      editor.attachSession(session)
      clipboard.copy()
      clipboard.stripEditorTypes()
      session.setSelections([
        { anchor: 14, head: 15 },
        { anchor: 16, head: 17 },
        { anchor: 18, head: 19 },
      ])

      clipboard.paste()

      expect(editor.materializeFullText()).toBe(
        'one two three\none\ntwo\nthree one\ntwo\nthree one\ntwo\nthree',
      )
    })

    it('recognizes a payload this process has since copied over', () => {
      const carried = createClipboard()
      const later = createClipboard()
      const session = createDocumentSession('one two three\nA B C')
      session.setSelections([
        { anchor: 0, head: 3 },
        { anchor: 4, head: 7 },
        { anchor: 8, head: 13 },
      ])
      editor.attachSession(session)
      carried.copy()
      // What a second window does between the copy and the paste: the payload the process last put
      // out is no longer this one, so only what travels on the clipboard itself can identify it.
      session.setSelections([{ anchor: 14, head: 19 }])
      later.copy()
      session.setSelections([
        { anchor: 14, head: 15 },
        { anchor: 16, head: 17 },
        { anchor: 18, head: 19 },
      ])

      carried.paste()

      expect(editor.materializeFullText()).toBe('one two three\none two three')
    })

    it.each([
      { perSelection: [1, 2, 3], pasteOnNewLine: false },
      { perSelection: ['a', 'b', 'c'], pasteOnNewLine: false },
      { perSelection: ['p\nq\n', 'r'], pasteOnNewLine: true },
    ])('ignores invalid or mismatched metadata %j', (metadata) => {
      const clipboard = createClipboard()
      clipboard.write('text/plain', 'p\nq\nr')
      clipboard.write(
        'text/html',
        `<div data-singapore-clipboard-v1="${encodeURIComponent(JSON.stringify(metadata))}">p\nq\nr</div>`,
      )
      const session = createDocumentSession('A B C')
      session.setSelections([
        { anchor: 0, head: 1 },
        { anchor: 2, head: 3 },
        { anchor: 4, head: 5 },
      ])
      editor.attachSession(session)

      clipboard.paste()

      expect(editor.materializeFullText()).toBe('p\nq\nr p\nq\nr p\nq\nr')
    })

    it('gives every cursor the whole payload once their count no longer matches', () => {
      const clipboard = createClipboard()
      const session = createDocumentSession('one two three\nA B C')
      session.setSelections([
        { anchor: 0, head: 3 },
        { anchor: 4, head: 7 },
        { anchor: 8, head: 13 },
      ])
      editor.attachSession(session)
      clipboard.copy()
      session.setSelections([
        { anchor: 14, head: 15 },
        { anchor: 16, head: 17 },
      ])

      clipboard.paste()

      expect(editor.materializeFullText()).toBe('one two three\none\ntwo\nthree one\ntwo\nthree C')
    })

    it.each([
      { copyFirstOnly: false, expected: 'abc\nabc\ndef\ndef' },
      { copyFirstOnly: true, expected: 'abc\nabc\nabc\ndef' },
    ])(
      'preserves the primary line on grouped paste with copyFirstOnly=$copyFirstOnly',
      ({ copyFirstOnly, expected }) => {
        const clipboard = createClipboard()
        editor.setText('abc\ndef')
        const carets = [{ anchor: 2 }, { anchor: 1 }, { anchor: 5 }]
        editor.setSelections(copyFirstOnly ? carets.slice(0, 1) : carets)
        clipboard.copy()
        editor.setSelections(carets)
        clipboard.paste()
        expect(editor.getText()).toBe(expected)
        const heads = () => editor.getSelections().map(({ headOffset }) => headOffset)
        expect(heads()).toEqual([4, 12])
        expect(editor.undo()).toBe(true)
        expect(heads()).toEqual([2, 1, 5])
        expect(editor.redo()).toBe(true)
        expect(heads()).toEqual([4, 12])
      },
    )

    it('lands a payload copied off a caret as a line of its own', () => {
      const clipboard = createClipboard()
      editor.setText('alpha\nbeta')
      editor.setSelection(8, 8)
      clipboard.copy()
      editor.setSelection(2, 2)

      clipboard.paste()

      expect(editor.materializeFullText()).toBe('beta\nalpha\nbeta')
      expect(editor.getState().cursor).toEqual({ row: 1, column: 0 })
    })

    // A payload taken off several carets is line-shaped and one fragment per caret at the same
    // time. Read as only the first of those, every caret takes the whole payload — which grows the
    // document by the square of the cursor count and puts each line back in several places.
    it('hands every caret back the line it copied', () => {
      const clipboard = createClipboard()
      const session = createDocumentSession('one\ntwo\nthree')
      session.setSelections([
        { anchor: 0, head: 0 },
        { anchor: 4, head: 4 },
      ])
      editor.attachSession(session)
      clipboard.copy()

      clipboard.paste()

      expect(editor.materializeFullText()).toBe('one\none\ntwo\ntwo\nthree')
      expect(selectionHeads(session)).toEqual([4, 12])
    })

    // The fragments were taken off whole lines, so they go back at line starts: spliced in where
    // the caret happens to stand, a line lands in the middle of the word the caret is in.
    it('lands each fragment at the start of its caret line rather than at the caret', () => {
      const clipboard = createClipboard()
      const session = createDocumentSession('one\ntwo\nthree')
      session.setSelections([
        { anchor: 1, head: 1 },
        { anchor: 5, head: 5 },
      ])
      editor.attachSession(session)
      clipboard.copy()

      clipboard.paste()

      expect(editor.materializeFullText()).toBe('one\none\ntwo\ntwo\nthree')
    })

    it('leaves every caret on its own line once the lines above it have grown', () => {
      const clipboard = createClipboard()
      const session = createDocumentSession('one\ntwo\nthree')
      session.setSelections([{ anchor: 0, head: 0 }])
      editor.attachSession(session)
      clipboard.copy()
      session.setSelections([
        { anchor: 4, head: 4 },
        { anchor: 8, head: 8 },
      ])

      clipboard.paste()

      expect(editor.materializeFullText()).toBe('one\none\ntwo\none\nthree')
      expect(selectionHeads(session)).toEqual([8, 16])
    })
  })

  describe('unified clipboard commands', () => {
    it('routes programmatic copy, cut, and paste commands through Async Clipboard first', async () => {
      let stored = ''
      const writeText = vi.fn(async (text: string) => {
        stored = text
      })
      const readText = vi.fn(async () => stored)
      const execCommand = vi.fn(() => true)
      const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      const previousExec = Object.getOwnPropertyDescriptor(document, 'execCommand')
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText, readText },
      })
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: execCommand,
      })

      try {
        editor.setText('alpha\nbeta')
        editor.setSelection(1, 1)

        expect(editor.dispatchCommand('copy')).toBe(true)
        await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('alpha\n'))
        expect(execCommand).not.toHaveBeenCalled()

        editor.setSelection(8, 8)
        expect(editor.dispatchCommand('paste')).toBe(true)
        await vi.waitFor(() => expect(editor.materializeFullText()).toBe('alpha\nbealpha\nta'))
        expect(execCommand).not.toHaveBeenCalled()

        editor.setSelection(8, 14)
        expect(editor.dispatchCommand('cut')).toBe(true)
        await vi.waitFor(() => expect(editor.materializeFullText()).toBe('alpha\nbeta'))
        expect(writeText).toHaveBeenLastCalledWith('alpha\n')
        expect(execCommand).not.toHaveBeenCalled()
      } finally {
        if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard)
        else Reflect.deleteProperty(navigator, 'clipboard')
        if (previousExec) Object.defineProperty(document, 'execCommand', previousExec)
        else Reflect.deleteProperty(document, 'execCommand')
      }
    })

    it('falls back to document.execCommand when Async Clipboard is unavailable or denied', async () => {
      const execCommand = vi.fn(() => true)
      const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      const previousExec = Object.getOwnPropertyDescriptor(document, 'execCommand')
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: execCommand,
      })

      try {
        // Case 1: navigator.clipboard absent
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
        editor.setText('hello world')
        editor.setSelection(0, 5)
        expect(editor.dispatchCommand('copy')).toBe(true)
        expect(execCommand).toHaveBeenCalledWith('copy')

        // Case 2: navigator.clipboard.readText rejects (permission denied)
        execCommand.mockClear()
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            readText: vi.fn(async () => {
              throw new DOMException('Denied', 'NotAllowedError')
            }),
            writeText: vi.fn(async () => {
              throw new DOMException('Denied', 'NotAllowedError')
            }),
          },
        })
        expect(editor.dispatchCommand('paste')).toBe(true)
        await vi.waitFor(() => expect(execCommand).toHaveBeenCalledWith('paste'))
      } finally {
        if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard)
        else Reflect.deleteProperty(navigator, 'clipboard')
        if (previousExec) Object.defineProperty(document, 'execCommand', previousExec)
        else Reflect.deleteProperty(document, 'execCommand')
      }
    })

    it('keeps native Ctrl/Cmd+C/X/V shortcuts passing through without calling Async Clipboard or execCommand', () => {
      const writeText = vi.fn(async () => undefined)
      const execCommand = vi.fn(() => true)
      const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      const previousExec = Object.getOwnPropertyDescriptor(document, 'execCommand')
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText, readText: vi.fn(async () => '') },
      })
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: execCommand,
      })

      try {
        editor.setText('hello')
        editor.setSelection(0, 5)
        const event = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true })
        expect(editor.dispatchCommand('copy', { event })).toBe(true)
        expect(writeText).not.toHaveBeenCalled()
        expect(execCommand).not.toHaveBeenCalled()
      } finally {
        if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard)
        else Reflect.deleteProperty(navigator, 'clipboard')
        if (previousExec) Object.defineProperty(document, 'execCommand', previousExec)
        else Reflect.deleteProperty(document, 'execCommand')
      }
    })

    it('writes syntax-colored HTML via ClipboardItem on copy and forwards HTML/image paste via clipboard.read', async () => {
      const writtenItems: Record<string, Blob>[] = []
      class MockClipboardItem {
        readonly types: readonly string[]
        readonly #entries: Record<string, Blob>
        constructor(entries: Record<string, Blob>) {
          this.#entries = entries
          this.types = Object.keys(entries)
        }
        async getType(type: string): Promise<Blob> {
          return this.#entries[type]!
        }
      }
      const write = vi.fn(async (items: MockClipboardItem[]) => {
        for (const item of items) {
          const entry: Record<string, Blob> = {}
          for (const type of item.types) entry[type] = await item.getType(type)
          writtenItems.push(entry)
        }
      })
      const read = vi.fn(async () => [
        new MockClipboardItem({
          'image/png': new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
        }),
      ])
      const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      const previousClipboardItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem')
      Object.defineProperty(globalThis, 'ClipboardItem', {
        configurable: true,
        value: MockClipboardItem,
      })
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { write, read },
      })

      try {
        editor.openDocument({
          documentId: 'notes.md',
          languageId: 'markdown',
          text: 'const x = 1',
        })
        editor.setTokens([{ start: 0, end: 5, style: { color: '#569cd6' } }])
        editor.setSelection(0, 7)

        expect(editor.dispatchCommand('copy')).toBe(true)
        await vi.waitFor(() => expect(writtenItems).toHaveLength(1))
        expect(write).toHaveBeenCalledOnce()
        expect(await writtenItems[0]!['text/plain']!.text()).toBe('const x')
        expect(await writtenItems[0]!['text/html']!.text()).toContain(
          '<span style="color: #569cd6;">const</span>',
        )

        editor.setSelection(11, 11)
        expect(editor.dispatchCommand('paste')).toBe(true)
        await vi.waitFor(() =>
          expect(editor.materializeFullText()).toBe('const x = 1![clipboard.png](clipboard.png)'),
        )
      } finally {
        if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard)
        else Reflect.deleteProperty(navigator, 'clipboard')
        if (previousClipboardItem)
          Object.defineProperty(globalThis, 'ClipboardItem', previousClipboardItem)
        else Reflect.deleteProperty(globalThis, 'ClipboardItem')
      }
    })

    it('preserves a leading U+FEFF across programmatic cut, copy, and Async Clipboard paste', async () => {
      let clipboardText = ''
      class MockClipboardItem {
        readonly types: readonly string[]
        readonly #entries: Record<string, string | Blob>
        constructor(entries: Record<string, string | Blob>) {
          this.#entries = entries
          this.types = Object.keys(entries)
        }
        async getType(type: string): Promise<string | Blob> {
          return this.#entries[type]!
        }
      }
      const write = vi.fn(async (items: MockClipboardItem[]) => {
        const plain = await items[0]!.getType('text/plain')
        // Simulate Chromium's ClipboardItem UTF-8 BOM-stripping decode on text/plain Blobs.
        clipboardText = typeof plain === 'string' ? plain : await plain.text()
      })
      const writeText = vi.fn(async (value: string) => {
        clipboardText = value
      })
      const read = vi.fn(async () => [
        new MockClipboardItem({
          'text/plain': new Blob([new TextEncoder().encode(clipboardText)], {
            type: 'text/plain',
          }),
        }),
      ])
      const readText = vi.fn(async () => clipboardText)
      const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      const previousClipboardItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem')
      Object.defineProperty(globalThis, 'ClipboardItem', {
        configurable: true,
        value: MockClipboardItem,
      })
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { write, writeText, read, readText },
      })

      try {
        editor.setText('A\uFEFFhello')
        editor.setSelection(1, 7)
        expect(editor.dispatchCommand('cut')).toBe(true)
        await vi.waitFor(() => expect(editor.materializeFullText()).toBe('A'))
        expect(clipboardText).toBe('\uFEFFhello')
        expect(writeText).toHaveBeenCalledWith('\uFEFFhello')
        expect(write).not.toHaveBeenCalled()

        // Paste reads the UTF-8 Blob via clipboard.read() and must not drop the leading U+FEFF.
        editor.setSelection(1, 1)
        expect(editor.dispatchCommand('paste')).toBe(true)
        await vi.waitFor(() => expect(editor.materializeFullText()).toBe('A\uFEFFhello'))

        // Highlighted copy uses a string entry to retain the BOM alongside HTML.
        clipboardText = ''
        editor.setTokens([{ start: 1, end: 7, style: { color: '#569cd6' } }])
        editor.setSelection(1, 7)
        expect(editor.dispatchCommand('copy')).toBe(true)
        await vi.waitFor(() => expect(clipboardText).toBe('\uFEFFhello'))
        expect(writeText).toHaveBeenCalledOnce()
        expect(write).toHaveBeenCalledOnce()
      } finally {
        if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard)
        else Reflect.deleteProperty(navigator, 'clipboard')
        if (previousClipboardItem)
          Object.defineProperty(globalThis, 'ClipboardItem', previousClipboardItem)
        else Reflect.deleteProperty(globalThis, 'ClipboardItem')
      }
    })
  })
})

/**
 * A clipboard that outlives the events reading and writing it, so a copy and the paste that follows
 * see the same data — including the types the editor puts there for itself.
 */
function createClipboard(): {
  readonly copy: () => void
  readonly cut: () => void
  readonly html: () => string
  readonly paste: () => void
  readonly stripEditorTypes: () => void
  readonly text: () => string
  readonly write: (format: string, value: string) => void
} {
  const values = new Map<string, string>()
  const clipboardData = {
    getData: (format: string): string => values.get(format) ?? '',
    setData: (format: string, value: string): void => {
      values.set(format, value)
    },
  }

  const dispatch = (type: string): void => {
    const event = new Event(type, { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', { configurable: true, value: clipboardData })
    editorInput().dispatchEvent(event)
  }

  return {
    copy: () => dispatch('copy'),
    cut: () => dispatch('cut'),
    paste: () => dispatch('paste'),
    // What a clipboard that sanitizes types it does not know leaves behind.
    stripEditorTypes: () => {
      const text = values.get('text/plain') ?? ''
      values.clear()
      values.set('text/plain', text)
    },
    html: () => values.get('text/html') ?? '',
    text: () => values.get('text/plain') ?? '',
    write: (format: string, value: string) => {
      values.set(format, value)
    },
  }
}

function selectionHeads(session: ReturnType<typeof createDocumentSession>): readonly number[] {
  return session
    .getSelections()
    .selections.map((selection) => resolveSelection(session.getSnapshot(), selection).headOffset)
}

function editorInput(): HTMLTextAreaElement {
  return document.querySelector('.editor-virtualized-input') as HTMLTextAreaElement
}
