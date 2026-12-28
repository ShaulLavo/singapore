import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { batch, createRoot, createSignal } from 'solid-js'
import { createStore } from 'solid-js/store'
import { render } from 'solid-js/web'
import { descriptorFor } from '../../editor/test/factories/optionDescriptor'
import { appendOutsideBinding, externalChanges } from '../../editor/test/factories/externalText'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditorTextBuffer, createEditorViewSession } from '@singapore-editor/core'
import { definePlugin, type Editor, type EditorPlugin } from '@singapore-editor/dom'
import {
  createEditor,
  type SolidEditorController,
  type SolidEditorDocument,
  type SolidEditorSelection,
} from '../src'
import { createCompositionEvent, insertTextEvent } from '../../editor/test/factories/beforeInput'
import {
  beforeCompositionEnds,
  cancelledLoadCases,
  queuedSelectionCases,
  queuedUpdate,
  selectionCallback,
  selectionCallbacks,
} from '../../editor/test/factories/controlledSelection'

class MockHighlight extends Set<Range> {}

type MountedEditor = {
  readonly controller: SolidEditorController
  readonly host: HTMLElement
  dispose(): void
}

type Diagnostic = {
  readonly name: string
  readonly detail?: { readonly fullTextReads?: number }
}

type DiagnosticGlobal = typeof globalThis & {
  __EDITOR_PERFORMANCE_DIAGNOSTICS__?: ((diagnostic: Diagnostic) => void) | null
}

beforeEach(() => {
  // @ts-expect-error happy-dom does not provide Highlight.
  globalThis.Highlight = MockHighlight
})

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(globalThis, 'Highlight')
  Reflect.deleteProperty(globalThis, '__EDITOR_PERFORMANCE_DIAGNOSTICS__')
})

describe('createEditor', () => {
  it('publishes fresh snapshots after the app replaces its plugin list', async () => {
    const mounted = mountInRoot({ document: { defaultText: 'abc' } })
    try {
      const editor = mounted.controller.editor()!
      editor.update({ plugins: [] })
      editor.setSelection(1)
      editor.insertText('!')
      await flushEffects()
      const snapshot = mounted.controller.snapshot()
      expect(viewText(mounted.controller)).toBe('a!bc')
      expect(snapshot?.selections[0]?.headOffset).toBe(2)
    } finally {
      mounted.dispose()
    }
  })

  it('accepts a ref callback and waits until its host is attached', () => {
    const container = document.createElement('div')
    document.body.append(container)
    let controller!: SolidEditorController
    let connectedAtActivation = false
    const dispose = render(() => {
      const host = document.createElement('div')
      controller = createEditor({
        document: { defaultText: 'alpha' },
        plugins: [
          {
            name: 'attachment-check',
            activate: () => {
              connectedAtActivation = host.isConnected
            },
          },
        ],
      })
      controller.ref(host)
      expect(controller.editor()).toBeNull()
      expect(host.childElementCount).toBe(0)
      return host
    }, container)

    expect(connectedAtActivation).toBe(true)
    expect(controller.materializeFullText()).toBe('alpha')
    dispose()
    expect(controller.editor()).toBeNull()
    container.remove()
  })

  it('cancels a pending mount when explicitly disposed', () => {
    const host = document.createElement('div')
    let disposeRoot!: () => void
    createRoot((dispose) => {
      disposeRoot = dispose
      const controller = createEditor()
      controller.ref(host)
      controller.dispose()
    })
    expect(host.childElementCount).toBe(0)
    disposeRoot()
  })

  it('never mounts after its Solid owner is disposed', () => {
    const host = document.createElement('div')
    let controller!: SolidEditorController
    createRoot((dispose) => {
      controller = createEditor()
      controller.ref(host)
      dispose()
    })
    controller.ref(host)
    expect(controller.editor()).toBeNull()
    expect(host.childElementCount).toBe(0)
  })

  it('mounts, initializes signals, and disposes with the Solid owner', () => {
    const mounted = mountInRoot({
      document: () => ({ defaultText: 'alpha', documentId: 'a.ts' }),
    })

    expect(mounted.controller.editor()).not.toBeNull()
    expect(mounted.controller.materializeFullText()).toBe('alpha')
    expect(mounted.controller.state()?.length).toBe(5)
    expect(viewText(mounted.controller)).toBe('alpha')

    mounted.dispose()

    expect(mounted.controller.editor()).toBeNull()
    expect(mounted.controller.state()).toBeNull()
    expect(mounted.controller.snapshot()).toBeNull()
    expect(mounted.controller.materializeFullText()).toBe('')
  })

  it('uses the same text and history commands as the browser editor', () => {
    const mounted = mountInRoot({ document: { defaultText: 'alpha' } })
    const { commands } = mounted.controller
    commands.setSelection(1, 4)
    expect(commands.insertText('!')).toBe(true)
    expect(commands.replaceText('draft')).toBe(true)
    expect(commands.undo()).toBe(true)
    expect(mounted.controller.getText()).toBe('a!a')
    expect(commands.redo()).toBe(true)
    expect(mounted.controller.getText()).toBe('draft')
    mounted.dispose()
    expect(commands.insertText('stale')).toBe(false)
    expect(commands.undo()).toBe(false)
  })

  it('keeps loads and caret movement out of the text callback', () => {
    const texts: string[] = []
    const lengths: number[] = []
    const mounted = mountInRoot({
      document: { defaultText: 'alpha' },
      onTextChange: (next) => texts.push(next),
      onStateChange: (state) => lengths.push(state.length),
    })
    const { commands } = mounted.controller
    commands.setText('new')
    commands.setSelection(1, 2)
    expect(texts).toEqual([])
    expect(lengths.at(-1)).toBe(3)
    commands.insertText('ii')
    commands.undo()
    expect(texts).toEqual(['niiw', 'new'])
    mounted.dispose()
  })

  it('syncs state and last change after editor commands', () => {
    const mounted = mountInRoot({
      document: () => ({ defaultText: 'alpha', documentId: 'a.ts' }),
    })

    mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })

    expect(mounted.controller.materializeFullText()).toBe('alpha!')
    expect(mounted.controller.state()?.length).toBe(6)
    expect(mounted.controller.lastChange()?.kind).toBe('edit')
    expect(viewText(mounted.controller)).toBe('alpha!')

    mounted.dispose()
  })

  it('does not materialize full text during signal sync until text is read', () => {
    const diagnostics = collectDiagnostics()
    const mounted = mountInRoot({
      document: () => ({ defaultText: 'alpha', documentId: 'a.ts' }),
    })
    diagnostics.length = 0

    mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })

    expect(fullTextReads(diagnostics)).toHaveLength(0)
    expect(mounted.controller.textSnapshot()?.length).toBe(6)
    expect({ ...mounted.controller.snapshot() }.textSnapshot?.length).toBe(6)
    JSON.stringify(mounted.controller.snapshot())
    expect(fullTextReads(diagnostics)).toHaveLength(0)
    expect(mounted.controller.materializeFullText()).toBe('alpha!')
    expect(mounted.controller.materializeFullText()).toBe('alpha!')
    expect(fullTextReads(diagnostics)).toHaveLength(1)

    mounted.dispose()
  })

  it('syncs full view snapshots on selection updates', () => {
    const mounted = mountInRoot({
      document: () => ({ defaultText: 'alpha', documentId: 'a.ts' }),
    })

    mounted.controller.commands.setSelection(2, 2, {
      affinity: 'before',
      reveal: false,
    })

    expect(mounted.controller.updateKind()).toBe('selection')
    expect(mounted.controller.snapshot()?.selections[0]).toMatchObject({
      affinity: 'before',
      anchorOffset: 2,
      headOffset: 2,
      startOffset: 2,
      endOffset: 2,
    })

    mounted.dispose()
  })

  it.each([
    ['replaced', { defaultText: 'beta', documentId: 'b.ts' }],
    ['closed', null],
  ] as const)('lets go of a %s document once its text was read', async (_, next) => {
    let setDocument!: (document: SolidEditorDocument | null) => void
    const mounted = mountInRoot(() => {
      const [document, nextDocument] = createSignal<SolidEditorDocument | null>({
        defaultText: 'alpha '.repeat(10_000),
        documentId: 'a.ts',
      })
      setDocument = nextDocument
      return createEditor({ document })
    })
    let source: WeakRef<object> | null = new WeakRef(mounted.controller.textSnapshot()!)
    expect(mounted.controller.materializeFullText()).toHaveLength(60_000)

    setDocument(next)
    await flushEffects()
    await expectCollected(source)
    source = null

    expect(mounted.controller.materializeFullText()).toBe(next?.defaultText ?? '')
    mounted.dispose()
  })

  it('keeps local edits when defaultText changes and opens a new documentId', async () => {
    let setDocument!: (document: SolidEditorDocument) => void
    const mounted = mountInRoot(() => {
      const [document, nextDocument] = createSignal<SolidEditorDocument>({
        defaultText: 'alpha',
        documentId: 'a.ts',
      })
      setDocument = nextDocument
      return createEditor({ document })
    })

    mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    setDocument({ defaultText: 'server alpha', documentId: 'a.ts' })
    await flushEffects()

    expect(mounted.controller.materializeFullText()).toBe('alpha!')

    setDocument({ defaultText: 'beta', documentId: 'b.ts' })
    await flushEffects()

    expect(mounted.controller.materializeFullText()).toBe('beta')
    expect(mounted.controller.snapshot()?.documentId).toBe('b.ts')

    mounted.dispose()
  })

  it.each(externalChanges)(
    'preserves edits from %s when the controlled document recomputes',
    async (source) => {
      const [document, setDocument] = createSignal({ documentId: 'a.ts', text: 'one' })
      const onTextChange = vi.fn()
      const mounted = mountInRoot({ document, onTextChange })
      try {
        const editor = mounted.controller.editor()!
        const sync = vi.spyOn(editor, 'syncText')
        appendOutsideBinding(editor, source)
        expect(editor.getText()).toBe('one shared')
        setDocument({ ...document() })
        await flushEffects()
        expect(editor.getText()).toBe('one shared')
        expect(sync).not.toHaveBeenCalled()
        expect(onTextChange).not.toHaveBeenCalled()
        setDocument({ ...document(), text: 'parent' })
        await flushEffects()
        expect(editor.getText()).toBe('parent')
        expect(onTextChange).not.toHaveBeenCalled()
      } finally {
        mounted.dispose()
      }
    },
  )

  it.each([true, false])(
    'keeps peer edits through delayed replies (echo before next edit: %s)',
    async (early) => {
      const [document, setDocument] = createSignal({ text: 'one' })
      const onTextChange = vi.fn()
      const mounted = mountInRoot({ document, onTextChange })
      try {
        const editor = mounted.controller.editor()!
        editor.insertText('!')
        expect(onTextChange).toHaveBeenCalledExactlyOnceWith('one!')
        appendOutsideBinding(editor, 'peer')
        if (early) setDocument({ text: 'one!' })
        await flushEffects()
        expect(editor.getText()).toBe('one! shared')
        editor.setSelection(4)
        editor.insertText('?')
        expect(onTextChange).toHaveBeenLastCalledWith('one!? shared')
        setDocument({ text: 'one!' })
        await flushEffects()
        expect(editor.getText()).toBe('one!? shared')
        editor.insertText('#')
        expect(onTextChange).toHaveBeenLastCalledWith('one!?# shared')
        setDocument({ text: 'one!? shared' })
        await flushEffects()
        expect(editor.getText()).toBe('one!?# shared')
        setDocument({ text: 'one!?# shared' })
        await flushEffects()
        editor.insertText('x')
        setDocument({ text: 'one!?# shared' })
        await flushEffects()
        expect(editor.getText()).toBe('one!?# shared')
        setDocument({ text: 'one!' })
        await flushEffects()
        expect(editor.getText()).toBe('one!')
      } finally {
        mounted.dispose()
      }
    },
  )

  it('keeps peer text when insert, undo and redo send identical proposals', async () => {
    const [document, setDocument] = createSignal({ text: 'one' })
    const onTextChange = vi.fn()
    const mounted = mountInRoot({ document, onTextChange })
    try {
      const editor = mounted.controller.editor()!
      editor.insertText('!')
      editor.undo()
      editor.redo()
      expect(onTextChange.mock.calls).toEqual([['one!'], ['one'], ['one!']])
      appendOutsideBinding(editor, 'peer')
      setDocument({ text: 'one!' })
      await flushEffects()
      setDocument({ text: 'one' })
      await flushEffects()
      expect(editor.getText()).toBe('one! shared')
      setDocument({ text: 'one!' })
      await flushEffects()
      expect(editor.getText()).toBe('one! shared')
    } finally {
      mounted.dispose()
    }
  })

  it('lets a parent decline a new edit only after the outstanding replies catch up', async () => {
    const [document, setDocument] = createSignal({ text: 'one' })
    const mounted = mountInRoot({ document, onTextChange: vi.fn() })
    try {
      const editor = mounted.controller.editor()!
      editor.insertText('a')
      editor.insertText('b')
      setDocument({ text: 'onea' })
      await flushEffects()
      setDocument({ ...document() })
      await flushEffects()
      expect(editor.getText()).toBe('oneab')
      setDocument({ text: 'oneab' })
      await flushEffects()
      editor.insertText('c')
      setDocument({ ...document() })
      await flushEffects()
      expect(editor.getText()).toBe('oneab')
    } finally {
      mounted.dispose()
    }
  })

  it('applies controlled text as an edit and reports only user edits', async () => {
    const onTextChange = vi.fn()
    let setText!: (text: string) => void
    const mounted = mountInRoot(() => {
      const [text, nextText] = createSignal('alpha')
      setText = nextText
      return createEditor({ document: () => ({ documentId: 'a.ts', text: text() }), onTextChange })
    })
    const syncSpy = vi.spyOn(mounted.controller.editor() as Editor, 'syncText')

    setText('alpha beta')
    await flushEffects()

    expect(mounted.controller.materializeFullText()).toBe('alpha beta')
    expect(syncSpy).toHaveBeenCalledTimes(1)
    expect(onTextChange).not.toHaveBeenCalled()

    mounted.controller.commands.edit({ from: 10, to: 10, text: '!' })
    expect(onTextChange).toHaveBeenLastCalledWith('alpha beta!')

    setText('alpha beta!')
    await flushEffects()
    expect(syncSpy).toHaveBeenCalledTimes(1)

    mounted.dispose()
  })

  it('keeps adjacent keys in order through a parent transformation', async () => {
    const [value, setValue] = createSignal('ABC')
    const mounted = mountInRoot({
      document: () => ({ text: value() }),
      onTextChange: (text) => setValue(text.toUpperCase()),
    })
    try {
      mounted.controller.commands.setSelection(1)
      mounted.controller.commands.insertText('x')
      await flushEffects()
      expect(value()).toBe('AXBC')
      mounted.controller.commands.insertText('y')
      await flushEffects()
      expect(value()).toBe('AXYBC')
      expect(mounted.controller.materializeFullText()).toBe('AXYBC')
    } finally {
      mounted.dispose()
    }
  })

  it('applies equal-text language and plugin updates without reopening', async () => {
    const activate = vi.fn()
    const dispose = vi.fn()
    const update = vi.fn()
    const diff = definePlugin<{ mode: 'unified' | 'split' }>({
      name: 'diff',
      setup(scope, options) {
        activate()
        options.watch('mode', update)
        scope.onDispose(dispose)
      },
    })
    const [document, setDocument] = createSignal<SolidEditorDocument>({ text: 'alpha' })
    const [plugins, setPlugins] = createSignal<readonly EditorPlugin[]>([diff({ mode: 'unified' })])
    const onTextChange = vi.fn()
    const mounted = mountInRoot({ document, plugins, onTextChange })

    try {
      const editor = mounted.controller.editor()!
      const session = editor.getBufferSession()
      editor.edit({ from: 5, to: 5, text: '!' })
      editor.setSelection(2, 4, { reveal: false })
      const selection = editor.getSelections()
      setDocument({ text: 'alpha!', languageId: 'markdown' })
      setPlugins([diff({ mode: 'split' })])
      await flushEffects()

      expect(editor.getBufferSession()).toBe(session)
      expect(editor.getSelections()).toEqual(selection)
      expect(editor.getState()).toMatchObject({ languageId: 'markdown', canUndo: true })
      expect(activate).toHaveBeenCalledTimes(1)
      expect(update.mock.calls).toEqual([['unified'], ['split']])
      expect(dispose).not.toHaveBeenCalled()
      expect(onTextChange.mock.calls).toEqual([['alpha!']])

      editor.edit({ from: 6, to: 6, text: '?' })
      setDocument({ text: 'alpha!', languageId: 'typescript' })
      setPlugins([])
      await flushEffects()

      expect(editor.getBufferSession()).toBe(session)
      expect(editor.materializeFullText()).toBe('alpha!')
      expect(editor.getState().languageId).toBe('typescript')
      expect(dispose).toHaveBeenCalledTimes(1)
      expect(onTextChange.mock.calls).toEqual([['alpha!'], ['alpha!?']])
    } finally {
      mounted.dispose()
    }
  })

  it('applies reactive viewport filenames independently of a live document language', async () => {
    const buffer = createEditorTextBuffer('alpha')
    const live = { buffer, view: createEditorViewSession(buffer), languageId: 'markdown' }
    const [filename, setFilename] = createSignal('one.rs')
    const viewportHighlight = {
      languageId: null,
      get filename() {
        return filename()
      },
    }
    const [document, setDocument] = createSignal<SolidEditorDocument>({
      ...live,
      viewportHighlight,
    })
    const highlight = vi.fn(() => null)
    const plugin: EditorPlugin = {
      activate: (context) => context.registerViewportHighlighter({ mode: 'preview', highlight }),
    }
    const mounted = mountInRoot({ document, plugins: [plugin] })
    try {
      const editor = mounted.controller.editor()!
      const session = editor.getBufferSession()
      expect(highlight).toHaveBeenLastCalledWith(expect.objectContaining({ filename: 'one.rs' }))
      setFilename('two.py')
      await flushEffects()
      expect(highlight).toHaveBeenLastCalledWith(expect.objectContaining({ filename: 'two.py' }))
      setDocument(live)
      await flushEffects()
      expect(highlight).toHaveBeenLastCalledWith(
        expect.objectContaining({ languageId: 'markdown', filename: undefined }),
      )
      expect(editor.getBufferSession()).toBe(session)
      expect(editor.getState().languageId).toBe('markdown')
    } finally {
      mounted.dispose()
    }
  })

  it('keeps a live buffer and view attached across reactive analysis configuration', async () => {
    const buffer = createEditorTextBuffer('alpha')
    const view = createEditorViewSession(buffer)
    const [document, setDocument] = createSignal<SolidEditorDocument>({
      buffer,
      view,
      documentId: 'shared.txt',
      languageId: 'markdown',
    })
    const mounted = mountInRoot({ document })

    try {
      const editor = mounted.controller.editor()!
      const session = editor.getBufferSession()
      setDocument({
        buffer,
        view,
        documentId: 'shared.txt',
        languageId: 'typescript',
        structuralConfigurationTag: ['analysis', 2],
      })
      await flushEffects()
      expect(session?.buffer).toBe(buffer)
      expect(session?.view).toBe(view)
      expect(editor.getBufferSession()).toBe(session)
      expect(editor.getState().languageId).toBe('typescript')
      editor.edit({ from: 5, to: 5, text: '!' })
      expect(buffer.getTextSnapshot().readRange(0, 6)).toBe('alpha!')
    } finally {
      mounted.dispose()
    }
  })

  it('warns once when controlled text is edited without onTextChange', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const [document, setDocument] = createSignal({ documentId: 'a.ts', text: 'alpha' })
    const mounted = mountInRoot({ document })

    mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    mounted.controller.commands.edit({ from: 6, to: 6, text: '?' })

    setDocument({ ...document() })
    await flushEffects()
    expect(mounted.controller.materializeFullText()).toBe('alpha!?')
    setDocument({ ...document(), text: 'new' })
    await flushEffects()
    expect(mounted.controller.materializeFullText()).toBe('new')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('next different `text` value')
    mounted.dispose()
  })

  it('tracks nested selection and scroll fields without replacing the option objects', async () => {
    const [selection, setSelection] = createStore({ anchor: 1, head: 2 })
    const [scrollPosition, setScroll] = createStore({ top: 1, left: 0 })
    const mounted = mountInRoot({ document: { defaultText: 'alpha' }, selection, scrollPosition })
    try {
      const editor = mounted.controller.editor()!
      const scroll = vi.spyOn(editor, 'setScrollPosition')
      setSelection('head', 4)
      setScroll('top', 6)
      await flushEffects()
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 1, headOffset: 4 }])
      expect(scroll).toHaveBeenCalledWith({ top: 6, left: 0 })
    } finally {
      mounted.dispose()
    }
  })

  it('keeps a nested selection getter reactive across pending text', async () => {
    const [head, setHead] = createSignal(2)
    const [doc, setDoc] = createSignal<SolidEditorDocument | null>(null)
    const selection = {
      anchor: 1,
      get head() {
        return head()
      },
    }
    const mounted = mountInRoot({ document: doc, selection })
    try {
      setDoc({ defaultText: 'alpha' })
      await flushEffects()
      setHead(4)
      await flushEffects()
      expect(mounted.controller.editor()!.getSelections()).toMatchObject([
        { anchorOffset: 1, headOffset: 4 },
      ])
    } finally {
      mounted.dispose()
    }
  })

  it.each(cancelledLoadCases)(
    'handles %s offsets after a load cancels deferred controls',
    async (action, next, expected) => {
      const [doc, setDoc] = createSignal<SolidEditorDocument>({ defaultText: 'alpha' })
      const [selection, setSelection] = createSignal<SolidEditorSelection | null>({
        anchor: 1,
        head: 2,
      })
      const mounted = mountInRoot({ document: doc, selection, inputRoute: 'textarea' })
      try {
        const editor = mounted.controller.editor()!
        const input = editor.getInputElement()
        input.dispatchEvent(createCompositionEvent('compositionstart'))
        setDoc({ defaultText: 'alpha', languageId: 'plaintext' })
        setSelection({ anchor: 2, head: 4 })
        await flushEffects()
        mounted.controller.commands.setText('bravo')
        input.dispatchEvent(createCompositionEvent('compositionend', '語'))
        await flushEffects()
        if (action === 'released and reissued') setSelection(null)
        setSelection(next)
        await flushEffects()
        expect(editor.materializeFullText()).toBe('bravo')
        expect(editor.getSelections()).toMatchObject([expected])
      } finally {
        mounted.dispose()
      }
    },
  )

  it('leaves a synchronous replacement at its caret when the range prop is unchanged', async () => {
    const [doc, setDoc] = createSignal<SolidEditorDocument>({ defaultText: 'alpha' })
    const mounted = mountInRoot({
      document: doc,
      selection: { anchor: 1, head: 2 },
      inputRoute: 'textarea',
      onChange(state) {
        if (state.languageId === 'plaintext') mounted.controller.commands.setText('bravo')
      },
    })
    try {
      const editor = mounted.controller.editor()!
      setDoc({ defaultText: 'alpha', languageId: 'plaintext' })
      await flushEffects()
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 5, headOffset: 5 }])
      editor.getInputElement().dispatchEvent(insertTextEvent('x'))
      expect(editor.materializeFullText()).toBe('bravox')
    } finally {
      mounted.dispose()
    }
  })

  it.each(['typed', 'moved'])('keeps a %s caret when the parent appends text', async (action) => {
    const [doc, setDoc] = createSignal({ text: 'alpha' })
    const mounted = mountInRoot({
      document: doc,
      selection: { anchor: 1, head: 2 },
      inputRoute: 'textarea',
      onTextChange: vi.fn(),
    })
    try {
      const editor = mounted.controller.editor()!
      const input = editor.getInputElement()
      if (action === 'typed') input.dispatchEvent(insertTextEvent('x'))
      else editor.setSelection(4)
      setDoc({ text: action === 'typed' ? 'axpha!' : 'alpha!' })
      await flushEffects()
      input.dispatchEvent(insertTextEvent('y'))
      expect(editor.materializeFullText()).toBe(action === 'typed' ? 'axypha!' : 'alphya!')
    } finally {
      mounted.dispose()
    }
  })

  it.each(['language', 'text'])(
    'prefers a newer selection and keeps queued scroll after a %s change',
    async (change) => {
      const textChanged = change === 'text'
      const [doc, setDoc] = createSignal<SolidEditorDocument>(
        textChanged ? { text: 'alpha' } : { defaultText: 'alpha' },
      )
      const [selection, setSelection] = createSignal({ anchor: 5, head: 5 })
      const [scrollPosition, setScroll] = createSignal({ top: 1, left: 0 })
      let reacted = false
      const mounted = mountInRoot({
        document: doc,
        selection,
        scrollPosition,
        inputRoute: 'textarea',
        onTextChange: vi.fn(),
        onChange(state) {
          if (reacted || (textChanged ? state.length !== 6 : state.languageId !== 'plaintext'))
            return
          reacted = true
          setSelection({ anchor: 3, head: 4 })
        },
      })
      try {
        const editor = mounted.controller.editor()!
        const scroll = vi.spyOn(editor, 'setScrollPosition')
        const input = editor.getInputElement()
        input.dispatchEvent(createCompositionEvent('compositionstart'))
        setDoc(textChanged ? { text: 'alpha!' } : { defaultText: 'alpha', languageId: 'plaintext' })
        setSelection({ anchor: 1, head: 2 })
        setScroll({ top: 6, left: 0 })
        await flushEffects()
        expect(reacted).toBe(false)
        input.dispatchEvent(createCompositionEvent('compositionend', ''))
        await flushEffects()
        expect(reacted).toBe(true)
        expect(scroll).toHaveBeenCalledWith({ top: 6, left: 0 })
        expect(editor.getSelections()).toMatchObject([{ anchorOffset: 3, headOffset: 4 }])
        input.dispatchEvent(insertTextEvent('x'))
        expect(editor.materializeFullText()).toBe(textChanged ? 'alpxa!' : 'alpxa')
        if (textChanged) setDoc({ text: 'alpxa!' })
        await flushEffects()
        input.dispatchEvent(insertTextEvent('y'))
        expect(editor.materializeFullText()).toBe(textChanged ? 'alpxya!' : 'alpxya')
      } finally {
        mounted.dispose()
      }
    },
  )

  it('drops deferred controls if the language change callback replaces the document', async () => {
    const [doc, setDoc] = createSignal<SolidEditorDocument>({ defaultText: 'alpha' })
    const [selection, setSelection] = createSignal({ anchor: 5, head: 5 })
    const mounted = mountInRoot({
      document: doc,
      selection,
      inputRoute: 'textarea',
      onChange(state) {
        if (state.languageId === 'plaintext') mounted.controller.commands.setText('bravo')
      },
    })
    try {
      const editor = mounted.controller.editor()!
      const input = editor.getInputElement()
      input.dispatchEvent(createCompositionEvent('compositionstart'))
      setDoc({ defaultText: 'alpha', languageId: 'plaintext' })
      setSelection({ anchor: 1, head: 2 })
      await flushEffects()
      expect(editor.materializeFullText()).toBe('alpha')
      input.dispatchEvent(createCompositionEvent('compositionend', ''))
      await flushEffects()
      expect(editor.materializeFullText()).toBe('bravo')
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 5, headOffset: 5 }])
    } finally {
      mounted.dispose()
    }
  })

  it('does not evaluate the document before the view mounts', () => {
    const read = vi.fn(() => ({ defaultText: 'initialized' }))
    createRoot((dispose) => {
      createEditor({ document: read })
      expect(read).not.toHaveBeenCalled()
      dispose()
    })
    expect(read).not.toHaveBeenCalled()
    const mounted = mountInRoot(() => {
      const controller = createEditor({ document: () => doc() })
      const [doc] = createSignal({ defaultText: 'initialized' })
      return controller
    })
    expect(mounted.controller.materializeFullText()).toBe('initialized')
    mounted.dispose()
  })

  it.each(['settings first', 'document first'])(
    'applies read-only configuration before exposing a new document (%s)',
    async (order) => {
      const [doc, setDoc] = createSignal({ documentId: 'first', defaultText: 'open' })
      const [mode, setMode] = createSignal<'readonly' | 'editable'>('editable')
      let target: Editor | null = null
      const seen: string[] = []
      const mounted = mountInRoot({
        document: doc,
        editability: mode,
        onChange(state) {
          if (state.documentId !== 'second' || seen.length) return
          seen.push(state.editability)
          target?.edit({ from: 0, to: 0, text: '!' })
        },
      })
      target = mounted.controller.editor()
      batch(() => {
        if (order === 'settings first') setMode('readonly')
        setDoc({ documentId: 'second', defaultText: 'protected' })
        if (order === 'document first') setMode('readonly')
      })
      await flushEffects()
      expect(seen).toEqual(['readonly'])
      expect(mounted.controller.materializeFullText()).toBe('protected')
      mounted.dispose()
    },
  )

  it('defers the latest controlled selection until each pending document arrives', async () => {
    const [doc, setDoc] = createSignal<SolidEditorDocument | null>(null)
    const [selection, setSelection] = createSignal({ anchor: 1, head: 3 })
    const mounted = mountInRoot(() => createEditor({ document: doc, selection }))
    const editor = mounted.controller.editor()!
    try {
      await flushEffects()
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 0 }])
      setSelection({ anchor: 4, head: 2 })
      setDoc({ documentId: 'a', defaultText: 'first' })
      await flushEffects()
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 4, headOffset: 2 }])
      setDoc(null)
      await flushEffects()
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 0 }])
      setDoc({ documentId: 'b', defaultText: 'second' })
      await flushEffects()
      expect(mounted.controller.editor()).toBe(editor)
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 4, headOffset: 2 }])
    } finally {
      mounted.dispose()
    }
  })

  it.each([false, true])(
    'consumes the deferred document after a peer edit during composition (repeat signal: %s)',
    async (repeat) => {
      const [document, setDocument] = createSignal({ text: 'one' })
      const onTextChange = vi.fn()
      const mounted = mountInRoot({ document, inputRoute: 'textarea', onTextChange })
      try {
        const editor = mounted.controller.editor()!
        const input = editor.getInputElement()
        input.dispatchEvent(createCompositionEvent('compositionstart'))
        setDocument({ text: 'two' })
        appendOutsideBinding(editor, 'peer')
        if (repeat) setDocument({ text: 'two' })
        await flushEffects()
        expect(editor.getText()).toBe('one shared')
        input.dispatchEvent(createCompositionEvent('compositionend', ''))
        await flushEffects()
        expect(editor.getText()).toBe('two')
        editor.setSelection(3)
        input.dispatchEvent(insertTextEvent('!'))
        expect(onTextChange).toHaveBeenCalledExactlyOnceWith('two!')
        setDocument({ text: 'two' })
        await flushEffects()
        expect(editor.getText()).toBe('two')
      } finally {
        mounted.dispose()
      }
    },
  )

  it('applies a pending range after composition accepts longer controlled text', async () => {
    const [text, setText] = createSignal('a')
    const [selection, setSelection] = createSignal({ anchor: 0, head: 0 })
    const expand = () => {
      setSelection({ anchor: 1, head: 3 })
      setText('alpha')
    }
    const mounted = mountInRoot({
      document: () => ({ text: text() }),
      selection,
      inputRoute: 'textarea',
    })
    try {
      const editor = mounted.controller.editor()!
      const input = editor.getInputElement()
      input.dispatchEvent(createCompositionEvent('compositionstart'))
      batch(expand)
      expect(editor.materializeFullText()).toBe('a')
      input.dispatchEvent(createCompositionEvent('compositionend', '語'))
      await flushEffects()
      expect(editor.materializeFullText()).toBe('alpha')
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 1, headOffset: 3 }])
    } finally {
      mounted.dispose()
    }
  })

  it.each(['clear', 'append'])(
    'keeps an old range from replacing newly typed text after a parent %s',
    async (action) => {
      const [text, setText] = createSignal(action === 'clear' ? 'alpha' : 'abcd')
      const [selection, setSelection] = createSignal({
        anchor: 1,
        head: action === 'clear' ? 3 : 4,
      })
      const mounted = mountInRoot({
        document: () => ({ text: text() }),
        selection,
        inputRoute: 'textarea',
        onTextChange: (next) => setText(next === 'ax' ? 'ax!' : next),
      })
      try {
        const editor = mounted.controller.editor()!
        const input = editor.getInputElement()
        if (action === 'clear') setText('')
        await flushEffects()
        await typeKeys(input, action === 'clear' ? 'abcd' : 'xyz')
        expect(editor.materializeFullText()).toBe(action === 'clear' ? 'abcd' : 'axyz!')
        setSelection({ anchor: 0, head: 1 })
        await flushEffects()
        expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 1 }])
      } finally {
        mounted.dispose()
      }
    },
  )

  it('does not restore an inherited range after a render during composition', async () => {
    const [doc, setDoc] = createSignal({ text: 'alpha' })
    const mounted = mountInRoot({
      document: doc,
      inputRoute: 'textarea',
      selection: { anchor: 1, head: 3 },
      onTextChange: vi.fn(),
    })
    try {
      const editor = mounted.controller.editor()!
      const input = editor.getInputElement()
      setDoc({ text: '' })
      input.dispatchEvent(createCompositionEvent('compositionstart'))
      setDoc({ text: '' })
      input.dispatchEvent(createCompositionEvent('compositionend', '日本語'))
      await flushEffects()
      expect(editor.materializeFullText()).toBe('日本語')
      setDoc({ text: '日本語' })
      await typeKeys(input, 'x')
      expect(editor.materializeFullText()).toBe('日本語x')
    } finally {
      mounted.dispose()
    }
  })

  it.each(['before', 'during', 'after'])(
    'honors a caret move %s controlled text contracts',
    async (when) => {
      let target: Editor | undefined
      const [text, setText] = createSignal('alpha')
      const mounted = mountInRoot({
        document: () => ({ text: text() }),
        inputRoute: 'textarea',
        selection: { anchor: 1, head: 3 },
        onTextChange: vi.fn(),
        onChange(state: { length: number }) {
          if (!target || state.length !== 1) return
          const editor = target
          target = undefined
          moveToStart(editor)
        },
      })
      try {
        const editor = mounted.controller.editor()!
        if (when === 'before') editor.setSelection(0)
        if (when === 'during') target = editor
        setText('a')
        await flushEffects()
        if (when === 'after') moveToStart(editor)
        expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 0 }])
        setText('abcde')
        await flushEffects()
        await typeKeys(editor.getInputElement(), 'x')
        expect(editor.materializeFullText()).toBe('xabcde')
      } finally {
        mounted.dispose()
      }
    },
  )

  it.each(selectionCallbacks)('respects the caret after %s', async (action, expected) => {
    const callback = selectionCallback(action)
    const [text, setText] = createSignal('alpha')
    const mounted = mountInRoot({
      document: () => ({ text: text() }),
      inputRoute: 'textarea',
      selection: { anchor: 1, head: 3 },
      onChange: callback.onChange,
      onTextChange: vi.fn(),
    })
    try {
      const editor = mounted.controller.editor()!
      callback.attach(editor)
      setText('a')
      await flushEffects()
      setText('abcde')
      await flushEffects()
      await typeKeys(editor.getInputElement(), 'x')
      expect(editor.materializeFullText()).toBe(expected)
    } finally {
      mounted.dispose()
    }
  })

  it.each(queuedSelectionCases)(
    'resolves a queued selection after %s',
    async (action, expected) => {
      const update = queuedUpdate(action)
      const [doc, setDoc] = createSignal<SolidEditorDocument>(update.initial)
      const [selection, setSelection] = createSignal({ anchor: 5, head: 5 })
      const mounted = mountInRoot({
        document: doc,
        selection,
        inputRoute: 'textarea',
        onChange: update.onChange,
        onTextChange: vi.fn(),
      })
      try {
        const editor = mounted.controller.editor()!
        const input = editor.getInputElement()
        input.dispatchEvent(createCompositionEvent('compositionstart'))
        setDoc(update.next)
        setSelection({ anchor: 1, head: 3 })
        update.arm(editor)
        const text = beforeCompositionEnds(editor, action)
        input.dispatchEvent(createCompositionEvent('compositionend', text))
        await flushEffects()
        await typeKeys(input, 'xy')
        expect(editor.materializeFullText()).toBe(expected)
      } finally {
        mounted.dispose()
      }
    },
  )

  it('waits for the controlled text to contain the requested range', async () => {
    const [doc, setDoc] = createSignal<SolidEditorDocument | null>(null)
    const mounted = mountInRoot(() =>
      createEditor({ document: doc, selection: { anchor: 1, head: 3 } }),
    )
    try {
      setDoc({ documentId: 'a', text: '' })
      await flushEffects()
      expect(mounted.controller.editor()!.getSelections()).toMatchObject([
        { anchorOffset: 0, headOffset: 0 },
      ])
      setDoc({ documentId: 'a', text: 'alpha' })
      await flushEffects()
      expect(mounted.controller.editor()!.getSelections()).toMatchObject([
        { anchorOffset: 1, headOffset: 3 },
      ])
    } finally {
      mounted.dispose()
    }
  })

  it('resolves the new selection against a document supplied later in the same batch', async () => {
    const [doc, setDoc] = createSignal<SolidEditorDocument | null>({
      documentId: 'a',
      defaultText: 'a',
    })
    const [selection, setSelection] = createSignal({ anchor: 0, head: 1 })
    const mounted = mountInRoot(() => createEditor({ document: doc, selection }))
    const openSecond = () => {
      setSelection({ anchor: 2, head: 4 })
      setDoc({ documentId: 'b', defaultText: 'second' })
    }
    try {
      await flushEffects()
      batch(openSecond)
      await flushEffects()
      expect(mounted.controller.editor()!.getSelections()).toMatchObject([
        { anchorOffset: 2, headOffset: 4 },
      ])
    } finally {
      mounted.dispose()
    }
  })

  it('applies targeted reactive options without recreating the editor', async () => {
    let setTheme!: (theme: { readonly backgroundColor: string }) => void
    let setHiddenCharacters!: (mode: 'hidden' | 'show') => void
    let setSelection!: (selection: SolidEditorSelection) => void
    let setScrollPosition!: (scrollPosition: {
      readonly top: number
      readonly left: number
    }) => void
    const mounted = mountInRoot(() => {
      const [theme, nextTheme] = createSignal({ backgroundColor: '#111111' })
      const [hiddenCharacters, nextHiddenCharacters] = createSignal<'hidden' | 'show'>('hidden')
      const [selection, nextSelection] = createSignal<SolidEditorSelection>({
        anchor: 0,
        head: 0,
      })
      const [scrollPosition, nextScrollPosition] = createSignal({ top: 0, left: 0 })
      setTheme = nextTheme
      setHiddenCharacters = nextHiddenCharacters
      setSelection = nextSelection
      setScrollPosition = nextScrollPosition
      return createEditor({
        document: () => ({ defaultText: 'alpha', documentId: 'a.ts' }),
        hiddenCharacters,
        scrollPosition,
        selection,
        theme,
      })
    })
    const instance = mounted.controller.editor()
    expect(instance).not.toBeNull()
    const hidden = vi.spyOn(descriptorFor('hiddenCharacters'), 'applyTo')

    setTheme({ backgroundColor: '#222222' })
    setHiddenCharacters('show')
    setSelection({ affinity: 'before', anchor: 1, head: 3 })
    setScrollPosition({ top: 12, left: 4 })
    await flushEffects()

    expect(mounted.controller.editor()).toBe(instance)
    expect(editorElement(mounted.host)?.style.getPropertyValue('--editor-background')).toBe(
      '#222222',
    )
    expect(hidden).toHaveBeenCalledWith(instance, 'show')
    expect(mounted.controller.snapshot()?.selections[0]).toMatchObject({
      affinity: 'before',
      anchorOffset: 1,
      headOffset: 3,
    })
    expect(instance?.getScrollPosition()).toEqual({ top: 12, left: 4 })

    mounted.dispose()
  })

  it('exports a command facade that safely handles missing editor instances', () => {
    let controller!: SolidEditorController
    createRoot((dispose) => {
      controller = createEditor()
      dispose()
    })

    expect(controller.commands.dispatchCommand('selectAll')).toBe(false)
    expect(controller.commands.dispatchCommand('find')).toBe(false)
    expect(() => controller.commands.focus()).not.toThrow()
  })
})

function mountInRoot(
  create: Parameters<typeof createEditor>[0] | (() => SolidEditorController),
): MountedEditor {
  let controller!: SolidEditorController
  let disposeRoot!: () => void
  const host = document.createElement('div')

  createRoot((dispose) => {
    disposeRoot = dispose
    controller = typeof create === 'function' ? create() : createEditor(create)
    controller.ref(host)
  })

  return {
    controller,
    host,
    dispose: disposeRoot,
  }
}

function editorElement(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>('.editor')
}

// Only a real collection can tell a cache that pins a document from one that lets it go.
const collectGarbage: () => void = (() => {
  setFlagsFromString('--expose-gc')
  return runInNewContext('gc') as () => void
})()

// `deref` keeps its target alive until the current job ends, so collect first and look after.
async function expectCollected(reference: WeakRef<object>): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await flushEffects()
    collectGarbage()
    if (!reference.deref()) return
  }
  expect(reference.deref()).toBeUndefined()
}

function flushEffects(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function collectDiagnostics(): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  ;(globalThis as DiagnosticGlobal).__EDITOR_PERFORMANCE_DIAGNOSTICS__ = (diagnostic) => {
    diagnostics.push(diagnostic)
  }
  return diagnostics
}

/** Whole-text reads of any kind: materialization, a full-range readRange, or a chunk walk. */
function fullTextReads(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  return diagnostics.filter(
    (diagnostic) =>
      diagnostic.name === 'textSnapshot.read' && diagnostic.detail?.fullTextReads === 1,
  )
}

function viewText(controller: SolidEditorController): string | undefined {
  const source = controller.snapshot()?.textSnapshot
  return source?.readRange(0, source.length)
}

function moveToStart(editor: Editor): void {
  editor.setSelection(1)
  editor.setSelection(0)
}

async function typeKeys(input: HTMLElement, keys: string): Promise<void> {
  for (const key of keys) {
    input.dispatchEvent(insertTextEvent(key))
    await flushEffects()
  }
}
