import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { createSplitPaneLayout } from '@shaulavo/workbench'
import { createEditorViewSession, type EditorTheme } from '@singapore-editor/core'
import {
  createDiffPlugin,
  type DiffPaneElements,
  type DiffViewMode,
} from '@singapore-editor/diff/editor'
import type { Editor, EditorPlugin, EditorState } from '@singapore-editor/dom'
import {
  createHighlightingPlugin,
  type HighlightingService,
  type HighlightingThemeSource,
} from '@singapore-editor/highlighting'
import { useEditor } from '@singapore-editor/react'
import { demoPreview } from '../lexicalPreview.ts'
import type { EditorCursorInfo } from './CodeEditorPane.tsx'
import { findCuratedMeta, type DemoWorkspaceStore } from './workspace.ts'
import { useStableCallback } from './useStableCallback'

export type DiffShowcasePaneProps = {
  readonly path: string
  readonly workspace: DemoWorkspaceStore
  readonly mode: DiffViewMode
  readonly resetSeq: number
  readonly editorTheme: EditorTheme
  readonly highlightingService: HighlightingService
  readonly highlightingTheme: HighlightingThemeSource
  readonly isNarrow: boolean
  readonly onEditorReady: (editor: Editor | null) => void
  readonly onCursorChange: (info: EditorCursorInfo) => void
}

const MONO_FONT =
  '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace'

function createDiffLayout() {
  const render = createSplitPaneLayout({ label: 'Resize diff panes' })
  return ({ original, modified }: DiffPaneElements) => render(original, modified)
}

export function DiffShowcasePane({
  path,
  workspace,
  mode,
  resetSeq,
  editorTheme,
  highlightingService,
  highlightingTheme,
  isNarrow,
  onEditorReady,
  onCursorChange,
}: DiffShowcasePaneProps) {
  const meta = findCuratedMeta(path)
  const original = meta?.diffOriginal ?? workspace.getOriginalText(path)
  const fontSize = isNarrow ? 12 : 13
  const lineHeight = isNarrow ? 19 : 21
  const handledResetRef = useRef(resetSeq)

  const emitEditorReady = useEffectEvent((editor: Editor | null) => {
    onEditorReady(editor)
  })
  const emitCursor = useStableCallback((info: EditorCursorInfo) => {
    onCursorChange(info)
  })

  const [renderDiffPanes] = useState(createDiffLayout)
  const diffOptions = useMemo(
    () => ({
      mode,
      source: {
        kind: 'live' as const,
        original,
        languageId: 'typescript' as const,
        path,
      },
      syntaxHighlight: true,
      syntaxBackend: highlightingService.documentBackend(highlightingTheme),
      splitLayout: {
        renderPanes: renderDiffPanes,
        paneOptions: {
          original: {
            plugins: [demoPreview(highlightingTheme)],
            fontFamily: MONO_FONT,
            fontSize,
            lineHeight,
            inputLabel: `Original: ${path}`,
          },
          modified: {
            fontFamily: MONO_FONT,
            fontSize,
            lineHeight,
          },
        },
      },
    }),
    [
      mode,
      original,
      path,
      highlightingService,
      highlightingTheme,
      fontSize,
      lineHeight,
      renderDiffPanes,
    ],
  )

  // Created once with the first options; the effect below reconfigures it.
  const [diffPlugin] = useState(() => createDiffPlugin(diffOptions))

  useEffect(() => {
    diffPlugin.configure(diffOptions)
  }, [diffPlugin, diffOptions])

  const plugins = useMemo<readonly EditorPlugin[]>(
    () => [
      demoPreview(highlightingTheme),
      createHighlightingPlugin({
        name: 'demo.diff.highlighting',
        service: highlightingService,
        theme: highlightingTheme,
      }),
      diffPlugin,
    ],
    [highlightingService, highlightingTheme, diffPlugin],
  )

  const documentSpec = useMemo(() => {
    const buffer = workspace.getBuffer(path)
    const view = createEditorViewSession(buffer)
    view.setSelection(0)
    return {
      documentId: path,
      buffer,
      view,
      languageId: 'typescript' as const,
    }
  }, [path, workspace])

  const controller = useEditor({
    document: documentSpec,
    theme: editorTheme,
    plugins,
    detectIndentation: false,
    folding: false,
    fontFamily: MONO_FONT,
    fontSize,
    lineHeight,
    wordWrap: false,
    scrollPastEnd: true,
    storeSync: 'none',
    inputLabel: `Editable diff: ${path}`,
    onChange(state: EditorState) {
      const snap = controller.getTextSnapshot()
      emitCursor({
        line: state.cursor.row + 1,
        column: state.cursor.column + 1,
        lineCount: snap?.lineCount ?? 1,
      })
    },
  })

  const { ref: editorRef } = controller

  useEffect(() => {
    if (resetSeq === handledResetRef.current) return
    handledResetRef.current = resetSeq
    const baseline = workspace.resetText(path)
    controller.getEditor()?.syncText(baseline)
    documentSpec.buffer.clearHistory()
    workspace.markClean(path)
  }, [resetSeq, workspace, path, controller, documentSpec])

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
  }, [controller, documentSpec, emitCursor])

  return (
    <div
      className='demo-editor-surface-wrap demo-diff-wrap'
      data-demo-pane='diff'
      data-diff-mode={mode}
      data-demo-path={path}
    >
      <div className='demo-subbanner' role='note'>
        <span>
          Editable live diff — type directly in the {mode === 'split' ? 'right pane' : 'editor'} to
          recompute hunks and inline word highlights in real time.
        </span>
      </div>
      <div ref={editorRef} className='demo-editor-host' data-testid='demo-diff-editor' />
    </div>
  )
}
