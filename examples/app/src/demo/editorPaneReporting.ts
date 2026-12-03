import { useEffect, useEffectEvent } from 'react'
import type { Editor, EditorState } from '@singapore-editor/dom'
import type { ReactEditorController } from '@singapore-editor/react'
import type { EditorCursorInfo } from './CodeEditorPane.tsx'

/** The caret as the status bar shows it: one-based line and column. */
export function editorCursorInfo(state: EditorState, lineCount: number): EditorCursorInfo {
  return { line: state.cursor.row + 1, column: state.cursor.column + 1, lineCount }
}

/**
 * Reports a pane's editor once it mounts for `document`, with the caret it opens at, and reports
 * none once it goes away.
 */
export function useMountedEditorReport(
  controller: Pick<ReactEditorController, 'getEditor'>,
  document: unknown,
  onEditorReady: (editor: Editor | null) => void,
  onCursorChange: (info: EditorCursorInfo) => void,
): void {
  const emitEditorReady = useEffectEvent(onEditorReady)
  const emitCursor = useEffectEvent(onCursorChange)

  useEffect(() => {
    const editor = controller.getEditor()
    emitEditorReady(editor)
    if (editor) emitCursor(editorCursorInfo(editor.getState(), editor.getTextSnapshot().lineCount))
    return () => {
      emitEditorReady(null)
    }
  }, [controller, document])
}
