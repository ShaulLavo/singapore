import { useEffect, useMemo, useRef, useState } from 'react'
import { createEditorViewSession, type EditorTheme } from '@singapore-editor/core'
import type { Editor, EditorPlugin, EditorState } from '@singapore-editor/dom'
import { createEditorFindPlugin } from '@singapore-editor/find'
import {
  createHighlightingPlugin,
  type HighlightingService,
  type HighlightingThemeSource,
} from '@singapore-editor/highlighting'
import { createMarkdownPlugin, type MarkdownMode } from '@singapore-editor/markdown'
import { useEditor, type ReactEditorController } from '@singapore-editor/react'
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
  useEffect(() => {
    const pane = previewPane.current
    if (!pane) return
    const check = () =>
      setPrintable(Boolean(pane.querySelector('.editor-markdown-preview[data-ready]')))
    const observer = new MutationObserver(check)
    observer.observe(pane, { subtree: true, childList: true, attributeFilter: ['data-ready'] })
    check()
    return () => observer.disconnect()
  }, [split])
  const markdownPlugin = useMemo(() => createMarkdownPlugin(), [])
  useEffect(() => {
    markdownPlugin.configure({
      ...previewOptions(highlightingService, editorTheme),
      mode: split ? 'source' : mode,
      authoring: true,
    })
  }, [markdownPlugin, mode, split, editorTheme, highlightingService])

  const plugins = useMemo<readonly EditorPlugin[]>(
    () => [
      createHighlightingPlugin({
        name: 'demo.markdown.highlighting',
        service: highlightingService,
        theme: highlightingTheme,
      }),
      markdownPlugin,
      createEditorFindPlugin(),
    ],
    [highlightingService, highlightingTheme, markdownPlugin],
  )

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
    plugins,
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

  const { ref: editorRef } = controller
  useMountedEditorReport(controller, documentSpec, onEditorReady, onCursorChange)

  return (
    <div
      className='demo-editor-surface-wrap demo-markdown-wrap'
      data-demo-pane='markdown'
      data-markdown-mode={mode}
      data-demo-path={path}
    >
      <div className='demo-markdown-columns'>
        <div ref={editorRef} className='demo-editor-host' data-testid='demo-markdown-editor' />
        {split && (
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
              source={sync ? controller : null}
            />
          </div>
        )}
      </div>
    </div>
  )
}

function PreviewPane({
  path,
  workspace,
  service,
  theme,
  source,
}: {
  path: string
  workspace: DemoWorkspaceStore
  service: HighlightingService
  theme: EditorTheme
  source: ReactEditorController | null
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
  const plugins = useMemo(() => [createHighlightingPlugin({ service }), plugin], [service, plugin])
  const controller = useEditor({ document, theme, plugins, storeSync: 'none' })
  useEffect(() => {
    const writer = source?.getEditor()
    const reader = controller.getEditor()
    if (!writer || !reader) return
    return connectMarkdownScroll(writer, reader)
  }, [controller, source])
  const { ref } = controller
  return <div ref={ref} className='demo-editor-host' data-testid='demo-markdown-preview' />
}
