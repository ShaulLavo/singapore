import { createDocumentSession, importVscodeTheme, type EditorTheme } from '@singapore-editor/core'
import { Editor, type EditorScrollPosition } from '@singapore-editor/dom'
import { createVscodeLexicalTheme } from '@singapore-editor/lexical/vscode'
import { codeEditor } from '@singapore-editor/singapore/code'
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

function codeTheme(root: HTMLElement, pane: HTMLElement, host: HTMLElement) {
  const select = root.querySelector<HTMLSelectElement>('[data-theme-select]')!
  const listeners = new Set<() => void>()
  const current = () => findWorkbenchTheme(select.value)
  function readTheme() {
    const preset = current()
    const value = preset.vscode ? importVscodeTheme(preset.vscode) : paletteTheme(host, 'code-bg')
    const name = preset.vscode ? preset.id : 'paper-' + value.type
    return { value, name, definition: workbenchDefinition(name) }
  }
  let active = readTheme()
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const lexical = createVscodeLexicalTheme({ current: () => active.definition, subscribe })
  const theme: TreeSitterThemeOptions = {
    current: () => ({ format: 'vscode', theme: active.name }),
    resolveTheme: async (name) => workbenchDefinition(name),
    onThemeChanged: subscribe,
  }
  function surface(value: EditorTheme | null) {
    pane.dataset.workbenchSurface = current().mode
    if (current().vscode) pane.style.setProperty('--wb-code-bg', value?.backgroundColor ?? '')
    else pane.style.removeProperty('--wb-code-bg')
  }
  function apply(editor: Editor) {
    surface(active.value)
    editor.setTheme(active.value)
  }
  function refresh(editor: Editor) {
    active = readTheme()
    apply(editor)
    for (const listener of listeners) listener()
  }
  return { select, theme, lexical, surface, apply, refresh }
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

  const editor = new Editor(host, {
    presentationReady: false,
    onInitialPaint: times.record,
    onDidCommitTheme: ({ theme: committed }) => theme.surface(committed),
    kit: codeEditor({ lineNumbers: { minWidth: 40 }, foldGutter: false, wordWrap: true }),
    wordWrapBreak: 'word',
    fontFamily,
    fontSize: 14,
    lineHeight: 22,
    tabSize: 2,
    gutterScroll: 'content',
    cursorLineHighlight: { gutterNumber: true },
    inputLabel: 'Interactive Singapore code editor',
  })
  editor.setTabMovesFocus(true)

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
    editor.setPlugins(plugins)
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
    .addEventListener('click', () => editor.openFind())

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
