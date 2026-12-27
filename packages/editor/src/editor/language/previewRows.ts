import type { EditorSyntaxRange, TextEdit, TextReadSnapshot } from '@singapore-editor/core'
import { mergeSyntaxRanges } from '@singapore-editor/core/internals'

// Pending rows are disjoint and sorted. Advance one cursor over the edits
// instead of projecting every row through every change. Endpoints inside a
// replacement can attach to its start because the new rows cover it in full.
function projectPendingRows(rows: readonly EditorSyntaxRange[], edits: readonly TextEdit[]) {
  let index = 0
  let delta = 0
  function project(offset: number) {
    while (index < edits.length && edits[index]!.to <= offset) {
      const edit = edits[index++]!
      delta += edit.text.length - (edit.to - edit.from)
    }
    const next = edits[index]
    if (next && next.from < offset) return next.from + delta
    return offset + delta
  }
  return rows.map(({ startIndex, endIndex }) => ({
    startIndex: project(startIndex),
    endIndex: project(endIndex),
  }))
}

/** Rows awaiting an answer, in the new snapshot's UTF-16 coordinates. */
export function previewRows(
  text: TextReadSnapshot,
  edits: readonly TextEdit[],
  pending: readonly EditorSyntaxRange[],
): readonly EditorSyntaxRange[] {
  const ordered =
    edits.length < 2 ? edits : edits.toSorted((a, b) => a.from - b.from || a.to - b.to)
  let delta = 0
  const changed = ordered.map((edit) => {
    const start = edit.from + delta
    delta += edit.text.length - (edit.to - edit.from)
    return {
      startIndex: text.lineStart(text.lineAt(start)),
      endIndex: text.lineRange(text.lineAt(edit.to + delta)).end,
    }
  })
  if (!pending.length) return mergeSyntaxRanges(changed)
  return mergeSyntaxRanges(projectPendingRows(pending, ordered).concat(changed))
}
