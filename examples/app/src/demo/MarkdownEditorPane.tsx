import { useEffect, useMemo, useRef, useState } from 'react'
import { SplitPane } from '@shaulavo/workbench'
import { createEditorViewSession, type EditorTheme } from '@singapore-editor/core'
import type { Editor, EditorPlugin, EditorState } from '@singapore-editor/dom'
import { createEditorFindPlugin } from '@singapore-editor/find'
import {
  createHighlightingPlugin,
  type HighlightingService,
  type HighlightingThemeSource,
} from '@singapore-editor/highlighting'
import { createMarkdownPlugin, type MarkdownMode } from '@singapore-editor/markdown'
import { useEditor } from '@singapore-editor/react'
import type { EditorCursorInfo } from './CodeEditorPane.tsx'
import type { DemoWorkspaceStore } from './workspace.ts'
import { editorCursorInfo, useMountedEditorReport } from './editorPaneReporting.ts'
import { useStableCallback } from './useStableCallback'
import { connectMarkdownScroll, previewOptions } from './markdownPreview.ts'

export type MarkdownPaneMode = MarkdownMode | 'split'

export type MarkdownEditorPaneProps = {
  readonly path: string
  readonly workspace: DemoWorkspaceStore
  readonly mode: MarkdownPaneMode
  readonly editorTheme: EditorTheme
  readonly highlightingService: HighlightingService
  readonly highlightingTheme: HighlightingThemeSource
  readonly isNarrow: boolean
  readonly onEditorReady: (editor: Editor | null) => void
  readonly onCursorChange: (info: EditorCursorInfo) => void
}

const PROSE_FONT = '"Inter Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'

export function MarkdownEditorPane({
  path,
  workspace,
  mode,
  editorTheme,
  highlightingService,
  highlightingTheme,
  isNarrow,
  onEditorReady,
  onCursorChange,
}: MarkdownEditorPaneProps) {
  const emitCursor = useStableCallback((info: EditorCursorInfo) => {
    onCursorChange(info)
  })

  const split = mode === 'split'
  const [sync, setSync] = useState(true)
  const previewPane = useRef<HTMLDivElement>(null)
  const [printable, setPrintable] = useState(false)
  const markdownPlugin = useMemo(() => createMarkdownPlugin(), [])
  useEffect(() => {
    markdownPlugin.configure({
      ...previewOptions(highlightingService, editorTheme),
      mode: split ? 'source' : mode,
      authoring: true,
    })
  }, [markdownPlugin, mode, split, editorTheme, highlightingService])

  // The preview needs Markdown structure before the fence grammars load.
  // The source view also parses embedded languages for editing.
  const plugins = useMemo(() => {
    const shared: EditorPlugin[] = [markdownPlugin, createEditorFindPlugin()]
    const highlighting = createHighlightingPlugin({
      name: 'demo.markdown.highlighting',
      service: highlightingService,
      theme: highlightingTheme,
    })
    return { preview: shared, source: [highlighting].concat(shared) }
  }, [highlightingService, highlightingTheme, markdownPlugin])

  const documentSpec = useMemo(() => {
    const buffer = workspace.getBuffer(path)
    const view = createEditorViewSession(buffer)
    view.setSelection(0)
    return {
      documentId: path,
      buffer,
      view,
      languageId: 'markdown' as const,
    }
  }, [path, workspace])

  const controller = useEditor({
    document: documentSpec,
    theme: editorTheme,
    plugins: mode === 'preview' ? plugins.preview : plugins.source,
    fontFamily: PROSE_FONT,
    fontSize: isNarrow ? 14.5 : 15.5,
    lineHeight: isNarrow ? 23 : 26,
    wordWrap: true,
    wordWrapBreak: 'word',
    scrollPastEnd: true,
    inputKind: 'prose',
    cursorLineHighlight: {
      rowBackground: mode === 'source' || split,
      gutterBackground: false,
      gutterNumber: false,
    },
    storeSync: 'none',
    inputLabel: `Markdown editor: ${path}`,
    onChange(state: EditorState) {
      emitCursor(editorCursorInfo(state, controller.getTextSnapshot()?.lineCount ?? 1))
    },
  })

  useEffect(() => {
    const pane = previewPane.current
    const writer = controller.getEditor()
    if (!pane || !writer) return
    let preview: HTMLElement | null = null
    let disconnect: (() => void) | undefined
    const check = () => {
      const port = pane.querySelector<HTMLElement>('.editor-markdown-preview')
      setPrintable(Boolean(port?.hasAttribute('data-ready')))
      if (port === preview) return
      disconnect?.()
      preview = port
      disconnect = sync && port ? connectMarkdownScroll(writer, port) : undefined
    }
    const observer = new MutationObserver(check)
    observer.observe(pane, { subtree: true, childList: true, attributeFilter: ['data-ready'] })
    check()
    return () => {
      observer.disconnect()
      disconnect?.()
    }
  }, [controller, split, sync])

  const { ref: editorRef } = controller
  useMountedEditorReport(controller, documentSpec, onEditorReady, onCursorChange)

  const previewColumn = split ? (
    <div ref={previewPane} className='demo-markdown-right'>
      <div className='demo-preview-controls'>
        <label>
          <input
            type='checkbox'
            checked={sync}
            onChange={(event) => setSync(event.target.checked)}
          />{' '}
          Sync scrolling
        </label>
        <button
          disabled={!printable}
          type='button'
          className='demo-seg-btn'
          onClick={() => window.print()}
        >
          Print
        </button>
      </div>
      <PreviewPane
        path={path}
        workspace={workspace}
        service={highlightingService}
        theme={editorTheme}
      />
    </div>
  ) : undefined

  return (
    <div
      className='demo-editor-surface-wrap demo-markdown-wrap'
      data-demo-pane='markdown'
      data-markdown-mode={mode}
      data-demo-path={path}
    >
      <SplitPane
        className='demo-markdown-columns'
        label='Resize Markdown panes'
        axis={isNarrow ? 'vertical' : 'horizontal'}
        first={
          <div ref={editorRef} className='demo-editor-host' data-testid='demo-markdown-editor' />
        }
        second={previewColumn}
      />
    </div>
  )
}

function PreviewPane({
  path,
  workspace,
  service,
  theme,
}: {
  path: string
  workspace: DemoWorkspaceStore
  service: HighlightingService
  theme: EditorTheme
}) {
  const document = useMemo(() => {
    const buffer = workspace.getBuffer(path)
    return {
      documentId: path,
      buffer,
      view: createEditorViewSession(buffer),
      languageId: 'markdown' as const,
    }
  }, [workspace, path])
  const plugin = useMemo(() => createMarkdownPlugin({ mode: 'preview' }), [])
  useEffect(() => plugin.configure(previewOptions(service, theme)), [plugin, service, theme])
  const { ref } = useEditor({ document, theme, plugins: [plugin], storeSync: 'none' })
  return <div ref={ref} className='demo-editor-host' data-testid='demo-markdown-preview' />
}
