import {
  type Editor,
  createEditorSyntaxController,
  definePlugin,
  observeEditorMountTiming,
  createPaintSnapshotPlugin,
  type EditorInitialPaintEvent,
  type EditorPlugin,
  type EditorResolvedSelection,
} from '@singapore-editor/dom'
import {
  EditorTokenStore,
  type EditorHighlightResult,
  createPieceTableSnapshot,
  createDocumentSession,
  createEditorTextBuffer,
  createEditorViewSession,
} from '@singapore-editor/core'

import {
  createEditorHighlighterOperation,
  type DocumentRead,
  waitForDocumentWork,
} from '@singapore-editor/core/internals'

import { act, createElement, StrictMode, useLayoutEffect, useState, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { descriptorFor } from '../../editor/test/factories/optionDescriptor'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useEditor,
  useEditorSelector,
  type ReactEditorController,
  type ReactEditorOptions,
  type ReactEditorStoreSnapshot,
} from '../src'
import { mockEditorViewport } from '../../editor/test/factories/happyDomLayout'
import { appendOutsideBinding, externalChanges } from '../../editor/test/factories/externalText'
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
  readonly controller: ReactEditorController
  readonly host: HTMLElement
  render(options: ReactEditorOptions): void
  dispose(): void
}

type ActEnvironment = typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean
}

type Diagnostic = {
  readonly name: string
  readonly detail?: {
    readonly fullTextReads?: number
  }
}

type EditorCursor = {
  readonly column: number
  readonly row: number
}

type DiagnosticGlobal = typeof globalThis & {
  __EDITOR_PERFORMANCE_DIAGNOSTICS__?: ((diagnostic: Diagnostic) => void) | null
}

const EMPTY_SELECTIONS: readonly EditorResolvedSelection[] = []

beforeEach(() => {
  ;(globalThis as ActEnvironment).IS_REACT_ACT_ENVIRONMENT = true
  // @ts-expect-error happy-dom does not provide Highlight.
  globalThis.Highlight = MockHighlight
})

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(globalThis, 'Highlight')
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  Reflect.deleteProperty(globalThis, '__EDITOR_PERFORMANCE_DIAGNOSTICS__')
  document.body.replaceChildren()
})

function startComposition(input: HTMLElement) {
  act(() => {
    input.dispatchEvent(createCompositionEvent('compositionstart'))
  })
}

async function endComposition(input: HTMLElement, text: string, beforeEnd?: () => void) {
  await act(async () => {
    beforeEnd?.()
    input.dispatchEvent(createCompositionEvent('compositionend', text))
    await Promise.resolve()
  })
}

function replaceOnLanguageChange(
  mounted: MountedEditor,
): NonNullable<ReactEditorOptions['onChange']> {
  return (state) => {
    if (state.languageId === 'plaintext') mounted.controller.commands.setText('bravo')
  }
}

describe('useEditor', () => {
  it('publishes fresh snapshots after the app replaces its plugin list', () => {
    const mounted = mountReactEditor({ document: { defaultText: 'abc' } })
    try {
      const editor = mounted.controller.getEditor()!
      editor.update({ plugins: [] })
      editor.setSelection(1)
      editor.insertText('!')
      const snapshot = mounted.controller.getSnapshot()
      expect(viewText(mounted.controller)).toBe('a!bc')
      expect(snapshot?.selections[0]?.headOffset).toBe(2)
    } finally {
      mounted.dispose()
    }
  })

  it('moves selector subscriptions to a replacement controller', () => {
    const first = mountReactEditor({ document: { text: 'alpha', documentId: 'a.ts' } })
    const second = mountReactEditor({ document: { text: 'beta', documentId: 'b.ts' } })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    let text = ''
    const onText = (value: string) => {
      text = value
    }
    const render = (controller: ReactEditorController) => {
      act(() => root.render(createElement(FullTextProbe, { controller, onText })))
    }
    try {
      render(first.controller)
      expect(text).toBe('alpha')
      render(second.controller)
      expect(text).toBe('beta')
      second.render({ document: { text: 'updated beta', documentId: 'b.ts' } })
      expect(text).toBe('updated beta')
      first.render({ document: { text: 'old owner', documentId: 'a.ts' } })
      expect(text).toBe('updated beta')
    } finally {
      act(() => root.unmount())
      host.remove()
      first.dispose()
      second.dispose()
    }
  })

  it('mounts, initializes the store, and disposes with the React tree', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
    })

    expect(mounted.controller.getEditor()).not.toBeNull()
    expect(mounted.controller.materializeFullText()).toBe('alpha')
    expect(mounted.controller.getState()?.length).toBe(5)
    expect(viewText(mounted.controller)).toBe('alpha')

    mounted.dispose()

    expect(mounted.controller.getEditor()).toBeNull()
    expect(mounted.controller.getState()).toBeNull()
    expect(mounted.controller.getSnapshot()).toBeNull()
    expect(mounted.controller.materializeFullText()).toBe('')
  })

  it('forwards each initial paint phase once per generation through the latest callback', async () => {
    const firstEvents: EditorInitialPaintEvent[] = []
    const secondEvents: EditorInitialPaintEvent[] = []
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
      onInitialPaint: (event) => firstEvents.push(event),
    })
    await flushInitialPaintCallbacks()

    expect(firstEvents.map((event) => event.phase)).toEqual(['text', 'highlight-settled'])
    const firstGeneration = firstEvents[0]?.documentGeneration
    expect(new Set(firstEvents.map((event) => event.documentGeneration))).toEqual(
      new Set([firstGeneration]),
    )

    mounted.render({
      document: { defaultText: 'beta', documentId: 'b.ts' },
      onInitialPaint: (event) => secondEvents.push(event),
    })
    await flushInitialPaintCallbacks()

    expect(firstEvents).toHaveLength(2)
    expect(secondEvents.map((event) => event.phase)).toEqual(['text', 'highlight-settled'])
    expect(secondEvents[0]?.documentGeneration).not.toBe(firstGeneration)
    expect(new Set(secondEvents.map((event) => event.documentGeneration))).toEqual(
      new Set([secondEvents[0]?.documentGeneration]),
    )

    mounted.dispose()
  })

  it('drops paint callbacks from the disposable StrictMode editor incarnation', async () => {
    const events: EditorInitialPaintEvent[] = []
    const mounted = mountReactEditor(
      {
        document: { defaultText: 'alpha', documentId: 'strict.ts' },
        onInitialPaint: (event) => events.push(event),
      },
      true,
    )
    await flushInitialPaintCallbacks()

    expect(events.map((event) => event.phase)).toEqual(['text', 'highlight-settled'])
    expect(new Set(events.map((event) => event.documentGeneration)).size).toBe(1)

    mounted.dispose()
  })

  it('drops queued paint callbacks from earlier visits to the same target', async () => {
    const events: EditorInitialPaintEvent[] = []
    const options = {
      documentKey: 'a.ts',
      document: { defaultText: 'alpha', documentId: 'a.ts' },
      onInitialPaint: (event: EditorInitialPaintEvent) => events.push(event),
    }
    const mounted = mountReactEditor(options)
    const instance = mounted.controller.getEditor()

    mounted.render({
      ...options,
      documentKey: 'b.ts',
      document: { defaultText: 'beta', documentId: 'b.ts' },
    })
    mounted.render(options)
    await flushInitialPaintCallbacks()

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(events.map((event) => event.phase)).toEqual(['text', 'highlight-settled'])
    expect(new Set(events.map((event) => event.documentGeneration)).size).toBe(1)
    expect(mounted.controller.materializeFullText()).toBe('alpha')
    mounted.dispose()
  })

  it.each(['mount', 'switch', 'saved paint', 'missing key'])(
    'defers a controlled selection for a pending document on %s',
    (scenario) => {
      const selection = { anchor: 1, head: 3 }
      const file = { documentId: 'a.ts', defaultText: 'alpha' }
      const pending: ReactEditorOptions = {
        document: scenario === 'missing key' ? file : null,
        documentKey: scenario === 'missing key' ? null : 'a.ts',
        selection,
      }
      if (scenario === 'saved paint') {
        const snapshot = captureSavedPaint('saved')
        expectPendingSelection(
          mountSnapshotEditor({ ...pending, snapshot }),
          file,
          selection,
          'provisional',
        )
        return
      }
      if (scenario !== 'switch') {
        expectPendingSelection(mountReactEditor(pending), file, selection, 'empty')
        return
      }
      const mounted = mountReactEditor({
        documentKey: 'b.ts',
        document: { documentId: 'b.ts', defaultText: 'beta' },
        selection: { anchor: 2 },
      })
      mounted.render(pending)
      expectPendingSelection(mounted, file, selection, 'empty')
    },
  )

  it.each(cancelledLoadCases)(
    'handles %s offsets after a load cancels deferred controls',
    async (action, selection, expected) => {
      const mounted = mountReactEditor({
        document: { defaultText: 'alpha' },
        selection: { anchor: 1, head: 2 },
        inputRoute: 'textarea',
      })
      try {
        const editor = mounted.controller.getEditor()!
        const input = editor.getInputElement()
        startComposition(input)
        const document = { defaultText: 'alpha', languageId: 'plaintext' }
        mounted.render({ document, selection: { anchor: 2, head: 4 } })
        await endComposition(input, '語', () => mounted.controller.commands.setText('bravo'))
        if (action === 'released and reissued') mounted.render({ document, selection: null })
        mounted.render({ document, selection })
        expect(editor.materializeFullText()).toBe('bravo')
        expect(editor.getSelections()).toMatchObject([expected])
      } finally {
        mounted.dispose()
      }
    },
  )

  it('leaves a synchronous replacement at its caret when the range prop is unchanged', () => {
    const selection = { anchor: 1, head: 2 }
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha' },
      selection,
      inputRoute: 'textarea',
    })
    try {
      const editor = mounted.controller.getEditor()!
      mounted.render({
        document: { defaultText: 'alpha', languageId: 'plaintext' },
        selection,
        onChange: replaceOnLanguageChange(mounted),
      })
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 5, headOffset: 5 }])
      editor.getInputElement().dispatchEvent(insertTextEvent('x'))
      expect(editor.materializeFullText()).toBe('bravox')
    } finally {
      mounted.dispose()
    }
  })

  it.each(['typed', 'moved'])('keeps a %s caret when the parent appends text', (action) => {
    const options = {
      selection: { anchor: 1, head: 2 },
      inputRoute: 'textarea',
      onTextChange: vi.fn(),
    } as const
    const mounted = mountReactEditor({ ...options, document: { text: 'alpha' } })
    try {
      const editor = mounted.controller.getEditor()!
      const input = editor.getInputElement()
      if (action === 'typed') input.dispatchEvent(insertTextEvent('x'))
      else editor.setSelection(4)
      const text = action === 'typed' ? 'axpha!' : 'alpha!'
      mounted.render({ ...options, document: { text } })
      input.dispatchEvent(insertTextEvent('y'))
      expect(editor.materializeFullText()).toBe(action === 'typed' ? 'axypha!' : 'alphya!')
    } finally {
      mounted.dispose()
    }
  })

  it.each(['language', 'text'])(
    'prefers a selection from the %s change handler over a queued range',
    async (change) => {
      const textChanged = change === 'text'
      const initial = textChanged ? { text: 'alpha' } : { defaultText: 'alpha' }
      const mounted = mountReactEditor({ document: initial, inputRoute: 'textarea' })
      const document = textChanged
        ? { text: 'alpha!' }
        : { defaultText: 'alpha', languageId: 'plaintext' }
      const editor = mounted.controller.getEditor()!
      const selection = { anchor: 3, head: 4 }
      const onTextChange = vi.fn()
      let reacted = false
      function onChange(state: { languageId: string | null; length: number }) {
        if (reacted || (textChanged ? state.length !== 6 : state.languageId !== 'plaintext')) return
        reacted = true
        mounted.render({ document, selection, onChange, onTextChange })
        expect(editor.getSelections()).toMatchObject([{ anchorOffset: 3, headOffset: 4 }])
      }
      try {
        const input = editor.getInputElement()
        input.dispatchEvent(createCompositionEvent('compositionstart'))
        mounted.render({ document, selection: { anchor: 1, head: 2 }, onChange, onTextChange })
        expect(reacted).toBe(false)
        input.dispatchEvent(createCompositionEvent('compositionend', ''))
        await Promise.resolve()
        expect(reacted).toBe(true)
        input.dispatchEvent(insertTextEvent('x'))
        expect(editor.materializeFullText()).toBe(textChanged ? 'alpxa!' : 'alpxa')
        if (textChanged)
          mounted.render({ document: { text: 'alpxa!' }, selection, onChange, onTextChange })
        input.dispatchEvent(insertTextEvent('y'))
        expect(editor.materializeFullText()).toBe(textChanged ? 'alpxya!' : 'alpxya')
      } finally {
        mounted.dispose()
      }
    },
  )

  it('drops deferred controls if the language change callback replaces the document', async () => {
    const mounted = mountReactEditor({ document: { defaultText: 'alpha' }, inputRoute: 'textarea' })
    try {
      const editor = mounted.controller.getEditor()!
      const input = editor.getInputElement()
      startComposition(input)
      mounted.render({
        document: { defaultText: 'alpha', languageId: 'plaintext' },
        selection: { anchor: 1, head: 2 },
        onChange: replaceOnLanguageChange(mounted),
      })
      expect(editor.materializeFullText()).toBe('alpha')
      await endComposition(input, '')
      expect(editor.materializeFullText()).toBe('bravo')
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 5, headOffset: 5 }])
    } finally {
      mounted.dispose()
    }
  })

  it.each([false, true])(
    'applies queued text after a peer edit during composition (repeat render: %s)',
    async (repeat) => {
      const onTextChange = vi.fn()
      const options = (text: string, fontSize = 14) => ({
        document: { text },
        inputRoute: 'textarea' as const,
        fontSize,
        onTextChange,
      })
      const mounted = mountReactEditor(options('one'))
      try {
        const editor = mounted.controller.getEditor()!
        const input = editor.getInputElement()
        startComposition(input)
        mounted.render(options('two'))
        act(() => appendOutsideBinding(editor, 'peer'))
        if (repeat) mounted.render(options('two', 18))
        expect(editor.getText()).toBe('one shared')
        await endComposition(input, '')
        expect(editor.getText()).toBe('two')
        act(() => {
          editor.setSelection(3)
          input.dispatchEvent(insertTextEvent('!'))
        })
        expect(onTextChange).toHaveBeenCalledExactlyOnceWith('two!')
        mounted.render(options('two', 20))
        expect(editor.getText()).toBe('two')
      } finally {
        mounted.dispose()
      }
    },
  )

  it('applies the latest pending range after composition accepts longer controlled text', async () => {
    const mounted = mountReactEditor({ document: { text: 'a' }, inputRoute: 'textarea' })
    try {
      const editor = mounted.controller.getEditor()!
      const input = editor.getInputElement()
      startComposition(input)
      mounted.render({ document: { text: 'alpha' }, selection: { anchor: 2, head: 4 } })
      mounted.render({ document: { text: 'alpha' }, selection: { anchor: 1, head: 3 } })
      expect(editor.materializeFullText()).toBe('a')
      await endComposition(input, '語')
      expect(editor.materializeFullText()).toBe('alpha')
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 1, headOffset: 3 }])
    } finally {
      mounted.dispose()
    }
  })

  it.each(['clear', 'append'])(
    'keeps an old range from replacing newly typed text after a parent %s',
    (action) => {
      const selection = { anchor: 1, head: action === 'clear' ? 3 : 4 }
      const options = { selection, inputRoute: 'textarea', onTextChange: vi.fn() } as const
      const text = action === 'clear' ? 'alpha' : 'abcd'
      const mounted = mountReactEditor({ ...options, document: { text } })
      try {
        const editor = mounted.controller.getEditor()!
        if (action === 'clear') mounted.render({ ...options, document: { text: '' } })
        typeAndEcho(mounted, options, action === 'clear' ? 'abcd' : 'xyz')
        const expected = action === 'clear' ? 'abcd' : 'axyz!'
        expect(editor.materializeFullText()).toBe(expected)
        mounted.render({
          ...options,
          document: { text: expected },
          selection: { anchor: 0, head: 1 },
        })
        expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 1 }])
      } finally {
        mounted.dispose()
      }
    },
  )

  it('does not restore an inherited range after a render during composition', async () => {
    const options = {
      selection: { anchor: 1, head: 3 },
      inputRoute: 'textarea',
      onTextChange: vi.fn(),
    } as const
    const mounted = mountReactEditor({ ...options, document: { text: 'alpha' } })
    try {
      const editor = mounted.controller.getEditor()!
      const input = editor.getInputElement()
      mounted.render({ ...options, document: { text: '' } })
      input.dispatchEvent(createCompositionEvent('compositionstart'))
      mounted.render({ ...options, document: { text: '' } })
      input.dispatchEvent(createCompositionEvent('compositionend', '日本語'))
      await Promise.resolve()
      expect(editor.materializeFullText()).toBe('日本語')
      mounted.render({ ...options, document: { text: '日本語' } })
      input.dispatchEvent(insertTextEvent('x'))
      expect(editor.materializeFullText()).toBe('日本語x')
    } finally {
      mounted.dispose()
    }
  })

  it.each(['before', 'during', 'after'])(
    'honors a caret move %s controlled text contracts',
    (when) => {
      let target: Editor | undefined
      const options = {
        selection: { anchor: 1, head: 3 },
        inputRoute: 'textarea',
        onTextChange: vi.fn(),
        onChange(state: { length: number }) {
          if (!target || state.length !== 1) return
          const editor = target
          target = undefined
          moveToStart(editor)
        },
      } as const
      const mounted = mountReactEditor({ ...options, document: { text: 'alpha' } })
      try {
        const editor = mounted.controller.getEditor()!
        if (when === 'before') editor.setSelection(0)
        if (when === 'during') target = editor
        mounted.render({ ...options, document: { text: 'a' } })
        if (when === 'after') moveToStart(editor)
        expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 0 }])
        mounted.render({ ...options, document: { text: 'abcde' } })
        editor.getInputElement().dispatchEvent(insertTextEvent('x'))
        expect(editor.materializeFullText()).toBe('xabcde')
      } finally {
        mounted.dispose()
      }
    },
  )

  it.each(selectionCallbacks)('respects the caret after %s', (action, expected) => {
    const callback = selectionCallback(action)
    const options = {
      selection: { anchor: 1, head: 3 },
      inputRoute: 'textarea',
      onChange: callback.onChange,
      onTextChange: vi.fn(),
    } as const
    const mounted = mountReactEditor({ ...options, document: { text: 'alpha' } })
    try {
      const editor = mounted.controller.getEditor()!
      callback.attach(editor)
      mounted.render({ ...options, document: { text: 'a' } })
      mounted.render({ ...options, document: { text: 'abcde' } })
      editor.getInputElement().dispatchEvent(insertTextEvent('x'))
      expect(editor.materializeFullText()).toBe(expected)
    } finally {
      mounted.dispose()
    }
  })

  it.each(['load', 'view move'])('respects an intervening %s before a parent update', (action) => {
    const options = {
      selection: { anchor: 1, head: 3 },
      inputRoute: 'textarea',
      onTextChange: vi.fn(),
    } as const
    const mounted = mountReactEditor({ ...options, document: { text: 'alpha' } })
    try {
      const editor = mounted.controller.getEditor()!
      mounted.render({ ...options, document: { text: 'a' } })
      if (action === 'load') editor.setText('abcde')
      if (action === 'view move') editor.getBufferSession()!.setSelection(0)
      mounted.render({ ...options, document: { text: 'abcde' } })
      editor.getInputElement().dispatchEvent(insertTextEvent('x'))
      expect(editor.materializeFullText()).toBe(action === 'load' ? 'abcdex' : 'xabcde')
    } finally {
      mounted.dispose()
    }
  })

  it.each(queuedSelectionCases)(
    'resolves a queued selection after %s',
    async (action, expected) => {
      const update = queuedUpdate(action)
      const options = {
        inputRoute: 'textarea',
        onChange: update.onChange,
        onTextChange: vi.fn(),
      } as const
      const mounted = mountReactEditor({ ...options, document: update.initial })
      try {
        const editor = mounted.controller.getEditor()!
        const input = editor.getInputElement()
        input.dispatchEvent(createCompositionEvent('compositionstart'))
        mounted.render({
          ...options,
          document: update.next,
          selection: { anchor: 1, head: 3 },
        })
        update.arm(editor)
        const text = beforeCompositionEnds(editor, action)
        input.dispatchEvent(createCompositionEvent('compositionend', text))
        await Promise.resolve()
        input.dispatchEvent(insertTextEvent('x'))
        input.dispatchEvent(insertTextEvent('y'))
        expect(editor.materializeFullText()).toBe(expected)
      } finally {
        mounted.dispose()
      }
    },
  )

  it('restores an unchanged controlled range after text temporarily contracts', () => {
    const selection = { anchor: 1, head: 3 }
    const scrollPosition = { top: 0, left: 0 }
    const mounted = mountReactEditor({ document: { text: 'test' }, selection, scrollPosition })
    try {
      const scroll = vi.spyOn(mounted.controller.getEditor()!, 'setScrollPosition')
      mounted.render({ document: { text: '' }, selection, scrollPosition })
      expect(mounted.controller.getEditor()!.getSelections()).toMatchObject([
        { anchorOffset: 0, headOffset: 0 },
      ])
      mounted.render({ document: { text: 'alpha' }, selection, scrollPosition })
      expect(mounted.controller.getEditor()!.getSelections()).toMatchObject([
        { anchorOffset: 1, headOffset: 3 },
      ])
      expect(scroll).not.toHaveBeenCalled()
    } finally {
      mounted.dispose()
    }
  })

  it('waits for the controlled text to contain the requested range', () => {
    const selection = { anchor: 1, head: 3 }
    const mounted = mountReactEditor({ document: null, selection })
    try {
      mounted.render({ document: { documentId: 'a', text: '' }, selection })
      expect(mounted.controller.getEditor()!.getSelections()).toMatchObject([
        { anchorOffset: 0, headOffset: 0 },
      ])
      mounted.render({ document: { documentId: 'a', text: 'alpha' }, selection })
      expect(mounted.controller.getEditor()!.getSelections()).toMatchObject([
        { anchorOffset: 1, headOffset: 3 },
      ])
    } finally {
      mounted.dispose()
    }
  })

  it('applies the same controlled range again to a new document after clearing', () => {
    const selection = { anchor: 3, head: 1 }
    const mounted = mountReactEditor({
      document: { documentId: 'a', defaultText: 'first' },
      selection,
    })
    try {
      mounted.render({ document: null, selection })
      mounted.render({ document: { documentId: 'b', defaultText: 'second' }, selection })
      expect(mounted.controller.getEditor()!.getSelections()).toMatchObject([
        { anchorOffset: 3, headOffset: 1 },
      ])
    } finally {
      mounted.dispose()
    }
  })

  it('clears an outgoing target while the next document is unavailable without remounting', () => {
    const mounted = mountReactEditor({
      documentKey: 'a.ts',
      document: { defaultText: 'alpha', documentId: 'a.ts' },
    })
    const instance = mounted.controller.getEditor()

    mounted.render({ documentKey: 'b.ts', document: null })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(mounted.controller.materializeFullText()).toBe('')

    mounted.render({
      documentKey: 'b.ts',
      document: { defaultText: 'beta', documentId: 'b.ts' },
    })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(mounted.controller.materializeFullText()).toBe('beta')
    expect(mounted.controller.getState()?.documentId).toBe('b.ts')
    mounted.dispose()
  })

  it('treats an explicit missing target as a clear even if the document prop remains populated', () => {
    const document = { defaultText: 'alpha', documentId: 'a.ts' }
    const mounted = mountReactEditor({ documentKey: 'a.ts', document })
    const instance = mounted.controller.getEditor()

    mounted.render({ documentKey: null, document })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(mounted.controller.materializeFullText()).toBe('')
    expect(mounted.controller.getState()?.documentId).toBeNull()

    mounted.render({ documentKey: 'a.ts', document })

    expect(mounted.controller.materializeFullText()).toBe('alpha')
    mounted.dispose()
  })

  it('shows a pending snapshot once a rerender adds the paint snapshot plugin', () => {
    const snapshot = captureSavedPaint('saved text')
    const options = { documentKey: 'a.ts', document: null, snapshot }
    const mounted = mountSnapshotEditor(options, false)
    const instance = mounted.controller.getEditor()
    expect(instance?.getPresentationState()).toBe('empty')

    mounted.render({ ...options, plugins: [paintSnapshots] })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(instance?.getPresentationState()).toBe('provisional')
    expect(mounted.host.textContent).toContain('saved text')
    mounted.dispose()
  })

  it('keeps saved paint for initial null and replaces it with an authoritative empty file', () => {
    const snapshot = captureSavedPaint('saved text')
    const options = { documentKey: 'a.ts', document: null, snapshot }
    const mounted = mountSnapshotEditor(options)
    const instance = mounted.controller.getEditor()

    expect(instance?.getPresentationState()).toBe('provisional')
    expect(mounted.host.textContent).toContain('saved text')
    expect(mounted.controller.materializeFullText()).toBe('')
    expect(instance?.captureSnapshot()).toBeNull()

    mounted.render({ ...options })

    expect(instance?.getPresentationState()).toBe('provisional')
    expect(mounted.host.textContent).toContain('saved text')

    mounted.render({ ...options, document: { defaultText: '', documentId: 'a.ts' } })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(instance?.getPresentationState()).toBe('live')
    expect(mounted.host.textContent).not.toContain('saved text')
    expect(mounted.controller.getState()?.documentId).toBe('a.ts')
    mounted.dispose()
  })

  it('applies a newly available theme before admitting paint in the same render', () => {
    const theme = { backgroundColor: '#112233', syntax: { keyword: '#445566' } }
    const snapshot = captureSavedPaint('saved text', { theme })
    const mounted = mountSnapshotEditor({ documentKey: 'a.ts', document: null })
    const instance = mounted.controller.getEditor()

    mounted.render({ documentKey: 'a.ts', document: null, snapshot, theme })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(instance?.getPresentationState()).toBe('provisional')
    expect(mounted.host.textContent).toContain('saved text')
    expect(mounted.controller.materializeFullText()).toBe('')
    mounted.dispose()
  })

  it('holds saved paint with the real document attached until highlighting completes', async () => {
    const snapshot = captureSavedPaint('saved text')
    const highlighting = delayedHighlighter()
    const presentations: ReturnType<Editor['getPresentationState']>[] = []
    const options = {
      documentKey: 'a.ts',
      document: { defaultText: 'authoritative text', documentId: 'a.ts' },
      snapshot,
      plugins: [highlighting.plugin],
      onPresentationChange: (state: ReturnType<Editor['getPresentationState']>) =>
        presentations.push(state),
    }
    const mounted = mountSnapshotEditor(options)
    const instance = mounted.controller.getEditor()
    await flushInitialPaintCallbacks()

    expect(mounted.controller.materializeFullText()).toBe('authoritative text')
    expect(instance?.getPresentationState()).toBe('provisional')
    expect(mounted.host.textContent).toContain('saved text')
    expect(mounted.host.textContent).not.toContain('authoritative text')
    expect(mounted.controller.getSnapshot()).toBeNull()
    expect(instance?.captureSnapshot()).toBeNull()

    mounted.render({ ...options })
    await highlighting.release()
    await vi.waitFor(() => expect(instance?.getPresentationState()).toBe('live'))
    await flushInitialPaintCallbacks()

    expect(mounted.host.textContent).toContain('authoritative text')
    expect(mounted.host.textContent).not.toContain('saved text')
    expect(presentations.filter((state) => state === 'live')).toHaveLength(1)
    expect(instance?.captureSnapshot()).toMatchObject({
      documentKey: 'a.ts',
      documentId: 'a.ts',
      textVersion: mounted.controller.getSnapshot()?.textVersion,
    })

    mounted.render({ ...options, snapshot: captureSavedPaint('late saved text') })

    expect(instance?.getPresentationState()).toBe('live')
    expect(mounted.host.textContent).toContain('authoritative text')
    expect(mounted.host.textContent).not.toContain('late saved text')
    mounted.dispose()
  })

  it('withdraws a pending snapshot when eligibility becomes null', () => {
    const snapshot = captureSavedPaint('saved text')
    const mounted = mountSnapshotEditor({ documentKey: 'a.ts', document: null, snapshot })
    const instance = mounted.controller.getEditor()

    expect(instance?.getPresentationState()).toBe('provisional')

    mounted.render({ documentKey: 'a.ts', document: null, snapshot: null })

    expect(instance?.getPresentationState()).toBe('empty')
    expect(mounted.host.textContent).not.toContain('saved text')
    mounted.dispose()
  })

  it('reuses one editor through StrictMode replay and disposes it on true unmount', async () => {
    const mountDurations: number[] = []
    const dispose = vi.fn()
    const unsubscribe = observeEditorMountTiming((duration) => mountDurations.push(duration))
    const plugin: EditorPlugin = {
      activate: () => ({ dispose }),
    }
    const mounted = mountReactEditor(
      {
        document: { defaultText: 'alpha', documentId: 'strict.ts' },
        plugins: [plugin],
      },
      true,
    )

    expect(mountDurations).toHaveLength(1)
    expect(dispose).not.toHaveBeenCalled()

    mounted.dispose()
    await flushInitialPaintCallbacks()

    expect(dispose).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('keeps one ref callback and one editor across renders', () => {
    const mounted = mountReactEditor({ document: { defaultText: 'alpha', documentId: 'a.ts' } })
    const ref = mounted.controller.ref
    const editor = mounted.controller.getEditor()

    mounted.render({ document: { defaultText: 'alpha', documentId: 'a.ts' }, wordWrap: true })

    expect(mounted.controller.ref).toBe(ref)
    expect(mounted.controller.getEditor()).toBe(editor)
    expect(mounted.host.querySelector('div')?.childElementCount).toBeGreaterThan(0)
    mounted.dispose()
  })

  it('remounts into a new element and disposes when the element detaches', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    let controller!: ReactEditorController
    const render = (hostKey: number, attached: boolean): void => {
      act(() =>
        root.render(
          createElement(MovingHostHarness, {
            attached,
            hostKey,
            onController: (next) => {
              controller = next
            },
          }),
        ),
      )
    }

    try {
      render(0, true)
      const first = controller.getEditor()
      expect(first).not.toBeNull()

      render(1, true)
      await flushInitialPaintCallbacks()
      const second = controller.getEditor()
      expect(second).not.toBeNull()
      expect(second).not.toBe(first)
      expect(host.querySelector('[data-host="1"]')?.childElementCount).toBeGreaterThan(0)

      render(1, false)
      await flushInitialPaintCallbacks()
      expect(controller.getEditor()).toBeNull()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('uses the same text and history commands as the browser editor', () => {
    const mounted = mountReactEditor({ document: { defaultText: 'alpha' } })
    const { commands } = mounted.controller
    act(() => {
      commands.setSelection(1, 4)
      expect(commands.insertText('!')).toBe(true)
      expect(commands.replaceText('draft')).toBe(true)
      expect(commands.undo()).toBe(true)
    })
    expect(mounted.controller.getText()).toBe('a!a')
    act(() => {
      expect(commands.redo()).toBe(true)
    })
    expect(mounted.controller.getText()).toBe('draft')
    mounted.dispose()
    expect(commands.insertText('stale')).toBe(false)
    expect(commands.undo()).toBe(false)
  })

  it('uses current text and state listeners without reopening the editor', () => {
    const document = { defaultText: 'alpha' }
    const texts: string[] = []
    const lengths: number[] = []
    const mounted = mountReactEditor({ document })
    const initial = mounted.controller.getEditor()
    const { commands } = mounted.controller
    mounted.render({
      document,
      onTextChange: (next) => texts.push(next),
      onStateChange: (state) => lengths.push(state.length),
    })
    act(() => commands.setSelection(1, 4))
    expect(texts).toEqual([])
    expect(lengths.at(-1)).toBe(5)
    act(() => {
      commands.insertText('!')
    })
    expect(texts).toEqual(['a!a'])
    expect(lengths.at(-1)).toBe(3)
    mounted.render({ document })
    act(() => {
      commands.undo()
    })
    expect(texts).toEqual(['a!a'])
    expect(lengths.at(-1)).toBe(3)
    expect(mounted.controller.getEditor()).toBe(initial)
    mounted.dispose()
  })

  it('syncs state and last change after editor commands', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
    })

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })

    expect(mounted.controller.materializeFullText()).toBe('alpha!')
    expect(mounted.controller.getState()?.length).toBe(6)
    expect(mounted.controller.getLastChange()?.kind).toBe('edit')
    expect(viewText(mounted.controller)).toBe('alpha!')

    mounted.dispose()
  })

  it('does not materialize full text during store sync until text is read', () => {
    const diagnostics = collectDiagnostics()
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
    })
    diagnostics.length = 0

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })

    expect(textSnapshotReads(diagnostics)).toHaveLength(0)
    expect(mounted.controller.getTextSnapshot()?.length).toBe(6)
    expect(textSnapshotReads(diagnostics)).toHaveLength(0)
    expect(mounted.controller.materializeFullText()).toBe('alpha!')
    expect(textSnapshotReads(diagnostics)).toHaveLength(1)

    mounted.dispose()
  })

  it('never reads the whole text when store or view snapshots are spread or stringified', () => {
    const diagnostics = collectDiagnostics()
    const captured: {
      snapshot: ReactEditorStoreSnapshot | null
    } = { snapshot: null }
    const host = document.createElement('div')
    const root = createRoot(host)
    document.body.append(host)
    act(() => root.render(createElement(StoreProbeHarness, { captured })))
    const store = captured.snapshot
    if (!store) throw new Error('store probe did not render')
    diagnostics.length = 0

    const spread = { ...store, view: { ...store.snapshot } }
    JSON.stringify(store.snapshot)
    JSON.stringify(store.state)

    expect(spread.textSnapshot?.length).toBe(5)
    expect(fullTextReads(diagnostics)).toHaveLength(0)

    act(() => root.unmount())
    host.remove()
  })

  it('keeps useFullText current and stops reading once its subscriber unmounts', () => {
    const diagnostics = collectDiagnostics()
    let controller!: ReactEditorController
    const texts: string[] = []
    const host = document.createElement('div')
    const root = createRoot(host)
    document.body.append(host)
    const render = (withProbe: boolean): void =>
      act(() =>
        root.render(
          createElement(FullTextHarness, {
            withProbe,
            onController: (next: ReactEditorController) => {
              controller = next
            },
            onText: (text: string) => texts.push(text),
          }),
        ),
      )
    render(true)
    expect(texts.at(-1)).toBe('alpha')

    diagnostics.length = 0
    act(() => {
      controller.commands.edit({ from: 5, to: 5, text: '!' })
    })
    expect(texts.at(-1)).toBe('alpha!')
    expect(fullTextReads(diagnostics)).toHaveLength(1)

    render(false)
    diagnostics.length = 0
    act(() => {
      controller.commands.edit({ from: 6, to: 6, text: '?' })
    })
    expect(controller.materializeFullText()).toBe('alpha!?')
    expect(fullTextReads(diagnostics)).toHaveLength(1)

    act(() => root.unmount())
    host.remove()
  })

  it('syncs full view snapshots on selection updates', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
    })

    act(() =>
      mounted.controller.commands.setSelection(2, 2, {
        affinity: 'before',
        reveal: false,
      }),
    )

    expect(mounted.controller.getUpdateKind()).toBe('selection')
    expect(mounted.controller.getSnapshot()?.selections[0]).toMatchObject({
      affinity: 'before',
      anchorOffset: 2,
      headOffset: 2,
      startOffset: 2,
      endOffset: 2,
    })

    mounted.dispose()
  })

  it('syncs state cursor while dragging a mouse selection', () => {
    const cursors: (EditorCursor | null)[] = []
    let controller!: ReactEditorController
    const host = document.createElement('div')
    const root = createRoot(host)
    document.body.append(host)

    act(() => {
      root.render(
        createElement(DragCursorHarness, {
          onController: (nextController) => {
            controller = nextController
          },
          onCursor: (cursor) => cursors.push(cursor),
        }),
      )
    })

    try {
      const editor = editorElement(host)
      if (!editor) throw new Error('Missing editor element')

      mockEditorViewport(editor, 120, 40)
      act(() => {
        editor.dispatchEvent(
          new MouseEvent('mousedown', {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
            detail: 1,
          }),
        )
      })
      act(() => {
        document.dispatchEvent(
          new MouseEvent('mousemove', { cancelable: true, clientX: 30, clientY: 10 }),
        )
      })

      expect(cursors.at(-1)).toEqual({ column: 3, row: 0 })
      expect(controller.getSnapshot()?.selections[0]).toMatchObject({
        anchorOffset: 1,
        headOffset: 3,
      })
    } finally {
      act(() => {
        document.dispatchEvent(
          new MouseEvent('mouseup', { cancelable: true, clientX: 30, clientY: 10 }),
        )
        root.unmount()
      })
      host.remove()
    }
  })

  it('can update selection without revealing it through commands', () => {
    const text = Array.from({ length: 80 }, (_value, index) => `line ${index}`).join('\n')
    const mounted = mountReactEditor({
      document: { defaultText: text, documentId: 'long.txt' },
    })
    const editor = editorElement(mounted.host)
    expect(editor).not.toBeNull()
    mockEditorViewport(editor!, 80, 40, 2000)

    act(() => mounted.controller.commands.setSelection(0))
    editor!.scrollTop = 0
    act(() => mounted.controller.commands.setSelection(text.length, text.length, { reveal: false }))

    expect(mounted.controller.getState()?.cursor).toEqual({ row: 79, column: 7 })
    expect(editor!.scrollTop).toBe(0)

    mounted.dispose()
  })

  it('can skip React store snapshot sync for lightweight editor hosts', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
      storeSync: 'none',
    })

    expect(mounted.controller.getEditor()).not.toBeNull()
    expect(mounted.controller.materializeFullText()).toBe('alpha')
    expect(mounted.controller.getSnapshot()).toBeNull()

    act(() => mounted.controller.commands.setSelection(1, 4))
    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })

    expect(mounted.controller.materializeFullText()).toBe('alpha!')
    expect(mounted.controller.getState()?.length).toBe(6)
    expect(mounted.controller.getUpdateKind()).toBeNull()
    expect(mounted.controller.getSnapshot()).toBeNull()

    mounted.dispose()
  })

  it('can suspend and resume the store independently of the app plugin list', () => {
    const document = { defaultText: 'a' }
    const mounted = mountReactEditor({ document, storeSync: 'none' })
    try {
      const editor = mounted.controller.getEditor()!
      editor.update({ plugins: [] })
      mounted.render({ document, storeSync: 'full' })
      editor.insertText('b')
      expect(viewText(mounted.controller)).toBe('ab')
      mounted.render({ document, storeSync: 'none' })
      const paused = mounted.controller.getSnapshot()
      editor.insertText('c')
      expect(mounted.controller.getSnapshot()).toBe(paused)
      mounted.render({ document, storeSync: 'full' })
      editor.insertText('d')
      expect(mounted.controller.getEditor()).toBe(editor)
      expect(viewText(mounted.controller)).toBe('abcd')
    } finally {
      mounted.dispose()
    }
  })

  it('keeps local edits when defaultText changes and opens a new documentId', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
    })

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })
    mounted.render({
      document: { defaultText: 'server alpha', documentId: 'a.ts' },
    })

    expect(mounted.controller.materializeFullText()).toBe('alpha!')

    mounted.render({
      document: { defaultText: 'beta', documentId: 'b.ts' },
    })

    expect(mounted.controller.materializeFullText()).toBe('beta')
    expect(mounted.controller.getSnapshot()?.documentId).toBe('b.ts')

    mounted.dispose()
  })

  it('replaces uncontrolled text from outside through commands.setText', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
    })

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })
    act(() => mounted.controller.commands.setText('reloaded'))

    expect(mounted.controller.materializeFullText()).toBe('reloaded')

    mounted.dispose()
  })

  it.each(externalChanges)(
    'preserves edits from %s across unrelated controlled renders',
    (source) => {
      const onTextChange = vi.fn()
      const document = { documentId: 'a.ts', text: 'one' }
      const mounted = mountReactEditor({ document, onTextChange })
      try {
        const editor = mounted.controller.getEditor()!
        const sync = vi.spyOn(editor, 'syncText')
        act(() => appendOutsideBinding(editor, source))
        expect(editor.getText()).toBe('one shared')
        mounted.render({ document: { ...document }, fontSize: 19, onTextChange })
        expect(editor.getText()).toBe('one shared')
        expect(sync).not.toHaveBeenCalled()
        expect(onTextChange).not.toHaveBeenCalled()
        mounted.render({ document: { ...document, text: 'parent' }, onTextChange })
        expect(editor.getText()).toBe('parent')
        expect(onTextChange).not.toHaveBeenCalled()
      } finally {
        mounted.dispose()
      }
    },
  )

  it.each([true, false])(
    'preserves peer input across delayed replies (echo before next edit: %s)',
    (early) => {
      const onTextChange = vi.fn()
      const options = (text: string) => ({ document: { text, documentId: 'a' }, onTextChange })
      const mounted = mountReactEditor(options('one'))
      try {
        const editor = mounted.controller.getEditor()!
        act(() => {
          editor.insertText('!')
        })
        expect(onTextChange).toHaveBeenCalledExactlyOnceWith('one!')
        act(() => appendOutsideBinding(editor, 'peer'))
        mounted.render(options('one'))
        expect(editor.getText()).toBe('one! shared')
        if (early) mounted.render(options('one!'))
        expect(editor.getText()).toBe('one! shared')
        act(() => {
          editor.setSelection(4)
          editor.insertText('?')
        })
        expect(onTextChange).toHaveBeenLastCalledWith('one!? shared')
        mounted.render(options('one!'))
        expect(editor.getText()).toBe('one!? shared')
        act(() => {
          editor.insertText('#')
        })
        expect(onTextChange).toHaveBeenLastCalledWith('one!?# shared')
        mounted.render(options('one!? shared'))
        expect(editor.getText()).toBe('one!?# shared')
        mounted.render(options('one!?# shared'))
        act(() => {
          editor.insertText('x')
        })
        mounted.render(options('one!?# shared'))
        expect(editor.getText()).toBe('one!?# shared')
        mounted.render(options('one!'))
        expect(editor.getText()).toBe('one!')
        mounted.render(options('parent'))
        expect(editor.getText()).toBe('parent')
      } finally {
        mounted.dispose()
      }
    },
  )

  it('matches the first outstanding reply when typing returns to the same text', () => {
    const onTextChange = vi.fn()
    const options = (text: string) => ({ document: { text }, onTextChange })
    const mounted = mountReactEditor(options('one'))
    try {
      const editor = mounted.controller.getEditor()!
      act(() => void editor.insertText('!'))
      act(() => void editor.edit({ from: 3, to: 4, text: '' }))
      act(() => void editor.insertText('!'))
      expect(onTextChange.mock.calls).toEqual([['one!'], ['one'], ['one!']])
      act(() => appendOutsideBinding(editor, 'peer'))

      mounted.render(options('one!'))
      mounted.render(options('one!'))
      mounted.render(options('one'))
      expect(editor.getText()).toBe('one! shared')
      mounted.render(options('one!'))
      expect(editor.getText()).toBe('one! shared')
      mounted.render(options('one'))
      expect(editor.getText()).toBe('one')
    } finally {
      mounted.dispose()
    }
  })

  it('can reset to a still pending value by changing the document id', () => {
    const onTextChange = vi.fn()
    const options = (text: string, documentId = 'draft') => ({
      document: { text, documentId },
      onTextChange,
    })
    const mounted = mountReactEditor(options('one'))
    try {
      const editor = mounted.controller.getEditor()!
      act(() => void editor.insertText('!'))
      act(() => void editor.undo())
      act(() => void editor.redo())
      mounted.render(options('one!'))
      mounted.render(options('one'))
      expect(editor.getText()).toBe('one!')
      mounted.render(options('one', 'reset'))
      expect(editor.getText()).toBe('one')
      expect(onTextChange.mock.calls).toEqual([['one!'], ['one'], ['one!']])
    } finally {
      mounted.dispose()
    }
  })

  it('clears skipped replies when a parent accepts a later distinct value', () => {
    const options = (text: string) => ({ document: { text }, onTextChange: vi.fn() })
    const mounted = mountReactEditor(options('one'))
    try {
      const editor = mounted.controller.getEditor()!
      act(() => void editor.insertText('!'))
      act(() => void editor.undo())
      act(() => void editor.redo())
      mounted.render(options('one!'))
      act(() => void editor.insertText('?'))
      mounted.render(options('one!'))
      expect(editor.getText()).toBe('one!?')
      mounted.render(options('one!?'))
      expect(editor.getText()).toBe('one!?')
      mounted.render(options('one'))
      expect(editor.getText()).toBe('one')
    } finally {
      mounted.dispose()
    }
  })

  it('keeps an already pending edit through an unrelated render between replies', () => {
    const onTextChange = vi.fn()
    const options = (text: string, fontSize = 14) => ({
      document: { text },
      fontSize,
      onTextChange,
    })
    const mounted = mountReactEditor(options('one'))
    try {
      const editor = mounted.controller.getEditor()!
      act(() => void editor.insertText('a'))
      act(() => void editor.insertText('b'))
      mounted.render(options('onea'))
      expect(editor.getText()).toBe('oneab')
      mounted.render(options('onea', 18))
      expect(editor.getText()).toBe('oneab')
      act(() => appendOutsideBinding(editor, 'peer'))
      mounted.render(options('oneab', 18))
      expect(editor.getText()).toBe('oneab shared')
      expect(onTextChange.mock.calls).toEqual([['onea'], ['oneab']])
    } finally {
      mounted.dispose()
    }
  })

  it.each(['replace', 'switch'])('forgets outstanding proposals after a document %s', (action) => {
    const onTextChange = vi.fn()
    const options = (text: string, documentId = 'a') => ({
      document: { text, documentId },
      onTextChange,
    })
    const mounted = mountReactEditor(options('one'))
    try {
      const editor = mounted.controller.getEditor()!
      act(() => {
        editor.insertText('!')
      })
      act(() => appendOutsideBinding(editor, 'peer'))
      act(() => {
        editor.insertText('?')
      })
      const id = action === 'switch' ? 'b' : 'a'
      mounted.render(options('one.', id))
      expect(editor.getText()).toBe('one.')
      act(() => {
        editor.insertText('x')
      })
      mounted.render(options('one!', id))
      expect(editor.getText()).toBe('one!')
    } finally {
      mounted.dispose()
    }
  })

  it('retains remote text after a content-equivalent reconciliation', () => {
    const options = { document: { text: 'one', documentId: 'a' }, onTextChange: vi.fn() }
    const mounted = mountReactEditor(options)
    try {
      const editor = mounted.controller.getEditor()!
      act(() => appendOutsideBinding(editor, 'remote'))
      act(() => editor.reconcile(createPieceTableSnapshot('one shared'), [], { edits: [] }))
      mounted.render({ ...options, document: { ...options.document }, fontSize: 22 })
      expect(editor.getText()).toBe('one shared')
      expect(options.onTextChange).not.toHaveBeenCalled()
    } finally {
      mounted.dispose()
    }
  })

  it('a queued echo acknowledges only the peer edits included before composition', async () => {
    const onTextChange = vi.fn()
    const options = (text: string) => ({
      document: { text },
      inputRoute: 'textarea' as const,
      onTextChange,
    })
    const mounted = mountReactEditor(options('one'))
    try {
      const editor = mounted.controller.getEditor()!
      act(() => {
        editor.insertText('!')
        editor.setSelection(1)
      })
      const input = editor.getInputElement()
      startComposition(input)
      mounted.render(options('one!'))
      act(() => appendOutsideBinding(editor, 'peer'))
      await endComposition(input, '語')
      expect(onTextChange).toHaveBeenLastCalledWith('o語ne! shared')
      mounted.render(options('one!'))
      expect(editor.getText()).toBe('o語ne! shared')
    } finally {
      mounted.dispose()
    }
  })

  it('retains a peer change when a queued value matches the composition commit', async () => {
    let editor!: Editor
    const onTextChange = (text: string) => {
      if (text === 'one!') appendOutsideBinding(editor, 'peer')
    }
    const options = (text: string) => ({
      document: { text },
      inputRoute: 'textarea' as const,
      onTextChange,
    })
    const mounted = mountReactEditor(options('one'))
    try {
      editor = mounted.controller.getEditor()!
      const input = editor.getInputElement()
      startComposition(input)
      mounted.render(options('one!'))
      await endComposition(input, '!')
      expect(editor.getText()).toBe('one! shared')
      act(() => {
        editor.setSelection(4)
        editor.insertText('?')
      })
      mounted.render(options('one!'))
      expect(editor.getText()).toBe('one!? shared')
    } finally {
      mounted.dispose()
    }
  })

  it('does not roll back a peer while the next local proposal is waiting for React', () => {
    const onTextChange = vi.fn()
    const render = (text: string) => ({ document: { text }, onTextChange })
    const mounted = mountReactEditor(render('one'))
    try {
      const editor = mounted.controller.getEditor()!
      act(() => appendOutsideBinding(editor, 'peer'))
      act(() => {
        editor.setSelection(10)
        editor.insertText('!')
      })
      expect(onTextChange).toHaveBeenCalledExactlyOnceWith('one shared!')
      mounted.render(render('one'))
      expect(editor.getText()).toBe('one shared!')
      mounted.render(render('one shared!'))
      mounted.render(render('one'))
      expect(editor.getText()).toBe('one')
    } finally {
      mounted.dispose()
    }
  })

  it('allows a controlled parent to decline a local edit before any external change', () => {
    const options = { document: { text: 'one' }, onTextChange: vi.fn() }
    const mounted = mountReactEditor(options)
    try {
      act(() => {
        mounted.controller.commands.insertText('!')
      })
      mounted.render({ ...options, document: { ...options.document }, fontSize: 18 })
      expect(mounted.controller.materializeFullText()).toBe('one')
      expect(options.onTextChange).toHaveBeenCalledExactlyOnceWith('one!')
    } finally {
      mounted.dispose()
    }
  })

  it('applies a new controlled text as an edit without reopening', () => {
    const mounted = mountReactEditor({
      document: {
        documentId: 'generated:/a.ts',
        documentMode: 'static',
        languageId: 'typescript',
        text: 'alpha',
      },
    })
    const instance = mounted.controller.getEditor()
    expect(instance).not.toBeNull()
    const openSpy = vi.spyOn(instance as Editor, 'openDocument')
    const syncSpy = vi.spyOn(instance as Editor, 'syncText')

    mounted.render({
      document: {
        documentId: 'generated:/a.ts',
        documentMode: 'static',
        languageId: 'typescript',
        text: 'alpha beta',
      },
    })

    expect(openSpy).not.toHaveBeenCalled()
    expect(syncSpy).toHaveBeenCalledWith(
      'alpha beta',
      expect.objectContaining({
        documentMode: 'static',
        languageId: 'typescript',
      }),
    )
    expect(mounted.controller.materializeFullText()).toBe('alpha beta')
    expect(mounted.controller.getLastChange()?.kind).toBe('edit')
    expect(mounted.controller.getState()).toMatchObject({
      documentId: 'generated:/a.ts',
      documentMode: 'static',
    })

    mounted.dispose()
  })

  it('reports local edits through onTextChange and keeps document loads out of autosave', () => {
    const onTextChange = vi.fn()
    const mounted = mountReactEditor({
      document: { documentId: 'a.ts', text: 'alpha' },
      onTextChange,
    })

    mounted.render({ document: { documentId: 'a.ts', text: 'alpha beta' }, onTextChange })
    mounted.render({ document: { documentId: 'b.ts', defaultText: 'gamma' }, onTextChange })
    expect(onTextChange).not.toHaveBeenCalled()

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })
    expect(onTextChange).toHaveBeenCalledTimes(1)
    expect(onTextChange).toHaveBeenLastCalledWith('gamma!')

    act(() => mounted.controller.commands.setText('reloaded'))
    expect(onTextChange.mock.calls).toEqual([['gamma!']])
    act(() => {
      mounted.controller.commands.replaceText('revised')
    })
    expect(onTextChange.mock.calls).toEqual([['gamma!'], ['revised']])

    mounted.dispose()
  })

  it('round-trips controlled text through React state without re-applying it', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    let controller!: ReactEditorController
    let parentText = ''
    act(() =>
      root.render(
        createElement(ControlledTextHarness, {
          initialText: 'alpha',
          onController: (next) => {
            controller = next
          },
          onParentText: (text) => {
            parentText = text
          },
        }),
      ),
    )

    try {
      const syncSpy = vi.spyOn(controller.getEditor() as Editor, 'syncText')
      act(() => void controller.commands.edit({ from: 5, to: 5, text: '!' }))

      expect(parentText).toBe('alpha!')
      expect(controller.materializeFullText()).toBe('alpha!')
      expect(syncSpy).not.toHaveBeenCalled()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('applies a parent transformation of controlled text', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    let controller!: ReactEditorController
    act(() =>
      root.render(
        createElement(ControlledTextHarness, {
          initialText: 'alpha',
          transform: (text) => text.toUpperCase(),
          onController: (next) => {
            controller = next
          },
        }),
      ),
    )

    try {
      act(() => void controller.commands.edit({ from: 5, to: 5, text: '!' }))

      expect(controller.materializeFullText()).toBe('ALPHA!')
      act(() => controller.commands.setSelection(1))
      act(() => void controller.commands.insertText('x'))
      expect(controller.materializeFullText()).toBe('AXLPHA!')
      act(() => void controller.commands.insertText('y'))
      expect(controller.materializeFullText()).toBe('AXYLPHA!')
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('warns once when controlled text is edited without onTextChange', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const mounted = mountReactEditor({ document: { documentId: 'a.ts', text: 'alpha' } })

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })
    act(() => {
      mounted.controller.commands.edit({ from: 6, to: 6, text: '?' })
    })

    mounted.render({ document: { documentId: 'a.ts', text: 'alpha' } })
    expect(mounted.controller.materializeFullText()).toBe('alpha!?')
    mounted.render({ document: { documentId: 'a.ts', text: 'new' } })
    expect(mounted.controller.materializeFullText()).toBe('new')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('onTextChange')
    expect(warn.mock.calls[0]?.[0]).toContain('next different `text` value')

    mounted.dispose()
  })

  it('does not warn when uncontrolled text is edited', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const mounted = mountReactEditor({ document: { documentId: 'a.ts', defaultText: 'alpha' } })

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })

    expect(warn).not.toHaveBeenCalled()
    mounted.dispose()
  })

  it('reattaches cached document sessions with text and undo history intact', () => {
    const alphaSession = createDocumentSession('alpha')
    const betaSession = createDocumentSession('beta')
    const mounted = mountReactEditor({
      document: {
        documentId: 'a.ts',
        session: alphaSession,
      },
    })

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })

    expect(alphaSession.materializeFullText()).toBe('alpha!')
    expect(mounted.controller.getState()?.isDirty).toBe(true)

    mounted.render({
      document: {
        documentId: 'b.ts',
        session: betaSession,
      },
    })
    mounted.render({
      document: {
        documentId: 'a.ts',
        session: alphaSession,
      },
    })

    expect(mounted.controller.materializeFullText()).toBe('alpha!')
    expect(mounted.controller.getState()?.canUndo).toBe(true)

    act(() => {
      mounted.controller.commands.dispatchCommand('undo')
    })

    expect(mounted.controller.materializeFullText()).toBe('alpha')
    expect(mounted.controller.getState()?.isDirty).toBe(false)

    mounted.dispose()
  })

  it('keeps live document sessions attached across re-renders', () => {
    const session = createDocumentSession('alpha')
    const mounted = mountReactEditor({
      document: {
        documentId: 'a.ts',
        session,
      },
    })
    const instance = mounted.controller.getEditor()
    expect(instance).not.toBeNull()
    const attachSpy = vi.spyOn(instance as Editor, 'attachSession')

    mounted.render({
      document: {
        documentId: 'a.ts',
        session,
      },
    })

    expect(attachSpy).not.toHaveBeenCalled()
    expect(mounted.controller.materializeFullText()).toBe('alpha')

    mounted.dispose()
  })

  it('keeps live buffer sessions attached across buffer revision renders', () => {
    const buffer = createEditorTextBuffer('alpha')
    const view = createEditorViewSession(buffer)
    const mounted = mountReactEditor({
      document: {
        buffer,
        documentId: 'a.ts',
        view,
      },
    })
    const instance = mounted.controller.getEditor()
    expect(instance).not.toBeNull()
    const attachSpy = vi.spyOn(instance as Editor, 'attachSession')

    act(() => {
      mounted.controller.commands.edit({ from: 5, to: 5, text: '!' })
    })
    mounted.render({
      document: {
        buffer,
        documentId: 'a.ts',
        view,
      },
    })

    expect(attachSpy).not.toHaveBeenCalled()
    expect(mounted.controller.materializeFullText()).toBe('alpha!')

    mounted.dispose()
  })

  it('keeps the attached document when the prepared highlighter theme tag changes', () => {
    const buffer = createEditorTextBuffer('const value = 1')
    const view = createEditorViewSession(buffer)
    const document = {
      buffer,
      view,
      documentId: 'theme.ts',
      languageId: 'typescript',
    }
    const mounted = mountReactEditor({
      document: { ...document, highlighterConfigurationTag: ['dark'] },
    })
    const instance = mounted.controller.getEditor()
    expect(instance).not.toBeNull()
    if (!instance) return
    const attach = vi.spyOn(instance, 'attachSession')
    mounted.render({ document: { ...document, highlighterConfigurationTag: ['light'] } })
    expect(attach).not.toHaveBeenCalled()
    expect(mounted.controller.materializeFullText()).toBe('const value = 1')
    mounted.dispose()
  })

  it('restores live buffer view scroll position without a reactive scroll prop', () => {
    const buffer = createEditorTextBuffer('alpha')
    const view = createEditorViewSession(buffer)
    view.setScrollPosition({ top: 18, left: 3 })

    const mounted = mountReactEditor({
      document: {
        buffer,
        documentId: 'a.ts',
        view,
      },
    })

    expect(mounted.controller.getEditor()?.getScrollPosition()).toEqual({ top: 18, left: 3 })

    mounted.dispose()
  })

  it('applies targeted reactive options without recreating the editor', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
      hiddenCharacters: 'hidden',
      scrollPosition: { top: 0, left: 0 },
      selection: { anchor: 0, head: 0 },
      theme: { backgroundColor: '#111111' },
    })
    const instance = mounted.controller.getEditor()

    expect(instance).not.toBeNull()

    const hidden = vi.spyOn(descriptorFor('hiddenCharacters'), 'applyTo')
    mounted.render({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
      hiddenCharacters: 'show',
      scrollPosition: { top: 12, left: 4 },
      selection: { affinity: 'before', anchor: 1, head: 3 },
      theme: { backgroundColor: '#222222' },
    })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(editorElement(mounted.host)?.style.getPropertyValue('--editor-background')).toBe(
      '#222222',
    )
    expect(hidden).toHaveBeenCalledWith(instance, 'show')
    expect(mounted.controller.getSnapshot()?.selections[0]).toMatchObject({
      affinity: 'before',
      anchorOffset: 1,
      headOffset: 3,
    })
    expect(instance?.getScrollPosition()).toEqual({ top: 12, left: 4 })

    mounted.dispose()
  })

  it('applies selection and explicit scroll after attaching the replacement document', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'a', documentId: 'a.ts' },
      selection: { anchor: 0 },
      scrollPosition: { top: 0, left: 0 },
    })
    const instance = mounted.controller.getEditor()

    mounted.render({
      document: { defaultText: 'alpha\nbravo\ncharlie', documentId: 'b.ts' },
      selection: { anchor: 12, head: 14, revealOffset: 14 },
      scrollPosition: { top: 12, left: 4 },
      theme: { backgroundColor: '#112233' },
    })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(mounted.controller.getSnapshot()?.selections[0]).toMatchObject({
      anchorOffset: 12,
      headOffset: 14,
    })
    expect(instance?.getScrollPosition()).toEqual({ top: 12, left: 4 })
    mounted.dispose()
  })

  it('applies keymap changes without recreating the editor', () => {
    const mounted = mountReactEditor({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
      keymap: { packs: [] },
    })
    const instance = mounted.controller.getEditor()

    expect(instance).not.toBeNull()

    const setKeymapSpy = vi.spyOn(instance as Editor, 'setKeymap')
    const keymap = {
      packs: [],
      bindings: [],
    }

    mounted.render({
      document: { defaultText: 'alpha', documentId: 'a.ts' },
      keymap,
    })

    expect(mounted.controller.getEditor()).toBe(instance)
    expect(setKeymapSpy).toHaveBeenCalledWith(keymap)

    mounted.dispose()
  })

  it('retains explicit plugin lifecycle across rerenders and replaces changed instances', () => {
    const dispose = vi.fn()
    const activate = vi.fn(() => ({ dispose }))
    const plugin = { name: 'probe', activate }
    const nextActivate = vi.fn()
    const nextPlugin = { name: 'next', activate: nextActivate }
    const mounted = mountReactEditor({ plugins: [plugin] })

    try {
      expect(activate).toHaveBeenCalledTimes(1)
      mounted.render({ plugins: [plugin] })
      expect(activate).toHaveBeenCalledTimes(1)
      expect(dispose).not.toHaveBeenCalled()

      mounted.render({ plugins: [nextPlugin] })
      expect(dispose).toHaveBeenCalledTimes(1)
      expect(nextActivate).toHaveBeenCalledTimes(1)
    } finally {
      mounted.dispose()
    }
  })

  it('updates and clears the viewport language without reopening controlled text', () => {
    const highlight = vi.fn(() => null)
    const plugin: EditorPlugin = {
      activate: (context) => context.registerViewportHighlighter({ mode: 'standalone', highlight }),
    }
    const plugins = [plugin]
    const document = { text: 'value', languageId: 'typescript', filename: 'file.ts' }
    const rust = { languageId: 'rust', filename: 'lib.rs' }
    const python = { languageId: 'python', filename: 'app.py' }
    const mounted = mountReactEditor({
      document: { ...document, viewportHighlight: rust },
      plugins,
    })
    try {
      const editor = mounted.controller.getEditor()!
      const initial = editor.getTextSnapshot()
      expect(highlight).toHaveBeenLastCalledWith(expect.objectContaining(rust))
      mounted.render({ document: { ...document, viewportHighlight: python }, plugins })
      expect(highlight).toHaveBeenLastCalledWith(expect.objectContaining(python))
      expect(editor.getTextSnapshot()).toBe(initial)
      expect(editor.getState().languageId).toBe('typescript')
      mounted.render({
        document: { ...document, text: 'new value', viewportHighlight: rust },
        plugins,
      })
      expect(highlight).toHaveBeenLastCalledWith(expect.objectContaining(rust))
      mounted.render({ document: { ...document, text: 'new value' }, plugins })
      expect(highlight).toHaveBeenLastCalledWith(
        expect.objectContaining({ languageId: 'typescript', filename: 'file.ts' }),
      )
    } finally {
      mounted.dispose()
    }
  })

  it('reconciles inline plugin settings and equal-value document configuration in place', () => {
    const activate = vi.fn()
    const dispose = vi.fn()
    const reconfigure = vi.fn()
    const presentation = definePlugin<{ mode: 'source' | 'preview' }>({
      name: 'presentation',
      setup(scope, options) {
        activate()
        options.watch('mode', reconfigure)
        scope.onDispose(dispose)
      },
    })
    const onTextChange = vi.fn()
    const mounted = mountReactEditor({
      document: { text: 'alpha' },
      plugins: [presentation({ mode: 'source' })],
      onTextChange,
    })

    try {
      const instance = mounted.controller.getEditor()!
      const session = instance.getBufferSession()
      act(() => void instance.edit({ from: 5, to: 5, text: '!' }))
      act(() => instance.setSelection(2, 4, { reveal: false }))
      const selection = instance.getSelections()
      mounted.render({
        document: { text: 'alpha!', languageId: 'markdown' },
        plugins: [presentation({ mode: 'preview' })],
        onTextChange,
      })
      expect(instance.getBufferSession()).toBe(session)
      expect(instance.getSelections()).toEqual(selection)
      expect(instance.getState()).toMatchObject({ languageId: 'markdown', canUndo: true })
      expect(activate).toHaveBeenCalledTimes(1)
      expect(reconfigure.mock.calls).toEqual([['source'], ['preview']])
      expect(dispose).not.toHaveBeenCalled()
      expect(onTextChange.mock.calls).toEqual([['alpha!']])

      act(() => void instance.edit({ from: 6, to: 6, text: '?' }))
      mounted.render({ document: { text: 'alpha!', languageId: 'typescript' }, onTextChange })
      expect(instance.getBufferSession()).toBe(session)
      expect(instance.materializeFullText()).toBe('alpha!')
      expect(instance.getState().languageId).toBe('typescript')
      expect(dispose).toHaveBeenCalledTimes(1)
      expect(onTextChange.mock.calls).toEqual([['alpha!'], ['alpha!?']])
    } finally {
      mounted.dispose()
    }
  })

  it('exports a command facade that safely handles missing editor instances', () => {
    const mounted = mountReactEditor()
    const { controller } = mounted

    mounted.dispose()

    expect(controller.commands.dispatchCommand('selectAll')).toBe(false)
    expect(controller.commands.dispatchCommand('find')).toBe(false)
    expect(() => controller.commands.focus()).not.toThrow()
  })

  it('only rerenders selector subscribers whose selected value changes', () => {
    const renders = {
      text: 0,
      length: 0,
      selections: 0,
    }
    let controller!: ReactEditorController
    const host = document.createElement('div')
    const root = createRoot(host)
    document.body.append(host)

    act(() => {
      root.render(
        createElement(FineGrainedHarness, {
          onController: (nextController) => {
            controller = nextController
          },
          renders,
        }),
      )
    })

    const mountedRenders = { ...renders }

    act(() => controller.commands.setSelection(1, 4))

    expect(renders.text).toBe(mountedRenders.text)
    expect(renders.length).toBe(mountedRenders.length)
    expect(renders.selections).toBe(mountedRenders.selections + 1)

    const selectionRenders = { ...renders }

    act(() => {
      controller.commands.edit({ from: 5, to: 5, text: '!' })
    })

    expect(renders.text).toBe(selectionRenders.text + 1)
    expect(renders.length).toBe(selectionRenders.length + 1)
    expect(renders.selections).toBe(selectionRenders.selections)

    act(() => root.unmount())
    host.remove()
  })
})

function ReactEditorHarness({
  options,
  onController,
}: {
  readonly options: ReactEditorOptions
  readonly onController: (controller: ReactEditorController) => void
}): ReactElement {
  const controller = useEditor(options)

  useLayoutEffect(() => {
    onController(controller)
  }, [controller, onController])

  return createElement('div', { ref: controller.ref })
}

function ControlledTextHarness({
  initialText,
  transform = (text) => text,
  onController,
  onParentText = () => undefined,
}: {
  readonly initialText: string
  readonly transform?: (text: string) => string
  readonly onController: (controller: ReactEditorController) => void
  readonly onParentText?: (text: string) => void
}): ReactElement {
  const [text, setText] = useState(initialText)
  const controller = useEditor({
    document: { documentId: 'a.ts', text },
    onTextChange: (next) => setText(transform(next)),
  })
  const { ref } = controller

  useLayoutEffect(() => {
    onController(controller)
    onParentText(text)
  }, [controller, onController, onParentText, text])

  return createElement('div', { ref })
}

function MovingHostHarness({
  attached,
  hostKey,
  onController,
}: {
  readonly attached: boolean
  readonly hostKey: number
  readonly onController: (controller: ReactEditorController) => void
}): ReactElement | null {
  const controller = useEditor({ document: { defaultText: 'alpha', documentId: 'a.ts' } })

  useLayoutEffect(() => {
    onController(controller)
  }, [controller, onController])

  if (!attached) return null
  return createElement('div', { key: hostKey, ref: controller.ref, 'data-host': String(hostKey) })
}

function FineGrainedHarness({
  onController,
  renders,
}: {
  readonly onController: (controller: ReactEditorController) => void
  readonly renders: {
    text: number
    length: number
    selections: number
  }
}): ReactElement {
  const controller = useEditor({
    document: { defaultText: 'alpha', documentId: 'a.ts' },
  })

  useLayoutEffect(() => {
    onController(controller)
  }, [controller, onController])

  return createElement(
    'div',
    null,
    createElement('div', { ref: controller.ref }),
    createElement(TextProbe, { controller, renders }),
    createElement(LengthProbe, { controller, renders }),
    createElement(SelectionProbe, { controller, renders }),
  )
}

function DragCursorHarness({
  onController,
  onCursor,
}: {
  readonly onController: (controller: ReactEditorController) => void
  readonly onCursor: (cursor: EditorCursor | null) => void
}): ReactElement {
  const controller = useEditor({
    document: { defaultText: 'abcdef', documentId: 'a.ts' },
  })

  useLayoutEffect(() => {
    onController(controller)
  }, [controller, onController])

  return createElement(
    'div',
    null,
    createElement('div', { ref: controller.ref }),
    createElement(CursorProbe, { controller, onCursor }),
  )
}

function CursorProbe({
  controller,
  onCursor,
}: {
  readonly controller: ReactEditorController
  readonly onCursor: (cursor: EditorCursor | null) => void
}): null {
  const cursor = useEditorSelector(
    controller,
    (snapshot) => snapshot.state?.cursor ?? null,
    cursorsEqual,
  )

  useLayoutEffect(() => {
    onCursor(cursor)
  }, [cursor, onCursor])

  return null
}

function StoreProbeHarness({
  captured,
}: {
  readonly captured: {
    snapshot: ReactEditorStoreSnapshot | null
  }
}): ReactElement {
  const controller = useEditor({ document: { defaultText: 'alpha', documentId: 'a.ts' } })
  // oxlint-disable-next-line oxc-react-compiler/immutability -- the harness records what the hook returned during render
  captured.snapshot = useEditorSelector(controller, (snapshot) => snapshot)
  return createElement('div', { ref: controller.ref })
}

function FullTextHarness({
  withProbe,
  onController,
  onText,
}: {
  readonly withProbe: boolean
  readonly onController: (controller: ReactEditorController) => void
  readonly onText: (text: string) => void
}): ReactElement {
  const controller = useEditor({ document: { defaultText: 'alpha', documentId: 'a.ts' } })

  useLayoutEffect(() => {
    onController(controller)
  }, [controller, onController])

  return createElement(
    'div',
    null,
    createElement('div', { ref: controller.ref }),
    withProbe ? createElement(FullTextProbe, { controller, onText }) : null,
  )
}

function FullTextProbe({
  controller,
  onText,
}: {
  readonly controller: ReactEditorController
  readonly onText: (text: string) => void
}): null {
  const text = controller.useFullText()
  useLayoutEffect(() => {
    onText(text)
  }, [text, onText])
  return null
}

function viewText(controller: ReactEditorController): string | undefined {
  const source = controller.getSnapshot()?.textSnapshot
  return source?.readRange(0, source.length)
}

function TextProbe({
  controller,
  renders,
}: {
  readonly controller: ReactEditorController
  readonly renders: {
    text: number
  }
}): null {
  renders.text += 1
  const text = controller.useFullText()
  void text
  return null
}

function LengthProbe({
  controller,
  renders,
}: {
  readonly controller: ReactEditorController
  readonly renders: {
    length: number
  }
}): null {
  // oxlint-disable-next-line oxc-react-compiler/immutability -- the harness records what the hook returned during render
  renders.length += 1
  const length = useEditorSelector(controller, (snapshot) => snapshot.state?.length ?? 0)
  void length
  return null
}

function SelectionProbe({
  controller,
  renders,
}: {
  readonly controller: ReactEditorController
  readonly renders: {
    selections: number
  }
}): null {
  // oxlint-disable-next-line oxc-react-compiler/immutability -- the harness records what the hook returned during render
  renders.selections += 1
  const selections = useEditorSelector(
    controller,
    (snapshot) => snapshot.snapshot?.selections ?? EMPTY_SELECTIONS,
    selectionsEqual,
  )
  void selections
  return null
}

function expectPendingSelection(
  mounted: MountedEditor,
  document: { documentId: string; defaultText: string },
  selection: { anchor: number; head: number },
  state: 'empty' | 'provisional',
) {
  try {
    const editor = mounted.controller.getEditor()!
    expect(editor.getPresentationState()).toBe(state)
    expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 0 }])
    mounted.render({ documentKey: document.documentId, document, selection })
    expect(mounted.controller.getEditor()).toBe(editor)
    expect(editor.getSelections()).toMatchObject([{ anchorOffset: 1, headOffset: 3 }])
  } finally {
    mounted.dispose()
  }
}

function mountReactEditor(options: ReactEditorOptions = {}, strict = false): MountedEditor {
  let controller!: ReactEditorController
  const host = document.createElement('div')
  const root = createRoot(host)
  document.body.append(host)

  const render = (nextOptions: ReactEditorOptions): void => {
    act(() => {
      const harness = createElement(ReactEditorHarness, {
        options: nextOptions,
        onController: (nextController) => {
          controller = nextController
        },
      })
      root.render(strict ? createElement(StrictMode, null, harness) : harness)
    })
  }

  render(options)

  return {
    get controller() {
      return controller
    },
    host,
    render,
    dispose: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}

async function flushInitialPaintCallbacks(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve))
}

const paintSnapshots = createPaintSnapshotPlugin()
const withPaintSnapshots = (options: ReactEditorOptions): ReactEditorOptions => ({
  ...options,
  plugins: (options.plugins ?? []).concat([paintSnapshots]),
})

/** Mounts with the paint snapshot plugin added to every render, unless `paint` is false. */
function mountSnapshotEditor(options: ReactEditorOptions, paint = true): MountedEditor {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(80)
  // Paint admission compares the outer box, which happy-dom otherwise reports as 0 by 0.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(320)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(80)
  const withPaint = paint ? withPaintSnapshots : (next: ReactEditorOptions) => next
  const inner = mountReactEditor(withPaint(options))
  const mounted: MountedEditor = {
    controller: inner.controller,
    host: inner.host,
    render: (next) => inner.render(withPaint(next)),
    dispose: () => inner.dispose(),
  }
  const editor = mounted.controller.getEditor()
  const view: unknown = editor && Reflect.get(editor, 'view')
  if (
    view &&
    typeof view === 'object' &&
    'setScrollMetrics' in view &&
    typeof view.setScrollMetrics === 'function'
  ) {
    const measure = view.setScrollMetrics.bind(view)
    act(() => {
      measure(0, 80, 320)
    })
  }
  return mounted
}

function captureSavedPaint(text: string, options: ReactEditorOptions = {}): string {
  const mounted = mountSnapshotEditor({
    ...options,
    documentKey: 'a.ts',
    document: { defaultText: text, documentId: 'a.ts' },
  })
  const capture = mounted.controller.getEditor()?.captureSnapshot()
  mounted.dispose()
  expect(capture).not.toBeNull()
  expect(capture?.paint).toBeTypeOf('string')
  return capture?.paint ?? ''
}

function delayedHighlighter() {
  let resolve!: (result: EditorHighlightResult) => void
  const completion = new Promise<EditorHighlightResult>((complete) => {
    resolve = complete
  })
  const session = {
    analyze: (_read: DocumentRead, signal: AbortSignal) => waitForDocumentWork(completion, signal),
    dispose: () => undefined,
  }
  const plugin: EditorPlugin = {
    activate: (context) =>
      context.registerHighlighter(
        {
          operation: createEditorHighlighterOperation(() => session),
        },
        createEditorSyntaxController,
      ),
  }

  return {
    plugin,
    release: async () => {
      resolve({ tokens: EditorTokenStore.empty() })
      await completion
    },
  }
}

function editorElement(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>('.editor')
}

function cursorsEqual(left: EditorCursor | null, right: EditorCursor | null): boolean {
  if (left === right) return true
  if (!left || !right) return false

  return left.column === right.column && left.row === right.row
}

function selectionsEqual(
  current: readonly EditorResolvedSelection[],
  next: readonly EditorResolvedSelection[],
): boolean {
  if (current.length !== next.length) return false

  return current.every((selection, index) => {
    const nextSelection = next[index]
    if (!nextSelection) return false

    return (
      selection.anchorOffset === nextSelection.anchorOffset &&
      selection.headOffset === nextSelection.headOffset &&
      selection.startOffset === nextSelection.startOffset &&
      selection.endOffset === nextSelection.endOffset
    )
  })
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

function textSnapshotReads(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.name === 'textSnapshot.materializeFullText')
}

function moveToStart(editor: Editor): void {
  editor.setSelection(1)
  editor.setSelection(0)
}

function typeAndEcho(mounted: MountedEditor, options: ReactEditorOptions, keys: string): void {
  const editor = mounted.controller.getEditor()!
  for (const key of keys) {
    editor.getInputElement().dispatchEvent(insertTextEvent(key))
    const suffix = key === 'x' ? '!' : ''
    mounted.render({ ...options, document: { text: editor.materializeFullText() + suffix } })
  }
}
