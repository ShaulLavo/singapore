import { Editor } from '@singapore-editor/dom'
import { afterEach, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { composer, type ComposerSubmitIntent } from '../src/composer'

let editor: Editor | undefined
let host: HTMLElement | undefined

afterEach(() => {
  editor?.dispose()
  host?.remove()
})

function mount(options: ReturnType<typeof composer>): Editor {
  host = document.createElement('div')
  host.style.width = '480px'
  document.body.append(host)
  editor = new Editor(host, options)
  editor.setText('')
  editor.focus()
  return editor
}

test('shows an accessible placeholder until the editor has text', async () => {
  const current = mount(composer({ placeholder: 'Write a reply' }))
  const placeholder = host!.querySelector<HTMLElement>('.editor-composer-placeholder')!
  expect(placeholder.textContent).toBe('Write a reply')
  expect(placeholder.hidden).toBe(false)
  expect(getComputedStyle(placeholder).pointerEvents).toBe('none')
  expect(current.getInputElement().getAttribute('aria-placeholder')).toBe('Write a reply')
  await userEvent.keyboard('hello')
  await expect.poll(() => current.materializeFullText()).toBe('hello')
  expect(placeholder.hidden).toBe(true)
})

test('commits suggestions before submitting and leaves Shift+Enter and IME Enter alone', async () => {
  const submissions: ComposerSubmitIntent[] = []
  let suggestion = true
  let accepted = 0
  const current = mount(
    composer({
      acceptSuggestion() {
        if (!suggestion) return false
        accepted += 1
        suggestion = false
        return true
      },
      onSubmit: (_text, { intent }) => submissions.push(intent),
    }),
  )
  await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
  expect(accepted).toBe(0)
  expect(submissions).toEqual([])
  await userEvent.keyboard('{Enter}')
  expect(accepted).toBe(1)
  expect(submissions).toEqual([])

  current.getInputElement().dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      cancelable: true,
      bubbles: true,
    }),
  )
  expect(submissions).toEqual([])
  await userEvent.keyboard('{Enter}')
  expect(submissions).toEqual(['submit'])
})

test('lets the host replace the enter policy with modifier-based alternate submit', async () => {
  const submissions: ComposerSubmitIntent[] = []
  const current = mount(
    composer({
      submitPolicy: ({ event }) => (event.ctrlKey ? 'alternate' : 'newline'),
      onSubmit: (_text, { intent }) => submissions.push(intent),
    }),
  )
  await userEvent.keyboard('{Enter}')
  expect(submissions).toEqual([])
  await expect.poll(() => current.materializeFullText()).toBe('\n')
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  expect(submissions).toEqual(['alternate'])
})
