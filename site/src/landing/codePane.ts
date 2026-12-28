import { createDocumentSession, importVscodeTheme } from '@singapore-editor/core'
import { Editor, type EditorScrollPosition } from '@singapore-editor/dom'
import { createVscodeLexicalTheme } from '@singapore-editor/lexical/vscode'
import { find } from '@singapore-editor/find'
import {
  bracketMatching,
  documentLinks,
  folding,
  lineNumbers,
  multiCursor,
  occurrenceHighlight,
} from '@singapore-editor/singapore'
import {
  createTreeSitterLanguagePlugin,
  type TreeSitterThemeOptions,
} from '@singapore-editor/tree-sitter'
import { languageContribution } from '../manual/languages'
import { paletteTheme } from '../manual/theme'
import { CODE_SAMPLES, type CodeSample } from './codeSamples'
import { paintTimes, type Passes } from './paintTimes'
import { workbenchDefinition, findWorkbenchTheme } from './themes'

type OpenSample = {
  readonly session: ReturnType<typeof createDocumentSession>
  scrollPosition?: EditorScrollPosition
}

function themeSignal() {
  const listeners = new Set<() => void>()
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notify() {
      for (const listener of listeners) listener()
    },
  }
}

function codeTheme(root: HTMLElement, pane: HTMLElement, host: HTMLElement) {
  const select = root.querySelector<HTMLSelectElement>('[data-theme-select]')!
  const preview = themeSignal()
  const worker = themeSignal()
  function readTheme() {
    const preset = findWorkbenchTheme(select.value)
    const value = preset.vscode ? importVscodeTheme(preset.vscode) : paletteTheme(host, 'code-bg')
    const name = preset.vscode ? preset.id : 'paper-' + value.type
    return { preset, value, name, definition: workbenchDefinition(name) }
  }
  let requested = readTheme()
  let displayed = requested
  let workerOwnsColors = false
  const lexical = createVscodeLexicalTheme({
    current: () => displayed.definition,
    subscribe: preview.subscribe,
  })
  const theme: TreeSitterThemeOptions = {
    current: () => ({ format: 'vscode', theme: requested.name }),
    resolveTheme: async (name) => workbenchDefinition(name),
    onThemeChanged: worker.subscribe,
  }
  function display(editor: Editor) {
    displayed = requested
    pane.dataset.workbenchSurface = displayed.preset.mode
    if (displayed.preset.vscode)
      pane.style.setProperty('--wb-code-bg', displayed.value.backgroundColor ?? '')
    else pane.style.removeProperty('--wb-code-bg')
    editor.update({ theme: displayed.value })
    preview.notify()
  }
  function apply(editor: Editor) {
    workerOwnsColors = false
    display(editor)
  }
  function commit(editor: Editor, themeId: string | null) {
    if (themeId !== requested.name) return
    workerOwnsColors = true
    if (displayed !== requested) display(editor)
  }
  function refresh(editor: Editor) {
    requested = readTheme()
    // During startup the preview can switch immediately. Once a worker owns
    // the colors, keep its whole palette until a matching recolor commits.
    if (!workerOwnsColors) display(editor)
    worker.notify()
  }
  return { select, theme, lexical, commit, apply, refresh }
}

export function mountCodePane(
  root: HTMLElement,
  pane: HTMLElement,
  host: HTMLElement,
  fontFamily: string,
) {
  const theme = codeTheme(root, pane, host)
  const times = paintTimes(root)
  const language = root.querySelector<HTMLSelectElement>('[data-wb-language]')!
  const buttons = root.querySelectorAll<HTMLButtonElement>('[data-wb-passes]')
  const replay = root.querySelector<HTMLButtonElement>('[data-wb-replay]')!
  const sessions = new Map<CodeSample, OpenSample>()
  let active: OpenSample | undefined
  let passes: Passes = 'both'

  const tools = [
    lineNumbers({ minWidth: 40 }),
    folding({ gutter: false }),
    multiCursor(),
    find(),
    bracketMatching(),
    occurrenceHighlight(),
    documentLinks(),
  ]
  const editor = new Editor(host, {
    presentationReady: false,
    onInitialPaint: times.record,
    wordWrap: true,
    plugins: tools,
    wordWrapBreak: 'word',
    fontFamily,
    fontSize: 14,
    lineHeight: 22,
    tabSize: 2,
    gutterScroll: 'content',
    cursorLineHighlight: { gutterNumber: true },
    ariaLabel: 'Interactive Singapore code editor',
  })
  editor.onDidCommitTheme(({ themeId }) => theme.commit(editor, themeId))
  editor.update({ tabMovesFocus: true })

  function open() {
    const sample = CODE_SAMPLES.find((entry) => entry.language === language.value)!
    const documentId = 'landing/' + sample.filename
    // Keep the buffer, undo stack, selection and scroll position when replaying or comparing.
    if (active) {
      active.scrollPosition = editor.getScrollPosition()
      editor.detachSession()
    }
    active = sessions.get(sample) ?? { session: createDocumentSession(sample.text) }
    sessions.set(sample, active)
    for (const button of buttons)
      button.setAttribute('aria-pressed', String(button.dataset.wbPasses === passes))
    const plugins = times.plugins(passes, theme.lexical)
    if (passes !== 'lexical') {
      plugins.push(
        createTreeSitterLanguagePlugin([languageContribution(sample.language)], {
          theme: theme.theme,
        }),
      )
    }
    editor.update({ plugins: [tools, plugins] })
    theme.apply(editor)
    times.start(documentId, passes)
    editor.attachSession(active.session, {
      documentId,
      languageId: sample.language,
      scrollPosition: active.scrollPosition,
    })
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      const next = button.dataset.wbPasses as Passes
      if (next === passes) return
      passes = next
      open()
    })
  }
  language.addEventListener('change', open)
  replay.addEventListener('click', open)
  theme.select.addEventListener('change', () => theme.refresh(editor))
  root
    .querySelector<HTMLButtonElement>('[data-wb-find]')!
    .addEventListener('click', () => editor.get(find)?.open())

  open()
  pane.dataset.wbLive = ''
  editor.setPresentationReady(true)
  return {
    element: pane,
    editor,
    refreshTheme() {
      if (theme.select.value === 'paper') theme.refresh(editor)
    },
  }
}
