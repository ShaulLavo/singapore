import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createPaintSnapshotPlugin, Editor } from '@singapore-editor/dom'
import { getTestTextView } from '../../editor/test/testTextView'
import { createDiffEditorOptions, createDiffPlugin } from '../src/editor'
import { createTextDiff } from '../src'

const editors: Editor[] = []
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240)
  // Paint admission compares the outer box, which happy-dom otherwise reports as 0 by 0.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(640)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(240)
})
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

test.each(['unified', 'split'] as const)(
  'native %s diff paint restores gutters while the view is provisional',
  (mode) => {
    const file = createTextDiff({
      oldFile: { path: 'a.ts', text: 'before\ncontext' },
      newFile: { path: 'a.ts', text: 'after\ncontext' },
    })
    const plugin = createDiffPlugin({
      mode,
      source: { kind: 'patch', file },
      syntaxHighlight: false,
    })
    const original = mount({
      ...createDiffEditorOptions(),
      documentKey: 'exact-diff',
      plugins: [plugin],
    })
    expect(plugin.getPaneProjection('modified')?.syntaxReady).toBe(true)
    const snapshot = original.editor.captureSnapshot()
    expect(snapshot).not.toBeNull()
    if (!snapshot) return
    const restored = mount({
      ...createDiffEditorOptions(),
      documentKey: 'exact-diff',
      snapshot: snapshot.paint,
      presentationReady: false,
      plugins: [
        createDiffPlugin({ mode, source: { kind: 'patch', file }, syntaxHighlight: false }),
      ],
    })
    expect(restored.editor.getPresentationState()).toBe('provisional')
    expect(restored.editor.materializeFullText()).toBe(original.editor.materializeFullText())
    const cells = (host: HTMLElement) =>
      Array.from(host.querySelectorAll('.editor-diff-gutter'), (cell) => cell.textContent)
    expect(cells(restored.host)).toEqual(cells(original.host))
    expect(restored.host.querySelectorAll('[data-editor-provisional-row]').length).toBeGreaterThan(
      0,
    )
  },
)

function mount(options: ConstructorParameters<typeof Editor>[1]) {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = new Editor(host, {
    ...options,
    plugins: (options?.plugins ?? []).concat([createPaintSnapshotPlugin()]),
  })
  getTestTextView(editor).setScrollMetrics(0, 240, 640)
  editors.push(editor)
  return { host, editor }
}
