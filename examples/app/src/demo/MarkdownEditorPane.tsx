import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import type { EditorTheme } from '@singapore-editor/core'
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

export type MarkdownEditorPaneProps = {
  readonly path: string
  readonly workspace: DemoWorkspaceStore
  readonly mode: MarkdownMode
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
  const activePathRef = useRef(path)
  activePathRef.current = path

  const emitEditorReady = useEffectEvent((editor: Editor | null) => {
    onEditorReady(editor)
  })
  const emitCursor = useEffectEvent((info: EditorCursorInfo) => {
    onCursorChange(info)
  })

  const markdownPlugin = useMemo(
    () =>
      createMarkdownPlugin({
        mode: 'reveal',
        authoring: true,
        openLink: (href) => {
          window.open(href, '_blank', 'noopener,noreferrer')
        },
      }),
    [],
  )

  useEffect(() => {
    markdownPlugin.configure({
      mode,
      authoring: true,
      openLink: (href) => {
        window.open(href, '_blank', 'noopener,noreferrer')
      },
    })
  }, [markdownPlugin, mode])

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

  const documentSpec = useMemo(
    () => ({
      documentId: path,
      defaultText: workspace.getText(path),
      languageId: 'markdown' as const,
    }),
    [path, workspace],
  )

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
      rowBackground: mode === 'source',
      gutterBackground: false,
      gutterNumber: false,
    },
    storeSync: 'none',
    inputLabel: `Markdown editor: ${path}`,
    onChange(state: EditorState) {
      const snap = controller.getTextSnapshot()
      emitCursor({
        line: state.cursor.row + 1,
        column: state.cursor.column + 1,
        lineCount: snap?.lineCount ?? 1,
      })
      if (activePathRef.current !== path) return
      workspace.updateText(path, controller.materializeFullText())
    },
  })

  const { ref: editorRef } = controller

  useEffect(() => {
    const instance = controller.getEditor()
    emitEditorReady(instance)
    if (instance) {
      const state = instance.getState()
      const snap = instance.getTextSnapshot()
      emitCursor({
        line: state.cursor.row + 1,
        column: state.cursor.column + 1,
        lineCount: snap.lineCount,
      })
    }
    return () => {
      emitEditorReady(null)
    }
  }, [controller, documentSpec])

  return (
    <div
      className='demo-editor-surface-wrap demo-markdown-wrap'
      data-demo-pane='markdown'
      data-markdown-mode={mode}
      data-demo-path={path}
    >
      <div ref={editorRef} className='demo-editor-host' data-testid='demo-markdown-editor' />
    </div>
  )
}
