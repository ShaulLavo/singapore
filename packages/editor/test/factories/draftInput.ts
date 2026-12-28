import { expect } from 'vitest'
import { userEvent } from 'vitest/browser'
import type { DocumentSessionApplyEditsOptions, TextEdit } from '@singapore-editor/core'

export const draftInputs = [
  ['typing at zero', 0, 'a'],
  ['typing', 1, 'a'],
  ['paste', 1, 'abc'],
  ['composition', 1, '日本語'],
  ['explicit edit', 1, 'a'],
] as const

type DraftEditor = {
  getInputElement(): HTMLElement
  materializeFullText(): string
  edit(edit: TextEdit, options: DocumentSessionApplyEditsOptions): void
}

export async function checkDraftInput(
  editor: DraftEditor,
  action: (typeof draftInputs)[number][0],
  text: string,
) {
  const input = editor.getInputElement()
  input.focus()
  if (action === 'paste') {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: clipboardData })
    input.dispatchEvent(paste)
  }
  if (action === 'composition') {
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }))
  }
  if (action === 'explicit edit')
    editor.edit({ from: 0, to: 0, text }, { selection: { anchor: text.length } })
  if (action.startsWith('typing')) await userEvent.keyboard(text)
  await expect.poll(() => editor.materializeFullText()).toBe(text)
  await userEvent.keyboard('xy')
  expect(editor.materializeFullText()).toBe(text + 'xy')
}
