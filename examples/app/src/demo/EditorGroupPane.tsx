import { lazy, Suspense, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { BarTab, BarTabStrip, FileTypeIcon, StrokeIcon } from '@shaulavo/workbench'
import type { EditorTheme } from '@singapore-editor/core'
import type { DiffViewMode } from '@singapore-editor/diff/editor'
import type { Editor } from '@singapore-editor/dom'
import type { HighlightingService, HighlightingThemeSource } from '@singapore-editor/highlighting'
import type { MarkdownPaneMode } from './MarkdownEditorPane.tsx'
import type {
  TypeScriptLspDiagnosticSummary,
  TypeScriptLspStatus,
} from '@singapore-editor/typescript-lsp'
import { CodeEditorPane, type EditorCursorInfo, type EditorJumpRequest } from './CodeEditorPane.tsx'
import {
  fileLabel,
  findCuratedMeta,
  LARGE_FILE_PATH,
  type DemoWorkspaceStore,
} from './workspace.ts'

const MarkdownEditorPane = lazy(() =>
  import('./MarkdownEditorPane.tsx').then((mod) => ({ default: mod.MarkdownEditorPane })),
)
const DiffShowcasePane = lazy(() =>
  import('./DiffShowcasePane.tsx').then((mod) => ({ default: mod.DiffShowcasePane })),
)
const ComposerShowcasePane = lazy(() =>
  import('./ComposerShowcasePane.tsx').then((mod) => ({ default: mod.ComposerShowcasePane })),
)
const CollabShowcasePane = lazy(() =>
  import('./CollabShowcasePane.tsx').then((mod) => ({ default: mod.CollabShowcasePane })),
)

export type DemoEditorGroup = {
  readonly id: 'primary' | 'secondary'
  readonly tabs: readonly string[]
  readonly activePath: string | null
}

export type EditorGroupPaneProps = {
  readonly group: DemoEditorGroup
  readonly isActiveGroup: boolean
  readonly canSplit: boolean
  readonly canCloseGroup: boolean
  readonly workspace: DemoWorkspaceStore
  readonly dirtyPaths: ReadonlySet<string>
  readonly editorTheme: EditorTheme
  readonly highlightingService: HighlightingService
  readonly highlightingTheme: HighlightingThemeSource
  readonly isNarrow: boolean
  readonly wordWrap: boolean
  readonly showMinimap: boolean
  readonly markdownMode: MarkdownPaneMode
  readonly diffMode: DiffViewMode
  readonly diffResetSeq: number
  readonly largeOpenStats: { readonly ms: number; readonly lines: number } | null
  readonly jumpRequest: EditorJumpRequest | null
  readonly onConsumeJumpRequest: (seq: number) => void
  readonly onFocusGroup: () => void
  readonly onSelectTab: (path: string) => void
  readonly onCloseTab: (path: string) => void
  readonly onSplitGroup: () => void
  readonly onCloseGroup: () => void
  readonly onChangeMarkdownMode: (mode: MarkdownPaneMode) => void
  readonly onChangeDiffMode: (mode: DiffViewMode) => void
  readonly onResetDiff: () => void
  readonly onJumpLargeLine: (line: number) => void
  readonly onTriggerFind: () => void
  readonly onOpenFilePath: (path: string, line?: number) => void
  readonly onEditorReady: (editor: Editor | null) => void
  readonly onCursorChange: (info: EditorCursorInfo) => void
  readonly onLargeOpenMeasured: (ms: number, lineCount: number) => void
  readonly onTypeScriptStatus: (
    path: string,
    status: TypeScriptLspStatus,
    diagnostics: TypeScriptLspDiagnosticSummary | null,
  ) => void
}

function renderModeControls(props: EditorGroupPaneProps): ReactNode {
  const path = props.group.activePath
  if (!path) return null
  const meta = findCuratedMeta(path)

  if (meta?.kind === 'markdown') {
    const modes: readonly { readonly id: MarkdownPaneMode; readonly label: string }[] = [
      { id: 'reveal', label: 'Reveal' },
      { id: 'visual', label: 'Visual' },
      { id: 'preview', label: 'Preview' },
      { id: 'source', label: 'Source' },
      { id: 'split', label: 'Split' },
    ]
    return (
      <div className='demo-segmented' role='group' aria-label='Markdown mode'>
        {modes.map((item) => (
          <button
            key={item.id}
            type='button'
            className='demo-seg-btn'
            data-testid={`demo-md-${item.id}`}
            aria-pressed={props.markdownMode === item.id}
            onClick={() => props.onChangeMarkdownMode(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
    )
  }

  if (meta?.kind === 'diff') {
    return (
      <div className='demo-tab-inline-controls'>
        <div className='demo-segmented' role='group' aria-label='Diff layout'>
          <button
            type='button'
            className='demo-seg-btn'
            data-testid='demo-diff-split'
            aria-pressed={props.diffMode === 'split'}
            onClick={() => props.onChangeDiffMode('split')}
          >
            Split
          </button>
          <button
            type='button'
            className='demo-seg-btn'
            data-testid='demo-diff-unified'
            aria-pressed={props.diffMode === 'unified'}
            onClick={() => props.onChangeDiffMode('unified')}
          >
            Unified
          </button>
        </div>
        <button
          type='button'
          className='wb-icon-button demo-tab-action-btn'
          title='Reset diff edits'
          aria-label='Reset diff edits'
          data-testid='demo-diff-reset'
          onClick={props.onResetDiff}
        >
          <StrokeIcon name='refresh' />
        </button>
      </div>
    )
  }

  if (path === LARGE_FILE_PATH) {
    return (
      <div className='demo-tab-inline-controls'>
        {props.largeOpenStats ? (
          <span className='demo-metric-pill' data-testid='demo-large-metric'>
            {props.largeOpenStats.lines.toLocaleString()} lines ·{' '}
            {props.largeOpenStats.ms.toFixed(1)} ms
          </span>
        ) : null}
        <button
          type='button'
          className='demo-mini-btn'
          data-testid='demo-jump-1'
          onClick={() => props.onJumpLargeLine(1)}
        >
          L1
        </button>
        <button
          type='button'
          className='demo-mini-btn'
          data-testid='demo-jump-50000'
          onClick={() => props.onJumpLargeLine(50_000)}
        >
          L50k
        </button>
        <button
          type='button'
          className='demo-mini-btn'
          data-testid='demo-jump-100000'
          onClick={() => props.onJumpLargeLine(100_000)}
        >
          L100k
        </button>
      </div>
    )
  }

  if (meta?.kind === 'code' || !meta) {
    return (
      <button
        type='button'
        className='wb-icon-button demo-tab-action-btn'
        title='Find and replace (Ctrl+F)'
        aria-label='Find and replace'
        data-testid='demo-find-trigger'
        onClick={props.onTriggerFind}
      >
        <StrokeIcon name='search' />
      </button>
    )
  }

  return null
}

function renderActivePane(props: EditorGroupPaneProps): ReactNode {
  const path = props.group.activePath
  if (!path) {
    return (
      <div className='demo-empty-group' data-testid='demo-empty-group'>
        <strong>No file open</strong>
        <p>Select any file from the explorer or press Ctrl+K to open a showcase.</p>
      </div>
    )
  }

  const meta = findCuratedMeta(path)

  if (meta?.kind === 'markdown') {
    return (
      <MarkdownEditorPane
        key={path}
        path={path}
        workspace={props.workspace}
        mode={props.markdownMode}
        editorTheme={props.editorTheme}
        highlightingService={props.highlightingService}
        highlightingTheme={props.highlightingTheme}
        isNarrow={props.isNarrow}
        onEditorReady={props.onEditorReady}
        onCursorChange={props.onCursorChange}
      />
    )
  }

  if (meta?.kind === 'diff') {
    return (
      <DiffShowcasePane
        key={path}
        path={path}
        workspace={props.workspace}
        mode={props.diffMode}
        resetSeq={props.diffResetSeq}
        editorTheme={props.editorTheme}
        highlightingService={props.highlightingService}
        highlightingTheme={props.highlightingTheme}
        isNarrow={props.isNarrow}
        onEditorReady={props.onEditorReady}
        onCursorChange={props.onCursorChange}
      />
    )
  }

  if (meta?.kind === 'composer') {
    return (
      <ComposerShowcasePane
        key={path}
        path={path}
        workspace={props.workspace}
        editorTheme={props.editorTheme}
        highlightingService={props.highlightingService}
        highlightingTheme={props.highlightingTheme}
        onOpenFilePath={(target) => props.onOpenFilePath(target)}
      />
    )
  }

  if (meta?.kind === 'collab') {
    return (
      <CollabShowcasePane
        key={path}
        path={path}
        workspace={props.workspace}
        editorTheme={props.editorTheme}
        highlightingService={props.highlightingService}
        highlightingTheme={props.highlightingTheme}
        isNarrow={props.isNarrow}
        onEditorReady={props.onEditorReady}
        onCursorChange={props.onCursorChange}
      />
    )
  }

  return (
    <CodeEditorPane
      key={path}
      path={path}
      workspace={props.workspace}
      editorTheme={props.editorTheme}
      highlightingService={props.highlightingService}
      highlightingTheme={props.highlightingTheme}
      isNarrow={props.isNarrow}
      wordWrap={props.wordWrap}
      showMinimap={props.showMinimap}
      jumpRequest={props.jumpRequest}
      onConsumeJumpRequest={props.onConsumeJumpRequest}
      onEditorReady={props.onEditorReady}
      onCursorChange={props.onCursorChange}
      onLargeOpenMeasured={props.onLargeOpenMeasured}
      onTypeScriptStatus={props.onTypeScriptStatus}
      onOpenFilePath={props.onOpenFilePath}
    />
  )
}

function tabIdFor(groupId: 'primary' | 'secondary', path: string): string {
  const slug = path.replace(/[^a-zA-Z0-9_-]/g, '-')
  return `demo-tab-btn-${groupId}-${slug}`
}

function nextTabIndexForKey(key: string, currentIndex: number, total: number): number | null {
  if (total <= 1) return null
  if (key === 'ArrowRight') return (currentIndex + 1) % total
  if (key === 'ArrowLeft') return (currentIndex - 1 + total) % total
  if (key === 'Home') return 0
  if (key === 'End') return total - 1
  return null
}

export function EditorGroupPane(props: EditorGroupPaneProps) {
  const { group, isActiveGroup, canSplit, canCloseGroup, dirtyPaths } = props
  const tabElementsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const panelId = `demo-editor-panel-${group.id}`
  const activeTabId = group.activePath ? tabIdFor(group.id, group.activePath) : undefined

  useEffect(() => {
    for (const tabPath of group.tabs) {
      const trigger = tabElementsRef.current
        .get(tabPath)
        ?.querySelector<HTMLButtonElement>('button[role="tab"]')
      if (!trigger) continue
      trigger.id = tabIdFor(group.id, tabPath)
      trigger.setAttribute('aria-controls', panelId)
    }
  }, [group.id, group.tabs, panelId])

  function handleTabKeyDown(index: number, event: KeyboardEvent<HTMLButtonElement>): void {
    const nextIndex = nextTabIndexForKey(event.key, index, group.tabs.length)
    if (nextIndex === null) return
    const nextPath = group.tabs[nextIndex]
    if (!nextPath) return
    event.preventDefault()
    props.onSelectTab(nextPath)
    const nextTrigger = tabElementsRef.current
      .get(nextPath)
      ?.querySelector<HTMLButtonElement>('button[role="tab"]')
    nextTrigger?.focus()
    nextTrigger?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  const tabActions = (
    <div className='demo-tab-actions'>
      {renderModeControls(props)}
      {canSplit ? (
        <button
          type='button'
          className='wb-icon-button demo-tab-action-btn'
          title='Split editor right'
          aria-label='Split editor right'
          data-testid='demo-split-pane'
          onClick={props.onSplitGroup}
        >
          <StrokeIcon name='split' />
        </button>
      ) : null}
      {canCloseGroup ? (
        <button
          type='button'
          className='wb-icon-button demo-tab-action-btn'
          title='Close split pane'
          aria-label='Close split pane'
          data-testid='demo-close-split'
          onClick={props.onCloseGroup}
        >
          <StrokeIcon name='close' />
        </button>
      ) : null}
    </div>
  )

  return (
    <section
      className='demo-editor-group'
      data-group-id={group.id}
      data-active-group={isActiveGroup ? 'true' : 'false'}
      data-testid={`demo-editor-group-${group.id}`}
      onPointerDown={props.onFocusGroup}
    >
      <BarTabStrip label={`Open tabs (${group.id})`} actions={tabActions}>
        {group.tabs.map((tabPath, index) => (
          <BarTab
            key={tabPath}
            tabRef={(node) => {
              if (node) tabElementsRef.current.set(tabPath, node)
              else tabElementsRef.current.delete(tabPath)
            }}
            active={tabPath === group.activePath}
            label={fileLabel(tabPath)}
            title={tabPath}
            dirty={dirtyPaths.has(tabPath)}
            data-testid={`demo-tab-${tabPath}`}
            icon={<FileTypeIcon entry={{ name: tabPath, type: 'file' }} />}
            onActivate={() => props.onSelectTab(tabPath)}
            onTabKeyDown={(event) => handleTabKeyDown(index, event)}
            onClose={() => props.onCloseTab(tabPath)}
          />
        ))}
      </BarTabStrip>

      <div className='demo-editor-body' role='tabpanel' id={panelId} aria-labelledby={activeTabId}>
        <Suspense fallback={<div className='demo-empty-group'>Loading view…</div>}>
          {renderActivePane(props)}
        </Suspense>
      </div>
    </section>
  )
}
