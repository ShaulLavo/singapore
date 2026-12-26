import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  CommandPalette,
  DesktopSplitGrid,
  FileIconSprite,
  FileTypeIcon,
  Kbd,
  MobilePaneShell,
  StatusBar,
  StrokeIcon,
  TitleBar,
  ToolPane,
  WorkbenchShell,
  useSubscribable,
  type CommandPaletteItem,
} from '@shaulavo/workbench'
import {
  DEFAULT_PANE_GEOMETRY,
  type GlobalPaneGeometry,
  type LayoutAdapter,
  type WorkbenchPaneId,
} from '@shaulavo/workbench/core'
import { FileTreeModel, FileTreeView } from '@shaulavo/workbench/tree'
import type { DiffViewMode } from '@singapore-editor/diff/editor'
import type { Editor } from '@singapore-editor/dom'
import { createHighlightingService } from '@singapore-editor/highlighting'
import type { MarkdownMode } from '@singapore-editor/markdown'
import type {
  TypeScriptLspDiagnosticSummary,
  TypeScriptLspStatus,
} from '@singapore-editor/typescript-lsp'
import type { EditorCursorInfo, EditorJumpRequest } from './CodeEditorPane.tsx'
import { EditorGroupPane, type DemoEditorGroup } from './EditorGroupPane.tsx'
import {
  buildSyncedEditorTheme,
  createDemoHighlightingThemeSource,
  DEFAULT_DARK_THEME_ID,
  DEMO_THEMES,
  findDemoTheme,
  toggleThemeScheme,
  type DemoThemeId,
} from './themes.ts'
import {
  createCell,
  createDemoWorkspace,
  CURATED_DIRECTORIES,
  CURATED_FILES,
  DEFAULT_OPEN_TABS,
  fileLabel,
  findCuratedMeta,
  LARGE_FILE_PATH,
  languageIdForDemoPath,
} from './workspace.ts'
import { useStableCallback } from './useStableCallback'

function initialThemeId(): DemoThemeId {
  if (typeof window === 'undefined') return DEFAULT_DARK_THEME_ID
  try {
    const saved = window.localStorage.getItem('singapore-demo-theme')
    if (saved && DEMO_THEMES.some((item) => item.id === saved)) return saved as DemoThemeId
  } catch {
    // Ignore storage access errors in restricted frames.
  }
  return DEFAULT_DARK_THEME_ID
}

function readIsPhone(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches
}

function docsHref(): string {
  if (typeof window === 'undefined') return 'https://singapore.shaulavo.dev/'
  if (window.location.pathname.startsWith('/demo')) return '/'
  return 'https://singapore.shaulavo.dev/'
}

function isSingletonShowcasePath(path: string): boolean {
  const kind = findCuratedMeta(path)?.kind
  return kind === 'composer' || kind === 'collab'
}

type TypeScriptPaneStatus = {
  readonly status: TypeScriptLspStatus
  readonly diagnostics: TypeScriptLspDiagnosticSummary | null
}

function formatTypeScriptLabel(
  status: TypeScriptLspStatus,
  diagnostics: TypeScriptLspDiagnosticSummary | null,
): string | null {
  if (status === 'idle') return null
  if (status === 'loading') return 'TS loading…'
  if (status === 'error') return 'TS unavailable'
  if (!diagnostics) return 'TS ready'
  const { error, warning } = diagnostics.counts
  if (error === 0 && warning === 0) return 'TS · 0 issues'
  const parts: string[] = []
  if (error > 0) parts.push(`${error} ${error === 1 ? 'error' : 'errors'}`)
  if (warning > 0) parts.push(`${warning} ${warning === 1 ? 'warning' : 'warnings'}`)
  return `TS · ${parts.join(', ')}`
}

export function DemoApp() {
  const [workspace] = useState(() => createDemoWorkspace())
  const [themeId, setThemeId] = useState<DemoThemeId>(() => initialThemeId())
  const [highlightingTheme] = useState(() => createDemoHighlightingThemeSource(initialThemeId()))
  const [highlightingService] = useState(() =>
    createHighlightingService({
      resolveTheme: async (id) => findDemoTheme(id).vscode,
    }),
  )

  const [isPhone, setIsPhone] = useState<boolean>(() => readIsPhone())
  const [paletteOpen, setPaletteOpen] = useState(false)
  // Find waits for the palette to close or the editor pane to show; both re-run the effect below.
  const pendingFindRef = useRef(false)
  const [wordWrap, setWordWrap] = useState(true)
  const [showMinimap, setShowMinimap] = useState(true)
  const [markdownMode, setMarkdownMode] = useState<MarkdownMode>('reveal')
  const [diffMode, setDiffMode] = useState<DiffViewMode>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 900 ? 'split' : 'unified',
  )
  const [diffResetSeq, setDiffResetSeq] = useState(0)
  const [largeOpenStats, setLargeOpenStats] = useState<{
    readonly ms: number
    readonly lines: number
  } | null>(null)
  const [jumpRequest, setJumpRequest] = useState<EditorJumpRequest | null>(null)

  const [primaryGroup, setPrimaryGroup] = useState<DemoEditorGroup>({
    id: 'primary',
    tabs: DEFAULT_OPEN_TABS,
    activePath: 'src/App.tsx',
  })
  const [secondaryGroup, setSecondaryGroup] = useState<DemoEditorGroup | null>(null)
  const [activeGroupId, setActiveGroupId] = useState<'primary' | 'secondary'>('primary')

  const [cursorInfo, setCursorInfo] = useState<EditorCursorInfo>({
    line: 1,
    column: 1,
    lineCount: 1,
  })
  const [tsByGroup, setTsByGroup] = useState<
    Readonly<Record<'primary' | 'secondary', Readonly<Record<string, TypeScriptPaneStatus>>>>
  >({
    primary: {},
    secondary: {},
  })

  const primaryEditorRef = useRef<Editor | null>(null)
  const secondaryEditorRef = useRef<Editor | null>(null)
  const nextJumpSeqRef = useRef(0)

  const [layout] = useState<LayoutAdapter>(() => {
    const geometry = createCell<GlobalPaneGeometry>({
      ...DEFAULT_PANE_GEOMETRY,
      explorerOpen: true,
      explorerWidthPx: 248,
      previewOpen: false,
      terminalOpen: false,
    })
    const mobileActivePane = createCell<WorkbenchPaneId>('editor')
    return {
      geometry,
      setGeometry: geometry.set,
      commitGeometry: () => undefined,
      mobileActivePane,
      setMobileActivePane: mobileActivePane.set,
    }
  })

  const [treeModel] = useState(() => {
    const model = new FileTreeModel()
    for (const dir of CURATED_DIRECTORIES) {
      model.setExpanded(dir, true)
    }
    return model
  })

  const dirtyPaths = useSubscribable(workspace.dirtyPaths)
  const fileList = useSubscribable(workspace.fileList)
  const mobilePane = useSubscribable(layout.mobileActivePane)
  const themePreset = findDemoTheme(themeId)
  const editorTheme = useMemo(() => buildSyncedEditorTheme(themePreset), [themePreset])

  const effectiveGroupId: 'primary' | 'secondary' =
    isPhone || !secondaryGroup ? 'primary' : activeGroupId
  const activeGroup =
    effectiveGroupId === 'secondary' && secondaryGroup ? secondaryGroup : primaryGroup
  const activePath = activeGroup.activePath

  useEffect(() => {
    return () => {
      void highlightingService.dispose()
    }
  }, [highlightingService])

  useEffect(() => {
    highlightingTheme.setThemeId(themeId)
    document.documentElement.dataset.theme = themePreset.scheme
    document.documentElement.dataset.demoTheme = themeId
    document.documentElement.classList.toggle('dark', themePreset.scheme === 'dark')
    try {
      window.localStorage.setItem('singapore-demo-theme', themeId)
    } catch {
      // Ignore storage persistence errors.
    }
  }, [highlightingTheme, themeId, themePreset.scheme])

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 768px)')
    const onChange = (): void => {
      setIsPhone(mq.matches)
      if (mq.matches) setActiveGroupId('primary')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  function recordTypeScriptStatus(
    groupId: 'primary' | 'secondary',
    path: string,
    status: TypeScriptLspStatus,
    diagnostics: TypeScriptLspDiagnosticSummary | null,
  ): void {
    setTsByGroup((prev) => ({
      ...prev,
      [groupId]: {
        ...prev[groupId],
        [path]: { status, diagnostics },
      },
    }))
  }

  function removeTabFromGroup(group: DemoEditorGroup, path: string): DemoEditorGroup {
    if (!group.tabs.includes(path)) return group
    const remaining = group.tabs.filter((tab) => tab !== path)
    const nextActive = group.activePath === path ? (remaining[0] ?? null) : group.activePath
    return { ...group, tabs: remaining, activePath: nextActive }
  }

  function detachTabFromGroup(groupId: 'primary' | 'secondary', path: string): void {
    if (groupId === 'primary') {
      setPrimaryGroup((prev) => removeTabFromGroup(prev, path))
      return
    }
    setSecondaryGroup((prev) => {
      if (!prev) return null
      const updated = removeTabFromGroup(prev, path)
      return updated.tabs.length > 0 ? updated : null
    })
  }

  function reconcileSingletonOtherGroup(
    path: string,
    targetGroupId: 'primary' | 'secondary',
  ): boolean {
    if (!isSingletonShowcasePath(path) || !secondaryGroup) return false
    const otherGroupId = targetGroupId === 'primary' ? 'secondary' : 'primary'
    const otherGroup = otherGroupId === 'primary' ? primaryGroup : secondaryGroup
    if (!isPhone && otherGroup.activePath === path) {
      setActiveGroupId(otherGroupId)
      return true
    }
    if (otherGroup.tabs.includes(path)) {
      detachTabFromGroup(otherGroupId, path)
    }
    return false
  }

  const openFileInGroup = useStableCallback(
    (path: string, targetGroupId: 'primary' | 'secondary', line?: number): void => {
      const resolvedGroupId: 'primary' | 'secondary' =
        isPhone || !secondaryGroup ? 'primary' : targetGroupId
      if (reconcileSingletonOtherGroup(path, resolvedGroupId)) return

      const updateGroup = (group: DemoEditorGroup): DemoEditorGroup => ({
        ...group,
        tabs: group.tabs.includes(path) ? group.tabs : group.tabs.concat([path]),
        activePath: path,
      })

      if (resolvedGroupId === 'secondary' && secondaryGroup) {
        setSecondaryGroup((prev) => (prev ? updateGroup(prev) : prev))
        setActiveGroupId('secondary')
      } else {
        setPrimaryGroup(updateGroup)
        setActiveGroupId('primary')
      }

      if (isPhone) {
        layout.setMobileActivePane('editor')
      }
      if (line !== undefined) {
        nextJumpSeqRef.current += 1
        const seq = nextJumpSeqRef.current
        setJumpRequest({
          groupId: resolvedGroupId,
          path,
          line,
          seq,
        })
      }
    },
  )

  function consumeJumpRequest(seq: number): void {
    setJumpRequest((prev) => (prev?.seq === seq ? null : prev))
  }

  function closeTabInGroup(groupId: 'primary' | 'secondary', path: string): void {
    if (groupId === 'secondary') {
      setSecondaryGroup((prev) => {
        if (!prev) return null
        const remaining = prev.tabs.filter((tab) => tab !== path)
        if (remaining.length === 0) {
          setActiveGroupId('primary')
          return null
        }
        const nextActive = prev.activePath === path ? (remaining[0] ?? null) : prev.activePath
        return { ...prev, tabs: remaining, activePath: nextActive }
      })
      return
    }

    setPrimaryGroup((prev) => {
      const remaining = prev.tabs.filter((tab) => tab !== path)
      const nextActive = prev.activePath === path ? (remaining[0] ?? null) : prev.activePath
      return { ...prev, tabs: remaining, activePath: nextActive }
    })
  }

  const toggleSplitPane = useStableCallback((): void => {
    if (secondaryGroup) {
      setSecondaryGroup(null)
      setActiveGroupId('primary')
      setTsByGroup((prev) => ({ ...prev, secondary: {} }))
      return
    }
    const splitPath =
      primaryGroup.activePath === 'src/App.tsx' ? 'docs/release-notes.md' : 'src/App.tsx'
    setSecondaryGroup({
      id: 'secondary',
      tabs: [splitPath],
      activePath: splitPath,
    })
    setActiveGroupId('secondary')
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey
      if (!mod) return
      const key = event.key.toLowerCase()
      if (key === 'k' || (event.shiftKey && key === 'p')) {
        event.preventDefault()
        setPaletteOpen((open) => !open)
        return
      }
      if (key === '\\' && !isPhone) {
        event.preventDefault()
        toggleSplitPane()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isPhone, toggleSplitPane])

  useEffect(() => {
    if (!pendingFindRef.current || paletteOpen) return
    if (isPhone && mobilePane !== 'editor') return
    const editor =
      effectiveGroupId === 'secondary' && secondaryGroup
        ? secondaryEditorRef.current
        : primaryEditorRef.current
    editor?.openFind()
    pendingFindRef.current = false
  }, [paletteOpen, isPhone, mobilePane, effectiveGroupId, secondaryGroup])

  const triggerActiveFind = useStableCallback((): void => {
    if (isPhone) {
      layout.setMobileActivePane('editor')
    }
    if (paletteOpen || (isPhone && mobilePane !== 'editor')) {
      pendingFindRef.current = true
      return
    }
    const editor =
      effectiveGroupId === 'secondary' && secondaryGroup
        ? secondaryEditorRef.current
        : primaryEditorRef.current
    editor?.openFind()
  })

  const jumpToLargeLine = useStableCallback((line: number): void => {
    openFileInGroup(LARGE_FILE_PATH, effectiveGroupId, line)
  })

  const paletteItems = useMemo<readonly CommandPaletteItem[]>(() => {
    const fileItems: CommandPaletteItem[] = fileList.map((filePath) => {
      const meta = findCuratedMeta(filePath)
      return {
        id: `open:${filePath}`,
        category: 'File',
        label: fileLabel(filePath),
        detail: meta ? `${filePath} · ${meta.description}` : filePath,
        icon: <FileTypeIcon entry={{ name: filePath, type: 'file' }} />,
        onSelect: () => openFileInGroup(filePath, effectiveGroupId),
      }
    })

    const themeItems: CommandPaletteItem[] = DEMO_THEMES.map((preset) => ({
      id: `theme:${preset.id}`,
      category: 'Theme',
      label: preset.label,
      detail: preset.id === themeId ? 'Active theme' : `${preset.scheme} VS Code theme`,
      icon: <span className='demo-swatch-dot' style={{ backgroundColor: preset.swatch }} />,
      onSelect: () => setThemeId(preset.id),
    }))

    const actionItems: CommandPaletteItem[] = [
      {
        id: 'action:toggle-scheme',
        category: 'Appearance',
        label: `Switch to ${themePreset.scheme === 'dark' ? 'Light' : 'Dark'} mode`,
        onSelect: () => setThemeId(toggleThemeScheme(themePreset)),
      },
      {
        id: 'action:toggle-split',
        category: 'Layout',
        label: secondaryGroup ? 'Close split editor pane' : 'Split editor right',
        hint: 'Ctrl+\\',
        disabled: isPhone,
        onSelect: toggleSplitPane,
      },
      {
        id: 'action:find',
        category: 'Editor',
        label: 'Find and replace in active editor',
        hint: 'Ctrl+F',
        onSelect: triggerActiveFind,
      },
      {
        id: 'action:toggle-wrap',
        category: 'Editor',
        label: wordWrap ? 'Disable word wrap' : 'Enable word wrap',
        onSelect: () => setWordWrap((value) => !value),
      },
      {
        id: 'action:toggle-minimap',
        category: 'Editor',
        label: showMinimap ? 'Hide minimap' : 'Show minimap',
        disabled: isPhone,
        onSelect: () => setShowMinimap((value) => !value),
      },
      {
        id: 'action:jump-50k',
        category: 'Benchmark',
        label: 'Open 100k-line file at line 50,000',
        detail: LARGE_FILE_PATH,
        onSelect: () => jumpToLargeLine(50_000),
      },
      {
        id: 'action:jump-100k',
        category: 'Benchmark',
        label: 'Open 100k-line file at line 100,000',
        detail: LARGE_FILE_PATH,
        onSelect: () => jumpToLargeLine(100_000),
      },
    ]

    return actionItems.concat(fileItems, themeItems)
  }, [
    fileList,
    effectiveGroupId,
    secondaryGroup,
    themeId,
    themePreset,
    isPhone,
    wordWrap,
    showMinimap,
    openFileInGroup,
    toggleSplitPane,
    triggerActiveFind,
    jumpToLargeLine,
  ])

  const explorerPane = (
    <ToolPane
      title='Explorer'
      actions={
        <span className='demo-explorer-count' title='Curated instant workspace files'>
          {fileList.length} files
        </span>
      }
    >
      <FileTreeView
        model={treeModel}
        adapter={workspace.fs}
        label='Singapore workspace files'
        showFilter
        filterPlaceholder='Filter files…'
        activePath={activePath}
        renderRowDecoration={(row) => {
          if (row.kind !== 'file') return null
          const meta = findCuratedMeta(row.path)
          if (!meta) return null
          return (
            <span className='demo-tree-badge' data-kind={meta.kind}>
              {meta.badge}
            </span>
          )
        }}
        onOpenFile={(path) => openFileInGroup(path, effectiveGroupId)}
      />
    </ToolPane>
  )

  const primaryJumpRequest =
    jumpRequest && jumpRequest.groupId === 'primary' && jumpRequest.path === primaryGroup.activePath
      ? jumpRequest
      : null
  const secondaryJumpRequest =
    jumpRequest &&
    secondaryGroup &&
    jumpRequest.groupId === 'secondary' &&
    jumpRequest.path === secondaryGroup.activePath
      ? jumpRequest
      : null

  const editorArea = (
    <div className='demo-editor-groups' data-split={!isPhone && secondaryGroup ? 'true' : 'false'}>
      <EditorGroupPane
        group={primaryGroup}
        isActiveGroup={effectiveGroupId === 'primary'}
        canSplit={!isPhone && !secondaryGroup}
        canCloseGroup={false}
        workspace={workspace}
        dirtyPaths={dirtyPaths}
        editorTheme={editorTheme}
        highlightingService={highlightingService}
        highlightingTheme={highlightingTheme}
        isNarrow={isPhone}
        wordWrap={wordWrap}
        showMinimap={showMinimap}
        markdownMode={markdownMode}
        diffMode={diffMode}
        diffResetSeq={diffResetSeq}
        largeOpenStats={largeOpenStats}
        jumpRequest={primaryJumpRequest}
        onConsumeJumpRequest={consumeJumpRequest}
        onFocusGroup={() => setActiveGroupId('primary')}
        onSelectTab={(path) => openFileInGroup(path, 'primary')}
        onCloseTab={(path) => closeTabInGroup('primary', path)}
        onSplitGroup={toggleSplitPane}
        onCloseGroup={() => undefined}
        onChangeMarkdownMode={setMarkdownMode}
        onChangeDiffMode={setDiffMode}
        onResetDiff={() => setDiffResetSeq((seq) => seq + 1)}
        onJumpLargeLine={jumpToLargeLine}
        onTriggerFind={triggerActiveFind}
        onOpenFilePath={(path, line) => openFileInGroup(path, 'primary', line)}
        onEditorReady={(editor) => {
          primaryEditorRef.current = editor
        }}
        onCursorChange={(info) => {
          if (effectiveGroupId === 'primary') setCursorInfo(info)
        }}
        onLargeOpenMeasured={(ms, lines) => setLargeOpenStats({ ms, lines })}
        onTypeScriptStatus={(path, status, diagnostics) => {
          recordTypeScriptStatus('primary', path, status, diagnostics)
        }}
      />

      {!isPhone && secondaryGroup ? (
        <>
          <div className='demo-split-divider' role='separator' aria-orientation='vertical' />
          <EditorGroupPane
            group={secondaryGroup}
            isActiveGroup={effectiveGroupId === 'secondary'}
            canSplit={false}
            canCloseGroup
            workspace={workspace}
            dirtyPaths={dirtyPaths}
            editorTheme={editorTheme}
            highlightingService={highlightingService}
            highlightingTheme={highlightingTheme}
            isNarrow={false}
            wordWrap={wordWrap}
            showMinimap={false}
            markdownMode={markdownMode}
            diffMode={diffMode}
            diffResetSeq={diffResetSeq}
            largeOpenStats={largeOpenStats}
            jumpRequest={secondaryJumpRequest}
            onConsumeJumpRequest={consumeJumpRequest}
            onFocusGroup={() => setActiveGroupId('secondary')}
            onSelectTab={(path) => openFileInGroup(path, 'secondary')}
            onCloseTab={(path) => closeTabInGroup('secondary', path)}
            onSplitGroup={toggleSplitPane}
            onCloseGroup={toggleSplitPane}
            onChangeMarkdownMode={setMarkdownMode}
            onChangeDiffMode={setDiffMode}
            onResetDiff={() => setDiffResetSeq((seq) => seq + 1)}
            onJumpLargeLine={jumpToLargeLine}
            onTriggerFind={triggerActiveFind}
            onOpenFilePath={(path, line) => openFileInGroup(path, 'secondary', line)}
            onEditorReady={(editor) => {
              secondaryEditorRef.current = editor
            }}
            onCursorChange={(info) => {
              if (effectiveGroupId === 'secondary') setCursorInfo(info)
            }}
            onLargeOpenMeasured={(ms, lines) => setLargeOpenStats({ ms, lines })}
            onTypeScriptStatus={(path, status, diagnostics) => {
              recordTypeScriptStatus('secondary', path, status, diagnostics)
            }}
          />
        </>
      ) : null}
    </div>
  )

  const activeTs = activePath ? tsByGroup[effectiveGroupId][activePath] : undefined
  const tsLabel = activeTs ? formatTypeScriptLabel(activeTs.status, activeTs.diagnostics) : null
  const activeLanguage = activePath ? languageIdForDemoPath(activePath) : 'plain'
  const activeMeta = activePath ? findCuratedMeta(activePath) : undefined

  return (
    <WorkbenchShell
      colorScheme={themePreset.scheme}
      shell={isPhone ? 'phone' : 'desktop'}
      style={themePreset.chrome as CSSProperties}
      data-testid='singapore-workbench-demo'
      data-demo-theme={themeId}
      className='demo-shell'
      titleBar={
        <TitleBar
          leading={
            <div className='demo-brand'>
              <span className='demo-brand-mark' aria-hidden='true'>
                S
              </span>
              <strong className='demo-brand-title'>Singapore</strong>
              {!isPhone ? <span className='demo-brand-sub'>Live Showcase</span> : null}
            </div>
          }
          center={
            !isPhone ? (
              <button
                type='button'
                className='demo-palette-trigger'
                data-testid='demo-open-palette'
                onClick={() => setPaletteOpen(true)}
              >
                <StrokeIcon name='search' />
                <span>Jump to file, theme, or command…</span>
                <Kbd>Ctrl+K</Kbd>
              </button>
            ) : null
          }
          trailing={
            <div className='demo-title-controls'>
              {isPhone ? (
                <button
                  type='button'
                  className='wb-icon-button demo-title-btn'
                  aria-label='Open command palette'
                  data-testid='demo-open-palette'
                  onClick={() => setPaletteOpen(true)}
                >
                  <StrokeIcon name='search' />
                </button>
              ) : null}

              <label className='demo-theme-picker' aria-label='VS Code theme'>
                <span
                  className='demo-swatch-dot'
                  style={{ backgroundColor: themePreset.accent }}
                  aria-hidden='true'
                />
                <select
                  aria-label='VS Code theme'
                  data-testid='demo-theme-select'
                  className='demo-theme-select'
                  value={themeId}
                  onChange={(event) => setThemeId(event.currentTarget.value as DemoThemeId)}
                >
                  {DEMO_THEMES.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type='button'
                className='wb-button demo-scheme-toggle'
                data-testid='demo-toggle-scheme'
                aria-label={`Switch to ${themePreset.scheme === 'dark' ? 'light' : 'dark'} theme`}
                onClick={() => setThemeId(toggleThemeScheme(themePreset))}
              >
                {themePreset.scheme === 'dark' ? 'Dark' : 'Light'}
              </button>

              {!isPhone ? (
                <a className='wb-button demo-docs-link' href={docsHref()}>
                  Docs
                </a>
              ) : null}
            </div>
          }
        />
      }
      statusBar={
        <StatusBar
          leading={
            <div className='demo-status-group'>
              <span className='demo-status-file' data-testid='demo-status-file'>
                {activePath ?? 'No file'}
              </span>
              {activeMeta && !isPhone ? (
                <span className='demo-status-pill'>{activeMeta.badge}</span>
              ) : null}
              {tsLabel && (activePath === 'src/App.tsx' || activePath === 'src/pieceTable.ts') ? (
                <span
                  className='demo-status-ts'
                  data-has-errors={
                    activeTs?.diagnostics && activeTs.diagnostics.counts.error > 0
                      ? 'true'
                      : 'false'
                  }
                  data-testid='demo-status-ts'
                >
                  {tsLabel}
                </span>
              ) : null}
            </div>
          }
          trailing={
            <div className='demo-status-group'>
              <span data-testid='demo-status-cursor'>
                Ln {cursorInfo.line}, Col {cursorInfo.column}
              </span>
              {!isPhone ? <span>{cursorInfo.lineCount.toLocaleString()} lines</span> : null}
              {!isPhone ? <span className='demo-status-lang'>{activeLanguage}</span> : null}
              {!isPhone ? <span data-testid='demo-status-theme'>{themePreset.label}</span> : null}
            </div>
          }
        />
      }
      overlays={
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          items={paletteItems}
          title='Singapore command palette'
          placeholder='Open file, switch VS Code theme, or run command…'
        />
      }
    >
      <FileIconSprite />
      {isPhone ? (
        <MobilePaneShell
          activePane={mobilePane}
          onSelectPane={(pane) => layout.setMobileActivePane(pane)}
          panes={[
            {
              id: 'explorer',
              label: 'Files',
              icon: <StrokeIcon name='folder' />,
              badge: CURATED_FILES.length,
              content: explorerPane,
            },
            {
              id: 'editor',
              label: 'Editor',
              icon: <StrokeIcon name='file' />,
              content: editorArea,
              keepMounted: true,
            },
          ]}
        />
      ) : (
        <DesktopSplitGrid layout={layout} explorer={explorerPane} editor={editorArea} />
      )}
    </WorkbenchShell>
  )
}
