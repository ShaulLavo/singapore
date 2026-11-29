import { Editor } from '@singapore-editor/core/editor'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RegexWorkerInput, RegexWorkerOutput } from '../src/findSearchRequest'
import { createEditorFindPlugin } from '@singapore-editor/find'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'width:600px;height:200px'
  document.body.append(host)
  editor = new Editor(host, {
    plugins: [
      createEditorFindPlugin({
        cursorMoveOnType: false,
        seedSearchStringFromSelection: 'selection',
      }),
    ],
  })
})

afterEach(() => {
  editor.dispose()
  host.remove()
  vi.unstubAllGlobals()
})

function enter(field: string, value: string): void {
  const input = host.querySelector<HTMLInputElement>(field)
  if (!input) throw new Error(`Missing find input ${field}`)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function search(pattern: string): void {
  editor.openFindReplace()
  editor.dispatchCommand('toggleFindRegex')
  enter('.editor-find-input', pattern)
}

function count(): string | null | undefined {
  return host.querySelector('.editor-find-count')?.textContent
}

function selections(): readonly number[][] {
  return editor.getSelections().map(({ startOffset, endOffset }) => [startOffset, endOffset])
}

it('terminates a regex worker that accepts work and never replies', async () => {
  const acceptedText = vi.fn()
  const terminate = vi.fn()
  vi.stubGlobal(
    'Worker',
    class extends EventTarget {
      terminate = terminate

      postMessage(message: RegexWorkerInput): void {
        if (message.type === 'text') {
          acceptedText(message.text)
          return
        }
        queueMicrotask(() => {
          const data: RegexWorkerOutput = { type: 'read', offset: 0 }
          this.dispatchEvent(new MessageEvent('message', { data }))
        })
      }
    },
  )
  editor.setText('alpha\nbeta')
  search('a+')

  expect(count()).toBe('Searching…')
  await expect.poll(() => acceptedText.mock.calls[0]?.[0]).toBe('alpha\nbeta')
  await expect.poll(() => count(), { timeout: 10_000 }).toBe('Search timed out')
  expect(terminate).toHaveBeenCalledOnce()
})

it('cancels a pending regex on query change and ignores a stale worker reply', () => {
  const running: EventTarget[] = []
  const terminate = vi.fn()
  vi.stubGlobal(
    'Worker',
    class extends EventTarget {
      terminate = terminate

      postMessage(): void {
        running.push(this)
      }
    },
  )
  editor.setText('alpha\nbeta')
  search('a+')
  expect(count()).toBe('Searching…')

  editor.dispatchCommand('toggleFindRegex')
  enter('.editor-find-input', 'beta')
  expect(count()).toBe('? of 1')
  expect(terminate).toHaveBeenCalledOnce()

  const data: RegexWorkerOutput = { type: 'matches', matches: [] }
  const stale = running[0]
  expect(stale).toBeInstanceOf(EventTarget)
  stale?.dispatchEvent(new MessageEvent('message', { data }))
  expect(count()).toBe('? of 1')
})

it('wraps zero-width matches at Unicode boundaries in both directions', async () => {
  editor.setText('🙂x🙂')
  editor.setSelection(3)
  search('(?=🙂)')
  await expect.poll(count).toBe('2 of 2')

  expect(editor.findNext()).toBe(true)
  await expect.poll(selections).toEqual([[0, 0]])
  expect(editor.findPrevious()).toBe(true)
  await expect.poll(selections).toEqual([[3, 3]])

  expect(editor.selectAllMatches()).toBe(true)
  await expect
    .poll(() => selections().toSorted((left, right) => left[0]! - right[0]!))
    .toEqual([
      [0, 0],
      [3, 3],
    ])
})

it('replaces using worker capture groups, including zero-width matches', async () => {
  editor.setText('a1\nb23')
  editor.setSelection(0, 2)
  search('(\\w)(\\d+)')
  enter('.editor-find-input-standalone', '[$2:$1]')
  await expect.poll(count).toBe('1 of 2')

  expect(editor.replaceOne()).toBe(true)
  await expect.poll(selections).toEqual([[6, 9]])
  expect(editor.materializeFullText()).toBe('[1:a]\nb23')

  enter('.editor-find-input', '(?=(\\d+))')
  enter('.editor-find-input-standalone', '<$1>')
  await expect.poll(count).toBe('? of 3')
  expect(editor.replaceAll()).toBe(true)
  await expect.poll(() => editor.materializeFullText()).toBe('[<1>1:a]\nb<23>2<3>3')
})

it('uses the next complete match when Replace starts inside a greedy regex match', async () => {
  editor.setText('alpha beta')
  editor.setSelection(2)
  search('\\w+')
  enter('.editor-find-input-standalone', 'X')
  await expect.poll(count).toBe('? of 2')

  expect(editor.replaceOne()).toBe(true)
  await expect.poll(selections).toEqual([[6, 10]])
  expect(editor.materializeFullText()).toBe('alpha beta')
  expect(editor.replaceOne()).toBe(true)
  await expect.poll(selections).toEqual([[0, 5]])
  expect(editor.materializeFullText()).toBe('alpha X')
})

it('cancels an in-flight Replace All when the editor text changes', async () => {
  editor.setText('foo')
  search('f(o+)')
  enter('.editor-find-input-standalone', 'CHANGED')
  await expect.poll(count).toBe('? of 1')

  const workers: EventTarget[] = []
  const terminate = vi.fn()
  vi.stubGlobal(
    'Worker',
    class extends EventTarget {
      terminate = terminate

      postMessage(): void {
        workers.push(this)
      }
    },
  )
  expect(editor.replaceAll()).toBe(true)
  expect(workers).toHaveLength(1)
  editor.edit({ from: 0, to: 3, text: 'bar' })
  expect(terminate).toHaveBeenCalledOnce()

  const data: RegexWorkerOutput = {
    type: 'matches',
    matches: [{ start: 0, end: 3, matches: null }],
  }
  workers[0]?.dispatchEvent(new MessageEvent('message', { data }))
  expect(editor.materializeFullText()).toBe('bar')
})

it('escapes a selection used to seed an already enabled regex search', async () => {
  editor.setText('call foo(bar) now')
  editor.setSelection(5, 13)
  editor.dispatchCommand('toggleFindRegex')
  editor.openFind()

  expect(host.querySelector<HTMLInputElement>('.editor-find-input')?.value).toBe('foo\\(bar\\)')
  await expect.poll(count).toBe('1 of 1')
})

it('searches an oversized line across streamed snapshot chunks', async () => {
  editor.setText(`${'a'.repeat(262_144 - 2)}needle`)
  search('n(e+)dle')

  expect(count()).toBe('Searching…')
  await expect.poll(count).toBe('? of 1')
  expect(editor.findNext()).toBe(true)
  await expect.poll(selections).toEqual([[262_142, 262_148]])
})
