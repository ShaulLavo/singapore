import { Editor } from '@singapore-editor/core/editor'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEditorFindPlugin } from '../src/plugin'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'width:600px;height:200px'
  document.body.append(host)
  editor = new Editor(host, {
    plugins: [createEditorFindPlugin({ cursorMoveOnType: false })],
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
  const posted = vi.fn()
  const terminate = vi.fn()
  vi.stubGlobal('Worker', class extends EventTarget {
    postMessage = posted
    terminate = terminate
  })
  editor.setText('alpha\nbeta')
  search('a+')

  expect(count()).toBe('Searching…')
  await expect.poll(() => posted.mock.calls.length).toBeGreaterThan(0)
  await expect.poll(() => count(), { timeout: 10_000 }).toBe('Search timed out')
  expect(terminate).toHaveBeenCalledOnce()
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
