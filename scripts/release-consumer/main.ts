import { Editor } from '@singapore-editor/dom'
import { createHighlightingPlugin, createHighlightingService } from '@singapore-editor/highlighting'
import type { VscodeTheme } from '@singapore-editor/core'
import { tsx } from '@singapore-editor/tree-sitter-languages/tsx'
import { grammarCoverage } from './coverage-input'
import { qualifyGrammarCoverage } from './coverage'
import { describeSource, type RequiredGrammar } from './coverage-manifest'
import { qualifyPlainEditorLanguageServer } from './lsp'
import { qualifyWorkerOwnership } from './worker-ownership'
import { qualifyHoverDemand } from './hover-demand'

async function qualify() {
  const hoverDemand = await qualifyHoverDemand()
  const coverage = await qualifyGrammarCoverage(grammarCoverage)
  const editorCases = await qualifyEditors(grammarCoverage.required)
  await qualifyWorkerOwnership()
  return {
    assets: await qualifyGrammarAssets(),
    coverage,
    editorCases,
    hoverDemand,
    plainEditorLanguageServer: await qualifyPlainEditorLanguageServer(),
  }
}

function qualifyGrammarAssets(): Promise<unknown> {
  const worker = new Worker(new URL('./grammar.worker.ts', import.meta.url), { type: 'module' })
  return new Promise((resolve, reject) => {
    worker.onmessage = (
      event: MessageEvent<{ passed: boolean; detail: string; result?: unknown }>,
    ) => {
      worker.terminate()
      if (!event.data.passed) return reject(new Error(event.data.detail))
      resolve(event.data.result)
    }
    worker.onerror = (event) => {
      worker.terminate()
      reject(new Error(event.message))
    }
  })
}

async function qualifyEditors(entries: readonly RequiredGrammar[]): Promise<number> {
  const service = createHighlightingService({ resolveTheme: async () => importedTheme })
  try {
    for (const entry of entries) {
      await qualifyEditor(entry, createHighlightingPlugin({ service }))
      await qualifyEditor(
        entry,
        createHighlightingPlugin({
          service,
          theme: { format: 'vscode', id: importedTheme.name },
        }),
      )
    }
    await qualifyEditor(
      { language: 'ts', filename: 'View.tsx', parser: 'tsx', sample: 'const view = <div />;' },
      tsx(),
    )
    return entries.length * 2 + 1
  } finally {
    await service.dispose()
  }
}

const importedTheme = {
  name: 'grammar-coverage',
  type: 'dark',
  colors: { 'editor.foreground': '#d4d4d4', 'editor.background': '#1e1e1e' },
  tokenColors: [{ scope: ['keyword', 'entity', 'string'], settings: { foreground: '#ff0000' } }],
} satisfies VscodeTheme

async function qualifyEditor(
  entry: RequiredGrammar,
  plugin: ReturnType<typeof createHighlightingPlugin>,
) {
  const host = document.createElement('div')
  host.style.height = '200px'
  document.body.append(host)
  const editor = new Editor(host, { tokenPainting: 'spans' })
  try {
    editor.addPlugin(plugin)
    editor.setText(entry.sample, { languageId: entry.language, filename: entry.filename })
    await waitForEditorPaint(editor, host, entry)
  } finally {
    editor.dispose()
    host.remove()
  }
}

async function waitForEditorPaint(
  editor: Editor,
  host: HTMLElement,
  entry: RequiredGrammar,
): Promise<void> {
  const deadline = AbortSignal.timeout(15_000)
  const label = describeSource(entry)
  while (true) {
    const state = editor.getState()
    const painted = host.querySelector('.editor-token') !== null
    if (
      state.initialHighlightStatus === 'painted' &&
      state.syntaxStatus === 'ready' &&
      state.documentId === null &&
      painted
    )
      return
    if (
      state.initialHighlightStatus === 'error' ||
      state.syntaxStatus === 'error' ||
      deadline.aborted
    )
      throw new Error(
        `Editor did not paint ${label} with ${entry.parser}: ${state.initialHighlightStatus}/${state.syntaxStatus}, tokens painted: ${painted}`,
      )
    await new Promise(requestAnimationFrame)
  }
}

qualify().then(
  (result) => {
    document.body.textContent = JSON.stringify(result)
    document.body.dataset.status = 'passed'
  },
  (error: unknown) => {
    document.body.textContent =
      error instanceof Error ? (error.stack ?? error.message) : String(error)
    document.body.dataset.status = 'failed'
  },
)
