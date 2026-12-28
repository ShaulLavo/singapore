import { descriptorFor } from '../../editor/test/factories/optionDescriptor'
import {
  EDITOR_OPTION_DESCRIPTORS,
  type EditorControlledOptionName,
  Editor,
  type EditorScrollPosition,
} from '@singapore-editor/dom'

import type { EditorTheme } from '@singapore-editor/core'
import { createReaction, createRoot, createSignal, getListener, type Accessor } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createEditor,
  type SolidEditorController,
  type SolidEditorOptions,
  type SolidEditorSelection,
} from '../src'

class MockHighlight extends Set<Range> {}

type MountedEditor = {
  readonly controller: SolidEditorController
  dispose(): void
}

type OptionSample = {
  readonly initial: unknown
  readonly next: unknown
  readonly normalized?: unknown
}

const DOCUMENT = { defaultText: 'alpha beta', documentId: 'a.ts' }

// The registry supplies the list of controls. The host inputs and expected values stay
// independent of the validators so an accidental coercion fails here.
const OPTION_SAMPLES: Record<EditorControlledOptionName, OptionSample> = {
  inputKind: { initial: 'code', next: 'prose' },
  wordWrapBreak: {
    initial: 'character',
    next: 'word',
  },
  ariaLabel: { initial: 'Notes', next: 'Draft' },
  detectIndentation: {
    initial: true,
    next: false,
  },
  editability: {
    initial: 'editable',
    next: 'readonly',
  },
  fontFamily: {
    initial: 'monospace',
    next: 'JetBrains Mono, monospace',
  },
  folding: { initial: true, next: false },
  fontSize: { initial: 12, next: 15 },
  gutterLeadingInset: { initial: 0, next: 12 },
  gutterScroll: {
    initial: 'fixed',
    next: 'content',
  },
  hiddenCharacters: {
    initial: 'show-on-selection',
    next: 'hidden',
  },
  keymap: {
    initial: {},
    next: { packs: [] },
  },
  lineHeight: { initial: 18, next: 36 },
  rangeDecorations: {
    initial: [],
    next: [{ start: 2, end: 5, className: 'sample' }],
  },
  rowGap: { initial: 1, next: 9 },
  height: {
    initial: 'container',
    next: 'content',
    normalized: { height: 'content' },
  },
  scrollPosition: {
    initial: { top: 3, left: 1 },
    next: { top: 30, left: 7 },
  },
  selection: {
    initial: { anchor: 0, head: 0 },
    next: { affinity: 'before', anchor: 2, head: 5 },
  },
  suspiciousCharacters: {
    initial: { ambiguous: true, invisible: true },
    next: { ambiguous: false, invisible: true },
    normalized: { ambiguous: false, allowedCodePoints: [], allowedLocales: [], invisible: true },
  },
  tabMovesFocus: {
    initial: false,
    next: true,
  },
  tabSize: { initial: 2, next: 8 },
  theme: {
    initial: { backgroundColor: '#101010' },
    next: { backgroundColor: '#303030' },
  },
  wordWrap: { initial: false, next: true },
}

beforeEach(() => {
  // @ts-expect-error happy-dom does not provide Highlight.
  globalThis.Highlight = MockHighlight
})

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(globalThis, 'Highlight')
})

describe('controlled options', () => {
  it('tracks accessible name and readOnly signals on the same view', async () => {
    const [readOnly, setReadOnly] = createSignal(true)
    const [label, setLabel] = createSignal('Original')
    const mounted = mountInRoot(() =>
      createEditor({ document: DOCUMENT, ariaLabel: label, readOnly }),
    )
    const instance = mounted.controller.editor()!
    expect(instance.getInputElement().getAttribute('aria-label')).toBe('Original')
    expect(instance.getState().editability).toBe('readonly')
    setReadOnly(false)
    setLabel('Draft')
    await flushEffects()
    expect(mounted.controller.editor()).toBe(instance)
    expect(instance.getInputElement().getAttribute('aria-label')).toBe('Draft')
    expect(instance.getState().editability).toBe('editable')
    mounted.dispose()
  })

  it('tracks the maxHeight accessor while explicit height takes precedence over the old alias', async () => {
    const [maxHeight, setMaxHeight] = createSignal(120)
    const mounted = mountInRoot(() =>
      createEditor({
        document: DOCUMENT,
        height: () => 'content',
        maxHeight,
        scrollMode: () => 'static',
      }),
    )
    const instance = mounted.controller.editor()!
    const sizing = vi.spyOn(descriptorFor('height'), 'applyTo')

    setMaxHeight(200)
    await flushEffects()

    expect(sizing.mock.calls).toEqual([[instance, { height: 'content', maxHeight: 200 }]])
    mounted.dispose()
  })

  for (const descriptor of EDITOR_OPTION_DESCRIPTORS) {
    it(`applies a changed ${descriptor.name} to the mounted editor`, async () => {
      const sample = OPTION_SAMPLES[descriptor.name]
      let setValue!: (value: unknown) => void
      const mounted = mountInRoot(() => {
        const [value, nextValue] = createSignal<unknown>(sample.initial)
        setValue = (next) => nextValue(() => next)
        return createEditor(optionsWith(descriptor.name, value))
      })
      const instance = mounted.controller.editor()
      expect(instance).not.toBeNull()
      const spy = vi.spyOn(descriptor, 'applyTo')

      setValue(sample.next)
      await flushEffects()

      expect(mounted.controller.editor()).toBe(instance)
      expect(spy).toHaveBeenCalledWith(instance, sample.normalized ?? sample.next)

      mounted.dispose()
    })
  }

  // Deliberately uncast: the loop above reaches every option through a computed key, which types
  // as nothing in particular, so an option this type never re-declared as a reactive value still
  // passes it. Written out by name, an option left with its plain editor type stops compiling —
  // and a host that works around that by passing a plain value gets an effect with nothing to
  // track, so the option is applied once at mount and never again.
  it('accepts an accessor for every option, including those the editor types as plain values', async () => {
    const [wordWrap, setWordWrap] = createSignal(false)
    const mounted = mountInRoot(() =>
      createEditor({
        document: () => DOCUMENT,
        fontFamily: () => OPTION_SAMPLES.fontFamily.initial as string,
        fontSize: () => OPTION_SAMPLES.fontSize.initial as number,
        lineHeight: () => OPTION_SAMPLES.lineHeight.initial as number,
        suspiciousCharacters: () => ({ ambiguous: true, invisible: true }),
        tabMovesFocus: () => false,
        tabSize: () => OPTION_SAMPLES.tabSize.initial as number,
        wordWrap,
      }),
    )
    await flushEffects()
    const instance = mounted.controller.editor()
    expect(instance).not.toBeNull()
    expect(instance?.isWordWrapEnabled()).toBe(false)

    setWordWrap(true)
    await flushEffects()

    expect(instance?.isWordWrapEnabled()).toBe(true)

    mounted.dispose()
  })

  it('applies every option again to the editor a second mount creates', async () => {
    const selection = OPTION_SAMPLES.selection
    const scrollPosition = OPTION_SAMPLES.scrollPosition
    const mounted = mountInRoot(() =>
      createEditor({
        document: () => DOCUMENT,
        selection: () => selection.next as SolidEditorSelection,
        scrollPosition: () => scrollPosition.next as EditorScrollPosition,
      }),
    )
    await flushEffects()
    const first = mounted.controller.editor()
    expect(first).not.toBeNull()
    const selectionSpy = vi.spyOn(Editor.prototype, 'setSelection')
    const scrollSpy = vi.spyOn(Editor.prototype, 'setScrollPosition')

    mounted.controller.ref(document.createElement('div'))
    await flushEffects()

    expect(mounted.controller.editor()).not.toBe(first)
    expect(selectionSpy).toHaveBeenCalledWith(2, 5, {
      affinity: 'before',
      reveal: undefined,
      revealBlock: undefined,
      revealOffset: undefined,
    })
    expect(mounted.controller.editor()?.getSelections()).toMatchObject([
      { anchorOffset: 2, headOffset: 5 },
    ])
    expect(scrollSpy).toHaveBeenCalledWith(scrollPosition.next)

    mounted.dispose()
  })

  it('leaves the sources of the other options unread when one option changes', async () => {
    let rowGapReads = 0
    const rowGap: Accessor<number> = () => {
      rowGapReads += 1
      return OPTION_SAMPLES.rowGap.next as number
    }
    const [theme, setTheme] = createSignal<EditorTheme>(OPTION_SAMPLES.theme.initial as EditorTheme)
    const mounted = mountInRoot(() => createEditor({ document: () => DOCUMENT, rowGap, theme }))
    await flushEffects()
    const readsBeforeThemeChange = rowGapReads

    setTheme(() => OPTION_SAMPLES.theme.next as EditorTheme)
    await flushEffects()

    expect(rowGapReads).toBe(readsBeforeThemeChange)

    mounted.dispose()
  })

  // A host is free to mount from inside a computation. Reading the constructor options there would
  // subscribe that computation to them, and the next change to any of them would tear the editor
  // down and build a new one instead of updating the live one.
  it('reads the constructor options without subscribing the caller to them', () => {
    let listenerAtFirstRead: unknown = 'unread'
    const rowGap: Accessor<number> = () => {
      if (listenerAtFirstRead === 'unread') listenerAtFirstRead = getListener()
      return OPTION_SAMPLES.rowGap.next as number
    }
    let controller!: SolidEditorController
    let disposeRoot!: () => void

    createRoot((dispose) => {
      disposeRoot = dispose
      controller = createEditor({ document: () => DOCUMENT, rowGap })
      createReaction(() => undefined)(() => {
        controller.ref(document.createElement('div'))
      })
    })

    expect(listenerAtFirstRead).toBeNull()

    controller.dispose()
    disposeRoot()
  })
})

function optionsWith(
  name: EditorControlledOptionName,
  value: Accessor<unknown>,
): SolidEditorOptions {
  return { document: () => DOCUMENT, [name]: value }
}

function mountInRoot(create: () => SolidEditorController): MountedEditor {
  let controller!: SolidEditorController
  let disposeRoot!: () => void
  const host = document.createElement('div')

  createRoot((dispose) => {
    disposeRoot = dispose
    controller = create()
    controller.ref(host)
  })

  return {
    controller,
    dispose: disposeRoot,
  }
}

function flushEffects(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
