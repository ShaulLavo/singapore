import { importVscodeTheme, type EditorTheme, type VscodeTheme } from '@singapore-editor/core'
import {
  defineEditorFeature,
  Editor,
  type EditorInlineReplacementContext,
  type InlineReplacementSpec,
} from '@singapore-editor/dom'
import {
  createDiffEditorOptions,
  createDiffPlugin,
  type DiffPlugin,
  type DiffViewMode,
} from '@singapore-editor/diff/editor'
import { codeEditor } from '@singapore-editor/singapore/code'
import { composer } from '@singapore-editor/singapore/composer'
import { markdownEditor, type MarkdownMode } from '@singapore-editor/singapore/markdown'
import {
  createTreeSitterHighlighterPlugin,
  createTreeSitterLanguagePlugin,
} from '@singapore-editor/tree-sitter'
import { TYPESCRIPT_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/typescript'
import { paletteTheme } from '../manual/theme'
import { onThemeChange } from '../manual/theme-toggle'
import { findBenchmarkSlice, type BenchmarkSize, type EditorMetricRow } from './benchmarks'
import {
  KIT_SNIPPETS,
  WORKBENCH_CODE_SAMPLE,
  WORKBENCH_COMPOSER_SAMPLE,
  WORKBENCH_DIFF_MODIFIED,
  WORKBENCH_DIFF_ORIGINAL,
  WORKBENCH_MARKDOWN_SAMPLE,
  type KitSnippetId,
  type WorkbenchMode,
} from './samples'
import { findWorkbenchTheme, type WorkbenchThemeId } from './themes'

const MENTION_PATTERN = /@[\w./-]+/g
const MONO_FONT = '"JetBrains Mono", "Singapore Mono Fallback", ui-monospace, monospace'
const PROSE_FONT = '"Source Serif 4", "Singapore Serif Fallback", Georgia, serif'
const COMPOSER_HINT =
  'Desktop Enter submits, Shift+Enter adds a newline, and touch keyboards insert a newline so you can tap Send.'

type WorkbenchState = {
  mode: WorkbenchMode
  themeId: WorkbenchThemeId
  markdownMode: MarkdownMode
  diffMode: DiffViewMode
  codeText: string
  markdownText: string
  composerText: string
  diffText: string
  editor: Editor | null
  diffPlugin: DiffPlugin | null
  submitted: string[]
}

function createVscodeHighlightFeature(themeId: WorkbenchThemeId, vscode: VscodeTheme) {
  const name = `landing.vscode-theme.${themeId}`
  return defineEditorFeature({
    name,
    options: themeId,
    create: () =>
      createTreeSitterHighlighterPlugin({
        name,
        theme: themeId,
        resolveTheme: async () => vscode,
      }),
  })
}

function mentionSpecs(context: EditorInlineReplacementContext): readonly InlineReplacementSpec[] {
  const text = context.textSnapshot.readRange(0, context.textSnapshot.length)
  return Array.from(text.matchAll(MENTION_PATTERN), (match) => ({
    id: `mention-${match.index}`,
    key: `mention:${match[0]}`,
    startIndex: match.index,
    endIndex: match.index + match[0].length,
    text: match[0],
    atomic: true,
    reveal: 'never',
    render: (element: HTMLElement) => {
      const chip = element.ownerDocument.createElement('span')
      chip.className = 'sg-landing-chip'
      chip.textContent = match[0]
      element.replaceChildren(chip)
      return { dispose: () => chip.remove() }
    },
  }))
}

function resolveEditorTheme(host: HTMLElement, themeId: WorkbenchThemeId): EditorTheme {
  const preset = findWorkbenchTheme(themeId)
  if (!preset.vscode) return paletteTheme(host, 'code-bg')
  return importVscodeTheme(preset.vscode)
}

function isEditorDisabled(): boolean {
  return new URLSearchParams(location.search).get('editor') === 'off'
}

export function initLanding(): void {
  initBenchmarks()
  initKitSnippets()
  if (isEditorDisabled()) return
  initWorkbench()
}

function initWorkbench(): void {
  const root = document.querySelector<HTMLElement>('[data-workbench]')
  const stage = root?.querySelector<HTMLElement>('[data-workbench-stage]')
  if (!root || !stage) return

  const state: WorkbenchState = {
    mode: 'code',
    themeId: 'paper',
    markdownMode: 'reveal',
    diffMode: window.innerWidth >= 760 ? 'split' : 'unified',
    codeText: WORKBENCH_CODE_SAMPLE,
    markdownText: WORKBENCH_MARKDOWN_SAMPLE,
    composerText: WORKBENCH_COMPOSER_SAMPLE,
    diffText: WORKBENCH_DIFF_MODIFIED,
    editor: null,
    diffPlugin: null,
    submitted: [],
  }

  const mountActiveMode = (nextMode?: WorkbenchMode): void => {
    saveCurrentText(state)
    if (nextMode) state.mode = nextMode
    disposeActiveEditor(state, stage)
    updateWorkbenchChrome(root, state)
    mountModeEditor(root, stage, state)
  }

  bindModeTabs(root, state, mountActiveMode)
  bindCodeControls(root, state, () => mountActiveMode())
  bindMarkdownControls(root, state)
  bindComposerControls(root, state)
  bindDiffControls(root, state)

  onThemeChange(() => {
    refreshActiveTheme(stage, state)
  })

  mountActiveMode()
}

function saveCurrentText(state: WorkbenchState): void {
  if (!state.editor) return
  const text = state.editor.materializeFullText()
  if (state.mode === 'code') state.codeText = text
  if (state.mode === 'markdown') state.markdownText = text
  if (state.mode === 'composer') state.composerText = text
  if (state.mode === 'diff') state.diffText = text
}

function disposeActiveEditor(state: WorkbenchState, stage: HTMLElement): void {
  state.editor?.dispose()
  state.editor = null
  state.diffPlugin = null
  stage.replaceChildren()
  stage.removeAttribute('data-workbench-surface')
  stage.style.removeProperty('--wb-editor-bg')
}

function mountModeEditor(root: HTMLElement, stage: HTMLElement, state: WorkbenchState): void {
  const host = document.createElement('div')
  host.className = 'wb-editor-host'
  stage.append(host)

  if (state.mode === 'code') {
    mountCodeEditor(host, stage, state)
    return
  }
  if (state.mode === 'markdown') {
    mountMarkdownEditor(host, state)
    return
  }
  if (state.mode === 'composer') {
    mountComposerEditor(root, host, state)
    return
  }
  mountDiffEditor(host, state)
}

function mountCodeEditor(host: HTMLElement, stage: HTMLElement, state: WorkbenchState): void {
  const preset = findWorkbenchTheme(state.themeId)
  const theme = resolveEditorTheme(host, state.themeId)
  stage.dataset.workbenchSurface = preset.mode
  stage.style.setProperty('--wb-editor-bg', theme.backgroundColor ?? '')

  const highlighter = preset.vscode ? createVscodeHighlightFeature(preset.id, preset.vscode) : false
  const editor = new Editor(host, {
    kit: codeEditor({
      languages: [TYPESCRIPT_TREE_SITTER_LANGUAGE],
      highlighter,
      wordWrap: true,
    }),
    fontFamily: MONO_FONT,
    fontSize: 13.5,
    lineHeight: 22,
    tabSize: 2,
    theme,
    cursorLineHighlight: { gutterNumber: true },
    inputLabel: 'Interactive Singapore code editor',
  })
  editor.setTabMovesFocus(true)
  editor.openDocument({
    documentId: 'landing/code.ts',
    text: state.codeText,
    languageId: 'typescript',
  })
  state.editor = editor
}

function mountMarkdownEditor(host: HTMLElement, state: WorkbenchState): void {
  const editor = new Editor(host, {
    kit: markdownEditor({ mode: state.markdownMode, authoring: true }),
    fontFamily: PROSE_FONT,
    fontSize: 16,
    lineHeight: 26,
    theme: paletteTheme(host, 'code-bg'),
    inputLabel: 'Interactive Singapore Markdown editor',
  })
  editor.setTabMovesFocus(true)
  editor.openDocument({
    documentId: 'landing/notes.md',
    text: state.markdownText,
    languageId: 'markdown',
  })
  state.editor = editor
}

function submitComposer(root: HTMLElement, state: WorkbenchState): void {
  if (state.mode !== 'composer' || !state.editor) return
  const value = state.editor.materializeFullText().trim()
  if (!value) return
  state.submitted = [value].concat(state.submitted).slice(0, 3)
  state.composerText = ''
  state.editor.setText('')
  renderComposerLog(root, state.submitted)
}

function mountComposerEditor(root: HTMLElement, host: HTMLElement, state: WorkbenchState): void {
  const editor = new Editor(host, {
    kit: composer({
      placeholder: 'Write a note with @file.ts mentions...',
      maxHeight: 220,
      onSubmit: () => submitComposer(root, state),
    }),
    fontFamily: PROSE_FONT,
    fontSize: 16,
    lineHeight: 25,
    theme: paletteTheme(host, 'code-bg'),
    inputLabel: 'Interactive Singapore rich composer',
  })
  editor.setTabMovesFocus(true)
  editor.setText(state.composerText)
  editor.setInlineReplacementProvider(mentionSpecs, { trigger: 'edit' })
  state.editor = editor
  renderComposerLog(root, state.submitted)
}

function diffPluginOptions(mode: DiffViewMode, theme: EditorTheme) {
  return {
    mode,
    source: {
      kind: 'live' as const,
      original: WORKBENCH_DIFF_ORIGINAL,
      languageId: 'typescript' as const,
      path: 'pieceTable.ts',
    },
    splitLayout: {
      paneOptions: {
        original: { theme, fontFamily: MONO_FONT, fontSize: 13, inputLabel: 'Original source' },
        modified: { theme, fontFamily: MONO_FONT, fontSize: 13 },
      },
    },
  }
}

function mountDiffEditor(host: HTMLElement, state: WorkbenchState): void {
  const theme = paletteTheme(host, 'code-bg')
  const diffPlugin = createDiffPlugin(diffPluginOptions(state.diffMode, theme))
  const editor = new Editor(host, {
    ...createDiffEditorOptions(),
    fontFamily: MONO_FONT,
    fontSize: 13,
    lineHeight: 21,
    wordWrap: false,
    theme,
    plugins: [diffPlugin, createTreeSitterLanguagePlugin([TYPESCRIPT_TREE_SITTER_LANGUAGE])],
    inputLabel: 'Interactive Singapore live diff editor',
  })
  editor.setTabMovesFocus(true)
  editor.openDocument({
    documentId: 'landing/diff.ts',
    text: state.diffText,
    languageId: 'typescript',
  })
  state.editor = editor
  state.diffPlugin = diffPlugin
}

function refreshActiveTheme(stage: HTMLElement, state: WorkbenchState): void {
  if (!state.editor) return
  if (state.mode === 'code' && state.themeId !== 'paper') return
  const theme = paletteTheme(stage, 'code-bg')
  state.editor.setTheme(theme)
  stage.style.setProperty('--wb-editor-bg', theme.backgroundColor ?? '')
  if (state.mode === 'diff' && state.diffPlugin) {
    state.diffPlugin.originalEditor?.setTheme(theme)
  }
}

function updateWorkbenchChrome(root: HTMLElement, state: WorkbenchState): void {
  root.dataset.workbenchMode = state.mode
  const stage = root.querySelector<HTMLElement>('[data-workbench-stage]')
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-wb-mode]')) {
    const active = button.dataset.wbMode === state.mode
    button.setAttribute('aria-selected', String(active))
    button.tabIndex = active ? 0 : -1
    if (active && stage && button.id) stage.setAttribute('aria-labelledby', button.id)
  }
  for (const panel of root.querySelectorAll<HTMLElement>('[data-wb-controls]')) {
    panel.hidden = panel.dataset.wbControls !== state.mode
  }
  const log = root.querySelector<HTMLElement>('[data-composer-log]')
  if (log) log.hidden = state.mode !== 'composer'
  syncSubmodeButtons(root, '[data-md-mode]', state.markdownMode)
  syncSubmodeButtons(root, '[data-diff-mode]', state.diffMode)
  const themeSelect = root.querySelector<HTMLSelectElement>('[data-theme-select]')
  if (themeSelect) themeSelect.value = state.themeId
}

function syncSubmodeButtons(root: HTMLElement, selector: string, current: string): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>(selector)) {
    const value = button.dataset.mdMode ?? button.dataset.diffMode
    button.setAttribute('aria-pressed', String(value === current))
  }
}

function nextTabIndex(key: string, index: number, total: number): number | null {
  if (key === 'ArrowRight') return (index + 1) % total
  if (key === 'ArrowLeft') return (index - 1 + total) % total
  if (key === 'Home') return 0
  if (key === 'End') return total - 1
  return null
}

function bindTablistKeyboard(
  tabs: readonly HTMLButtonElement[],
  activate: (tab: HTMLButtonElement) => void,
): void {
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('keydown', (event) => {
      const targetIndex = nextTabIndex(event.key, index, tabs.length)
      if (targetIndex === null) return
      event.preventDefault()
      const target = tabs[targetIndex]
      if (!target) return
      activate(target)
      target.focus()
    })
  }
}

function bindModeTabs(
  root: HTMLElement,
  state: WorkbenchState,
  remount: (nextMode: WorkbenchMode) => void,
): void {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-wb-mode]'))
  const activate = (button: HTMLButtonElement): void => {
    const next = button.dataset.wbMode as WorkbenchMode | undefined
    if (!next || next === state.mode) return
    remount(next)
  }
  for (const button of buttons) {
    button.addEventListener('click', () => activate(button))
  }
  bindTablistKeyboard(buttons, activate)
}

function bindCodeControls(root: HTMLElement, state: WorkbenchState, remount: () => void): void {
  const themeSelect = root.querySelector<HTMLSelectElement>('[data-theme-select]')
  themeSelect?.addEventListener('change', () => {
    state.themeId = themeSelect.value as WorkbenchThemeId
    if (state.mode === 'code') remount()
  })
  const findButton = root.querySelector<HTMLButtonElement>('[data-wb-find]')
  findButton?.addEventListener('click', () => {
    if (state.mode !== 'code' || !state.editor) return
    state.editor.openFind()
  })
}

function bindMarkdownControls(root: HTMLElement, state: WorkbenchState): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-md-mode]')) {
    button.addEventListener('click', () => {
      const next = button.dataset.mdMode as MarkdownMode | undefined
      if (!next || next === state.markdownMode) return
      state.markdownMode = next
      syncSubmodeButtons(root, '[data-md-mode]', next)
      if (state.mode !== 'markdown' || !state.editor) return
      state.editor.reconfigure({ kit: markdownEditor({ mode: next, authoring: true }) })
    })
  }
}

function bindComposerControls(root: HTMLElement, state: WorkbenchState): void {
  const sendButton = root.querySelector<HTMLButtonElement>('[data-composer-send]')
  sendButton?.addEventListener('click', () => submitComposer(root, state))

  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-insert-chip]')) {
    button.addEventListener('click', () => {
      const chip = button.dataset.insertChip
      if (!chip || state.mode !== 'composer' || !state.editor) return
      const current = state.editor.materializeFullText()
      const spacer = current.length === 0 || current.endsWith(' ') ? '' : ' '
      state.editor.setText(`${current}${spacer}${chip} `)
      state.editor.focus()
    })
  }
}

function bindDiffControls(root: HTMLElement, state: WorkbenchState): void {
  const stage = root.querySelector<HTMLElement>('[data-workbench-stage]')
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-diff-mode]')) {
    button.addEventListener('click', () => {
      const next = button.dataset.diffMode as DiffViewMode | undefined
      if (!next || next === state.diffMode) return
      state.diffMode = next
      syncSubmodeButtons(root, '[data-diff-mode]', next)
      if (state.mode !== 'diff' || !state.diffPlugin || !stage) return
      state.diffPlugin.configure(diffPluginOptions(next, paletteTheme(stage, 'code-bg')))
    })
  }
}

function renderComposerLog(root: HTMLElement, entries: readonly string[]): void {
  const list = root.querySelector<HTMLElement>('[data-composer-entries]')
  if (!list) return
  list.replaceChildren()
  if (entries.length === 0) {
    const empty = document.createElement('span')
    empty.className = 'wb-log-empty'
    empty.textContent = COMPOSER_HINT
    list.append(empty)
    return
  }
  for (const entry of entries) {
    const item = document.createElement('div')
    item.className = 'wb-log-item'
    item.textContent = entry
    list.append(item)
  }
}

function initBenchmarks(): void {
  const section = document.querySelector<HTMLElement>('[data-benchmarks]')
  if (!section) return
  const buttons = Array.from(section.querySelectorAll<HTMLButtonElement>('[data-bench-size]'))
  const selectSize = (mib: BenchmarkSize): void => {
    const slice = findBenchmarkSlice(mib)
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.benchSize) === mib))
    }
    updateMetricGroup(section, 'first-frame', slice.firstFrameMs, 'ms')
    updateMetricGroup(section, 'highlighted-open', slice.highlightedOpenQuietMs, 'ms')
    updateMetricGroup(section, 'scroll-work', slice.scrollWorkP50Ms, 'ms')
    updateMetricGroup(section, 'typing-p50', slice.endTypingP50Ms, 'ms')
  }
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const mib = Number(button.dataset.benchSize) as BenchmarkSize
      selectSize(mib)
    })
  }
}

function updateMetricGroup(
  section: HTMLElement,
  key: string,
  row: EditorMetricRow,
  unit: string,
): void {
  const group = section.querySelector<HTMLElement>(`[data-bench-group="${key}"]`)
  if (!group) return
  const max = Math.max(row.singapore, row.monaco, row.codemirror, 0.1)
  const editors: readonly (keyof EditorMetricRow)[] = ['singapore', 'codemirror', 'monaco']
  for (const editor of editors) {
    const value = row[editor]
    const ratio = Math.max(0.03, value / max)
    const bar = group.querySelector<HTMLElement>(`[data-bench-bar="${editor}"]`)
    const label = group.querySelector<HTMLElement>(`[data-bench-val="${editor}"]`)
    if (bar) bar.style.transform = `scaleX(${ratio.toFixed(4)})`
    if (label) label.textContent = `${value.toFixed(1)} ${unit}`
  }
}

function initKitSnippets(): void {
  const root = document.querySelector<HTMLElement>('[data-kit-snippets]')
  if (!root) return
  const codeNode = root.querySelector<HTMLElement>('[data-kit-code]')
  const subpathNode = root.querySelector<HTMLElement>('[data-kit-subpath]')
  const panelNode = root.querySelector<HTMLElement>('[data-kit-panel]')
  const copyButton = root.querySelector<HTMLButtonElement>('[data-kit-copy]')
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-kit-tab]'))
  if (!codeNode || !subpathNode) return

  let activeCode = KIT_SNIPPETS[0]!.code
  let resetTimer: number | undefined

  const selectKit = (id: KitSnippetId): void => {
    const snippet = KIT_SNIPPETS.find((item) => item.id === id)
    if (!snippet) return
    activeCode = snippet.code
    codeNode.textContent = snippet.code
    subpathNode.textContent = snippet.subpath
    for (const tab of tabs) {
      const active = tab.dataset.kitTab === id
      tab.setAttribute('aria-selected', String(active))
      tab.tabIndex = active ? 0 : -1
      if (active && panelNode && tab.id) panelNode.setAttribute('aria-labelledby', tab.id)
    }
  }

  const activateTab = (tab: HTMLButtonElement): void => {
    const id = tab.dataset.kitTab as KitSnippetId | undefined
    if (id) selectKit(id)
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => activateTab(tab))
  }
  bindTablistKeyboard(tabs, activateTab)

  copyButton?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(activeCode)
      copyButton.textContent = 'Copied'
      window.clearTimeout(resetTimer)
      resetTimer = window.setTimeout(() => {
        copyButton.textContent = 'Copy'
      }, 1600)
    } catch {
      copyButton.textContent = 'Copy failed'
    }
  })
}
