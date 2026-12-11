import {
  normalizeLineEndings,
  readPieceTableTextRange,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import { copyTextRange } from '@singapore-editor/textbuffer/internals'
import type { TextEdit } from '../tokens'

// Line endings are flattened here rather than inside insertIntoPieceTable so
// that the edits recorded for history, the inverse edits, and the tree all
// describe the same text; undo derives its ranges from edit.text.length.
export function normalizeTextEdits(edits: readonly TextEdit[]): readonly TextEdit[] {
  const normalized = edits.map((edit) => ({
    from: edit.from,
    to: edit.to,
    text: normalizeLineEndings(edit.text),
  }))
  normalized.sort((left, right) => left.from - right.from || left.to - right.to)
  return normalized
}

export function isEffectiveTextEdit(edit: TextEdit): boolean {
  return edit.from !== edit.to || edit.text.length > 0
}

export function invertTextEdits(
  snapshot: PieceTableSnapshot,
  edits: readonly TextEdit[],
): readonly TextEdit[] {
  let delta = 0
  const inverse: TextEdit[] = []
  const sorted = edits.toSorted((left, right) => left.from - right.from || left.to - right.to)
  for (const edit of sorted) {
    const from = edit.from + delta
    const to = from + edit.text.length
    const text = readPieceTableTextRange(snapshot, edit.from, edit.to)
    inverse.push({
      from,
      to,
      // Small undo slices must not pin a whole source; large deletions stay off this copy path.
      text: text.length <= 1024 ? copyTextRange(text, 0, text.length) : text,
    })
    delta += edit.text.length - (edit.to - edit.from)
  }

  // Equal-offset insertions apply in reverse text order, including adjacent deletions' inverses.
  inverse.reverse()
  inverse.sort((left, right) => left.from - right.from || left.to - right.to)
  return inverse
}
