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
import { firstEditEndingAtOrAfter } from '../../syntax/textEditBatch'

function orderedEdits(edits: readonly TextEdit[]) {
  return edits.length < 2 ? edits : edits.toSorted((a, b) => a.from - b.from || a.to - b.to)
}

function changesLines(change: DocumentSessionChange) {
  const { transaction } = change
  const before =
    change.kind === DocumentSessionChangeKind.undo
      ? transaction?.snapshotAfter
      : transaction?.snapshotBefore
  let previous: TextReadSnapshot | undefined
  return ({ from, to, text }: TextEdit) => {
    if (text.includes('\n')) return true
    if (from === to) return false
    if (before) previous ??= createDocumentTextSnapshot(before)
    return !previous || previous.lineAt(from) !== previous.lineAt(to)
  }
}

function touches(edits: readonly TextEdit[], start: number, end: number) {
  const edit = edits[firstEditEndingAtOrAfter(edits, start + 1)]
  return edit !== undefined && edit.from < end
}

// A projection drops a token when an edit removes either edge or changes
// lines inside it. Crossing tokens can both survive an interior replacement.
// Visit each candidate once, even when it encloses several thousand edits.
function droppedOverlaps(tokens: EditorTokenStore, change: DocumentSessionChange) {
  const edits = orderedEdits(change.edits)
  const breaks = edits.filter(changesLines(change))
  const lost: EditorSyntaxRange[] = []
  const visit = (startIndex: number, endIndex: number) => {
    if (
      touches(breaks, startIndex, endIndex) ||
      touches(edits, startIndex, startIndex + 1) ||
      touches(edits, endIndex - 1, endIndex)
    )
      lost.push({ startIndex, endIndex })
  }
  let next = 0
  for (const { from, to, text } of edits) {
    if (from === to && !text.includes('\n')) continue
    const limit = tokens.firstStartingAtOrAfter(to)
    const first = Math.max(next, tokens.firstEndingAfter(from, limit))
    if (first < limit) tokens.forEachInRange(first, limit, visit)
    next = limit
  }
  return lost
}

// In a disjoint store only the outermost tokens can extend past an edit.
export function droppedTokenSpans(tokens: EditorTokenStore, change: DocumentSessionChange) {
  if (!tokens.nonOverlapping) return droppedOverlaps(tokens, change)
  const lost: EditorSyntaxRange[] = []
  if (!tokens.length) return lost
  const lineChanged = changesLines(change)
  for (const edit of change.edits) {
    const { from, to } = edit
    if (from === to && !edit.text.includes('\n')) continue
    const first = tokens.firstEndingAfter(from)
    const last = tokens.firstStartingAtOrAfter(to) - 1
    if (last < first) continue
    const startIndex = tokens.startAt(first)
    const endIndex = tokens.endAt(last)
    if (startIndex >= from && endIndex <= to) continue
    if (first === last && startIndex < from && to < endIndex && !lineChanged(edit)) continue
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
