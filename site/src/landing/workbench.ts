import { importVscodeTheme, type EditorTheme, type VscodeTheme } from '@singapore-editor/core'
import {
  defineEditorFeature,
  Editor,
  type EditorInlineReplacementContext,
  type InlineReplacementSpec,
} from '@singapore-editor/dom'
import { createDiffPlugin, type DiffPlugin, type DiffViewMode } from '@singapore-editor/diff/editor'
import { codeEditor } from '@singapore-editor/singapore/code'
import { composer } from '@singapore-editor/singapore/composer'
import { markdownEditor, type MarkdownMode } from '@singapore-editor/singapore/markdown'
import {
  createTreeSitterHighlighterPlugin,
  createTreeSitterLanguagePlugin,
} from '@singapore-editor/tree-sitter'
import { TSX_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/tsx'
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
import { buildPaperVscodeTheme, findWorkbenchTheme, type WorkbenchThemeId } from './themes'

const MENTION_PATTERN = /@[\w./-]+/g
const MONO_FONT = '"JetBrains Mono", "Singapore Mono Fallback", ui-monospace, monospace'
const PROSE_FONT = '"Source Serif 4", "Singapore Serif Fallback", Georgia, serif'
const CODE_HIGHLIGHTER_NAME = 'landing.code.vscode-highlighter'
const COMPOSER_HINT =
  'Desktop Enter submits, Shift+Enter adds a newline, and touch keyboards insert a newline so you can tap Send.'

type MountedPane = {
  readonly element: HTMLElement
  readonly editor: Editor
  readonly diffPlugin?: DiffPlugin
}

type WorkbenchState = {
  mode: WorkbenchMode
  themeId: WorkbenchThemeId
  markdownMode: MarkdownMode
  diffMode: DiffViewMode
  panes: Partial<Record<WorkbenchMode, MountedPane>>
  codeThemeListeners: Set<() => void>
  submitted: string[]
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

function pageAppearance(host: HTMLElement): 'light' | 'dark' {
  return paletteTheme(host, 'code-bg').type === 'dark' ? 'dark' : 'light'
}

function currentCodeThemeKey(host: HTMLElement, themeId: WorkbenchThemeId): string {
  if (themeId !== 'paper') return themeId
  return `paper-${pageAppearance(host)}`
}

function resolveCodeVscodeTheme(host: HTMLElement, themeKey: string): VscodeTheme {
  if (themeKey.startsWith('paper')) return buildPaperVscodeTheme(host)
  const preset = findWorkbenchTheme(themeKey)
  return preset.vscode ?? buildPaperVscodeTheme(host)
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
    panes: {},
    codeThemeListeners: new Set(),
    submitted: [],
  }

  const switchMode = (nextMode: WorkbenchMode): void => {
    const previous = state.panes[state.mode]
    if (previous && nextMode !== state.mode) deactivatePane(previous)
    state.mode = nextMode
    updateWorkbenchChrome(root, state)
    activateModePane(root, stage, state, nextMode)
  }

  bindModeTabs(root, state, switchMode)
  bindCodeControls(root, stage, state)
  bindMarkdownControls(root, state)
  bindComposerControls(root, state)
  bindDiffControls(root, stage, state)

  onThemeChange(() => {
    refreshAllThemes(stage, state)
  })

  updateWorkbenchChrome(root, state)
  activateModePane(root, stage, state, 'code')
}

function deactivatePane(pane: MountedPane): void {
  pane.editor.setPresentationReady(false)
  pane.diffPlugin?.originalEditor?.setPresentationReady(false)
  pane.element.classList.add('wb-pane--inactive')
  pane.element.inert = true
  pane.element.setAttribute('aria-hidden', 'true')
}

function revealPane(pane: MountedPane): void {
  pane.element.hidden = false
  pane.element.classList.remove('wb-pane--inactive')
  pane.element.inert = false
  pane.element.removeAttribute('aria-hidden')
  // Restore CSS Custom Highlights synchronously after unhiding (required on WebKit).
  pane.editor.setPresentationReady(true)
  pane.diffPlugin?.originalEditor?.setPresentationReady(true)
}

function activateModePane(
  root: HTMLElement,
  stage: HTMLElement,
  state: WorkbenchState,
  mode: WorkbenchMode,
): void {
  const existing = state.panes[mode]
  if (existing) {
    revealPane(existing)
    return
  }

  const pane = stage.querySelector<HTMLElement>(`[data-wb-pane="${mode}"]`)
  const host = pane?.querySelector<HTMLElement>(`[data-wb-host="${mode}"]`)
  if (!pane || !host) return

  pane.hidden = false
  pane.classList.remove('wb-pane--inactive')
  pane.inert = false
  pane.removeAttribute('aria-hidden')
  pane.dataset.wbMounted = ''

  if (mode === 'code') {
    state.panes.code = mountCodePane(pane, host, state)
    return
  }
  if (mode === 'markdown') {
    state.panes.markdown = mountMarkdownPane(pane, host, state)
    return
  }
  if (mode === 'composer') {
    state.panes.composer = mountComposerPane(root, pane, host, state)
    return
  }
  state.panes.diff = mountDiffPane(pane, host, state)
}

function applyCodePaneSurface(
  pane: HTMLElement,
  host: HTMLElement,
  themeId: WorkbenchThemeId,
): void {
  const preset = findWorkbenchTheme(themeId)
  pane.dataset.workbenchSurface = preset.mode
  if (!preset.vscode) {
    pane.style.removeProperty('--wb-code-bg')
    return
  }
  const theme = resolveEditorTheme(host, themeId)
  pane.style.setProperty('--wb-code-bg', theme.backgroundColor ?? '')
}

function createCodeHighlighterFeature(host: HTMLElement, state: WorkbenchState) {
  return defineEditorFeature({
    name: CODE_HIGHLIGHTER_NAME,
    options: undefined,
    create: () =>
      createTreeSitterHighlighterPlugin({
        name: CODE_HIGHLIGHTER_NAME,
        theme: () => currentCodeThemeKey(host, state.themeId),
        resolveTheme: async (themeKey) => resolveCodeVscodeTheme(host, themeKey),
        onThemeChanged: (listener) => {
          state.codeThemeListeners.add(listener)
          return () => state.codeThemeListeners.delete(listener)
        },
      }),
  })
}

function mountCodePane(pane: HTMLElement, host: HTMLElement, state: WorkbenchState): MountedPane {
  applyCodePaneSurface(pane, host, state.themeId)
  let revealed = false
  let pendingFocus = false

  const staticLayer = pane.querySelector<HTMLElement>('[data-wb-static]')
  const rememberClick = () => {
    pendingFocus = true
  }
  staticLayer?.addEventListener('pointerdown', rememberClick, { once: true })

  let editorRef: Editor | null = null
  const revealLive = () => {
    if (revealed) return
    revealed = true
    pane.dataset.wbLive = ''
    if (!editorRef) return
    if (state.mode !== 'code') {
      editorRef.setPresentationReady(false)
      return
    }
    editorRef.setPresentationReady(false)
    editorRef.setPresentationReady(true)
    if (pendingFocus) editorRef.focus()
  }

  const editor = new Editor(host, {
    presentationReady: false,
    onInitialPaint: (event) => {
      if (event.phase === 'highlight-settled') revealLive()
    },
    kit: codeEditor({
      lineNumbers: { minWidth: 40 },
      foldGutter: false,
      languages: [TSX_TREE_SITTER_LANGUAGE],
      highlighter: createCodeHighlighterFeature(host, state),
      wordWrap: true,
    }),
    wordWrapBreak: 'word',
    fontFamily: MONO_FONT,
    fontSize: 14,
    lineHeight: 22,
    tabSize: 2,
    gutterScroll: 'content',
    theme: resolveEditorTheme(host, state.themeId),
    cursorLineHighlight: { gutterNumber: true },
    inputLabel: 'Interactive Singapore React code editor',
  })
  editorRef = editor
  editor.setTabMovesFocus(true)
  editor.openDocument({
    documentId: 'landing/Workspace.tsx',
    text: WORKBENCH_CODE_SAMPLE,
    languageId: 'tsx',
  })
  editor.setPresentationReady(true)
  window.setTimeout(revealLive, 4000)

  return { element: pane, editor }
}

function mountMarkdownPane(
  pane: HTMLElement,
  host: HTMLElement,
  state: WorkbenchState,
): MountedPane {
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
    text: WORKBENCH_MARKDOWN_SAMPLE,
    languageId: 'markdown',
  })
  return { element: pane, editor }
}

function submitComposer(root: HTMLElement, state: WorkbenchState): void {
  const editor = state.panes.composer?.editor
  if (state.mode !== 'composer' || !editor) return
  const value = editor.materializeFullText().trim()
  if (!value) return
  state.submitted = [value].concat(state.submitted).slice(0, 3)
  editor.setText('')
  renderComposerLog(root, state.submitted)
}

function mountComposerPane(
  root: HTMLElement,
  pane: HTMLElement,
  host: HTMLElement,
  state: WorkbenchState,
): MountedPane {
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
  editor.setText(WORKBENCH_COMPOSER_SAMPLE)
  editor.setInlineReplacementProvider(mentionSpecs, { trigger: 'edit' })
  renderComposerLog(root, state.submitted)
  return { element: pane, editor }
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

function mountDiffPane(pane: HTMLElement, host: HTMLElement, state: WorkbenchState): MountedPane {
  const theme = paletteTheme(host, 'code-bg')
  const diffPlugin = createDiffPlugin(diffPluginOptions(state.diffMode, theme))
  const editor = new Editor(host, {
    detectIndentation: false,
    folding: false,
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
    text: WORKBENCH_DIFF_MODIFIED,
    languageId: 'typescript',
  })
  return { element: pane, editor, diffPlugin }
}

function notifyCodeThemeChanged(state: WorkbenchState): void {
  for (const listener of state.codeThemeListeners) listener()
}

function applyCodeTheme(stage: HTMLElement, state: WorkbenchState): void {
  const codePane = state.panes.code
  if (!codePane) return
  applyCodePaneSurface(codePane.element, stage, state.themeId)
  codePane.editor.setTheme(resolveEditorTheme(stage, state.themeId))
  notifyCodeThemeChanged(state)
}

function refreshAllThemes(stage: HTMLElement, state: WorkbenchState): void {
  const paperTheme = paletteTheme(stage, 'code-bg')
  if (state.panes.code && state.themeId === 'paper') {
    applyCodeTheme(stage, state)
  }
  state.panes.markdown?.editor.setTheme(paperTheme)
  state.panes.composer?.editor.setTheme(paperTheme)
  if (state.panes.diff) {
    state.panes.diff.editor.setTheme(paperTheme)
    state.panes.diff.diffPlugin?.originalEditor?.setTheme(paperTheme)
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
  switchMode: (nextMode: WorkbenchMode) => void,
): void {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-wb-mode]'))
  const activate = (button: HTMLButtonElement): void => {
    const next = button.dataset.wbMode as WorkbenchMode | undefined
    if (!next || next === state.mode) return
    switchMode(next)
  }
  for (const button of buttons) {
    button.addEventListener('click', () => activate(button))
  }
  bindTablistKeyboard(buttons, activate)
}

function bindCodeControls(root: HTMLElement, stage: HTMLElement, state: WorkbenchState): void {
  const themeSelect = root.querySelector<HTMLSelectElement>('[data-theme-select]')
  themeSelect?.addEventListener('change', () => {
    state.themeId = themeSelect.value as WorkbenchThemeId
    applyCodeTheme(stage, state)
  })
  const findButton = root.querySelector<HTMLButtonElement>('[data-wb-find]')
  findButton?.addEventListener('click', () => {
    if (state.mode !== 'code' || !state.panes.code) return
    state.panes.code.editor.openFind()
  })
}

function bindMarkdownControls(root: HTMLElement, state: WorkbenchState): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-md-mode]')) {
    button.addEventListener('click', () => {
      const next = button.dataset.mdMode as MarkdownMode | undefined
      if (!next || next === state.markdownMode) return
      state.markdownMode = next
      syncSubmodeButtons(root, '[data-md-mode]', next)
      const editor = state.panes.markdown?.editor
      if (!editor) return
      editor.reconfigure({ kit: markdownEditor({ mode: next, authoring: true }) })
    })
  }
}

function bindComposerControls(root: HTMLElement, state: WorkbenchState): void {
  const sendButton = root.querySelector<HTMLButtonElement>('[data-composer-send]')
  sendButton?.addEventListener('click', () => submitComposer(root, state))

  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-insert-chip]')) {
    button.addEventListener('click', () => {
      const chip = button.dataset.insertChip
      const editor = state.panes.composer?.editor
      if (!chip || state.mode !== 'composer' || !editor) return
      const current = editor.materializeFullText()
      const spacer = current.length === 0 || current.endsWith(' ') ? '' : ' '
      editor.setText(`${current}${spacer}${chip} `)
      editor.focus()
    })
  }
}

function bindDiffControls(root: HTMLElement, stage: HTMLElement, state: WorkbenchState): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-diff-mode]')) {
    button.addEventListener('click', () => {
      const next = button.dataset.diffMode as DiffViewMode | undefined
      if (!next || next === state.diffMode) return
      state.diffMode = next
      syncSubmodeButtons(root, '[data-diff-mode]', next)
      const diffPlugin = state.panes.diff?.diffPlugin
      if (!diffPlugin) return
      diffPlugin.configure(diffPluginOptions(next, paletteTheme(stage, 'code-bg')))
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
  const subpathNode = root.querySelector<HTMLElement>('[data-kit-subpath]')
  const panelNode = root.querySelector<HTMLElement>('[data-kit-panel]')
  const copyButton = root.querySelector<HTMLButtonElement>('[data-kit-copy]')
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-kit-tab]'))
  const blocks = Array.from(root.querySelectorAll<HTMLElement>('[data-kit-pre]'))
  if (!subpathNode || blocks.length === 0) return

  let activeCode = KIT_SNIPPETS[0]!.code
  let resetTimer: number | undefined

  const selectKit = (id: KitSnippetId): void => {
    const snippet = KIT_SNIPPETS.find((item) => item.id === id)
    if (!snippet) return
    activeCode = snippet.code
    subpathNode.textContent = snippet.subpath
    for (const block of blocks) {
      block.hidden = block.dataset.kitPre !== id
    }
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
