import { descriptorFor } from '../../editor/test/factories/optionDescriptor'
import {
  EDITOR_OPTION_DESCRIPTORS,
  type EditorControlledOptionName,
  Editor,
} from '@singapore-editor/dom'

import { act, createElement, useLayoutEffect, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditor, type ReactEditorController, type ReactEditorOptions } from '../src'

class MockHighlight extends Set<Range> {}

type MountedEditor = {
  readonly controller: ReactEditorController
  render(options: ReactEditorOptions): void
  remountHost(): void
  dispose(): void
}

type ActEnvironment = typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean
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
  folding: { initial: true, next: false },
  editability: {
    initial: 'editable',
    next: 'readonly',
  },
  fontFamily: {
    initial: 'monospace',
    next: 'JetBrains Mono, monospace',
  },
  fontSize: { initial: 13, next: 16 },
  gutterLeadingInset: { initial: 4, next: 12 },
  gutterScroll: {
    initial: 'fixed',
    next: 'content',
  },
  hiddenCharacters: {
    initial: 'hidden',
    next: 'show',
  },
  keymap: {
    initial: { packs: [] },
    next: { packs: [], bindings: [] },
  },
  lineHeight: { initial: 20, next: 34 },
  rangeDecorations: {
    initial: [],
    next: [{ start: 0, end: 3, className: 'sample' }],
  },
  rowGap: { initial: 0, next: 6 },
  height: {
    initial: 'container',
    next: 'content',
    normalized: { height: 'content' },
  },
  scrollPosition: {
    initial: { top: 0, left: 0 },
    next: { top: 12, left: 4 },
  },
  selection: {
    initial: { anchor: 0, head: 0 },
    next: { affinity: 'before', anchor: 1, head: 3 },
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
    initial: { backgroundColor: '#111111' },
    next: { backgroundColor: '#222222' },
  },
  wordWrap: { initial: true, next: false },
}

beforeEach(() => {
  ;(globalThis as ActEnvironment).IS_REACT_ACT_ENVIRONMENT = true
  // @ts-expect-error happy-dom does not provide Highlight.
  globalThis.Highlight = MockHighlight
})

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(globalThis, 'Highlight')
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  document.body.replaceChildren()
})

describe('controlled options', () => {
  it('tracks the accessible name and readOnly preference on the same view', () => {
    const mounted = mountReactEditor({ document: DOCUMENT, ariaLabel: 'Original', readOnly: true })
    const instance = mounted.controller.getEditor()!
    expect(instance.getInputElement().getAttribute('aria-label')).toBe('Original')
    expect(instance.getState().editability).toBe('readonly')
    mounted.render({ document: DOCUMENT, ariaLabel: 'Draft', readOnly: false })
    expect(mounted.controller.getEditor()).toBe(instance)
    expect(instance.getInputElement().getAttribute('aria-label')).toBe('Draft')
    expect(instance.getState().editability).toBe('editable')
    mounted.render({ document: DOCUMENT, readOnly: true })
    expect(instance.getInputElement().getAttribute('aria-label')).toBe('Editor input')
    expect(instance.getState().editability).toBe('readonly')
    mounted.render({ document: DOCUMENT })
    expect(instance.getState().editability).toBe('editable')
    mounted.dispose()
  })

  it('applies height and maxHeight together, using the old alias when height is omitted', () => {
    const mounted = mountReactEditor({
      document: DOCUMENT,
      height: 'container',
      scrollMode: 'content',
    })
    const instance = mounted.controller.getEditor()!
    const sizing = vi.spyOn(descriptorFor('height'), 'applyTo')

    mounted.render({ document: DOCUMENT, height: 'content', maxHeight: 160, scrollMode: 'static' })
    mounted.render({ document: DOCUMENT, height: 'content', maxHeight: 240, scrollMode: 'static' })
    mounted.render({ document: DOCUMENT, maxHeight: 240, scrollMode: 'content' })
    mounted.render({ document: DOCUMENT, scrollMode: 'static' })

    expect(sizing.mock.calls).toEqual([
      [instance, { height: 'content', maxHeight: 160 }],
      [instance, { height: 'content', maxHeight: 240 }],
      [instance, { height: 'container' }],
    ])
    mounted.dispose()
  })

  for (const descriptor of EDITOR_OPTION_DESCRIPTORS) {
    it(`applies a changed ${descriptor.name} to the mounted editor`, () => {
      const sample = OPTION_SAMPLES[descriptor.name]
      const mounted = mountReactEditor(optionsWith(descriptor.name, sample.initial))
      const instance = mounted.controller.getEditor()
      expect(instance).not.toBeNull()
      const spy = vi.spyOn(descriptor, 'applyTo')

      mounted.render(optionsWith(descriptor.name, sample.next))

      expect(mounted.controller.getEditor()).toBe(instance)
      expect(spy).toHaveBeenCalledWith(instance, sample.normalized ?? sample.next)

      mounted.dispose()
    })
  }

  // A host element that unmounts and remounts keeps the same controller, so the tracker that
  // suppresses redundant setter calls has to forget the editor that went away with it.
  it('applies every option again to the editor a host remount creates', () => {
    const selection = OPTION_SAMPLES.selection
    const scrollPosition = OPTION_SAMPLES.scrollPosition
    const mounted = mountReactEditor({
      document: DOCUMENT,
      selection: selection.next,
      scrollPosition: scrollPosition.next,
    } as ReactEditorOptions)
    const first = mounted.controller.getEditor()
    expect(first).not.toBeNull()
    const selectionSpy = vi.spyOn(Editor.prototype, 'setSelection')
    const scrollSpy = vi.spyOn(Editor.prototype, 'setScrollPosition')

    mounted.remountHost()

    expect(mounted.controller.getEditor()).not.toBe(first)
    expect(selectionSpy).toHaveBeenCalledWith(1, 3, {
      affinity: 'before',
      reveal: undefined,
      revealBlock: undefined,
      revealOffset: undefined,
    })
    expect(scrollSpy).toHaveBeenCalledWith(scrollPosition.next)

    mounted.dispose()
  })

  it('leaves an unchanged selection and scroll position alone across renders', () => {
    const mounted = mountReactEditor({
      document: DOCUMENT,
      scrollPosition: { top: 12, left: 4 },
      selection: { anchor: 1, head: 3 },
    })
    const instance = mounted.controller.getEditor()
    expect(instance).not.toBeNull()
    const selectionSpy = vi.spyOn(instance as Editor, 'setSelection')
    const scrollSpy = vi.spyOn(instance as Editor, 'setScrollPosition')

    mounted.render({
      document: DOCUMENT,
      scrollPosition: { top: 12, left: 4 },
      selection: { anchor: 1, head: 3 },
    })

    expect(selectionSpy).not.toHaveBeenCalled()
    expect(scrollSpy).not.toHaveBeenCalled()

    mounted.dispose()
  })

  it('hands the flush gutter back when the host stops passing an inset', () => {
    const mounted = mountReactEditor(optionsWith('gutterLeadingInset', 12))
    const instance = mounted.controller.getEditor()
    expect(instance).not.toBeNull()
    const spy = vi.spyOn(descriptorFor('gutterLeadingInset'), 'applyTo')

    mounted.render({ document: DOCUMENT })

    expect(spy.mock.calls).toEqual([[instance, 0]])

    mounted.dispose()
  })

  it('coerces input the editor cannot use to the descriptor default', () => {
    const rowGap = descriptorFor('rowGap')
    const height = descriptorFor('height')
    const selection = descriptorFor('selection')

    expect(rowGap.validate(Number.NaN)).toBe(rowGap.defaultValue)
    expect(rowGap.validate(-4)).toBe(rowGap.defaultValue)
    const inset = descriptorFor('gutterLeadingInset')
    expect(inset.validate(Number.NaN)).toBe(inset.defaultValue)
    expect(inset.validate(-12)).toBe(inset.defaultValue)
    expect(inset.validate(11.2)).toBe(12)
    expect(height.validate('sideways')).toEqual(height.defaultValue)
    expect(selection.validate({ anchor: 'first' })).toBe(selection.defaultValue)
  })
})

function optionsWith(name: EditorControlledOptionName, value: unknown): ReactEditorOptions {
  return { document: DOCUMENT, [name]: value } as ReactEditorOptions
}

function ReactEditorHarness({
  options,
  hostKey,
  onController,
}: {
  readonly options: ReactEditorOptions
  readonly hostKey: number
  readonly onController: (controller: ReactEditorController) => void
}): ReactElement {
  const controller = useEditor(options)

  useLayoutEffect(() => {
    onController(controller)
  }, [controller, onController])

  return createElement('div', { key: hostKey, ref: controller.ref })
}

function mountReactEditor(options: ReactEditorOptions): MountedEditor {
  let controller!: ReactEditorController
  let currentOptions = options
  let hostKey = 0
  const host = document.createElement('div')
  const root = createRoot(host)
  document.body.append(host)

  const commit = (): void => {
    act(() => {
      root.render(
        createElement(ReactEditorHarness, {
          options: currentOptions,
          hostKey,
          onController: (nextController) => {
            controller = nextController
          },
        }),
      )
    })
  }

  const render = (nextOptions: ReactEditorOptions): void => {
    currentOptions = nextOptions
    commit()
  }

  commit()

  return {
    get controller() {
      return controller
    },
    render,
    // A new key throws away the host element, which is what a host does when the editor moves in
    // the tree; the controller and its option tracker outlive it.
    remountHost: () => {
      hostKey += 1
      commit()
    },
    dispose: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}
