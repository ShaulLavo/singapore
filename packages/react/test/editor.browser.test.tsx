import { StrictMode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { createDocumentSession } from '@singapore-editor/core'
import { captureMaterializations } from '../../editor/test/factories/materializations'
import { Editor, useEditor, type EditorProps } from '@singapore-editor/react'
import {
  cancelledRanges,
  checkCancelledRange,
  checkDraftInput,
  draftInputs,
} from '../../editor/test/factories/draftInput'

let cleanup: (() => void) | undefined

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('React Editor', () => {
  it.each(cancelledRanges)(
    'discards a cancelled range on a subscribed render (%s)',
    async (action) => {
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const first = { defaultText: 'alpha' }
      const next = { defaultText: 'alpha', languageId: 'plaintext' }
      const range = { anchor: 1, head: 3 }
      let controller!: ReturnType<typeof useEditor>
      function Draft({ queued }: { queued: boolean }) {
        const selection = action.endsWith('inline') ? { ...range } : range
        controller = useEditor({
          document: queued ? next : first,
          inputRoute: 'textarea',
          selection: queued ? selection : undefined,
        })
        return (
          <div
            ref={controller.ref}
            data-queued={queued}
            data-text={controller.useFullText()}
            style={{ height: 120, width: 320 }}
          />
        )
      }
      cleanup = () => {
        root.unmount()
        host.remove()
      }
      root.render(<Draft queued={false} />)
      await expect.poll(() => controller?.getEditor()).toBeTruthy()
      const queue = async () => {
        root.render(<Draft queued />)
        await expect.poll(() => host.firstElementChild?.getAttribute('data-queued')).toBe('true')
      }
      await checkCancelledRange(controller.getEditor()!, queue, action, flushSync)
    },
  )

  it.each(draftInputs)(
    'keeps the first draft input through a hook render after %s',
    async (action, head, text) => {
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const selection = { anchor: 0, head }
      let controller!: ReturnType<typeof useEditor>
      function Draft() {
        controller = useEditor({ inputRoute: 'textarea', selection })
        const content = controller.useFullText()
        return (
          <div
            ref={controller.ref}
            data-length={content.length}
            style={{ height: 120, width: 320 }}
          />
        )
      }
      cleanup = () => {
        root.unmount()
        host.remove()
      }
      root.render(
        <StrictMode>
          <Draft />
        </StrictMode>,
      )
      await expect.poll(() => controller?.getEditor()).toBeTruthy()
      await checkDraftInput(controller.getEditor()!, action, text)
      await expect
        .poll(() => host.firstElementChild?.getAttribute('data-length'))
        .toBe(String(text.length + 2))
    },
  )

  it('keeps edits across defaultValue updates, loads CSS, and disposes the view', async () => {
    const materialize = captureMaterializations()
    const dispose = vi.fn()
    const plugins = [{ name: 'lifecycle-probe', activate: () => undefined, dispose }]
    const mounted = mount({ defaultValue: 'alpha', plugins })

    await expect.poll(mounted.text).toBe('alpha')
    const editor = mounted.editor()
    expect(getComputedStyle(editor).backgroundColor).toBe('rgb(255, 255, 255)')
    await typeAtEnd(editor, 'x')

    mounted.render({ defaultValue: 'ignored', plugins, className: 'updated' })
    await expect.poll(() => editor.parentElement?.className).toBe('updated')
    expect(mounted.editor()).toBe(editor)
    expect(mounted.text()).toBe('alphax')
    expect(materialize).not.toHaveBeenCalled()

    mounted.unmount()
    await expect.poll(() => dispose.mock.calls.length).toBe(1)
    expect(mounted.text()).toBe('')
  })

  it('forwards controlled edits and displays parent updates without an echo', async () => {
    const materialize = captureMaterializations()
    const onChange = vi.fn<(text: string) => void>()
    const mounted = mount({ value: 'alpha', onChange })

    await expect.poll(mounted.text).toBe('alpha')
    const editor = mounted.editor()
    await typeAtEnd(editor, 'x')
    expect(onChange).toHaveBeenCalledExactlyOnceWith('alphax')
    expect(materialize).toHaveBeenCalledTimes(1)

    mounted.render({ value: 'alphax', onChange })
    await expect.poll(mounted.text).toBe('alphax')
    mounted.render({ value: 'external', onChange })
    await expect.poll(mounted.text).toBe('external')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(mounted.editor()).toBe(editor)
  })

  it('types the next key after the text transformed by the parent', async () => {
    const changes: string[] = []
    function onChange(next: string): void {
      changes.push(next)
      mounted.render({ value: next.toUpperCase(), onChange })
    }
    const mounted = mount({ value: 'ABC', onChange })
    await expect.poll(mounted.text).toBe('ABC')
    await typeAtEnd(mounted.editor(), '{Home}{ArrowRight}ß')
    await expect.poll(mounted.text).toBe('ASSBC')
    await userEvent.keyboard('y')
    await expect.poll(mounted.text).toBe('ASSYBC')
    expect(changes).toEqual(['AßBC', 'ASSyBC'])
  })

  it('keeps IME text after an unchanged selection arrives during composition', async () => {
    const selection = { anchor: 1, head: 3 }
    function render(value: string, id = 'draft'): void {
      mounted.render({ id, inputRoute: 'textarea', value, selection, onChange: render })
    }
    const mounted = mount({ inputRoute: 'textarea', value: 'alpha', selection, onChange: render })
    await expect.poll(mounted.text).toBe('alpha')
    render('')
    await expect.poll(mounted.text).toBe('')
    const input = mounted.editor().querySelector('textarea')!
    input.focus()
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    render('', 'during-composition')
    await expect.poll(() => mounted.editor().parentElement?.id).toBe('during-composition')
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本語' }))
    await expect.poll(mounted.text).toBe('日本語')
    await userEvent.keyboard('x')
    expect(mounted.text()).toBe('日本語x')
  })

  it('respects keyboard navigation while a controlled selection is out of range', async () => {
    const options = {
      selection: { anchor: 1, head: 3 },
      inputRoute: 'textarea',
      onChange: vi.fn(),
    } as const
    const mounted = mount({ ...options, value: 'alpha' })
    await expect.poll(mounted.text).toBe('alpha')
    mounted.render({ ...options, value: 'a' })
    await expect.poll(mounted.text).toBe('a')
    mounted.editor().querySelector('textarea')!.focus()
    await userEvent.keyboard('{End}{Home}')
    mounted.render({ ...options, value: 'abcde' })
    await expect.poll(mounted.text).toBe('abcde')
    await userEvent.keyboard('x')
    expect(mounted.text()).toBe('xabcde')
  })

  it('edits and switches live sessions with storeSync disabled', async () => {
    const first = createDocumentSession('alpha')
    const second = createDocumentSession('beta')
    const mounted = mount({ document: { session: first }, storeSync: 'none' })

    await expect.poll(mounted.text).toBe('alpha')
    const editor = mounted.editor()
    await typeAtEnd(editor, 'x')
    expect(first.materializeFullText()).toBe('alphax')

    mounted.render({ document: { session: second }, storeSync: 'none' })
    await expect.poll(mounted.text).toBe('beta')
    mounted.render({ document: { session: first }, storeSync: 'none' })
    await expect.poll(mounted.text).toBe('alphax')
    expect(mounted.editor()).toBe(editor)
  })
})

function mount(initialProps: EditorProps) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (props: EditorProps) => {
    root.render(
      <StrictMode>
        <Editor {...props} style={{ height: 120, width: 320 }} />
      </StrictMode>,
    )
  }
  const unmount = () => {
    cleanup = undefined
    root.unmount()
    host.remove()
  }
  const editor = () => {
    const element = host.querySelector<HTMLElement>('.editor')
    if (!element) throw new Error('Editor did not mount')
    return element
  }
  cleanup = unmount
  render(initialProps)
  return {
    render,
    unmount,
    editor,
    text: () => host.querySelector('[data-editor-virtual-row="0"]')?.textContent ?? '',
  }
}

async function typeAtEnd(editor: HTMLElement, text: string): Promise<void> {
  const row = editor.querySelector<HTMLElement>('[data-editor-virtual-row="0"]')
  if (!row) throw new Error('Editor did not render a row')
  await userEvent.click(row)
  await userEvent.keyboard(`{End}${text}`)
}
