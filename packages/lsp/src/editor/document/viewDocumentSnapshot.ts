import type { LanguageServerDocumentSnapshot } from '../types'
import type { LspTextDocumentSnapshot } from '../../index'

/** The view's text and line-start index as an LSP document snapshot, so nothing rescans the text. */
export function viewDocumentSnapshot(
  snapshot: LanguageServerDocumentSnapshot,
): LspTextDocumentSnapshot {
  return {
    textSnapshot: snapshot.textSnapshot,
    lineStarts: snapshot.lineStartsView,
  }
}
