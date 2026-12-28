import { batch, createComponent, createSignal, mergeProps, type JSX } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import {
  createDocumentSession,
  createEditorTextBuffer,
  createEditorViewSession,
} from '@singapore-editor/core'
import { captureMaterializations } from '../../editor/test/factories/materializations'
import {
  createEditor,
  Editor,
  type EditorProps,
  type SolidEditorOptions,
} from '@singapore-editor/solid'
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

function composeAndChangeLanguage(
  controller: ReturnType<typeof createEditor>,
  changeLanguage: () => void,
) {
  const editor = controller.editor()!
  const input = editor.getInputElement()
  input.focus()
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  changeLanguage()
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本語' }))
  return editor
}

describe('Solid Editor', () => {
  it.each(cancelledRanges)('discards a cancelled range on a reactive read (%s)', async (action) => {
    const [file, setFile] = createSignal({ defaultText: 'alpha', languageId: '' })
    const range = { anchor: 1, head: 3 }
    let controller!: ReturnType<typeof createEditor>
    function selection() {
      controller.textSnapshot()
      if (!file().languageId) return
      return action.endsWith('inline') ? { ...range } : range
    }
    mountView(() => {
      const host = document.createElement('div')
      controller = createEditor({
        document: file,
        height: 'content',
        inputRoute: 'textarea',
        selection,
      })
      controller.ref(host)
      return host
    })
    const request = () => setFile({ defaultText: 'alpha', languageId: 'plaintext' })
    await checkCancelledRange(controller.editor()!, request, action, batch)
  })

  it.each([
    ['editor', 'xy日本語'],
    ['session', 'xy日本語'],
    ['new request', '日xy語'],
    ['same offsets', 'xy日本語'],
    ['reissued request', 'xy語'],
  ] as const)(
    'scopes a deferred range to the session that received it (%s)',
    async (move, expected) => {
      const [file, setFile] = createSignal({ text: '', languageId: '' })
      const [selection, request] = createSignal<{ anchor: number; head: number }>()
      let controller!: ReturnType<typeof createEditor>
      function echo(text: string) {
        if (text !== '日本語') return setFile({ text, languageId: 'plaintext' })
        const editor = controller.editor()!
        request({ anchor: 0, head: 2 })
        editor.setText(text)
        const target = move === 'session' ? editor.getBufferSession()! : editor
        target.setSelection(0)
        if (move === 'new request') request({ anchor: 1, head: 2 })
        if (move === 'reissued request') request(undefined)
        if (move === 'reissued request' || move === 'same offsets') request({ anchor: 0, head: 2 })
        setFile({ text, languageId: 'plaintext' })
      }
      const mounted = mountView(() => {
        const host = document.createElement('div')
        controller = createEditor({
          document: file,
          inputRoute: 'textarea',
          height: 'content',
          selection,
          onTextChange: echo,
        })
        controller.ref(host)
        return host
      })
      const editor = composeAndChangeLanguage(controller, () =>
        setFile({ text: '', languageId: 'plaintext' }),
      )
      await expect.poll(() => editor.getState().languageId).toBe('plaintext')
      await userEvent.keyboard('xy')
      expect(mounted.text()).toBe(expected)
    },
  )

  it.each(['unchanged', 'editor', 'session'] as const)(
    'preserves the %s caret during a synchronous composition echo',
    async (move) => {
      const [file, setFile] = createSignal({ text: '', languageId: '' })
      let controller!: ReturnType<typeof createEditor>
      function echo(text: string) {
        const editor = controller.editor()!
        if (text === '日本語' && move === 'editor') editor.setSelection(0)
        if (text === '日本語' && move === 'session') editor.getBufferSession()!.setSelection(0)
        setFile({ text, languageId: 'plaintext' })
      }
      const mounted = mountView(() => {
        const host = document.createElement('div')
        controller = createEditor({
          document: file,
          height: 'content',
          inputRoute: 'textarea',
          selection: () =>
            controller.textSnapshot()?.length === 3 ? { anchor: 0, head: 2 } : undefined,
          onTextChange: echo,
        })
        controller.ref(host)
        return host
      })
      const editor = composeAndChangeLanguage(controller, () =>
        setFile({ text: '', languageId: 'plaintext' }),
      )
      await expect.poll(() => editor.getState().languageId).toBe('plaintext')
      expect(editor.getSelections()).toMatchObject([
        { anchorOffset: 0, headOffset: move === 'unchanged' ? 2 : 0 },
      ])
      await userEvent.keyboard('xy')
      expect(mounted.text()).toBe(move === 'unchanged' ? 'xy語' : 'xy日本語')
    },
  )

  it.each(['fresh', 'already queued', 'superseded'] as const)(
    'resolves %s selections derived from a committed composition',
    async (when) => {
      const [file, setFile] = createSignal({ defaultText: '', languageId: '' })
      let controller!: ReturnType<typeof createEditor>
      const selection = () => {
        const length = controller.textSnapshot()?.length
        if (length === 3 || (when === 'already queued' && file().languageId))
          return { anchor: 0, head: 2 }
      }
      const mounted = mountView(() => {
        const host = document.createElement('div')
        controller = createEditor({
          document: file,
          inputRoute: 'textarea',
          height: 'content',
          selection,
        })
        controller.ref(host)
        return host
      })
      const editor = composeAndChangeLanguage(controller, () =>
        setFile({ defaultText: '', languageId: 'plaintext' }),
      )
      if (when === 'superseded') editor.setSelection(0)
      await expect.poll(() => editor.getState().languageId).toBe('plaintext')
      expect(editor.getSelections()).toMatchObject([
        { anchorOffset: 0, headOffset: when === 'superseded' ? 0 : 2 },
      ])
      await userEvent.keyboard('xy')
      expect(mounted.text()).toBe(when === 'superseded' ? 'xy日本語' : 'xy語')
    },
  )

  it.each(draftInputs)(
    'keeps the first draft input through a reactive read after %s',
    async (action, head, text) => {
      let controller!: ReturnType<typeof createEditor>
      const selection = { anchor: 0, head }
      const readSelection = () => {
        controller.textSnapshot()
        return selection
      }
      const mounted = mountView(() => {
        const host = document.createElement('div')
        controller = createEditor({
          height: 'content',
          inputRoute: 'textarea',
          selection: readSelection,
        })
        controller.ref(host)
        return host
      })
      await expect.poll(() => controller.editor()).toBeTruthy()
      await checkDraftInput(controller.editor()!, action, text)
      expect(mounted.text()).toBe(text + 'xy')
    },
  )

  it('keeps edits across defaultValue updates, loads CSS, and disposes the view', async () => {
    const materialize = captureMaterializations()
    const [defaultValue, setDefaultValue] = createSignal('alpha')
    const dispose = vi.fn()
    const mounted = mount({
      get defaultValue() {
        return defaultValue()
      },
      get class() {
        return defaultValue()
      },
      plugins: [{ name: 'lifecycle-probe', activate: () => undefined, dispose }],
    })

    await expect.poll(mounted.text).toBe('alpha')
    const editor = mounted.editor()
    expect(getComputedStyle(editor).backgroundColor).toBe('rgb(255, 255, 255)')
    await typeAtEnd(editor, 'x')

    setDefaultValue('ignored')
    await expect.poll(() => editor.parentElement?.className).toBe('ignored')
    expect(mounted.editor()).toBe(editor)
    expect(mounted.text()).toBe('alphax')
    expect(materialize).not.toHaveBeenCalled()

    mounted.unmount()
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(mounted.text()).toBe('')
  })

  it('forwards controlled edits and displays signal updates without an echo', async () => {
    const [value, setValue] = createSignal('alpha')
    const onChange = vi.fn((next: string) => setValue(next))
    const mounted = mount({
      get value() {
        return value()
      },
      onChange,
    })

    await expect.poll(mounted.text).toBe('alpha')
    const editor = mounted.editor()
    await typeAtEnd(editor, 'x')
    expect(onChange).toHaveBeenCalledExactlyOnceWith('alphax')
    expect(value()).toBe('alphax')

    setValue('external')
    await expect.poll(mounted.text).toBe('external')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(mounted.editor()).toBe(editor)
  })

  it('types the next key after the text transformed by the parent', async () => {
    const [value, setValue] = createSignal('ABC')
    const changes: string[] = []
    const mounted = mount({
      get value() {
        return value()
      },
      onChange(next) {
        changes.push(next)
        setValue(next.toUpperCase())
      },
    })
    await expect.poll(mounted.text).toBe('ABC')
    await typeAtEnd(mounted.editor(), '{Home}{ArrowRight}ß')
    await expect.poll(mounted.text).toBe('ASSBC')
    await userEvent.keyboard('y')
    await expect.poll(mounted.text).toBe('ASSYBC')
    expect(changes).toEqual(['AßBC', 'ASSyBC'])
  })

  it('keeps IME text after an unchanged selection arrives during composition', async () => {
    const [value, setValue] = createSignal('alpha', { equals: false })
    const mounted = mount({
      get value() {
        return value()
      },
      onChange: setValue,
      inputRoute: 'textarea',
      selection: { anchor: 1, head: 3 },
    })
    await expect.poll(mounted.text).toBe('alpha')
    setValue('')
    await expect.poll(mounted.text).toBe('')
    const input = mounted.editor().querySelector('textarea')!
    input.focus()
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    setValue('')
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本語' }))
    await expect.poll(mounted.text).toBe('日本語')
    await userEvent.keyboard('x')
    expect(mounted.text()).toBe('日本語x')
  })

  it('respects keyboard navigation while a controlled selection is out of range', async () => {
    const [value, setValue] = createSignal('alpha')
    const mounted = mount({
      get value() {
        return value()
      },
      inputRoute: 'textarea',
      selection: { anchor: 1, head: 3 },
      onChange: setValue,
    })
    await expect.poll(mounted.text).toBe('alpha')
    setValue('a')
    await expect.poll(mounted.text).toBe('a')
    mounted.editor().querySelector('textarea')!.focus()
    await userEvent.keyboard('{End}{Home}')
    setValue('abcde')
    await expect.poll(mounted.text).toBe('abcde')
    await userEvent.keyboard('x')
    expect(mounted.text()).toBe('xabcde')
  })

  it('dispatches edits to the current controlled callback', async () => {
    const [value, setValue] = createSignal('alpha')
    const first = vi.fn((text: string) => setValue(text))
    const next = vi.fn((text: string) => setValue(text))
    const [active, setActive] = createSignal(first)
    const mounted = mount({
      get value() {
        return value()
      },
      get onChange() {
        return active()
      },
    })

    await expect.poll(mounted.text).toBe('alpha')
    setActive(() => next)
    await typeAtEnd(mounted.editor(), 'x')
    expect(first).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledExactlyOnceWith('alphax')
    expect(value()).toBe('alphax')
  })

  it('materializes text only while a reactive callback is present', async () => {
    const materialize = captureMaterializations()
    const onTextChange = vi.fn<(text: string) => void>()
    const [active, setActive] = createSignal<(text: string) => void>()
    const mounted = mount({
      defaultValue: 'alpha',
      get onTextChange() {
        return active()
      },
    })

    await expect.poll(mounted.text).toBe('alpha')
    const editor = mounted.editor()
    await typeAtEnd(editor, 'x')
    expect(materialize).not.toHaveBeenCalled()

    setActive(() => onTextChange)
    await typeAtEnd(editor, 'y')
    expect(onTextChange).toHaveBeenCalledExactlyOnceWith('alphaxy')
    expect(materialize).toHaveBeenCalledTimes(1)

    setActive(undefined)
    await typeAtEnd(editor, 'z')
    expect(mounted.text()).toBe('alphaxyz')
    expect(onTextChange).toHaveBeenCalledTimes(1)
    expect(materialize).toHaveBeenCalledTimes(1)
  })

  it('switches between a session and a buffer view and disposes the controller', async () => {
    const session = createDocumentSession('alpha')
    const buffer = createEditorTextBuffer('beta')
    const view = createEditorViewSession(buffer)
    const [liveDocument, setLiveDocument] = createSignal<NonNullable<EditorProps['document']>>({
      session,
    })
    const dispose = vi.fn()
    const mounted = mount({
      get document() {
        return liveDocument()
      },
      plugins: [{ name: 'lifecycle-probe', activate: () => undefined, dispose }],
    })

    await expect.poll(mounted.text).toBe('alpha')
    const editor = mounted.editor()
    await typeAtEnd(editor, 'x')
    expect(session.materializeFullText()).toBe('alphax')

    setLiveDocument({ buffer, view })
    await expect.poll(mounted.text).toBe('beta')
    await typeAtEnd(editor, 'y')
    expect(buffer.getTextSnapshot().readRange(0, 5)).toBe('betay')

    setLiveDocument({ session })
    await expect.poll(mounted.text).toBe('alphax')
    expect(mounted.editor()).toBe(editor)
    expect(dispose).not.toHaveBeenCalled()

    mounted.unmount()
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(mounted.text()).toBe('')
  })
})

it.each(['own', 'inherited'] as const)(
  'reads a controller callback from the original options with an %s getter',
  async (location) => {
    const publish = vi.fn<(text: string) => void>()
    const onOptions = {
      publish,
      get onTextChange() {
        return this.publish
      },
    }
    const defaults = { defaultText: 'alpha', height: 'content' as const }
    const options: SolidEditorOptions =
      location === 'own'
        ? Object.defineProperties(defaults, Object.getOwnPropertyDescriptors(onOptions))
        : Object.assign(Object.create(onOptions), defaults)
    const mounted = mountView(() => {
      const editorHost = document.createElement('div')
      createEditor(options).ref(editorHost)
      return editorHost
    })

    await expect.poll(mounted.text).toBe('alpha')
    await typeAtEnd(mounted.editor(), 'x')
    expect(publish).toHaveBeenCalledExactlyOnceWith('alphax')
  },
)

function mount(props: EditorProps) {
  return mountView(() => createComponent(Editor, mergeProps({ height: 'content' as const }, props)))
}

function mountView(view: () => JSX.Element) {
  const host = document.createElement('div')
  host.style.width = '320px'
  document.body.append(host)
  const dispose = render(view, host)
  const unmount = () => {
    cleanup = undefined
    dispose()
    host.remove()
  }
  const editor = () => {
    const element = host.querySelector<HTMLElement>('.editor')
    if (!element) throw new Error('Editor did not mount')
    return element
  }
  cleanup = unmount
  return {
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
