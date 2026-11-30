import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import type { EditorTheme } from '@singapore-editor/core'
import {
  createBracketMatchPlugin,
  createDocumentLinkPlugin,
  createMergeConflictPlugin,
  createOccurrenceHighlightPlugin,
  type Editor,
  type EditorPlugin,
  type EditorState,
} from '@singapore-editor/dom'
import { createEditorFindPlugin } from '@singapore-editor/find'
import { createFoldGutterPlugin, createLineGutterPlugin } from '@singapore-editor/gutters'
import {
  createHighlightingPlugin,
  type HighlightingService,
  type HighlightingThemeSource,
} from '@singapore-editor/highlighting'
import { createMinimapPlugin } from '@singapore-editor/minimap'
import { useEditor } from '@singapore-editor/react'
import { createScopeLinesPlugin, createStickyScrollPlugin } from '@singapore-editor/scope-lines'
import {
  createTypeScriptLspPlugin,
  documentUriToFileName,
  pathOrUriToDocumentUri,
  type TypeScriptLspDiagnosticSummary,
  type TypeScriptLspStatus,
} from '@singapore-editor/typescript-lsp'
import { createFoldChevronIcon } from '../foldGutterIcon.ts'
import { LARGE_FILE_PATH, languageIdForDemoPath, type DemoWorkspaceStore } from './workspace.ts'

export type EditorCursorInfo = {
  readonly line: number
  readonly column: number
  readonly lineCount: number
}

export type CodeEditorPaneProps = {
  readonly path: string
  readonly workspace: DemoWorkspaceStore
  readonly editorTheme: EditorTheme
  readonly highlightingService: HighlightingService
  readonly highlightingTheme: HighlightingThemeSource
  readonly isNarrow: boolean
  readonly wordWrap: boolean
  readonly showMinimap: boolean
  readonly jumpRequest: { readonly line: number; readonly seq: number } | null
  readonly onEditorReady: (editor: Editor | null) => void
  readonly onCursorChange: (info: EditorCursorInfo) => void
  readonly onLargeOpenMeasured?: (ms: number, lineCount: number) => void
  readonly onTypeScriptStatus?: (
    status: TypeScriptLspStatus,
    diagnostics: TypeScriptLspDiagnosticSummary | null,
  ) => void
  readonly onOpenFilePath?: (path: string, line?: number) => void
}

const MONO_FONT =
  '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace'

function isLspEligiblePath(path: string): boolean {
  if (path === LARGE_FILE_PATH) return false
  return path.endsWith('.ts') || path.endsWith('.tsx')
}

function normalizeLspTargetPath(uri: string, fallbackPath: string): string {
  const fileName = documentUriToFileName(uri) ?? fallbackPath
  return fileName.replace(/^\/+/, '')
}

function offsetForOneBasedLine(editor: Editor, line: number): number {
  const snapshot = editor.getTextSnapshot()
  const targetRow = Math.max(0, Math.min(line - 1, snapshot.lineCount - 1))
  return snapshot.lineRange(targetRow).start
}

export function CodeEditorPane({
  path,
  workspace,
  editorTheme,
  highlightingService,
  highlightingTheme,
  isNarrow,
  wordWrap,
  showMinimap,
  jumpRequest,
  onEditorReady,
  onCursorChange,
  onLargeOpenMeasured,
  onTypeScriptStatus,
  onOpenFilePath,
}: CodeEditorPaneProps) {
  const isLargeFile = path === LARGE_FILE_PATH
  const languageId = languageIdForDemoPath(path)
  const lspEligible = isLspEligiblePath(path)
  const activePathRef = useRef(path)
  const measuredOpenRef = useRef<string | null>(null)
  const handledJumpSeqRef = useRef<number>(0)
  const statusRef = useRef<TypeScriptLspStatus>('idle')
  const diagnosticsRef = useRef<TypeScriptLspDiagnosticSummary | null>(null)

  activePathRef.current = path

  const emitEditorReady = useEffectEvent((editor: Editor | null) => {
    onEditorReady(editor)
  })
  const emitCursor = useEffectEvent((info: EditorCursorInfo) => {
    onCursorChange(info)
  })
  const emitLargeMeasured = useEffectEvent((ms: number, lineCount: number) => {
    onLargeOpenMeasured?.(ms, lineCount)
  })
  const emitTypeScript = useEffectEvent(
    (status: TypeScriptLspStatus, diagnostics: TypeScriptLspDiagnosticSummary | null) => {
      onTypeScriptStatus?.(status, diagnostics)
    },
  )
  const emitOpenDefinition = useEffectEvent((targetPath: string, line: number) => {
    onOpenFilePath?.(targetPath, line)
  })

  const lspPlugin = useMemo(() => {
    if (!lspEligible) return null
    return createTypeScriptLspPlugin({
      clientInfo: { name: 'singapore-workbench-demo' },
      diagnosticDelayMs: 180,
      onStatusChange: (status) => {
        statusRef.current = status
        emitTypeScript(status, diagnosticsRef.current)
      },
      onDiagnostics: (summary) => {
        diagnosticsRef.current = summary
        emitTypeScript(statusRef.current, summary)
      },
      onOpenDefinition: (target) => {
        const targetPath = normalizeLspTargetPath(target.uri, target.path)
        emitOpenDefinition(targetPath, target.range.start.line + 1)
        return true
      },
      onError: (error) => {
        console.warn('[singapore-demo:ts-lsp]', error)
      },
    })
  }, [lspEligible])

  useEffect(() => {
    if (!lspPlugin) return
    lspPlugin.setWorkspaceFiles(workspace.getTypeScriptFiles())
  }, [lspPlugin, workspace, path])

  const plugins = useMemo<readonly EditorPlugin[]>(() => {
    const base: EditorPlugin[] = [
      createHighlightingPlugin({
        name: 'demo.highlighting',
        service: highlightingService,
        theme: highlightingTheme,
      }),
      createLineGutterPlugin(),
      createEditorFindPlugin(),
      createBracketMatchPlugin(),
      createOccurrenceHighlightPlugin(),
      createDocumentLinkPlugin(),
    ]

    if (!isNarrow) {
      base.push(
        createFoldGutterPlugin({
          width: 16,
          icon: createFoldChevronIcon,
          iconClassName: 'demo-fold-icon',
        }),
      )
    }

    if (!isLargeFile) {
      base.push(createMergeConflictPlugin(), createScopeLinesPlugin(), createStickyScrollPlugin())
    }

    if (showMinimap && !isNarrow) {
      base.push(createMinimapPlugin())
    }

    if (lspPlugin) {
      base.push(lspPlugin)
    }

    return base
  }, [highlightingService, highlightingTheme, isNarrow, isLargeFile, showMinimap, lspPlugin])

  const { documentSpec, largeStats } = useMemo(() => {
    const startMs = performance.now()
    const text = workspace.getText(path)
    const elapsedMs = performance.now() - startMs
    const stats = isLargeFile ? { ms: elapsedMs, lineCount: text.split('\n').length } : null
    return {
      documentSpec: {
        documentId: path,
        documentUri: pathOrUriToDocumentUri(path),
        defaultText: text,
        languageId,
      },
      largeStats: stats,
    }
  }, [path, workspace, languageId, isLargeFile])

  useEffect(() => {
    if (!largeStats || measuredOpenRef.current === path) return
    measuredOpenRef.current = path
    emitLargeMeasured(largeStats.ms, largeStats.lineCount)
  }, [largeStats, path])

  const controller = useEditor({
    document: documentSpec,
    theme: editorTheme,
    plugins,
    fontFamily: MONO_FONT,
    fontSize: isNarrow ? 12.5 : 13.5,
    lineHeight: isNarrow ? 19 : 21,
    tabSize: 2,
    wordWrap: isLargeFile ? false : wordWrap,
    wordWrapBreak: 'word',
    scrollPastEnd: true,
    cursorLineHighlight: {
      gutterNumber: true,
      gutterBackground: isNarrow ? false : ['fold-gutter'],
      rowBackground: true,
    },
    storeSync: 'none',
    inputLabel: `Code editor: ${path}`,
    onChange(state: EditorState) {
      const snap = controller.getTextSnapshot()
      emitCursor({
        line: state.cursor.row + 1,
        column: state.cursor.column + 1,
        lineCount: snap?.lineCount ?? 1,
      })
      if (activePathRef.current !== path || isLargeFile) return
      const nextText = controller.materializeFullText()
      workspace.updateText(path, nextText)
      lspPlugin?.upsertWorkspaceFiles([{ path, text: nextText }])
    },
  })

  const { ref: editorRef } = controller

  useEffect(() => {
    const instance = controller.getEditor()
    emitEditorReady(instance)
    if (instance) {
      instance.setSelection(0)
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

  useEffect(() => {
    if (!jumpRequest || jumpRequest.seq === handledJumpSeqRef.current) return
    const instance = controller.getEditor()
    if (!instance) return
    handledJumpSeqRef.current = jumpRequest.seq
    const offset = offsetForOneBasedLine(instance, jumpRequest.line)
    instance.jumpTo(offset, undefined, 'go-to-line')
    instance.focus()
  }, [controller, jumpRequest])

  return (
    <div
      className='demo-editor-surface-wrap'
      data-demo-pane='code'
      data-demo-path={path}
      data-demo-large={isLargeFile ? 'true' : undefined}
    >
      <div ref={editorRef} className='demo-editor-host' data-testid='demo-code-editor' />
    </div>
  )
}
