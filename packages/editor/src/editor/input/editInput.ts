import { forEachTextWindow, type DocumentSession, type TextEdit } from '@singapore-editor/core'
import { normalizeLineEndings, snapBatchEditRanges } from '@singapore-editor/textbuffer'
import { selectionsWithLastAddedAtEnd } from '../editorUtils'
import type { EditorEditInput, EditorEditOptions } from '../types'

export function applyEditorEdits(
  session: DocumentSession,
  input: EditorEditInput,
  options: EditorEditOptions,
) {
  const edits = isEditorEditList(input) ? input : [input]
  // Commands and raw sessions may deliberately replace equal text to move anchors.
  if (
    !options.selection &&
    !options.selections &&
    !options.origin &&
    options.author === undefined &&
    replacesSameText(session, edits)
  )
    return null
  if (!options.selections) return session.applyEdits(edits, options)
  return session.applyEdits(edits, {
    ...options,
    selections: selectionsWithLastAddedAtEnd(options.selections, 0),
  })
}

function replacesSameText(session: DocumentSession, edits: readonly TextEdit[]): boolean {
  if (
    edits.some(({ from, to, text }) => (from === to && text.length > 0) || to - from > text.length)
  )
    return false
  const source = session.getSnapshot()
  // In a collaborative document the replacement can carry new character IDs.
  if (source.charIds) return false
  const snapshot = session.getTextSnapshot()
  for (const { from, to, text } of snapBatchEditRanges(source, edits)) {
    const normalized = normalizeLineEndings(text)
    if (to - from !== normalized.length) return false
    let matches = true
    forEachTextWindow(snapshot, from, to, (part, offset) => {
      matches = normalized.startsWith(part, offset - from)
      return matches
    })
    if (!matches) return false
  }
  return true
}

function isEditorEditList(editOrEdits: EditorEditInput): editOrEdits is readonly TextEdit[] {
  return Array.isArray(editOrEdits)
}
