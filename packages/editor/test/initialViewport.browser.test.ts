import { afterEach, expect, test } from 'vitest'
import { commands, userEvent } from 'vitest/browser'
import { Editor } from '../src/editor/Editor'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import '../src/style.css'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofKeyPress: (key: string) => Promise<void>
  }
}

const frames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )

const editors: Editor[] = []
const hosts: HTMLElement[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  for (const host of hosts.splice(0)) host.remove()
})

test.each(['default text', 'attached session'] as const)(
  'renders %s before the first animation frame',
  async (mode) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:600px;height:120px;display:flex'
    document.body.append(host)
    hosts.push(host)
    const text = 'const firstFrame = true;'
    const frame = new Promise<string>((resolve) => {
      requestAnimationFrame(() => {
        resolve(host.querySelector('[data-editor-virtual-row="0"]')?.textContent ?? '')
      })
    })
    const editor = new Editor(host, mode === 'default text' ? { defaultText: text } : {})
    editors.push(editor)
    if (mode === 'attached session') {
      editor.attachSession(createEditorBufferSession(createEditorTextBuffer(text)))
    }
    expect(await frame).toBe(text)
  },
)

test.each(['flex', 'grid'] as const)('fills a sized %s host after resizing', async (display) => {
  const host = document.createElement('div')
  host.style.cssText = `display:${display};width:600px;height:120px`
  document.body.append(host)
  hosts.push(host)
  const editor = new Editor(host, { defaultText: 'line\n'.repeat(1000), lineHeight: 20 })
  editors.push(editor)
  const scroll = host.querySelector<HTMLElement>('.editor-virtualized')!
  await expect.poll(() => scroll.clientHeight).toBe(120)
  expect(host.querySelectorAll('.editor-virtualized-row').length).toBeLessThan(100)
  host.style.height = '240px'
  await expect.poll(() => scroll.clientHeight).toBe(240)
  expect(host.querySelectorAll('.editor-virtualized-row').length).toBeLessThan(100)
})

test.each([
  ['10 MiB', 10 * 1024 * 1024],
  ['1,000 character', 1000],
] as const)('keeps a %s document windowed while typing in a block host', async (size, bytes) => {
  const host = document.createElement('div')
  host.style.cssText = 'display:block;width:600px;height:120px'
  document.body.append(host)
  hosts.push(host)
  const editor = new Editor(host, { lineHeight: 20 })
  editors.push(editor)
  const scroll = host.querySelector<HTMLElement>('.editor-virtualized')!
  const rows = () => host.querySelectorAll('.editor-virtualized-row').length

  // Catch an unconstrained viewport on a small document before the stress fixture allocates rows.
  editor.setText('line\n'.repeat(1000))
  await expect.poll(rows).toBeGreaterThan(0)
  expect(scroll.clientHeight).toBe(120)
  expect(rows()).toBeLessThan(100)

  const line = 'export const value: number = 123; // deterministic TypeScript fixture\n'
  const text = line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes)
  editor.setText(text)
  await expect.poll(() => editor.getState().length).toBe(bytes)
  expect(scroll.clientHeight).toBe(120)
  expect(rows()).toBeLessThan(100)

  const input = editor.getInputElement()
  let keydownCount = 0
  let beforeinputCount = 0
  input.addEventListener('keydown', () => keydownCount++)
  input.addEventListener('beforeinput', () => beforeinputCount++)
  // Activate the Vitest test iframe in Playwright/WebKit before dispatching outer-page key presses.
  await userEvent.click(host)
  for (const where of ['end', 'middle'] as const) {
    const offset = where === 'end' ? editor.getState().length : Math.floor(bytes / 2)
    editor.setSelection(offset, offset, { reveal: true })
    editor.focus()
    await expect.poll(() => document.activeElement).toBe(input)
    await expect.poll(() => document.hasFocus()).toBe(true)
    await frames()
    const initialLength = editor.getState().length
    const initialKeydownCount = keydownCount
    const initialBeforeinputCount = beforeinputCount
    const letter = where === 'end' ? 'q' : 'z'
    for (let key = 0; key < 20; key++) await commands.proofKeyPress(letter)
    const diagnostic = JSON.stringify({
      size,
      where,
      inputKind: input.tagName,
      focused: document.activeElement === input,
      documentFocused: document.hasFocus(),
      keydownCount: keydownCount - initialKeydownCount,
      beforeinputCount: beforeinputCount - initialBeforeinputCount,
      expectedLength: initialLength + 20,
      applicationLength: editor.getState().length,
      snapshotLength: editor.getTextSnapshot().length,
    })
    await expect
      .poll(() => editor.getState().length, { message: diagnostic })
      .toBe(initialLength + 20)
    expect(editor.getTextSnapshot().length, diagnostic).toBe(initialLength + 20)
    expect(editor.getTextSnapshot().readRange(offset, offset + 20), diagnostic).toBe(
      letter.repeat(20),
    )
    await expect
      .poll(() =>
        host.querySelector('.editor-virtualized-content')?.textContent?.includes(letter.repeat(20)),
      )
      .toBe(true)
    expect(scroll.clientHeight).toBe(120)
    expect(rows()).toBeLessThan(100)
  }
})
