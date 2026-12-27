import {
  createDocumentTextSnapshot,
  DocumentSessionChangeKind,
  type DocumentSessionChange,
  type EditorSyntaxRange,
  type EditorTokenStore,
  type TextEdit,
  type TextReadSnapshot,
} from '@singapore-editor/core'
import { mergeSyntaxRanges } from '@singapore-editor/core/internals'

function orderedEdits(edits: readonly TextEdit[]) {
  return edits.length < 2 ? edits : edits.toSorted((a, b) => a.from - b.from || a.to - b.to)
}

// For ordered edits, every end before the first touched token is already
// behind the cursor. Sweep nested tokens only once across the whole batch.
function nestedEnds(tokens: EditorTokenStore) {
  let next = 0
  let end = 0
  return (first: number, last: number) => {
    next = Math.max(first, next)
    while (next <= last) end = Math.max(end, tokens.endAt(next++))
    return end
  }
}

// Projection drops a token cut by a line break or a replacement across
// its edge. Include the full affected extent outside the edited rows.
export function droppedTokenSpans(tokens: EditorTokenStore, change: DocumentSessionChange) {
  const lost: EditorSyntaxRange[] = []
  if (!tokens.length) return lost
  const { transaction } = change
  const before =
    change.kind === DocumentSessionChangeKind.undo
      ? transaction?.snapshotAfter
      : transaction?.snapshotBefore
  let previous: TextReadSnapshot | undefined
  const furthest = tokens.monotonicEnd ? undefined : nestedEnds(tokens)
  const edits = furthest ? orderedEdits(change.edits) : change.edits
  for (const { from, to, text } of edits) {
    const insertsBreak = text.includes('\n')
    if (from === to && !insertsBreak) continue
    const first = tokens.firstEndingAfter(from)
    const last = tokens.firstStartingAtOrAfter(to) - 1
    if (last < first) continue
    const startIndex = tokens.startAt(first)
    const endIndex = furthest ? furthest(first, last) : tokens.endAt(last)
    if (startIndex >= from && endIndex <= to) continue
    // A same-line replacement contained in the outer token keeps its
    // extent, even if a smaller token nested inside it is replaced.
    if (startIndex < from && to < endIndex && !insertsBreak && tokens.endAt(first) === endIndex) {
      if (before) previous ??= createDocumentTextSnapshot(before)
      if (previous && previous.lineAt(from) === previous.lineAt(to)) continue
    }
    lost.push({ startIndex, endIndex })
  }
  return lost
}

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
  const ordered = orderedEdits(edits)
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
