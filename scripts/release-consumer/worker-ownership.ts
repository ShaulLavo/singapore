import { Editor, type EditorPlugin } from '@singapore-editor/dom'
import {
  createTreeSitterLanguagePlugin,
  resolveTreeSitterLanguageContribution,
} from '@singapore-editor/tree-sitter'
import { createTreeSitterLanguagePlugin as createCopyLanguagePlugin } from '@singapore-editor/tree-sitter-copy'
import { JAVASCRIPT_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/javascript'

const languageId = 'ownership-probe'

export async function qualifyWorkerOwnership(): Promise<void> {
  if (Object.is(createTreeSitterLanguagePlugin, createCopyLanguagePlugin))
    throw new Error('Expected two installed Tree-sitter runtimes')

  const nativeTerminate = Worker.prototype.terminate
  const terminated = new Set<Worker>()
  Worker.prototype.terminate = function (this: Worker) {
    terminated.add(this)
    nativeTerminate.call(this)
  }

  const close: (() => void)[] = []
  const mount = (plugin: EditorPlugin) => {
    const view = mountEditor(plugin)
    close.push(view.dispose)
    view.editor.setText('const answer = 42;', { languageId })
    return view
  }

  try {
    const identifiers = mount(createTreeSitterLanguagePlugin([grammar('(identifier) @variable')]))
    const numbers = mount(createTreeSitterLanguagePlugin([grammar('(number) @number')]))
    const copy = mount(createCopyLanguagePlugin([grammar('(string) @string')]))
    copy.editor.setText('const answer = "copy";', { languageId })
    await Promise.all([
      expectPaint(identifiers, 'answer'),
      expectPaint(numbers, '42'),
      expectPaint(copy, '"copy"'),
    ])

    const broken = mount(
      createCopyLanguagePlugin([
        {
          id: languageId,
          cacheKey: languageId,
          load: async () => {
            throw new Error('Grammar failed in one app')
          },
        },
      ]),
    )
    await waitFor(
      () => broken.editor.getState().initialHighlightStatus === 'error',
      'grammar error',
    )
    if (broken.host.querySelector('.editor-token'))
      throw new Error('A failing app painted with another app’s grammar')
    broken.dispose()

    const before = terminated.size
    identifiers.dispose()
    await waitFor(() => terminated.size === before + 1, 'disposed app worker termination')
    numbers.editor.setText('const updated = 84;', { languageId })
    copy.editor.setText('const updated = "still live";', { languageId })
    await Promise.all([expectPaint(numbers, '84'), expectPaint(copy, '"still live"')])
    if (terminated.size !== before + 1) throw new Error('Disposal stopped another app’s worker')
  } finally {
    try {
      for (const dispose of close.toReversed()) dispose()
    } finally {
      Worker.prototype.terminate = nativeTerminate
    }
  }
}

function grammar(highlightQuerySource: string) {
  return {
    id: languageId,
    cacheKey: languageId,
    load: async () => {
      const { wasmUrl } = await resolveTreeSitterLanguageContribution(
        JAVASCRIPT_TREE_SITTER_LANGUAGE,
      )
      return { wasmUrl, highlightQuerySource }
    },
  }
}

function mountEditor(plugin: EditorPlugin) {
  const host = document.createElement('div')
  host.style.height = '200px'
  document.body.append(host)
  const editor = new Editor(host, { tokenPainting: 'spans' })
  editor.addPlugin(plugin)
  return {
    editor,
    host,
    dispose: () => {
      editor.dispose()
      host.remove()
    },
  }
}

function expectPaint(view: ReturnType<typeof mountEditor>, token: string): Promise<void> {
  return waitFor(() => {
    const painted = Array.from(
      view.host.querySelectorAll('.editor-token'),
      (span) => span.textContent,
    )
    return (
      view.editor.getState().initialHighlightStatus === 'painted' &&
      painted.length === 1 &&
      painted[0] === token
    )
  }, `token ${token}`)
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = AbortSignal.timeout(15_000)
  while (!check()) {
    if (deadline.aborted) throw new Error(`Timed out waiting for ${label}`)
    await new Promise(requestAnimationFrame)
  }
}
