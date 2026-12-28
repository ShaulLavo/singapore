import { readPieceTableTextRange } from '@singapore-editor/textbuffer'
import type {
  DocumentSession,
  DocumentSessionChange,
  DocumentSessionSelectionRange,
  TextEdit,
} from '@singapore-editor/core'
import {
  selectionOffsetsWithAffinity,
  type ResolvedSelection,
} from '@singapore-editor/core/internals'

import type { ClipboardMetadata } from '../editing/clipboardMetadata'
import { createNavigationLineReader, type NavigationLine } from '../navigationTargets'
import type { RichTextCopyFragment } from '../editing/richText'
import { mappedEditSelections } from './inputSelectionReads'

/** What a copy or a cut hands to the clipboard: the text, plus how it was assembled. */
export type ClipboardPayload = {
  readonly fragments: readonly RichTextCopyFragment[]
  readonly metadata: ClipboardMetadata
  readonly text: string
}

export function selectionClipboardPayload(
  session: DocumentSession,
  resolved: readonly ResolvedSelection[],
): ClipboardPayload | null {
  const snapshot = session.getSnapshot()
  const selected = resolved.filter((selection) => !selection.collapsed)
  if (selected.length > 0) {
    const fragments = selected.map((selection, index) => ({
      startOffset: selection.startOffset,
      text: readPieceTableTextRange(snapshot, selection.startOffset, selection.endOffset),
      separator: index < selected.length - 1 ? '\n' : '',
    }))
    const perSelection = fragments.map((fragment) => fragment.text)
    return {
      fragments,
      metadata: { perSelection, pasteOnNewLine: false },
      text: perSelection.join('\n'),
    }
  }

  const lines = caretLines(session, resolved)
  if (lines.length === 0) return null
  // HTML omits only the final line terminator; plain text and metadata keep it for line paste.
  const fragments = lines.map((line, index) => ({
    startOffset: line.start,
    text: line.text,
    separator: index < lines.length - 1 ? '\n' : '',
  }))
  const perSelection = fragments.map((fragment) => `${fragment.text}\n`)
  return {
    fragments,
    metadata: { perSelection, pasteOnNewLine: true },
    text: perSelection.join(''),
  }
}

/** The lines the carets are on, in document order; two carets on one line answer for it once. */
function caretLines(
  session: DocumentSession,
  resolved: readonly ResolvedSelection[],
): readonly NavigationLine[] {
  const readLine = createNavigationLineReader(session.getSnapshot(), session.getTextSnapshot())
  const lines: NavigationLine[] = []
  for (const selection of resolved) {
    const line = readLine(selection.headOffset)
    if (lines.at(-1)?.start === line.start) continue

    lines.push(line)
  }

  return lines
}

export function applyMetadataPaste(
  session: DocumentSession,
  text: string,
  metadata: ClipboardMetadata | null,
  resolved: readonly ResolvedSelection[],
): DocumentSessionChange | null {
  if (!metadata) return null
  if (metadata.pasteOnNewLine && resolved.every((selection) => selection.collapsed)) {
    // A payload taken off several carets is both things at once — line-shaped, and one fragment
    // per caret — and read as only the first of them every caret takes the whole of it, which
    // grows the document by the square of the cursor count. The fragments are what the copy was
    // built to hand back, so they are handed back here, each to the line its caret is on.
    const lines = caretLines(session, resolved)
    if (lines.length > 1 && metadata.perSelection.length === lines.length) {
      return applyDistributedLinePaste(session, metadata.perSelection, lines)
    }

    return applyLinePaste(session, text, lines)
  }
  // Cursor i takes fragment i only while the counts still line up. Under any other count the
  // fragments no longer describe these cursors, and handing them out anyway would scatter the
  // payload; the whole text at every cursor is then the only honest reading of it.
  if (resolved.length > 1 && metadata.perSelection.length === resolved.length) {
    return applyDistributedPaste(session, metadata.perSelection, resolved)
  }

  return null
}

/**
 * A payload copied off carets is a set of lines, so it lands as lines: at the start of the line
 * each caret is on rather than splicing itself into the middle of whatever word the caret is in.
 */
function applyLinePaste(
  session: DocumentSession,
  text: string,
  lines: readonly NavigationLine[],
): DocumentSessionChange {
  const edits = lines.map(({ start }) => ({ from: start, text, to: start }))
  const selections = lines.map(({ start }, index) => {
    const caret = start + text.length * (index + 1)
    return { anchor: caret, affinity: 'after' as const, head: caret }
  })
  return applyPasteEdits(session, edits, selections)
}

/**
 * The same distribution as below, aimed at line starts rather than at the cursors themselves.
 *
 * Splicing each fragment in where its caret happens to stand would put a whole line into the
 * middle of the word the caret is in — the very thing the line paste above exists to avoid — and
 * the fragments were taken off lines to begin with.
 */
function applyDistributedLinePaste(
  session: DocumentSession,
  texts: readonly string[],
  lines: readonly NavigationLine[],
): DocumentSessionChange {
  const edits: TextEdit[] = []
  const selections: DocumentSessionSelectionRange[] = []
  let shift = 0
  for (const [index, line] of lines.entries()) {
    const fragment = texts[index] ?? ''
    edits.push({ from: line.start, text: fragment, to: line.start })
    const caret = line.start + shift + fragment.length
    selections.push({ anchor: caret, affinity: 'after', head: caret })
    shift += fragment.length
  }

  return applyPasteEdits(session, edits, selections)
}

export function applyDistributedPaste(
  session: DocumentSession,
  texts: readonly string[],
  resolved: readonly ResolvedSelection[],
): DocumentSessionChange {
  const edits: TextEdit[] = []
  const selections: DocumentSessionSelectionRange[] = []
  // Every edit is expressed against the document as it stands now, but the carets left behind are
  // read back off the document the batch produces, so they carry what the earlier ones shifted.
  let shift = 0
  for (const [index, selection] of resolved.entries()) {
    const fragment = texts[index] ?? ''
    edits.push({ from: selection.startOffset, text: fragment, to: selection.endOffset })
    const caret = selection.startOffset + shift + fragment.length
    selections.push(selectionOffsetsWithAffinity(selection, caret, caret))
    shift += fragment.length - (selection.endOffset - selection.startOffset)
  }

  return applyPasteEdits(session, edits, selections)
}

export function applyPasteText(session: DocumentSession, text: string): DocumentSessionChange {
  session.breakTypingRun()
  const change = session.applyText(text)
  session.breakTypingRun()
  return change
}

function applyPasteEdits(
  session: DocumentSession,
  edits: readonly TextEdit[],
  selections: readonly DocumentSessionSelectionRange[],
): DocumentSessionChange {
  session.breakTypingRun()
  const change = session.applyEdits(edits, {
    selections: mappedEditSelections(session, selections, edits),
  })
  session.breakTypingRun()
  return change
}
