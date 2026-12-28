import {
  nextGraphemeBoundary,
  previousGraphemeBoundary,
  TextBlockReader,
  nextWordOffset,
  previousWordOffset,
  type TextReadSnapshot,
} from '@singapore-editor/core'
import { ArrowKey } from '../../src/editor/input/domInput'
import { rangeInRowWindow } from '../../src/editor/view/rowWindow'
import type { EditorPluginContext, EditorSelection } from './types'

/** Share scans with the full editor. A word command cannot pass a line break. */
export function wordEdge(
  source: TextReadSnapshot,
  head: number,
  backward: boolean,
  stopAtWordEnd = false,
): number {
  if (backward) {
    return rangeInRowWindow(source, head, (text, at) => ({
      start: previousWordOffset(text, at),
      end: at,
    })).start
  }
  return rangeInRowWindow(source, head, (text, at) => {
    const next = nextWordOffset(text, at)
    if (!stopAtWordEnd) return { start: at, end: next }
    let end = next
    while (end > at && /\s/.test(text[end - 1]!)) end--
    return { start: at, end: end === at ? next : end }
  }).end
}

export function pageOrDocumentTarget(
  editor: EditorPluginContext,
  event: KeyboardEvent,
  head: number,
): number | null {
  const { key, ctrlKey, metaKey } = event
  if ((ctrlKey && key === 'Home') || (metaKey && key === ArrowKey.up)) return 0
  if ((ctrlKey && key === 'End') || (metaKey && key === ArrowKey.down))
    return editor.getTextSnapshot().length
  if (!isPageKey(key)) return null
  const count = Math.max(1, Math.floor(editor.scrollElement.clientHeight / editor.lineHeight) - 1)
  return editor.offsetByRows(head, key === 'PageDown' ? count : -count)
}

function isNavigationKey(key: string): boolean {
  return key === 'Home' || key === 'End' || key.startsWith('Arrow') || isPageKey(key)
}

export function isPageKey(key: string): boolean {
  return key === 'PageUp' || key === 'PageDown'
}

function adjacentLineEdge(editor: EditorPluginContext, head: number, backward: boolean): number {
  const next = editor.offsetByRows(head, backward ? -1 : 1)
  if (next === head) return head
  const source = editor.getTextSnapshot()
  const line = source.lineRange(source.lineAt(next))
  return backward ? line.end : line.start
}

function cursorTarget(editor: EditorPluginContext, event: KeyboardEvent) {
  const { key, shiftKey, metaKey, ctrlKey, altKey } = event
  if (altKey && (ctrlKey || metaKey)) return
  const lineKey = key === 'Home' || key === 'End'
  const source = editor.getTextSnapshot()
  const text = new TextBlockReader(source)
  const backward = key === 'Home' || key === ArrowKey.left
  return (selection: EditorSelection): number => {
    const head = selection.headOffset
    const target = pageOrDocumentTarget(editor, event, head)
    if (target !== null) return target
    if (key === ArrowKey.up) return editor.offsetByRows(head, -1)
    if (key === ArrowKey.down) return editor.offsetByRows(head, 1)
    if (lineKey || metaKey) {
      const line = source.lineRange(source.lineAt(head))
      return backward ? line.start : line.end
    }
    if (ctrlKey || altKey) {
      const edge = wordEdge(source, head, backward, altKey)
      if (edge !== head) return edge
      return adjacentLineEdge(editor, head, backward)
    }
    if (!shiftKey && !selection.collapsed)
      return backward ? selection.startOffset : selection.endOffset
    if (backward) return previousGraphemeBoundary(text, head)
    return nextGraphemeBoundary(text, head)
  }
}

export function moveCursors(
  editor: EditorPluginContext,
  event: KeyboardEvent,
  columns: Map<string, number>,
): boolean {
  const { key } = event
  if (!isNavigationKey(key)) return false
  const selections = editor.getSelections()
  if (selections.length < 2) return false
  const next = cursorTarget(editor, event)
  if (!next) return false
  const vertical =
    isPageKey(key) || (!event.metaKey && (key === ArrowKey.up || key === ArrowKey.down))
  const source = editor.getTextSnapshot()
  const goals: number[] = []
  const ranges = selections.map((selection) => {
    let head = next(selection)
    if (vertical) {
      const column =
        columns.get(selection.id) ??
        selection.headOffset - source.lineStart(source.lineAt(selection.headOffset))
      goals.push(column)
      const line = source.lineRange(source.lineAt(head))
      head = Math.min(line.end, line.start + column)
    }
    return { anchor: event.shiftKey ? selection.anchorOffset : head, head }
  })
  editor.setSelections(ranges)
  columns.clear()
  if (vertical) rememberColumns(editor.getSelections(), goals, columns)
  return true
}

function rememberColumns(
  selections: readonly EditorSelection[],
  goals: number[],
  columns: Map<string, number>,
): void {
  // Overlap can merge two carets. In that case start a new vertical run.
  if (selections.length !== goals.length) return
  selections.forEach(({ id }, i) => columns.set(id, goals[i]!))
}
