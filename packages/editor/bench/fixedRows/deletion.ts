import { detectPlatform } from '@shaulavo/hotkeys'
import { type TextOffsetRange, type TextReadSnapshot } from '@singapore-editor/core'
import {
  collapseSelectionsAfterRanges,
  mergeOffsetRanges,
} from '../../src/editor/editing/deletionRanges'
import { DeleteInput } from '../../src/editor/input/domInput'
import { wordEdge } from './movement'
import type { EditorPluginContext, EditorSelection } from './types'

function boundary(source: TextReadSnapshot, offset: number, type: string, backward: boolean) {
  if (type === DeleteInput.wordBackward || type === DeleteInput.wordForward)
    return wordEdge(source, offset, backward, true)
  const line = source.lineRange(source.lineAt(offset))
  return backward ? line.start : line.end
}

function target(
  source: TextReadSnapshot,
  selection: EditorSelection,
  type: string,
): TextOffsetRange {
  if (!selection.collapsed) return { start: selection.startOffset, end: selection.endOffset }
  const head = selection.headOffset
  const backward = type.endsWith('Backward')
  const edge = boundary(source, head, type, backward)
  // At a fold boundary the next DOM line can be arbitrarily far away. Only
  // the adjacent source newline belongs to a deletion at the edge of a row.
  if (backward) return { start: edge === head ? Math.max(0, head - 1) : edge, end: head }
  return { start: head, end: edge === head ? Math.min(source.length, head + 1) : edge }
}

export function deleteToBoundary(editor: EditorPluginContext, type: string): boolean {
  switch (type) {
    case DeleteInput.wordBackward:
    case DeleteInput.wordForward:
    case DeleteInput.softLineBackward:
    case DeleteInput.softLineForward:
    case DeleteInput.hardLineBackward:
    case DeleteInput.hardLineForward:
      break
    default:
      return false
  }
  const source = editor.getTextSnapshot()
  const ranges = mergeOffsetRanges(editor.getSelections().map((s) => target(source, s, type)))
  const edits = ranges
    .filter((r) => r.start !== r.end)
    .map((r) => ({ from: r.start, to: r.end, text: '' }))
  if (edits.length) editor.edit(edits, { selections: collapseSelectionsAfterRanges(ranges) })
  return true
}

// WebKit can omit beforeinput when the primary caret has nothing to delete
// and can send ordinary forward deletion for the macOS kill-line command.
export function deleteKey(editor: EditorPluginContext, event: KeyboardEvent): boolean {
  const { key, ctrlKey, altKey, metaKey, shiftKey } = event
  if (ctrlKey && key === 'k' && !shiftKey && !altKey && !metaKey && detectPlatform() === 'mac')
    return deleteToBoundary(editor, DeleteInput.hardLineForward)
  const backward = key === 'Backspace'
  if (!backward && key !== 'Delete') return false
  if (metaKey && detectPlatform() === 'mac')
    return deleteToBoundary(
      editor,
      backward ? DeleteInput.softLineBackward : DeleteInput.softLineForward,
    )
  if (detectPlatform() === 'mac' ? altKey : ctrlKey)
    return deleteToBoundary(editor, backward ? DeleteInput.wordBackward : DeleteInput.wordForward)
  if (ctrlKey || metaKey || altKey || shiftKey || editor.getSelections().length < 2) return false
  if (backward) editor.deleteBackward()
  else editor.deleteForward()
  return true
}
