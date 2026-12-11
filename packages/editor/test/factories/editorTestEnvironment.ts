import { afterEach, beforeEach, vi } from 'vitest'
import type { Editor, EditorOptions } from '../../src/editor'
import { setHighlightRegistry } from '../../src/public/testing'
import { createVisibleEditor } from './visibleEditor'

/**
 * Sets up each test in the file for editors under happy-dom: a stub CSS `Highlight` and highlight
 * registry before it, and afterwards disposes the editors the test pushed onto the returned list,
 * clears the page and restores the globals. With `fakeTimers`, the test also runs on fake timers.
 * Call once at module scope.
 */
export function setupEditorTestEnvironment(options: { readonly fakeTimers?: boolean } = {}) {
  const editors: Editor[] = []
  beforeEach(() => {
    if (options.fakeTimers) vi.useFakeTimers()
    vi.stubGlobal('Highlight', class extends Set<Range> {})
    setHighlightRegistry(new Map())
  })
  afterEach(() => {
    for (const editor of editors.splice(0)) editor.dispose()
    document.body.replaceChildren()
    setHighlightRegistry(undefined)
    if (options.fakeTimers) vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  return {
    editors,
    /** A visible editor in its own container on the page, disposed after the test. */
    mountVisibleEditor(editorOptions: EditorOptions = {}): Editor {
      const container = document.createElement('div')
      document.body.append(container)
      const editor = createVisibleEditor(container, editorOptions)
      editors.push(editor)
      return editor
    },
  }
}
