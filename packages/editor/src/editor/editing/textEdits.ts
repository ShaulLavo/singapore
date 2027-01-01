import { normalizeDocumentText } from '@singapore-editor/textbuffer'
import { splitsPairInText } from '@singapore-editor/textbuffer/internals'
import type { EditorResolvedSelection } from '../../plugins'
import {
  type TextReadSnapshot,
  type TextEdit,
  forEachTextWindow,
  forEachTextWindowBackward,
} from '@singapore-editor/core'

/**
 * The one replacement turning `current` into `next`; empty (`from === to`, no text) when equal.
 * It never cuts a surrogate pair.
 */
export function syncTextEdit(current: TextReadSnapshot, rawNext: string): TextEdit {
  const next = normalizeDocumentText(rawNext).text
  const start = commonPrefixLength(current, next)
  if (start === current.length && start === next.length) return { from: start, to: start, text: '' }
  // The same rule as diffPieceTableSnapshots: a half whose pair the match would cut is part of the
  // edit, and the prefix gives it back before the suffix is measured.
  const cutsStart = splitsPair(current, start) || splitsPairInText(next, start)
  const prefixLength = cutsStart ? start - 1 : start
  const end = commonSuffixLength(current, next, prefixLength)
  const cutsEnd =
    splitsPair(current, current.length - end) || splitsPairInText(next, next.length - end)
  const suffixLength = cutsEnd ? end - 1 : end
  const currentEnd = current.length - suffixLength
  const nextEnd = next.length - suffixLength

  return {
    from: prefixLength,
    to: currentEnd,
    text: next.slice(prefixLength, nextEnd),
  }
}

function splitsPair(text: TextReadSnapshot, offset: number): boolean {
  if (offset === 0 || offset === text.length) return false
  return splitsPairInText(text.readRange(offset - 1, offset + 1), 1)
}

// A controlled parent can transform the same keystroke at every caret. Keep the
// unchanged gaps anchored in other views, but only if the edits reproduce its value.
export function repeatedCaretEdits(
  current: TextReadSnapshot,
  edit: TextEdit,
  carets: readonly Pick<EditorResolvedSelection, 'headOffset'>[],
): TextEdit[] | undefined {
  if (carets.length < 2) return
  // The common suffix may start inside the last insertion, as in ß! → SS!.
  const suffix = carets.at(-1)!.headOffset - edit.to
  if (suffix < 0) return
  const width = carets[0]!.headOffset - suffix - edit.from
  const delta = (edit.text.length - (edit.to - edit.from)) / carets.length
  if (width <= 0 || width * carets.length > edit.to - edit.from) return
  if (!Number.isInteger(delta) || width + delta <= 0) return
  const text = edit.text.slice(0, width + delta)
  const edits: TextEdit[] = []
  let previous = edit.from
  for (const { headOffset } of carets) {
    const to = headOffset - suffix
    const from = to - width
    const shift = edits.length * delta - edit.from
    // Each caret must follow its own replacement and precede the next one.
    // Otherwise the edit may be an unrelated rewrite before all the carets.
    if (edits.length > 0 && from < previous + suffix) return
    if (!edit.text.startsWith(text, from + shift)) return
    if (splitsPair(current, from) || splitsPair(current, to)) return
    if (from !== edit.from && !sameInput(current, edit.from, from, to)) return
    let matches = true
    forEachTextWindow(current, previous, from, (part, offset) => {
      matches = edit.text.startsWith(part, offset + shift)
      return matches
    })
    if (!matches) return
    edits.push({ from, to, text })
    previous = to
  }
  return edits
}

function sameInput(current: TextReadSnapshot, first: number, from: number, to: number): boolean {
  let matches = true
  forEachTextWindow(current, from, to, (part, offset) => {
    const start = first + offset - from
    matches = current.readRange(start, start + part.length) === part
    return matches
  })
  return matches
}

function commonPrefixLength(current: TextReadSnapshot, next: string): number {
  const maxLength = Math.min(current.length, next.length)
  let length = 0
  forEachTextWindow(current, 0, maxLength, (text, offset) => {
    let index = 0
    while (index < text.length && text.charCodeAt(index) === next.charCodeAt(offset + index)) {
      index += 1
    }
    length = offset + index
    return index === text.length
  })
  return length
}

function commonSuffixLength(current: TextReadSnapshot, next: string, prefixLength: number): number {
  const maxLength = Math.min(current.length, next.length) - prefixLength
  const shift = next.length - current.length
  let length = 0
  forEachTextWindowBackward(current, current.length - maxLength, current.length, (text, offset) => {
    let index = text.length - 1
    while (index >= 0 && text.charCodeAt(index) === next.charCodeAt(offset + index + shift)) {
      index -= 1
    }
    length = current.length - (offset + index + 1)
    return index < 0
  })
  return length
}
